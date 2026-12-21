// lib/fanqie-channel.js —— 番茄通道（Phase 1A）：专用 Chrome 登录窗口 + 只读登录态探针 + 状态持久化
// 范围与红线：
//  · 只做「打开可见的专用 Chrome 登录窗口」「通过本机 CDP 只读检查当前页面 URL 与可见文本」「持久化通道元状态」；
//  · 不向番茄提交/写入任何内容，不调用任何私有写入 API，不实现作品/草稿/发布逻辑；
//  · 不读取、不导出、不记录 Cookie / localStorage / 页面 HTML / 正文 / 账号 / 密码 / token；
//  · 不自动登录、不填写表单、不绕过验证码；验证码/扫码/短信均由用户在可见窗口里自行完成；
//  · 专用 profile 目录固定在 <dataRoot>/channel/fanqie/profile，仅交给 Chrome 自己管理，本模块只创建目录、
//    读取 Chrome 自己写出的 DevToolsActivePort 文件、并在用户明确确认重置时删除整个专用 profile 目录；
//  · 零第三方依赖：只用 Node 内置 fetch / WebSocket / child_process / fs / path。若运行时没有全局 WebSocket，
//    probe 会降级返回 error（WEBSOCKET_UNAVAILABLE）而不是让插件崩溃，也不会默认判为已登录。
// Phase 2（草稿写入/发布）不在本文件实现；对应的 HTTP 路由固定返回 409 CAPABILITY_DISABLED。

import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import {
  StudioError, fail, resolveConfig, readJsonFile, writeJsonAtomic, serialize,
} from './store.js';

export const LOGIN_URL = 'https://fanqienovel.com/main/writer/?enter_from=author_zone';
export const TERMS_VERSION = 'fanqie-channel-v1';
export const CHANNEL_NOTICE = '当前版本只打通登录窗口与只读检测，不会向番茄提交任何内容；写入/发布需后续授权实测。';
export const CHANNEL_STATES = Object.freeze(['unknown', 'not_logged_in', 'logged_in', 'window_closed', 'browser_missing', 'profile_busy', 'error']);

// 浏览器探测顺序：可选 config.browserPath 优先，其次系统 Chrome / Edge 的常见安装位置。
export const BROWSER_CANDIDATES = Object.freeze([
  Object.freeze({ name: 'chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' }),
  Object.freeze({ name: 'chrome', path: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' }),
  Object.freeze({ name: 'edge', path: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe' }),
  Object.freeze({ name: 'edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' }),
]);

// 登录页实测文案（只作为“未登录”的正面标记，不使用单字“登录”以免误伤“退出登录”）。
const LOGIN_MARKERS = Object.freeze(['扫码登录', '密码登录', '验证码登录', '获取验证码', '登录/注册']);
// 作家后台页面标记：需命中 ≥2 个，且 URL 为 https://fanqienovel.com/... 的 /main/writer 路径下。
const CONSOLE_MARKERS = Object.freeze(['作品管理', '章节管理', '创建新书', '创作中心', '新建章节', '我的作品']);

// 只读求值表达式：仅取当前地址、标题、最多 6000 字符的可见文本；不取 HTML/Cookie/localStorage。
const EVAL_EXPRESSION = '({href:location.href,title:document.title,text:(document.body&&document.body.innerText||"").slice(0,6000)})';

// ---------------------------------------------------------------- 纯函数：URL / 登录态分类 / 浏览器探测

/** 解析并校验番茄 https 域名（精确主机或 .fanqienovel.com 子域，防 fanqienovel.com.evil.com 之类后缀攻击）。 */
function parseFanqieHttpsUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return null;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (host !== 'fanqienovel.com' && !host.endsWith('.fanqienovel.com')) return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * 只读登录态分类（纯函数，顺序敏感，严格按 fanqie-channel-spec §9.2）：
 *  1. URL 无法解析 / 非 https / 非 fanqienovel.com（含子域）→ unknown / UNEXPECTED_ORIGIN；
 *  2. path 含 login 或 passport → not_logged_in / LOGIN_PATH；
 *  3. bodyText 含任一登录标记（扫码登录/密码登录/验证码登录/获取验证码/登录/注册）→ not_logged_in / LOGIN_PAGE_MARKERS；
 *  4. bodyText 含 ≥2 个后台标记 且 path 以 /main/writer 开头且不含 login → logged_in / AUTHOR_CONSOLE_MARKERS；
 *  5. 其它 → unknown / UNCLASSIFIED。绝不默认 logged_in。
 * @param {{url?: string, bodyText?: string}} input
 * @returns {{state:'logged_in'|'not_logged_in'|'unknown', reasonCode:string}}
 */
export function classifyLogin(input = {}) {
  const { url, bodyText } = isObj(input) ? input : {};
  const u = parseFanqieHttpsUrl(url);
  if (!u) return { state: 'unknown', reasonCode: 'UNEXPECTED_ORIGIN' };
  const p = String(u.pathname || '').toLowerCase();
  if (p.includes('login') || p.includes('passport')) return { state: 'not_logged_in', reasonCode: 'LOGIN_PATH' };
  const text = typeof bodyText === 'string' ? bodyText : '';
  // 登录标记优先于后台标记：即使页面同时出现“作品管理”等字样，也先判为未登录。
  if (LOGIN_MARKERS.some((m) => text.includes(m))) return { state: 'not_logged_in', reasonCode: 'LOGIN_PAGE_MARKERS' };
  const hits = CONSOLE_MARKERS.filter((m) => text.includes(m)).length;
  const underWriter = p === '/main/writer' || p.startsWith('/main/writer/');
  if (hits >= 2 && underWriter) return { state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' };
  return { state: 'unknown', reasonCode: 'UNCLASSIFIED' };
}

function browserNameFromPath(exePath) {
  const base = path.basename(String(exePath)).toLowerCase();
  return base.includes('msedge') || base.includes('edge') ? 'edge' : 'chrome';
}

/** 从可执行文件所在目录里的版本号子目录（如 159.0.8154.58）推断版本；不启动任何子进程。 */
function detectBrowserVersion(exePath, readdirSync) {
  try {
    const names = readdirSync(path.dirname(exePath));
    if (!Array.isArray(names)) return undefined;
    const versions = names
      .filter((n) => typeof n === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(n))
      .sort((a, b) => {
        const pa = a.split('.').map(Number);
        const pb = b.split('.').map(Number);
        for (let i = 0; i < 4; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i];
        return 0;
      });
    return versions[0];
  } catch {
    return undefined;
  }
}

/**
 * 探测可用浏览器（只做 fs 存在性检查 + 读取同目录版本号子目录名，不启动进程、不运行 --version）。
 * options: { browserPath?: string, exists?: (p)=>boolean, readdirSync?: (p)=>string[] }（后两者供单测注入）
 * @returns {{found:boolean, name:'chrome'|'edge'|null, path:string|null, version?:string}}
 */
export function findBrowser({ browserPath, exists = fs.existsSync, readdirSync = fs.readdirSync } = {}) {
  const candidates = [];
  if (typeof browserPath === 'string' && browserPath.trim()) {
    candidates.push({ name: browserNameFromPath(browserPath.trim()), path: browserPath.trim() });
  }
  for (const c of BROWSER_CANDIDATES) candidates.push({ name: c.name, path: c.path });
  for (const c of candidates) {
    let ok = false;
    try {
      ok = exists(c.path) === true;
    } catch {
      ok = false;
    }
    if (!ok) continue;
    const result = { found: true, name: c.name, path: c.path };
    const version = detectBrowserVersion(c.path, readdirSync);
    if (version) result.version = version;
    return result;
  }
  return { found: false, name: null, path: null };
}

// ---------------------------------------------------------------- 小工具

function nowIso() {
  return new Date().toISOString();
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isoOrNull(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeUnlink(file) {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- 状态文件（仅白名单字段）

function defaultState() {
  return {
    schemaVersion: 1,
    updatedAt: '',
    consent: { acknowledgedAt: null, termsVersion: TERMS_VERSION },
    profile: { firstOpenedAt: null, lastOpenedAt: null, lastSeenLoggedInAt: null },
    lastProbe: { at: null, state: 'unknown', reasonCode: 'NOT_PROBED' },
  };
}

/** 只保留规格允许的字段（绝不把 cookie/token/html/account/password 等任何额外字段带进内存或磁盘）。 */
function sanitizeState(raw) {
  const s = defaultState();
  if (!isObj(raw)) return s;
  s.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : '';
  const consent = isObj(raw.consent) ? raw.consent : {};
  s.consent = {
    acknowledgedAt: isoOrNull(consent.acknowledgedAt),
    termsVersion: typeof consent.termsVersion === 'string' && consent.termsVersion.trim() ? consent.termsVersion.trim().slice(0, 64) : TERMS_VERSION,
  };
  const profile = isObj(raw.profile) ? raw.profile : {};
  s.profile = {
    firstOpenedAt: isoOrNull(profile.firstOpenedAt),
    lastOpenedAt: isoOrNull(profile.lastOpenedAt),
    lastSeenLoggedInAt: isoOrNull(profile.lastSeenLoggedInAt),
  };
  const lp = isObj(raw.lastProbe) ? raw.lastProbe : {};
  const probeState = CHANNEL_STATES.includes(lp.state) ? lp.state : 'unknown';
  const reason = typeof lp.reasonCode === 'string' && lp.reasonCode.trim()
    ? lp.reasonCode.trim().slice(0, 64)
    : (probeState === 'unknown' ? 'NOT_PROBED' : 'UNKNOWN');
  s.lastProbe = { at: isoOrNull(lp.at), state: probeState, reasonCode: reason };
  return s;
}

// ---------------------------------------------------------------- 通道管理器

/**
 * 创建番茄通道管理器（单例由 index.js 的 apply 创建一次）。
 * @param {{config?: object, deps?: object}} options
 *   config: { dataRoot, browserPath? }
 *   deps（全部可选，仅供单测/环境适配注入）：spawn, fetch, WebSocket, exists, readdirSync, findBrowser, rmSync,
 *     devtoolsTimeoutMs, targetTimeoutMs, pollIntervalMs, probeTimeoutMs, closeTimeoutMs, fetchTimeoutMs
 */
export function createFanqieChannel({ config, deps = {} } = {}) {
  const rawConfig = isObj(config) ? config : {};
  const cfg = resolveConfig(rawConfig);
  const browserPath = typeof rawConfig.browserPath === 'string' && rawConfig.browserPath.trim() ? rawConfig.browserPath.trim() : undefined;
  const d = isObj(deps) ? deps : {};

  const dataRoot = cfg.dataRoot;
  const channelDir = path.join(dataRoot, 'channel');
  const fanqieDir = path.join(channelDir, 'fanqie');
  const profileDir = path.join(fanqieDir, 'profile');
  const stateFile = path.join(channelDir, 'state.json');
  const devtoolsPortFile = path.join(profileDir, 'DevToolsActivePort');
  const singletonLockFile = path.join(profileDir, 'SingletonLock');

  const spawnFn = typeof d.spawn === 'function' ? d.spawn : nodeSpawn;
  const fetchFn = typeof d.fetch === 'function' ? d.fetch : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const WSImpl = Object.prototype.hasOwnProperty.call(d, 'WebSocket') ? d.WebSocket : globalThis.WebSocket;
  const rmFn = typeof d.rmSync === 'function' ? d.rmSync : fs.rmSync;

  function timing(name, fallback) {
    const v = Number(d[name]);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  }
  const DEVTOOLS_TIMEOUT = timing('devtoolsTimeoutMs', 15000);
  const TARGET_TIMEOUT = timing('targetTimeoutMs', 8000);
  const POLL_INTERVAL = Math.max(1, timing('pollIntervalMs', 150));
  const PROBE_TIMEOUT = timing('probeTimeoutMs', 5000);
  const CLOSE_TIMEOUT = timing('closeTimeoutMs', 3000);
  const FETCH_TIMEOUT = timing('fetchTimeoutMs', 3000);

  // 本管理器启动的子进程会话（仅内存，不落盘）：{child,pid,alive,exited,port,pageWsUrl,browserWsUrl,...}
  let session = null;
  let disposed = false;

  // ------------------------------------------------------------ 浏览器 / 状态读写

  function getBrowser() {
    if (typeof d.findBrowser === 'function') {
      try {
        const r = d.findBrowser({ browserPath });
        if (isObj(r)) {
          if (r.found === true) {
            const out = { found: true, name: r.name === 'edge' ? 'edge' : 'chrome', path: typeof r.path === 'string' ? r.path : null };
            if (typeof r.version === 'string' && r.version) out.version = r.version;
            return out;
          }
          return { found: false, name: null, path: null };
        }
      } catch {
        /* 注入探测失败时回退真实探测 */
      }
    }
    return findBrowser({
      browserPath,
      exists: typeof d.exists === 'function' ? d.exists : fs.existsSync,
      readdirSync: typeof d.readdirSync === 'function' ? d.readdirSync : fs.readdirSync,
    });
  }

  /** 读取 channel/state.json；缺失/损坏返回默认状态（只读，不落盘、不创建目录）。 */
  function loadState() {
    const r = readJsonFile(stateFile);
    if (!r.exists || !r.ok || !isObj(r.value)) return defaultState();
    return sanitizeState(r.value);
  }

  /** 原子写 state.json（自动创建 channel 目录；写前备份 .bak；只写白名单字段）。 */
  function persistState(state) {
    const clean = sanitizeState({ ...state, updatedAt: nowIso() });
    try {
      writeJsonAtomic(stateFile, clean, { mode: 0o600, backup: true });
    } catch {
      fail(500, 'CHANNEL_STATE_WRITE_FAILED', '写入番茄通道状态失败，请检查数据目录权限');
    }
    state.updatedAt = clean.updatedAt;
    return clean;
  }

  function profileExists() {
    try {
      return fs.existsSync(profileDir) && fs.statSync(profileDir).isDirectory();
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------ 子进程生命周期

  function childRunning(s) {
    if (!s) return false;
    if (s.alive === false || s.exited) return false;
    const c = s.child;
    if (c && typeof c === 'object' && c.exitCode !== null && c.exitCode !== undefined) return false;
    return true;
  }

  function waitExit(s, ms) {
    if (!s || !childRunning(s)) return Promise.resolve(true);
    const limit = Number.isFinite(ms) && ms >= 0 ? ms : CLOSE_TIMEOUT;
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      };
      const timer = setTimeout(() => finish(false), limit);
      if (s.exitPromise && typeof s.exitPromise.then === 'function') s.exitPromise.then(() => finish(true));
    });
  }

  /**
   * 子进程退出事件：只处理本管理器自己启动的子进程。
   *  · 用户点关闭（close/reset 正在处理，closingByUser=true）→ 由 close 负责写 CLOSED_BY_USER / NOT_STARTED；
   *  · 用户直接关窗口等非预期退出 → 清理 session，并把 state 置为 window_closed / CHILD_EXITED；
   *  · 绝不触碰其它 Chrome 进程。
   */
  function handleExit(s) {
    if (!s) return;
    if (s.alive === false && s.exited) return;
    s.alive = false;
    s.exited = true;
    if (typeof s.exitResolve === 'function') {
      try { s.exitResolve(); } catch { /* ignore */ }
      s.exitResolve = null;
    }
    if (s.browserWs) {
      try { s.browserWs.close(); } catch { /* ignore */ }
      s.browserWs = null;
    }
    if (s.closingByUser || s.failedLaunch) return;
    if (session !== s) return;
    session = null;
    // 后台持久化（不阻塞事件回调，不让异常冒泡导致宿主崩溃）；排队到 serialize，避免和正在进行的写交错。
    serialize(dataRoot, async () => {
      if (session) return; // 已有新会话，别用旧退出事件覆盖
      const st = loadState();
      st.lastProbe = { at: nowIso(), state: 'window_closed', reasonCode: 'CHILD_EXITED' };
      try { persistState(st); } catch { /* 状态写失败不崩溃 */ }
    }).catch(() => {});
  }

  function attachChild(s) {
    const onExit = () => handleExit(s);
    const onError = () => handleExit(s);
    s.onExit = onExit;
    s.onError = onError;
    const child = s.child;
    if (!child) return;
    try {
      if (typeof child.once === 'function') child.once('exit', onExit);
      else if (typeof child.on === 'function') child.on('exit', onExit);
    } catch { /* ignore */ }
    try {
      if (typeof child.once === 'function') child.once('error', onError);
      else if (typeof child.on === 'function') child.on('error', onError);
    } catch { /* ignore */ }
  }

  // ------------------------------------------------------------ CDP 只读交互

  async function listTargets(port) {
    if (!fetchFn) {
      const e = new Error('fetch unavailable');
      e.code = 'FETCH_UNAVAILABLE';
      throw e;
    }
    let ctrl = null;
    let timer = null;
    try {
      let signal;
      if (typeof AbortController === 'function') {
        ctrl = new AbortController();
        signal = ctrl.signal;
        timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, FETCH_TIMEOUT > 0 ? FETCH_TIMEOUT : 3000);
      }
      const res = await fetchFn(`http://127.0.0.1:${port}/json/list`, { method: 'GET', signal, headers: { accept: 'application/json' } });
      if (!res || res.ok === false || (typeof res.status === 'number' && (res.status < 200 || res.status >= 300))) {
        const e = new Error('CDP target list failed');
        e.code = 'CDP_LIST_FAILED';
        throw e;
      }
      const data = typeof res.json === 'function' ? await res.json() : null;
      if (!Array.isArray(data)) {
        const e = new Error('CDP target list invalid');
        e.code = 'CDP_LIST_FAILED';
        throw e;
      }
      return data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function pickFanqieTarget(targets) {
    if (!Array.isArray(targets)) return null;
    const matches = targets.filter((t) => t && t.type === 'page'
      && typeof t.webSocketDebuggerUrl === 'string' && /^wss?:\/\//.test(t.webSocketDebuggerUrl)
      && parseFanqieHttpsUrl(t.url));
    return matches.length ? matches[matches.length - 1] : null;
  }

  async function waitForDevToolsPort(s) {
    const deadline = Date.now() + DEVTOOLS_TIMEOUT;
    for (;;) {
      if (!childRunning(s)) return { exited: true };
      let text = '';
      try { text = fs.readFileSync(devtoolsPortFile, 'utf8'); } catch { /* 尚未生成 */ }
      if (text) {
        const lines = text.split(/\r?\n/).map((x) => x.trim());
        const port = Number.parseInt(lines[0] || '', 10);
        if (Number.isInteger(port) && port > 0 && port < 65536) {
          const wsPath = lines[1] && lines[1].startsWith('/') ? lines[1] : '';
          return { exited: false, port, browserWsUrl: wsPath ? `ws://127.0.0.1:${port}${wsPath}` : '' };
        }
      }
      if (Date.now() >= deadline) return { exited: false, timeout: true };
      await sleep(Math.min(POLL_INTERVAL, Math.max(1, deadline - Date.now())));
    }
  }

  async function waitForPageTarget(s) {
    const deadline = Date.now() + TARGET_TIMEOUT;
    for (;;) {
      if (!childRunning(s)) return { exited: true, target: null };
      try {
        const targets = await listTargets(s.port);
        const target = pickFanqieTarget(targets);
        if (target) return { target };
      } catch { /* 页面可能尚未就绪，继续轮询直到超时 */ }
      if (Date.now() >= deadline) return { target: null };
      if (!childRunning(s)) return { exited: true, target: null };
      await sleep(Math.min(POLL_INTERVAL, Math.max(1, deadline - Date.now())));
    }
  }

  /** 通过页面级 WebSocket 只读执行 Runtime.evaluate，超时/错误统一抛带 code 的 Error（不含页面内容）。 */
  function evaluateViaWebSocket(WS, wsUrl, expression, timeoutMs) {
    return new Promise((resolve, reject) => {
      let ws = null;
      let settled = false;
      let timer = null;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        try { if (ws && typeof ws.close === 'function') ws.close(); } catch { /* ignore */ }
        if (err) reject(err);
        else resolve(value);
      };
      const failCode = (code) => {
        const e = new Error(code);
        e.code = code;
        finish(e);
      };
      timer = setTimeout(() => failCode('PROBE_TIMEOUT'), timeoutMs > 0 ? timeoutMs : 5000);
      try {
        ws = new WS(wsUrl);
      } catch {
        failCode('CDP_EVALUATE_FAILED');
        return;
      }
      try {
        ws.onopen = () => {
          if (settled) return;
          try {
            ws.send(JSON.stringify({
              id: 1,
              method: 'Runtime.evaluate',
              params: { expression, returnByValue: true, awaitPromise: false },
            }));
          } catch {
            failCode('CDP_EVALUATE_FAILED');
          }
        };
        ws.onmessage = (event) => {
          if (settled) return;
          let msg = null;
          try {
            const raw = event && typeof event.data === 'string' ? event.data : String(event && event.data);
            msg = JSON.parse(raw);
          } catch {
            return; // 忽略非 JSON/无关消息，等待匹配 id 或超时
          }
          if (!msg || msg.id !== 1) return;
          if (msg.error) return failCode('CDP_EVALUATE_FAILED');
          const res = msg.result;
          if (!res || res.exceptionDetails || !res.result) return failCode('CDP_EVALUATE_FAILED');
          finish(null, res.result.value);
        };
        ws.onerror = () => failCode('WS_ERROR');
        ws.onclose = () => { if (!settled) failCode('WS_CLOSED'); };
      } catch {
        failCode('CDP_EVALUATE_FAILED');
      }
    });
  }

  // ------------------------------------------------------------ 关闭本管理器启动的子进程

  function closeViaBrowserWs(wsUrl, s) {
    return new Promise((resolve) => {
      let done = false;
      let ws = null;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 500);
      try {
        ws = new WSImpl(wsUrl);
        s.browserWs = ws;
      } catch {
        finish();
        return;
      }
      try {
        ws.onopen = () => {
          try { ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); } catch { /* ignore */ }
          finish();
        };
        ws.onerror = () => finish();
        ws.onclose = () => finish();
      } catch {
        finish();
      }
    });
  }

  /**
   * 仅关闭本管理器记录且仍存活的子进程（优先浏览器级 CDP Browser.close，兜底 child.kill 针对该子进程句柄）。
   * 绝不按进程名杀 Chrome，绝不影响用户其它浏览器窗口。返回是否确实关闭了一个活动会话。
   */
  async function closeSessionInsideLock() {
    const s = session;
    if (!s || !childRunning(s)) {
      if (s) {
        s.alive = false;
        s.exited = true;
        if (session === s) session = null;
      }
      return false;
    }
    s.closingByUser = true; // 退出事件不再写 CHILD_EXITED，由调用方写最终状态
    let gracefulTried = false;
    if (s.browserWsUrl && typeof WSImpl === 'function') {
      gracefulTried = true;
      try { await closeViaBrowserWs(s.browserWsUrl, s); } catch { /* ignore */ }
      if (childRunning(s)) await waitExit(s, Math.min(1200, CLOSE_TIMEOUT));
    }
    if (childRunning(s)) {
      try {
        if (typeof s.child.kill === 'function') s.child.kill();
      } catch { /* ignore */ }
      await waitExit(s, CLOSE_TIMEOUT);
    }
    s.alive = false;
    s.exited = true;
    if (session === s) session = null;
    if (s.browserWs) {
      try { s.browserWs.close(); } catch { /* ignore */ }
      s.browserWs = null;
    }
    return true;
  }

  /** 启动等待失败后的清理：只杀本管理器刚启动且尚未就绪的子进程，记录 error 状态。 */
  async function abortFailedSession(s, reasonCode) {
    s.failedLaunch = true;
    s.closingByUser = true;
    try {
      if (typeof s.child.kill === 'function') s.child.kill();
    } catch { /* ignore */ }
    await waitExit(s, Math.min(1500, Math.max(CLOSE_TIMEOUT, 50)));
    s.alive = false;
    s.exited = true;
    if (session === s) session = null;
    try {
      const st = loadState();
      st.lastProbe = { at: nowIso(), state: 'error', reasonCode };
      persistState(st);
    } catch { /* ignore */ }
  }

  // ------------------------------------------------------------ 摘要

  /**
   * 安全摘要（同步、只读）：读取 state.json + 轻量浏览器路径探测；绝不启动浏览器、绝不发网络请求、绝不写盘。
   * 关键：available 只表示“存在可用浏览器”；state 才是登录探针结论；sessionOpen 表示本管理器是否持有存活子进程。
   */
  function summary() {
    const st = loadState();
    const browser = getBrowser();
    const sessionOpen = childRunning(session);
    let stateName = st.lastProbe.state;
    let reasonCode = st.lastProbe.reasonCode;
    let checkedAt = st.lastProbe.at || null;
    if (!browser.found) {
      stateName = 'browser_missing';
      reasonCode = 'BROWSER_MISSING';
    }
    return {
      available: browser.found === true && stateName !== 'browser_missing',
      state: stateName,
      reasonCode,
      checkedAt,
      browser,
      profileConfigured: profileExists(),
      sessionOpen,
      writeCapabilities: { draft: false, publish: false },
      notice: CHANNEL_NOTICE,
      loginUrl: LOGIN_URL,
    };
  }

  /** 静态状态摘要（不启动浏览器、不探测、不写盘）；refresh 参数仅表示重新读一遍磁盘。 */
  function status(_options = {}) {
    return summary();
  }

  // ------------------------------------------------------------ 打开登录窗口

  /**
   * 打开专用 Chrome 登录窗口（可见，非 headless）。需要调用方显式 acknowledge:true。
   * 已由本管理器打开且子进程存活时返回 alreadyOpen（不重复启动）；profile 被其它 Chrome 占用返回 409 PROFILE_LOCKED。
   * @returns {Promise<{launched:boolean, alreadyOpen:boolean, channel:object}>}
   */
  async function openLogin(input = {}) {
    const opts = isObj(input) ? input : {};
    if (opts.acknowledge !== true) fail(400, 'ACK_REQUIRED', '请先阅读并确认登录窗口使用须知（acknowledge:true）');
    if (opts.platformId !== undefined && opts.platformId !== 'fanqie') fail(400, 'VALIDATION_ERROR', '仅支持番茄小说通道（platformId: fanqie）');

    return serialize(dataRoot, async () => {
      const browser = getBrowser();
      if (!browser.found) fail(503, 'BROWSER_MISSING', '未检测到可用的 Chrome 或 Edge 浏览器，请先安装 Chrome 后重试');

      if (childRunning(session) && session.profileDir === profileDir) {
        return { launched: false, alreadyOpen: true, channel: summary() };
      }
      if (session && !childRunning(session)) session = null;

      // 其它 Chrome 占用专用 profile：SingletonLock 存在且不是本管理器的存活会话。
      let locked = false;
      try { locked = fs.existsSync(singletonLockFile); } catch { locked = false; }
      if (locked) {
        try {
          const stLocked = loadState();
          stLocked.lastProbe = { at: nowIso(), state: 'profile_busy', reasonCode: 'PROFILE_LOCKED' };
          persistState(stLocked);
        } catch { /* 状态写失败不掩盖 409 */ }
        fail(409, 'PROFILE_LOCKED', '专用登录窗口已被另一个浏览器进程占用，请先关闭该窗口后重试');
      }

      const at = nowIso();
      try {
        fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      } catch {
        fail(500, 'PROFILE_PREPARE_FAILED', '无法创建专用登录 profile 目录，请检查数据目录权限');
      }
      // 清掉上次可能残留的端口文件（只动 Chrome 自己生成的 DevToolsActivePort，不读取/解析任何 Cookie 文件）。
      safeUnlink(devtoolsPortFile);

      const args = [
        `--user-data-dir=${profileDir}`,
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        LOGIN_URL,
      ];
      let child = null;
      try {
        child = spawnFn(browser.path, args, { stdio: 'ignore', detached: false, windowsHide: false });
      } catch {
        fail(500, 'BROWSER_LAUNCH_FAILED', '浏览器启动失败，请稍后重试或检查是否被系统阻止');
      }
      if (!child || typeof child !== 'object') fail(500, 'BROWSER_LAUNCH_FAILED', '浏览器启动失败，请稍后重试或检查是否被系统阻止');

      const s = {
        child,
        pid: typeof child.pid === 'number' ? child.pid : null,
        profileDir,
        startedAt: at,
        alive: true,
        exited: false,
        closingByUser: false,
        failedLaunch: false,
        port: null,
        pageWsUrl: '',
        browserWsUrl: '',
        browserWs: null,
        exitResolve: null,
        exitPromise: null,
        onExit: null,
        onError: null,
      };
      s.exitPromise = new Promise((resolve) => { s.exitResolve = resolve; });
      session = s;
      attachChild(s);

      // 立即记录同意与 profile 时间；lastProbe 回到 unknown/NOT_PROBED，等待用户自己登录后点“重新检测”。
      const st = loadState();
      st.consent = { acknowledgedAt: at, termsVersion: TERMS_VERSION };
      st.profile = {
        firstOpenedAt: st.profile.firstOpenedAt || at,
        lastOpenedAt: at,
        lastSeenLoggedInAt: st.profile.lastSeenLoggedInAt || null,
      };
      st.lastProbe = { at: null, state: 'unknown', reasonCode: 'NOT_PROBED' };
      try {
        persistState(st);
      } catch (e) {
        s.failedLaunch = true;
        s.closingByUser = true;
        try { if (typeof child.kill === 'function') child.kill(); } catch { /* ignore */ }
        await waitExit(s, Math.min(1000, CLOSE_TIMEOUT));
        s.alive = false;
        s.exited = true;
        if (session === s) session = null;
        throw e;
      }

      const portInfo = await waitForDevToolsPort(s);
      if (portInfo.exited || !childRunning(s)) {
        s.failedLaunch = true;
        if (session === s) session = null;
        fail(500, 'BROWSER_START_FAILED', '登录窗口启动后提前退出，请检查浏览器是否可用后重试');
      }
      if (portInfo.timeout) {
        await abortFailedSession(s, 'BROWSER_START_TIMEOUT');
        fail(504, 'BROWSER_START_TIMEOUT', '登录窗口启动超时，未检测到可调试端口，请关闭窗口后重试');
      }
      s.port = portInfo.port;
      s.browserWsUrl = portInfo.browserWsUrl || '';

      const targetInfo = await waitForPageTarget(s);
      if (targetInfo.exited || !childRunning(s)) {
        s.failedLaunch = true;
        if (session === s) session = null;
        fail(500, 'BROWSER_START_FAILED', '登录窗口启动后提前退出，请检查浏览器是否可用后重试');
      }
      if (!targetInfo.target) {
        await abortFailedSession(s, 'BROWSER_START_TIMEOUT');
        fail(504, 'BROWSER_START_TIMEOUT', '登录窗口启动超时，未检测到番茄页面，请关闭窗口后重试');
      }
      s.pageWsUrl = targetInfo.target.webSocketDebuggerUrl;
      s.ready = true;
      return { launched: true, alreadyOpen: false, channel: summary() };
    });
  }

  // ------------------------------------------------------------ 只读探针

  /**
   * 只读登录态探针：通过 CDP 读取当前番茄页面 URL 与可见文本前 6000 字符并分类；不落正文、不读 Cookie。
   * 无存活会话 → window_closed / NO_ACTIVE_SESSION（从未打开则保持 unknown / NOT_PROBED）。
   * 超时/WS 错误/无 WebSocket → error；找不到番茄页面 → unknown；绝不默认 logged_in。
   */
  async function probe() {
    return serialize(dataRoot, async () => {
      const s = session;
      if (!childRunning(s)) {
        if (s) {
          s.alive = false;
          s.exited = true;
          if (session === s) session = null;
        }
        const st = loadState();
        const everOpened = !!(st.profile.firstOpenedAt || st.profile.lastOpenedAt
          || (st.lastProbe.state && st.lastProbe.state !== 'unknown')
          || (st.lastProbe.reasonCode && st.lastProbe.reasonCode !== 'NOT_PROBED'));
        if (!everOpened) return summary(); // 从未打开：unknown / NOT_PROBED，不写盘
        st.lastProbe = { at: nowIso(), state: 'window_closed', reasonCode: 'NO_ACTIVE_SESSION' };
        persistState(st);
        return summary();
      }

      let outcome = null;
      try {
        const targets = await listTargets(s.port);
        const target = pickFanqieTarget(targets);
        if (!target) {
          outcome = { state: 'unknown', reasonCode: 'NO_FANQIE_TARGET' };
        } else if (typeof WSImpl !== 'function') {
          // 运行时没有全局 WebSocket：降级为 error 风险提示，不崩溃、不默认成功。
          outcome = { state: 'error', reasonCode: 'WEBSOCKET_UNAVAILABLE' };
        } else {
          try {
            const value = await evaluateViaWebSocket(WSImpl, target.webSocketDebuggerUrl, EVAL_EXPRESSION, PROBE_TIMEOUT);
            if (!isObj(value)) {
              outcome = { state: 'error', reasonCode: 'CDP_INVALID_RESULT' };
            } else {
              const classified = classifyLogin({ url: value.href, bodyText: value.text });
              outcome = { state: classified.state, reasonCode: classified.reasonCode };
            }
            // value 只在本函数内用于分类，立即丢弃；绝不写入 state/summary/日志/错误。
          } catch (err) {
            outcome = { state: 'error', reasonCode: err && typeof err.code === 'string' ? err.code : 'CDP_EVALUATE_FAILED' };
          }
        }
      } catch (err) {
        if (!childRunning(s)) outcome = { state: 'window_closed', reasonCode: 'NO_ACTIVE_SESSION' };
        else outcome = { state: 'error', reasonCode: err && typeof err.code === 'string' ? err.code : 'CDP_LIST_FAILED' };
      }

      const st = loadState();
      const checkedAt = nowIso();
      st.lastProbe = { at: checkedAt, state: outcome.state, reasonCode: outcome.reasonCode };
      if (outcome.state === 'logged_in') st.profile.lastSeenLoggedInAt = checkedAt;
      persistState(st);
      return summary();
    });
  }

  // ------------------------------------------------------------ 关闭登录窗口

  /**
   * 关闭本管理器启动并记录的登录窗口（仅该子进程；优先 Browser.close，兜底 child.kill）。
   * 没有活动会话时幂等：返回 window_closed / NO_ACTIVE_SESSION。
   */
  async function close() {
    return serialize(dataRoot, async () => {
      const closed = await closeSessionInsideLock();
      const st = loadState();
      st.lastProbe = { at: nowIso(), state: 'window_closed', reasonCode: closed ? 'CLOSED_BY_USER' : 'NO_ACTIVE_SESSION' };
      persistState(st);
      return summary();
    });
  }

  // ------------------------------------------------------------ 重置专用 profile（退出登录）

  /**
   * 重置专用 profile：confirm:true 才执行；先关闭本管理器窗口，再仅删除 <dataRoot>/channel/fanqie/profile。
   * 删除前严格校验路径（resolve 后必须精确等于 dataRoot/channel/fanqie/profile）；删除失败返回 409 PROFILE_LOCKED。
   * 清空 profile 时间戳，lastProbe 置为 unknown / NOT_STARTED；保留 consent 记录。
   */
  async function resetProfile(input = {}) {
    const opts = isObj(input) ? input : {};
    if (opts.confirm !== true) fail(400, 'CONFIRM_REQUIRED', '重置专用登录态需要明确确认（confirm:true）');
    return serialize(dataRoot, async () => {
      const expected = path.resolve(path.join(dataRoot, 'channel', 'fanqie', 'profile'));
      const parent = path.resolve(path.join(dataRoot, 'channel', 'fanqie'));
      const actual = path.resolve(profileDir);
      if (actual !== expected || path.dirname(actual) !== parent || path.basename(actual) !== 'profile' || actual === path.resolve(dataRoot)) {
        fail(400, 'INVALID_PROFILE_PATH', '专用 profile 路径校验失败，已拒绝删除');
      }
      await closeSessionInsideLock();
      try {
        rmFn(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        fail(409, 'PROFILE_LOCKED', '专用登录 profile 正被浏览器占用，无法删除；请先关闭该登录窗口后重试');
      }
      const st = loadState();
      const at = nowIso();
      st.profile = { firstOpenedAt: null, lastOpenedAt: null, lastSeenLoggedInAt: null };
      st.lastProbe = { at, state: 'unknown', reasonCode: 'NOT_STARTED' };
      persistState(st);
      return summary();
    });
  }

  // ------------------------------------------------------------ 释放

  /**
   * 插件卸载/HMR 时的清理：只移除本管理器的监听，不杀用户正在登录的 Chrome 窗口，也不影响其它进程。
   * 旧窗口若继续使用，新加载的插件实例会把它视为“无本插件会话”；用户可重新打开或关闭该窗口（profile 仍复用）。
   */
  function dispose() {
    if (disposed) return;
    disposed = true;
    const s = session;
    if (s && s.child && typeof s.child.removeListener === 'function') {
      try { if (s.onExit) s.child.removeListener('exit', s.onExit); } catch { /* ignore */ }
      try { if (s.onError) s.child.removeListener('error', s.onError); } catch { /* ignore */ }
    }
  }

  function isOpen() {
    return childRunning(session);
  }

  return {
    status,
    summary,
    openLogin,
    probe,
    close,
    resetProfile,
    dispose,
    isOpen,
  };
}

// spec 中的别名，便于按规范命名调用。
export const createChannelManager = createFanqieChannel;

/**
 * 获取通道安全摘要：传入 manager 时复用其内存会话信息；否则做一次纯只读探测（不启动浏览器、不探测登录、不写盘）。
 * 供 GET /state 与测试使用。
 */
export function getChannelSummary(config, manager) {
  if (manager && typeof manager.summary === 'function') return manager.summary();
  if (manager && typeof manager.status === 'function') return manager.status();
  return createFanqieChannel({ config }).status();
}
