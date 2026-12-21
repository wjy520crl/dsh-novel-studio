// tests/fanqie-channel.test.mjs —— 番茄通道 Phase 1A（登录窗口 + 只读探针 + 状态持久化）测试
// 全部使用 %TEMP% 临时 dataRoot 与注入的假 spawn/fetch/WebSocket；绝不启动真实 Chrome 登录窗口、
// 不打开任何真实用户 profile、不读取/输出 Cookie、不访问真实账号或真实 novel-team 数据目录。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { spawn as realSpawn } from 'node:child_process';

import {
  classifyLogin, findBrowser, createFanqieChannel, getChannelSummary,
  LOGIN_URL, CHANNEL_NOTICE, TERMS_VERSION,
} from '../lib/fanqie-channel.js';
import { StudioError } from '../lib/store.js';
import { apply, BASE, MAX_BODY_BYTES } from '../index.js';

// ---------------------------------------------------------------- 通用工具

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-fanqie-test-'));
  t.after(() => {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
  });
  return root;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

/** 在临时目录内创建一个假的浏览器可执行文件占位（仅 fs.existsSync 用，不会被执行）。 */
function makeFakeExe(root, rel = 'fake-browser/Application/chrome.exe') {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, 'FAKE-BROWSER-PLACEHOLDER-NOT-EXECUTABLE', 'utf8');
  return p;
}

async function expectReject(promise, status, code) {
  let caught = null;
  try {
    await promise;
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, '应抛出错误');
  assert.ok(caught instanceof StudioError, '应抛出 StudioError，实际：' + (caught && caught.stack ? caught.stack.split('\n')[0] : caught));
  assert.equal(caught.status, status, 'HTTP 状态：' + caught.message);
  if (code !== undefined) {
    const codes = Array.isArray(code) ? code : [code];
    assert.ok(codes.includes(caught.code), `错误码应为 ${codes.join('/')}，实际 ${caught.code}（${caught.message}）`);
  }
  return caught;
}

// ---------------------------------------------------------------- 假环境（fake spawn / fetch / WebSocket）

function createEnv(port = 9333) {
  const env = {
    port,
    spawnCalls: [],
    children: [],
    lastChild: null,
    targets: [],
    page: { href: 'https://fanqienovel.com/main/writer/login', text: '扫码登录 密码登录 验证码登录 获取验证码 登录/注册' },
    fetchCalls: [],
    wsInstances: [],
    browserCloseCalls: 0,
    evalCalls: 0,
    lastEvalRequest: null,
    wsBehavior: 'ok', // ok | hang | error | close | badjson | exception | badvalue
    writeDevToolsPort: true,
    browserWsPath: '', // 非空时 DevToolsActivePort 第二行写 /devtools/browser/fake，用于测 Browser.close 优先路径
    devToolsPortText: undefined,
    fetchBehavior: 'ok', // ok | throw | 500
    fetchFailTimes: 0,
    killEmitsExit: true,
    nextPid: 41000,
    onSpawn: null,
  };

  env.spawn = (exe, args, opts) => {
    env.spawnCalls.push({ exe, args: Array.isArray(args) ? args.slice() : args, opts });
    const child = new EventEmitter();
    child.pid = env.nextPid++;
    child.killed = false;
    child.exitCode = null;
    child.killCalls = [];
    child.kill = function kill(signal) {
      if (this.killed) return true;
      this.killed = true;
      this.killCalls.push(signal === undefined ? 'default' : signal);
      if (env.killEmitsExit) {
        this.exitCode = this.exitCode === null ? 0 : this.exitCode;
        setImmediate(() => { try { this.emit('exit', this.exitCode, null); } catch { /* ignore */ } });
      }
      return true;
    };
    env.children.push(child);
    env.lastChild = child;
    if (env.writeDevToolsPort) {
      const ud = (Array.isArray(args) ? args : []).find((a) => typeof a === 'string' && a.startsWith('--user-data-dir='));
      const pdir = ud ? ud.slice('--user-data-dir='.length) : '';
      if (pdir) {
        fs.mkdirSync(pdir, { recursive: true });
        const text = env.devToolsPortText !== undefined
          ? env.devToolsPortText
          : `${env.port}\n${env.browserWsPath ? env.browserWsPath + '\n' : ''}`;
        fs.writeFileSync(path.join(pdir, 'DevToolsActivePort'), text, 'utf8');
      }
    }
    if (typeof env.onSpawn === 'function') env.onSpawn(child, exe, args, opts);
    return child;
  };

  env.fetch = async (url, init) => {
    env.fetchCalls.push({ url: String(url), init });
    if (env.fetchBehavior === 'throw') throw new Error('simulated fetch failure');
    if (env.fetchBehavior === '500') return { ok: false, status: 500, json: async () => [] };
    if (env.fetchFailTimes > 0) {
      env.fetchFailTimes--;
      throw new Error('simulated transient list failure');
    }
    if (String(url).endsWith('/json/list')) {
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(env.targets)) };
    }
    throw new Error('unexpected fetch url in test: ' + url);
  };

  env.FakeWebSocket = class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.closed = false;
      env.wsInstances.push(this);
      const behaviorAtOpen = env.wsBehavior;
      setImmediate(() => {
        if (this.closed) return;
        if (behaviorAtOpen === 'error' || behaviorAtOpen === 'errorOnOpen') {
          this.readyState = 3;
          try { this.onerror?.({ type: 'error' }); } catch { /* ignore */ }
          return;
        }
        if (behaviorAtOpen === 'close') {
          this.readyState = 3;
          try { this.onclose?.({ type: 'close', code: 1006 }); } catch { /* ignore */ }
          return;
        }
        this.readyState = 1;
        try { this.onopen?.({ type: 'open' }); } catch { /* ignore */ }
      });
    }

    send(data) {
      this.sent.push(data);
      let msg = null;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg.method === 'Browser.close') {
        env.browserCloseCalls++;
        setImmediate(() => {
          const c = env.lastChild;
          if (c && !c.killed) {
            c.exitCode = 0;
            c.emit('exit', 0, null);
          }
        });
        return;
      }
      if (msg.method !== 'Runtime.evaluate') return;
      env.evalCalls++;
      env.lastEvalRequest = msg;
      const behavior = env.wsBehavior;
      if (behavior === 'hang') return;
      if (behavior === 'error') {
        setImmediate(() => { try { this.onerror?.({ type: 'error' }); } catch { /* ignore */ } });
        return;
      }
      if (behavior === 'closeAfterSend') {
        setImmediate(() => { this.readyState = 3; try { this.onclose?.({ type: 'close', code: 1006 }); } catch { /* ignore */ } });
        return;
      }
      if (behavior === 'badjson') {
        setImmediate(() => { try { this.onmessage?.({ data: 'this-is-not-json' }); } catch { /* ignore */ } });
        return;
      }
      if (behavior === 'exception') {
        setImmediate(() => { try { this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { exceptionDetails: { text: 'err' } } }) }); } catch { /* ignore */ } });
        return;
      }
      if (behavior === 'badvalue') {
        setImmediate(() => { try { this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { type: 'string', value: 'oops' } } }) }); } catch { /* ignore */ } });
        return;
      }
      if (behavior === 'wrongId') {
        setImmediate(() => { try { this.onmessage?.({ data: JSON.stringify({ id: 999, result: { result: { value: { href: 'https://fanqienovel.com/main/writer/x', text: '作品管理 章节管理' } } } }) }); } catch { /* ignore */ } });
        return;
      }
      const value = { href: env.page.href, title: 'fake-title-should-not-be-used', text: env.page.text };
      setImmediate(() => {
        try {
          this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: { result: { type: 'object', value } } }) });
        } catch { /* ignore */ }
      });
    }

    close() {
      this.closed = true;
      this.readyState = 3;
      setImmediate(() => { try { this.onclose?.({ type: 'close', code: 1000 }); } catch { /* ignore */ } });
    }
  };

  env.deps = (extra = {}) => ({
    spawn: env.spawn,
    fetch: env.fetch,
    WebSocket: env.FakeWebSocket,
    pollIntervalMs: 5,
    devtoolsTimeoutMs: 300,
    targetTimeoutMs: 250,
    probeTimeoutMs: 80,
    closeTimeoutMs: 200,
    fetchTimeoutMs: 200,
    ...extra,
  });

  return env;
}

/** 在 root 里准备假浏览器 + env，并创建 manager（默认用假浏览器路径，测试不依赖本机 Chrome 是否存在）。 */
function setup(t, options = {}) {
  const root = tmpRoot(t);
  const exe = options.exe || makeFakeExe(root);
  const env = createEnv(options.port || 9444);
  const extraConfig = { ...(options.config || {}) };
  if (options.fakeBrowser !== false && !extraConfig.browserPath) extraConfig.browserPath = exe;
  if (options.noExe) delete extraConfig.browserPath;
  const manager = createFanqieChannel({ config: { dataRoot: root, ...extraConfig }, deps: env.deps(options.deps || {}) });
  return { root, exe, env, manager, dataRoot: root, stateFile: path.join(root, 'channel', 'state.json'), profileDir: path.join(root, 'channel', 'fanqie', 'profile') };
}

function loggedInEnv(env) {
  env.page = { href: 'https://fanqienovel.com/main/writer/book-manage', text: '创作中心 作品管理 章节管理 创建新书 退出登录' };
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/fake-1' }];
}

function loginPageEnv(env) {
  env.page = { href: 'https://fanqienovel.com/main/writer/login', text: '作家专区 验证码登录 扫码登录 获取验证码 我已阅读并同意 用户协议 和 隐私政策 登录/注册 密码登录' };
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/fake-login' }];
}

// ================================================================ classifyLogin（纯函数）

test('classifyLogin：https 番茄域校验、登录路径/登录标记优先、≥2 后台标记 + /main/writer、其余 unknown；绝不默认 logged_in', () => {
  const adminText = '创作中心 作品管理 章节管理 创建新书 退出登录';

  // 合法 logged_in：后台路径 + ≥2 后台标记（含“退出登录”不误判）
  assert.deepEqual(
    classifyLogin({ url: 'https://fanqienovel.com/main/writer/book-manage', bodyText: adminText }),
    { state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' },
  );
  assert.deepEqual(
    classifyLogin({ url: 'https://fanqienovel.com/main/writer/', bodyText: '我的作品\n新建章节' }),
    { state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' },
  );
  assert.deepEqual(
    classifyLogin({ url: 'https://fanqienovel.com/main/writer', bodyText: '作品管理 章节管理' }),
    { state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' },
  );
  // 子域 + 大写主机 + 查询串/锚点
  assert.deepEqual(
    classifyLogin({ url: 'https://WWW.FANQIENOVEL.COM/main/writer/book-manage?tab=1#top', bodyText: adminText }),
    { state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' },
  );
  // 后台正文里出现泛化的“验证码”三个字（不是登录标记）不会误判为未登录
  assert.deepEqual(
    classifyLogin({ url: 'https://fanqienovel.com/main/writer/book-manage', bodyText: '作品管理 章节管理 短信验证码提醒设置' }),
    { state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' },
  );

  // 登录路径（path 含 login / passport）→ LOGIN_PATH，优先于任何正文
  for (const url of [
    'https://fanqienovel.com/main/writer/login',
    'https://fanqienovel.com/main/writer/login?redirect=%2Fmain%2Fwriter',
    'https://fanqienovel.com/passport/web/login',
    'https://fanqienovel.com/main/writer/Login',
  ]) {
    assert.deepEqual(classifyLogin({ url, bodyText: adminText }), { state: 'not_logged_in', reasonCode: 'LOGIN_PATH' }, url);
  }
  // path 含 passport
  assert.deepEqual(classifyLogin({ url: 'https://fanqienovel.com/passport/whatever', bodyText: '' }), { state: 'not_logged_in', reasonCode: 'LOGIN_PATH' });
  // 真实登录页反例（spec §4.3 实测文案）
  assert.deepEqual(
    classifyLogin({ url: 'https://fanqienovel.com/main/writer/login', bodyText: '验证码登录 扫码登录 获取验证码 我已阅读并同意 用户协议 和 隐私政策 登录/注册 密码登录' }),
    { state: 'not_logged_in', reasonCode: 'LOGIN_PATH' },
  );

  // 非登录路径但含登录标记 → LOGIN_PAGE_MARKERS；登录标记优先于后台标记
  for (const marker of ['扫码登录', '密码登录', '验证码登录', '获取验证码', '登录/注册']) {
    assert.deepEqual(
      classifyLogin({ url: 'https://fanqienovel.com/main/writer/?enter_from=author_zone', bodyText: '作品管理 章节管理 ' + marker }),
      { state: 'not_logged_in', reasonCode: 'LOGIN_PAGE_MARKERS' },
      marker,
    );
  }
  assert.deepEqual(
    classifyLogin({ url: 'https://fanqienovel.com/main/writer/book-manage', bodyText: '作品管理 章节管理 密码登录' }),
    { state: 'not_logged_in', reasonCode: 'LOGIN_PAGE_MARKERS' },
  );

  // URL 不合格 → UNEXPECTED_ORIGIN（协议、后缀欺骗、其它域、畸形）
  for (const badUrl of [
    'http://fanqienovel.com/main/writer/book-manage',
    'http://www.fanqienovel.com/main/writer/book-manage',
    'https://fanqienovel.com.evil.com/main/writer/book-manage',
    'https://www.fanqienovel.com.evil.com/main/writer/book-manage',
    'https://evilfanqienovel.com/main/writer/book-manage',
    'https://fanqienovel.com@evil.com/main/writer/book-manage',
    'https://evil.com/fanqienovel.com/main/writer/book-manage',
    'https://example.com/main/writer/book-manage',
    'https://fanqienovel.cn/main/writer/book-manage',
    'ftp://fanqienovel.com/main/writer/book-manage',
    'javascript:alert(1)',
    'not a url',
    '',
    '   ',
    null,
    undefined,
    123,
    {},
  ]) {
    assert.deepEqual(classifyLogin({ url: badUrl, bodyText: adminText }), { state: 'unknown', reasonCode: 'UNEXPECTED_ORIGIN' }, String(badUrl));
  }
  // 参数缺失/畸形不抛错
  assert.deepEqual(classifyLogin(), { state: 'unknown', reasonCode: 'UNEXPECTED_ORIGIN' });
  assert.deepEqual(classifyLogin(null), { state: 'unknown', reasonCode: 'UNEXPECTED_ORIGIN' });
  assert.deepEqual(classifyLogin({ url: 'https://fanqienovel.com/main/writer/book-manage' }), { state: 'unknown', reasonCode: 'UNCLASSIFIED' });
  assert.deepEqual(classifyLogin({ url: 'https://fanqienovel.com/main/writer/book-manage', bodyText: null }), { state: 'unknown', reasonCode: 'UNCLASSIFIED' });

  // 只有 1 个后台标记 / 空文本 / 普通文本 → UNCLASSIFIED
  for (const weak of ['', '   ', '创作中心', '作品管理', '正在加载…', '验证码', '退出登录', '章节管理 和 其它文字但没有第二个标记吗']) {
    const r = classifyLogin({ url: 'https://fanqienovel.com/main/writer/book-manage', bodyText: weak });
    assert.deepEqual(r, { state: 'unknown', reasonCode: 'UNCLASSIFIED' }, JSON.stringify(weak));
  }
  // 有 ≥2 后台标记但不在 /main/writer 下 → UNCLASSIFIED
  for (const url of [
    'https://fanqienovel.com/main/other',
    'https://fanqienovel.com/main/writerbook',
    'https://fanqienovel.com/',
    'https://fanqienovel.com/main/writerx/book-manage',
  ]) {
    assert.deepEqual(classifyLogin({ url, bodyText: adminText }), { state: 'unknown', reasonCode: 'UNCLASSIFIED' }, url);
  }
  // 普通正文含“验证码”不会让后台页被判未登录/风险；纯函数不返回任何正文/HTML
  const r = classifyLogin({ url: 'https://fanqienovel.com/main/writer/book-manage', bodyText: '作品管理 章节管理 手机验证码提醒设置' });
  assert.equal(r.state, 'logged_in');
  assert.deepEqual(Object.keys(r).sort(), ['reasonCode', 'state']);
});

// ================================================================ findBrowser

test('findBrowser：config.browserPath 优先、系统 Chrome/Edge 顺序、注入 exists/readdir、版本号目录推断；本机真实探测只读 fs', () => {
  // (1) 配置的假路径存在 → 优先返回，name 由文件名推断
  const present = new Set(['D:\\Custom\\Chrome\\chrome.exe']);
  const r1 = findBrowser({
    browserPath: 'D:\\Custom\\Chrome\\chrome.exe',
    exists: (p) => present.has(p),
    readdirSync: () => ['159.0.8154.58', 'Dictionaries', 'not-a-version', '160.0.1.2'],
  });
  assert.deepEqual(r1, { found: true, name: 'chrome', path: 'D:\\Custom\\Chrome\\chrome.exe', version: '160.0.1.2' });

  // (2) 配置路径不存在但系统 Chrome 存在 → 回退顺序里第一个 Chrome
  const sysChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const r2 = findBrowser({ browserPath: 'D:\\Missing\\chrome.exe', exists: (p) => p === sysChrome, readdirSync: () => ['159.0.8154.58', 'Dictionaries'] });
  assert.deepEqual(r2, { found: true, name: 'chrome', path: sysChrome, version: '159.0.8154.58' });

  // 无版本号目录时省略 version
  const r2b = findBrowser({ exists: (p) => p === sysChrome, readdirSync: () => ['Dictionaries'] });
  assert.deepEqual(r2b, { found: true, name: 'chrome', path: sysChrome });

  // (3) 只有 Edge → name 为 edge（Program Files 先于 Program Files (x86)）
  const edge64 = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
  const edge86 = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const r3 = findBrowser({ exists: (p) => p === edge86, readdirSync: () => [] });
  assert.deepEqual(r3, { found: true, name: 'edge', path: edge86 });
  const r3b = findBrowser({ exists: (p) => p === edge64 || p === edge86, readdirSync: () => [] });
  assert.equal(r3b.path, edge64);
  assert.equal(r3b.name, 'edge');

  // (4) 全部缺失 → not found
  const r4 = findBrowser({ browserPath: 'Z:\\No\\Such\\chrome.exe', exists: () => false });
  assert.deepEqual(r4, { found: false, name: null, path: null });

  // (5) 本机真实只读探测（只做 fs 存在性 + 列目录，不启动任何进程）：Chrome 159 应被找到
  const real = findBrowser();
  assert.equal(real.found, true, '本机应能探测到 Chrome/Edge');
  assert.equal(real.name, 'chrome');
  assert.equal(real.path, sysChrome);
  assert.ok(fs.existsSync(real.path));
  // Application 目录下存在版本号子目录时应能推断出版本（本机 Chrome 159.0.8154.58）
  if (real.version) assert.match(real.version, /^\d+\.\d+\.\d+\.\d+$/);
  // 真实探测同样支持显式 Config 路径优先（指向本机真实 Chrome 时结果一致）
  const realCfg = findBrowser({ browserPath: sysChrome });
  assert.deepEqual(realCfg, real);
});

// ================================================================ 初始 status / summary / state 兼容

test('初始 status：静态安全摘要，不启动浏览器、不探测、不写盘（无 channel 目录）；浏览器缺失→browser_missing；已有持久化状态原样反映', (t) => {
  const { root, exe, env, manager, stateFile, profileDir } = setup(t);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false);

  const s = manager.status();
  assert.deepEqual(Object.keys(s).sort(), ['available', 'browser', 'checkedAt', 'loginUrl', 'notice', 'profileConfigured', 'reasonCode', 'sessionOpen', 'state', 'writeCapabilities'].sort());
  assert.equal(s.available, true);
  assert.equal(s.state, 'unknown');
  assert.equal(s.reasonCode, 'NOT_PROBED');
  assert.equal(s.checkedAt, null);
  assert.equal(s.profileConfigured, false);
  assert.equal(s.sessionOpen, false);
  assert.deepEqual(s.writeCapabilities, { draft: false, publish: false });
  assert.equal(s.notice, CHANNEL_NOTICE);
  assert.equal(s.loginUrl, LOGIN_URL);
  assert.equal(s.loginUrl, 'https://fanqienovel.com/main/writer/?enter_from=author_zone');
  assert.equal(s.browser.found, true);
  assert.equal(s.browser.name, 'chrome');
  assert.equal(s.browser.path, exe);
  // 只读：未启动进程、未发请求、未建目录/状态文件
  assert.equal(env.spawnCalls.length, 0);
  assert.equal(env.fetchCalls.length, 0);
  assert.equal(env.wsInstances.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false);
  assert.equal(fs.existsSync(stateFile), false);
  assert.equal(fs.existsSync(profileDir), false);
  // getChannelSummary(config, manager) 复用 manager；不传 manager 也纯只读
  assert.deepEqual(getChannelSummary({ dataRoot: root, browserPath: exe }, manager), s);
  const s2 = getChannelSummary({ dataRoot: root, browserPath: exe });
  assert.deepEqual(s2, s);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false);
  // status({refresh:true}) 仍只读
  assert.deepEqual(manager.status({ refresh: true }), s);

  // 浏览器缺失（注入 exists 全 false）→ browser_missing / available false
  const envMissing = createEnv(9445);
  const mMissing = createFanqieChannel({ config: { dataRoot: root, browserPath: exe }, deps: envMissing.deps({ exists: () => false }) });
  const sMissing = mMissing.status();
  assert.equal(sMissing.available, false);
  assert.equal(sMissing.state, 'browser_missing');
  assert.equal(sMissing.reasonCode, 'BROWSER_MISSING');
  assert.deepEqual(sMissing.browser, { found: false, name: null, path: null });
  assert.equal(sMissing.sessionOpen, false);
  assert.equal(envMissing.spawnCalls.length, 0);

  // 持久化过 logged_in 但新管理器没有存活会话：仍显示上次结论与 checkedAt，sessionOpen=false，不自动网络探测
  const root2 = tmpRoot(t);
  fs.mkdirSync(path.join(root2, 'channel'), { recursive: true });
  fs.writeFileSync(path.join(root2, 'channel', 'state.json'), JSON.stringify({
    schemaVersion: 1, updatedAt: '2026-12-21T04:00:00.000Z',
    consent: { acknowledgedAt: '2026-12-21T03:00:00.000Z', termsVersion: TERMS_VERSION },
    profile: { firstOpenedAt: '2026-12-21T03:00:05.000Z', lastOpenedAt: '2026-12-21T03:00:05.000Z', lastSeenLoggedInAt: '2026-12-21T04:00:00.000Z' },
    lastProbe: { at: '2026-12-21T04:00:00.000Z', state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' },
  }), 'utf8');
  const env2 = createEnv(9446);
  const exe2 = makeFakeExe(root2);
  const m2 = createFanqieChannel({ config: { dataRoot: root2, browserPath: exe2 }, deps: env2.deps() });
  const s3 = m2.status();
  assert.equal(s3.state, 'logged_in');
  assert.equal(s3.reasonCode, 'AUTHOR_CONSOLE_MARKERS');
  assert.equal(s3.checkedAt, '2026-12-21T04:00:00.000Z');
  assert.equal(s3.sessionOpen, false);
  assert.equal(s3.profileConfigured, false);
  assert.equal(env2.spawnCalls.length, 0);
  assert.equal(env2.fetchCalls.length, 0);
  assert.equal(env2.wsInstances.length, 0);

  // 被篡改的 state.json 只暴露白名单字段（多余字段/敏感字段不回显）
  fs.writeFileSync(path.join(root2, 'channel', 'state.json'), JSON.stringify({
    schemaVersion: 1, updatedAt: '2026-12-21T04:00:00.000Z', cookie: 'SESSDATA=SHOULD-NOT-LEAK', token: 'tok', password: 'pw', html: '<html>',
    consent: { acknowledgedAt: 'x', termsVersion: 'v', extra: 'SENTINEL-CONSENT' }, profile: { firstOpenedAt: 'y', lastSeenLoggedInAt: 'z', account: 'leak' },
    lastProbe: { at: '2026-12-21T04:00:00.000Z', state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS', bodyText: 'SENTINEL-BODY' },
  }), 'utf8');
  const s4 = m2.status();
  assert.equal(s4.state, 'logged_in');
  const s4Json = JSON.stringify(s4);
  for (const leak of ['SESSDATA', 'SHOULD-NOT-LEAK', 'SENTINEL-CONSENT', 'SENTINEL-BODY', 'cookie', 'password', 'bodyText', 'account', 'tok', 'html']) {
    assert.ok(!s4Json.includes(leak), 'summary 不应含 ' + leak);
  }
});

// ================================================================ openLogin 校验与失败路径

test('openLogin：acknowledge 非 true → 400 ACK_REQUIRED；platformId 非 fanqie → 400；无浏览器 → 503 BROWSER_MISSING；均不启动、不写盘', async (t) => {
  const { root, manager, env } = setup(t);
  for (const bad of [{}, { acknowledge: false }, { acknowledge: 'true' }, { acknowledge: 1 }, { acknowledge: null }, { platformId: 'fanqie' }, null, 'x', []]) {
    const err = await expectReject(manager.openLogin(bad), 400, 'ACK_REQUIRED');
    assert.match(err.message, /acknowledge/);
  }
  await expectReject(manager.openLogin({ platformId: 'qidian', acknowledge: true }), 400, 'VALIDATION_ERROR');
  assert.equal(env.spawnCalls.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false, '校验失败不得创建 channel 目录或 state.json');

  // 浏览器缺失 → 503 BROWSER_MISSING；不 spawn、不创建 channel 目录
  const envMissing = createEnv(9447);
  const exe = makeFakeExe(root);
  const missing = createFanqieChannel({ config: { dataRoot: root, browserPath: exe }, deps: envMissing.deps({ exists: () => false }) });
  const err = await expectReject(missing.openLogin({ platformId: 'fanqie', acknowledge: true }), 503, 'BROWSER_MISSING');
  assert.match(err.message, /Chrome|Edge|浏览器/);
  assert.equal(envMissing.spawnCalls.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false);
  assert.equal(missing.status().state, 'browser_missing');
});

test('openLogin 成功：可见 Chrome 专用 profile 参数、DevToolsActivePort、/json/list 选番茄页；state.json 白名单结构；重复 open → alreadyOpen 不重复启动', async (t) => {
  const { root, exe, env, manager, stateFile, profileDir } = setup(t);
  loginPageEnv(env);
  // 目标列表里混入非 page、非番茄、多番茄 target：应选最后一个 type=page 的 https 番茄 target
  env.targets.push(
    { type: 'service_worker', url: 'https://fanqienovel.com/sw.js', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/sw' },
    { type: 'page', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/other' },
    { type: 'page', url: 'http://fanqienovel.com/main/writer/book-manage', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/http' },
    { type: 'page', url: 'https://fanqienovel.com/main/writer/book-manage', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/fake-newest' },
  );
  env.fetchFailTimes = 1; // 第一次 /json/list 失败应被重试，不使启动失败

  const res = await manager.openLogin({ platformId: 'fanqie', acknowledge: true });
  assert.equal(res.launched, true);
  assert.equal(res.alreadyOpen, false);
  assert.equal(res.channel.sessionOpen, true);
  assert.equal(res.channel.available, true);
  assert.equal(res.channel.state, 'unknown');
  assert.equal(res.channel.reasonCode, 'NOT_PROBED');
  assert.equal(res.channel.checkedAt, null);
  assert.equal(res.channel.profileConfigured, true);
  assert.deepEqual(res.channel.writeCapabilities, { draft: false, publish: false });
  assert.equal(res.channel.loginUrl, LOGIN_URL);
  assert.equal(res.channel.notice, CHANNEL_NOTICE);

  // spawn 调用：只启动一次，可见（非 headless）、专用 profile、远程调试端口 0、登录入口 URL
  assert.equal(env.spawnCalls.length, 1);
  const call = env.spawnCalls[0];
  assert.equal(call.exe, exe);
  assert.ok(call.args.includes(`--user-data-dir=${profileDir}`));
  assert.ok(call.args.includes('--remote-debugging-port=0'));
  assert.ok(call.args.includes('--no-first-run'));
  assert.ok(call.args.includes('--no-default-browser-check'));
  assert.ok(call.args.includes('--new-window'));
  assert.equal(call.args[call.args.length - 1], 'https://fanqienovel.com/main/writer/?enter_from=author_zone');
  assert.ok(!call.args.some((a) => /headless/i.test(String(a))), '不得以 headless 启动真实登录窗口');
  assert.ok(!call.args.some((a) => /disable-features|disable-web-security|ignore-certificate/i.test(String(a))), '不得加入绕过安全特性的参数');
  assert.equal(call.opts.stdio, 'ignore');
  assert.equal(call.opts.detached, false);
  assert.equal(call.opts.windowsHide, false);
  assert.ok(!Object.prototype.hasOwnProperty.call(call.opts, 'shell') || call.opts.shell === false);

  // profile 目录固定在 <dataRoot>/channel/fanqie/profile；state.json 位于 <dataRoot>/channel/state.json
  assert.ok(fs.existsSync(profileDir));
  assert.equal(profileDir, path.join(root, 'channel', 'fanqie', 'profile'));
  assert.ok(fs.existsSync(stateFile));
  assert.ok(env.fetchCalls.some((c) => c.url === 'http://127.0.0.1:9444/json/list'));

  // state.json：仅白名单字段与嵌套键
  const st = readJson(stateFile);
  assert.deepEqual(Object.keys(st).sort(), ['consent', 'lastProbe', 'profile', 'schemaVersion', 'updatedAt'].sort());
  assert.equal(st.schemaVersion, 1);
  assert.ok(!Number.isNaN(Date.parse(st.updatedAt)));
  assert.deepEqual(Object.keys(st.consent).sort(), ['acknowledgedAt', 'termsVersion'].sort());
  assert.equal(st.consent.termsVersion, 'fanqie-channel-v1');
  assert.ok(!Number.isNaN(Date.parse(st.consent.acknowledgedAt)));
  assert.deepEqual(Object.keys(st.profile).sort(), ['firstOpenedAt', 'lastOpenedAt', 'lastSeenLoggedInAt'].sort());
  assert.ok(!Number.isNaN(Date.parse(st.profile.firstOpenedAt)));
  assert.equal(st.profile.lastOpenedAt, st.profile.firstOpenedAt);
  assert.equal(st.profile.lastSeenLoggedInAt, null);
  assert.deepEqual(st.lastProbe, { at: null, state: 'unknown', reasonCode: 'NOT_PROBED' });

  // 再次 open → alreadyOpen:true，不重复启动，不重复写时间戳
  const stateRawBefore = fs.readFileSync(stateFile);
  const res2 = await manager.openLogin({ platformId: 'fanqie', acknowledge: true });
  assert.equal(res2.launched, false);
  assert.equal(res2.alreadyOpen, true);
  assert.equal(res2.channel.sessionOpen, true);
  assert.equal(env.spawnCalls.length, 1);
  assert.deepEqual(fs.readFileSync(stateFile), stateRawBefore);
  // 本管理器仍只有一个子进程
  assert.equal(env.children.length, 1);
  assert.equal(manager.isOpen(), true);
});

test('openLogin：profile 被其它 Chrome 锁定（SingletonLock 存在）→ 409 PROFILE_LOCKED，不 spawn；state 反映 profile_busy；移除锁后可正常打开', async (t) => {
  const { root, env, manager, stateFile, profileDir } = setup(t);
  loginPageEnv(env);
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'SingletonLock'), 'locked-by-some-other-chrome', 'utf8');
  const err = await expectReject(manager.openLogin({ platformId: 'fanqie', acknowledge: true }), 409, 'PROFILE_LOCKED');
  assert.match(err.message, /占用|关闭/);
  assert.equal(env.spawnCalls.length, 0);
  assert.ok(fs.existsSync(path.join(profileDir, 'SingletonLock')), '不得删除他人锁文件');
  const s = manager.status();
  assert.equal(s.state, 'profile_busy');
  assert.equal(s.reasonCode, 'PROFILE_LOCKED');
  assert.equal(s.sessionOpen, false);
  assert.equal(s.profileConfigured, true);
  assert.equal(readJson(stateFile).lastProbe.state, 'profile_busy');
  // 只读文件不能作为“我方会话”被 alreadyOpen 绕过：再 open 仍 409
  await expectReject(manager.openLogin({ acknowledge: true }), 409, 'PROFILE_LOCKED');
  assert.equal(env.spawnCalls.length, 0);

  // 删除锁（模拟对方窗口已关闭）后允许打开
  fs.unlinkSync(path.join(profileDir, 'SingletonLock'));
  const ok = await manager.openLogin({ acknowledge: true });
  assert.equal(ok.launched, true);
  assert.equal(ok.channel.sessionOpen, true);
  assert.equal(env.spawnCalls.length, 1);
});

test('openLogin 启动超时：不写 DevToolsActivePort / 没有番茄 target → 504 BROWSER_START_TIMEOUT 并清理仅本次子进程、state 置 error', async (t) => {
  // 无 DevToolsActivePort
  {
    const { env, manager, stateFile } = setup(t, { deps: { devtoolsTimeoutMs: 40, pollIntervalMs: 5 } });
    env.writeDevToolsPort = false;
    const err = await expectReject(manager.openLogin({ acknowledge: true }), 504, 'BROWSER_START_TIMEOUT');
    assert.match(err.message, /超时/);
    assert.equal(env.children.length, 1);
    assert.equal(env.children[0].killed, true, '启动失败应清理本次启动的子进程');
    assert.equal(manager.isOpen(), false);
    const st = readJson(stateFile);
    assert.deepEqual(st.lastProbe, { at: st.lastProbe.at, state: 'error', reasonCode: 'BROWSER_START_TIMEOUT' });
    assert.equal(manager.status().state, 'error');
  }
  // 有端口但始终没有番茄 target
  {
    const { env, manager } = setup(t, { deps: { targetTimeoutMs: 40, pollIntervalMs: 5 } });
    env.writeDevToolsPort = true;
    env.targets = [{ type: 'page', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/x' }];
    const err = await expectReject(manager.openLogin({ acknowledge: true }), 504, 'BROWSER_START_TIMEOUT');
    assert.match(err.message, /超时/);
    assert.equal(env.children[0].killed, true);
    assert.equal(manager.isOpen(), false);
  }
});

// ================================================================ probe 状态流

test('probe：真实 fake CDP 流程 not_logged_in → logged_in → unknown；记录 lastSeenLoggedInAt；每次重新 /json/list；不落正文/HTML/Cookie', async (t) => {
  const { root, env, manager, stateFile, profileDir } = setup(t);
  loginPageEnv(env);
  await manager.openLogin({ acknowledge: true });

  const sentinel = 'SENTINEL-PAGE-TEXT-DO-NOT-STORE-9f3a';
  // 1) 登录页（path 含 login）→ not_logged_in / LOGIN_PATH
  env.page = { href: 'https://fanqienovel.com/main/writer/login', text: `扫码登录 密码登录 验证码登录 获取验证码 登录/注册 ${sentinel}` };
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/login-1' }];
  const listBefore = env.fetchCalls.filter((c) => c.url.endsWith('/json/list')).length;
  const p1 = await manager.probe();
  assert.equal(p1.state, 'not_logged_in');
  assert.equal(p1.reasonCode, 'LOGIN_PATH');
  assert.equal(p1.sessionOpen, true);
  assert.ok(!Number.isNaN(Date.parse(p1.checkedAt)));
  assert.equal(p1.lastSeenLoggedInAt, undefined); // summary 无该字段，不向前端泄漏额外状态
  let st = readJson(stateFile);
  assert.deepEqual(st.lastProbe, { at: p1.checkedAt, state: 'not_logged_in', reasonCode: 'LOGIN_PATH' });
  assert.equal(st.profile.lastSeenLoggedInAt, null);
  // 探针重新 GET /json/list，仅对番茄 target 建一次 WS 并发送只读 Runtime.evaluate
  const listAfter = env.fetchCalls.filter((c) => c.url.endsWith('/json/list')).length;
  assert.equal(listAfter, listBefore + 1);
  assert.equal(env.fetchCalls[env.fetchCalls.length - 1].url, 'http://127.0.0.1:9444/json/list');
  assert.equal(env.wsInstances.length, 1);
  assert.equal(env.wsInstances[0].url, 'ws://127.0.0.1:9444/devtools/page/login-1');
  assert.equal(env.lastEvalRequest.method, 'Runtime.evaluate');
  assert.equal(env.lastEvalRequest.params.returnByValue, true);
  assert.equal(env.lastEvalRequest.params.awaitPromise, false);
  assert.equal(typeof env.lastEvalRequest.params.expression, 'string');
  assert.ok(env.lastEvalRequest.params.expression.includes('location.href'));
  assert.ok(env.lastEvalRequest.params.expression.includes('innerText'));
  assert.ok(env.lastEvalRequest.params.expression.includes('slice(0,6000)'));
  assert.ok(!/cookie|localStorage|document\.documentElement\.outerHTML/i.test(env.lastEvalRequest.params.expression), '只读表达式不得读取 Cookie/localStorage/HTML');
  assert.ok(!/Page\.navigate|Input\.|Runtime\.evaluate\b.*click/i.test(env.wsInstances[0].sent.join(' ')));
  assert.ok(env.wsInstances[0].closed === true || env.wsInstances[0].closed === undefined);

  // 2) 非登录路径但正文含登录标记（同时含后台标记）→ LOGIN_PAGE_MARKERS（登录标记优先）
  env.page = { href: 'https://fanqienovel.com/main/writer/?enter_from=author_zone', text: '作品管理 章节管理 扫码登录 获取验证码 密码登录' };
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/writer-root' }];
  const p2 = await manager.probe();
  assert.equal(p2.state, 'not_logged_in');
  assert.equal(p2.reasonCode, 'LOGIN_PAGE_MARKERS');
  assert.equal(env.wsInstances.length, 2);
  assert.equal(env.wsInstances[1].url, 'ws://127.0.0.1:9444/devtools/page/writer-root');

  // 3) 进入作家后台（正文 ≥2 后台标记、无登录标记，含“退出登录”）→ logged_in；更新 lastSeenLoggedInAt
  loggedInEnv(env);
  env.page.text += ` ${sentinel}`;
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/book-manage' }];
  const p3 = await manager.probe();
  assert.equal(p3.state, 'logged_in');
  assert.equal(p3.reasonCode, 'AUTHOR_CONSOLE_MARKERS');
  assert.ok(!Number.isNaN(Date.parse(p3.checkedAt)));
  st = readJson(stateFile);
  assert.deepEqual(st.lastProbe, { at: p3.checkedAt, state: 'logged_in', reasonCode: 'AUTHOR_CONSOLE_MARKERS' });
  assert.equal(st.profile.lastSeenLoggedInAt, p3.checkedAt);
  assert.equal(st.consent.acknowledgedAt, readJson(stateFile).consent.acknowledgedAt);
  assert.equal(st.profile.firstOpenedAt !== null, true);

  // 4) 只有一个后台标记 / 普通文本 → unknown / UNCLASSIFIED；lastSeenLoggedInAt 保持上一次成功时间
  env.page = { href: 'https://fanqienovel.com/main/writer/book-manage', text: `创作中心 ${sentinel}` };
  const p4 = await manager.probe();
  assert.equal(p4.state, 'unknown');
  assert.equal(p4.reasonCode, 'UNCLASSIFIED');
  st = readJson(stateFile);
  assert.deepEqual(st.lastProbe, { at: p4.checkedAt, state: 'unknown', reasonCode: 'UNCLASSIFIED' });
  assert.equal(st.profile.lastSeenLoggedInAt, p3.checkedAt, '未确认登录不得刷新 lastSeenLoggedInAt');
  assert.notEqual(p4.checkedAt, p3.checkedAt);

  // 5) 页面被导航到非番茄 https 页（target 仍在列表但 eval 返回 example.com）→ unknown / UNEXPECTED_ORIGIN
  env.targets = [{ type: 'page', url: 'https://fanqienovel.com/main/writer/book-manage', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/redirected' }];
  env.page = { href: 'https://example.com/redirected', text: '作品管理 章节管理' };
  const p5 = await manager.probe();
  assert.equal(p5.state, 'unknown');
  assert.equal(p5.reasonCode, 'UNEXPECTED_ORIGIN');
  // http 番茄域同样不认
  env.page = { href: 'http://fanqienovel.com/main/writer/book-manage', text: '作品管理 章节管理' };
  const p5b = await manager.probe();
  assert.equal(p5b.state, 'unknown');
  assert.equal(p5b.reasonCode, 'UNEXPECTED_ORIGIN');
  assert.equal(readJson(stateFile).profile.lastSeenLoggedInAt, p3.checkedAt);

  // 6) 没有番茄页面 target（例如用户把窗口导航到别处）→ unknown / NO_FANQIE_TARGET，不连 WS
  const wsBefore = env.wsInstances.length;
  env.targets = [{ type: 'page', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/other' }];
  const p6 = await manager.probe();
  assert.equal(p6.state, 'unknown');
  assert.equal(p6.reasonCode, 'NO_FANQIE_TARGET');
  assert.equal(env.wsInstances.length, wsBefore);
  assert.equal(readJson(stateFile).profile.lastSeenLoggedInAt, p3.checkedAt);

  // 7) 任何时刻的 state.json / summary 都不含页面正文 sentinel 或 cookie/html 字段
  const stateRaw = fs.readFileSync(stateFile, 'utf8');
  assert.ok(!stateRaw.includes(sentinel), 'state.json 不得包含页面正文');
  assert.ok(!JSON.stringify(p3).includes(sentinel));
  for (const f of walkFiles(path.join(root, 'channel'))) {
    if (f.includes(`${path.sep}fanqie${path.sep}profile${path.sep}`)) continue; // fake profile 由 Chrome 自己管理（测试里只有 DevToolsActivePort）
    const txt = fs.readFileSync(f).toString('utf8');
    assert.ok(!txt.includes(sentinel), '通道数据文件不得包含页面正文：' + path.basename(f));
  }
  const stKeys = readJson(stateFile);
  assert.deepEqual(Object.keys(stKeys).sort(), ['consent', 'lastProbe', 'profile', 'schemaVersion', 'updatedAt'].sort());
  for (const forbidden of ['cookie', 'cookies', 'token', 'password', 'account', 'accountLabel', 'html', 'bodyText', 'storageState', 'localStorage', 'SESSDATA']) {
    assert.ok(!stateRaw.includes(forbidden), 'state.json 不应出现字段/词：' + forbidden);
    assert.ok(!JSON.stringify(p6).includes(forbidden), 'summary 不应出现字段/词：' + forbidden);
  }
  assert.ok(env.FakeWebSocket && env.wsInstances.every((w) => w.sent.every((m) => { try { const j = JSON.parse(m); return j.method === 'Runtime.evaluate'; } catch { return false; } })));
});

test('probe：无活动会话→window_closed/NO_ACTIVE_SESSION（从未打开保持 unknown/NOT_PROBED 不写盘）；子进程意外退出→window_closed/CHILD_EXITED；可重新打开', async (t) => {
  // 从未打开的 manager：probe 不写盘、保持 unknown / NOT_PROBED
  {
    const { root, env, manager, stateFile } = setup(t);
    const p = await manager.probe();
    assert.equal(p.state, 'unknown');
    assert.equal(p.reasonCode, 'NOT_PROBED');
    assert.equal(p.sessionOpen, false);
    assert.equal(fs.existsSync(path.join(root, 'channel')), false);
    assert.equal(fs.existsSync(stateFile), false);
    assert.equal(env.fetchCalls.length, 0);
    assert.equal(env.wsInstances.length, 0);
  }
  // 打开→探测→用户直接关窗口（子进程 exit）→ CHILD_EXITED；随后 probe→NO_ACTIVE_SESSION；再次 open 成功
  {
    const { env, manager, stateFile, root } = setup(t);
    loginPageEnv(env);
    const o1 = await manager.openLogin({ acknowledge: true });
    assert.equal(o1.launched, true);
    const p0 = await manager.probe();
    assert.equal(p0.state, 'not_logged_in');

    const child1 = env.lastChild;
    child1.exitCode = 0;
    child1.emit('exit', 0, null);
    await sleep(30); // 退出事件回调里通过 serialize 异步写盘
    const sClosed = manager.status();
    assert.equal(sClosed.state, 'window_closed');
    assert.equal(sClosed.reasonCode, 'CHILD_EXITED');
    assert.equal(sClosed.sessionOpen, false);
    assert.equal(sClosed.profileConfigured, true, 'profile 目录保留（Chrome 会话由同 profile 复用）');
    assert.equal(manager.isOpen(), false);
    assert.deepEqual(readJson(stateFile).lastProbe, { at: readJson(stateFile).lastProbe.at, state: 'window_closed', reasonCode: 'CHILD_EXITED' });
    // 用户再次 probe：没有活动会话 → NO_ACTIVE_SESSION（覆盖为新的检查时间）
    const pAfter = await manager.probe();
    assert.equal(pAfter.state, 'window_closed');
    assert.equal(pAfter.reasonCode, 'NO_ACTIVE_SESSION');
    assert.equal(pAfter.sessionOpen, false);
    assert.deepEqual(readJson(stateFile).lastProbe, { at: pAfter.checkedAt, state: 'window_closed', reasonCode: 'NO_ACTIVE_SESSION' });
    assert.equal(env.wsInstances.length, 1, '无会话的 probe 不得连接 WS');

    // 再次 open：新会话（spawn 第 2 次），launched:true；profile 复用（firstOpenedAt 不变、lastOpenedAt 更新）
    const firstOpenedAt = readJson(stateFile).profile.firstOpenedAt;
    await sleep(5);
    const o2 = await manager.openLogin({ acknowledge: true });
    assert.equal(o2.launched, true);
    assert.equal(o2.alreadyOpen, false);
    assert.equal(env.spawnCalls.length, 2);
    assert.equal(o2.channel.sessionOpen, true);
    assert.equal(readJson(stateFile).profile.firstOpenedAt, firstOpenedAt);
    assert.notEqual(readJson(stateFile).profile.lastOpenedAt, firstOpenedAt);
    // 新会话的 target 重新走 /json/list → probe 正常
    loggedInEnv(env);
    const p2 = await manager.probe();
    assert.equal(p2.state, 'logged_in');
    assert.equal(p2.sessionOpen, true);
    assert.equal(fs.existsSync(path.join(root, 'channel')), true);
  }
});

test('probe 失败关闭：WS 超时/错误/关闭/坏消息/异常、无 WebSocket、/json/list 失败均返回 error，绝不默认 logged_in；不更新 lastSeenLoggedInAt', async (t) => {
  const { env, manager, stateFile } = setup(t, { deps: { probeTimeoutMs: 30 } });
  loginPageEnv(env); // openLogin 需要 /json/list 中出现番茄 target
  await manager.openLogin({ acknowledge: true });
  // 先建立一次 logged_in，作为之后“不得被错误刷新”的基线
  loggedInEnv(env);
  const okProbe = await manager.probe();
  assert.equal(okProbe.state, 'logged_in');
  const baseSeen = readJson(stateFile).profile.lastSeenLoggedInAt;
  assert.equal(baseSeen, okProbe.checkedAt);

  const cases = [
    ['hang', 'error', 'PROBE_TIMEOUT'],
    ['error', 'error', 'WS_ERROR'],
    ['closeAfterSend', 'error', 'WS_CLOSED'],
    ['wrongId', 'error', 'PROBE_TIMEOUT'],
    ['exception', 'error', 'CDP_EVALUATE_FAILED'],
    ['badvalue', 'error', 'CDP_INVALID_RESULT'],
  ];
  for (const [behavior, state, reasonCode] of cases) {
    env.page = { href: 'https://fanqienovel.com/main/writer/book-manage', text: '作品管理 章节管理' };
    env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/x-' + behavior }];
    env.wsBehavior = behavior;
    const p = await manager.probe(); // 不抛错，返回 channel
    assert.equal(p.state, state, behavior);
    assert.equal(p.reasonCode, reasonCode, behavior);
    assert.equal(p.sessionOpen, true, behavior);
    assert.ok(!Number.isNaN(Date.parse(p.checkedAt)), behavior);
    const disk = readJson(stateFile);
    assert.deepEqual(disk.lastProbe, { at: p.checkedAt, state, reasonCode }, behavior);
    assert.equal(disk.profile.lastSeenLoggedInAt, baseSeen, behavior + ' 不得刷新 lastSeenLoggedInAt');
  }
  // badjson → 消息被忽略，直到超时
  env.wsBehavior = 'badjson';
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/x-badjson' }];
  const pBad = await manager.probe();
  assert.equal(pBad.state, 'error');
  assert.equal(pBad.reasonCode, 'PROBE_TIMEOUT');
  assert.equal(readJson(stateFile).profile.lastSeenLoggedInAt, baseSeen);

  // /json/list 失败（子进程仍存活）→ error / CDP_LIST_FAILED
  env.wsBehavior = 'ok';
  env.fetchBehavior = '500';
  const pList = await manager.probe();
  assert.equal(pList.state, 'error');
  assert.equal(pList.reasonCode, 'CDP_LIST_FAILED');
  assert.equal(readJson(stateFile).profile.lastSeenLoggedInAt, baseSeen);
  env.fetchBehavior = 'throw';
  const pList2 = await manager.probe();
  assert.equal(pList2.state, 'error');
  assert.equal(pList2.reasonCode, 'CDP_LIST_FAILED');
  env.fetchBehavior = 'ok';

  // 运行时没有 WebSocket：降级返回 error / WEBSOCKET_UNAVAILABLE，不崩、不默认 logged_in
  {
    const root2 = tmpRoot(t);
    const exe2 = makeFakeExe(root2);
    const env2 = createEnv(9448);
    loggedInEnv(env2);
    const m2 = createFanqieChannel({ config: { dataRoot: root2, browserPath: exe2 }, deps: env2.deps({ WebSocket: null }) });
    await m2.openLogin({ acknowledge: true });
    const pNoWs = await m2.probe();
    assert.equal(pNoWs.state, 'error');
    assert.equal(pNoWs.reasonCode, 'WEBSOCKET_UNAVAILABLE');
    assert.equal(pNoWs.sessionOpen, true);
    const st2 = readJson(path.join(root2, 'channel', 'state.json'));
    assert.deepEqual(st2.lastProbe, { at: pNoWs.checkedAt, state: 'error', reasonCode: 'WEBSOCKET_UNAVAILABLE' });
    assert.equal(st2.profile.lastSeenLoggedInAt, null);
    assert.equal(env2.wsInstances.length, 0);
  }
});

// ================================================================ close / resetProfile / dispose

test('close：仅关闭本管理器启动的子进程（不碰无关进程），state→window_closed/CLOSED_BY_USER；再次 close 幂等 NO_ACTIVE_SESSION；优先 Browser.close 路径', async (t) => {
  // (1) 无 browser ws 信息 → child.kill 兜底，只调用我方 child.kill
  {
    const { env, manager, stateFile, profileDir } = setup(t);
    loginPageEnv(env);
    await manager.openLogin({ acknowledge: true });
    const ours = env.lastChild;
    const unrelated = new EventEmitter();
    unrelated.pid = 49999;
    unrelated.killCalls = [];
    unrelated.kill = function kill() { unrelated.killCalls.push('kill'); return true; };
    const c1 = await manager.close();
    assert.equal(ours.killed, true, '应关闭本管理器启动的子进程');
    assert.equal(unrelated.killCalls.length, 0, '绝不影响无关进程');
    assert.equal(unrelated.pid, 49999);
    assert.equal(c1.state, 'window_closed');
    assert.equal(c1.reasonCode, 'CLOSED_BY_USER');
    assert.equal(c1.sessionOpen, false);
    assert.equal(c1.profileConfigured, true, '关闭窗口不删除 profile（会话保留给下次复用）');
    assert.ok(!Number.isNaN(Date.parse(c1.checkedAt)));
    assert.deepEqual(readJson(stateFile).lastProbe, { at: c1.checkedAt, state: 'window_closed', reasonCode: 'CLOSED_BY_USER' });
    assert.equal(fs.existsSync(profileDir), true);
    // 退出事件异步到达后不得被 CHILD_EXITED 覆盖
    await sleep(25);
    assert.deepEqual(readJson(stateFile).lastProbe, { at: c1.checkedAt, state: 'window_closed', reasonCode: 'CLOSED_BY_USER' });
    assert.equal(manager.status().state, 'window_closed');
    // 再次 close（没有活动会话）→ NO_ACTIVE_SESSION 幂等
    const c2 = await manager.close();
    assert.equal(c2.state, 'window_closed');
    assert.equal(c2.reasonCode, 'NO_ACTIVE_SESSION');
    assert.equal(c2.sessionOpen, false);
    assert.deepEqual(readJson(stateFile).lastProbe, { at: c2.checkedAt, state: 'window_closed', reasonCode: 'NO_ACTIVE_SESSION' });
    assert.equal(env.children.length, 1);
  }
  // (2) 从未打开过直接 close：幂等返回 window_closed / NO_ACTIVE_SESSION，不启动浏览器
  {
    const { env, manager } = setup(t);
    const c = await manager.close();
    assert.equal(c.state, 'window_closed');
    assert.equal(c.reasonCode, 'NO_ACTIVE_SESSION');
    assert.equal(c.sessionOpen, false);
    assert.equal(env.spawnCalls.length, 0);
  }
  // (3) DevToolsActivePort 有第二行 browser ws → 优先发送 Browser.close，子进程自行退出，不再 child.kill
  {
    const { env, manager, stateFile } = setup(t);
    env.browserWsPath = '/devtools/browser/fake-browser-id';
    loginPageEnv(env);
    await manager.openLogin({ acknowledge: true });
    const c = await manager.close();
    assert.equal(c.state, 'window_closed');
    assert.equal(c.reasonCode, 'CLOSED_BY_USER');
    assert.equal(c.sessionOpen, false);
    assert.equal(env.browserCloseCalls, 1, '应优先通过 browser 级 WebSocket 发送 Browser.close');
    const browserWs = env.wsInstances.find((w) => w.url === 'ws://127.0.0.1:9444/devtools/browser/fake-browser-id');
    assert.ok(browserWs, '应连接 DevToolsActivePort 第二行的 browser ws');
    assert.ok(browserWs.sent.some((m) => { try { const j = JSON.parse(m); return j.method === 'Browser.close'; } catch { return false; } }));
    assert.equal(env.lastChild.killed, false, 'Browser.close 已使窗口退出时无需强杀');
    assert.deepEqual(readJson(stateFile).lastProbe, { at: c.checkedAt, state: 'window_closed', reasonCode: 'CLOSED_BY_USER' });
    // 仅使用 Browser.close 控制本管理器自己的浏览器 ws，没有发送任何写入/导航命令
    assert.ok(env.wsInstances.every((w) => w.sent.every((m) => { try { const j = JSON.parse(m); return j.method === 'Browser.close' || j.method === 'Runtime.evaluate'; } catch { return false; } })));
    assert.equal(env.evalCalls, 0);
  }
});

test('resetProfile：confirm 必须 true；先关我方窗口，仅删除 dataRoot/channel/fanqie/profile，保留兄弟文件；清 profile 时间戳、lastProbe=unknown/NOT_STARTED，保留 consent；删除失败→409 PROFILE_LOCKED', async (t) => {
  const { root, env, manager, stateFile, profileDir } = setup(t);
  loginPageEnv(env);
  await assert.rejects(manager.resetProfile({}), (e) => e instanceof StudioError && e.status === 400 && e.code === 'CONFIRM_REQUIRED');
  await assert.rejects(manager.resetProfile({ confirm: false }), (e) => e instanceof StudioError && e.status === 400 && e.code === 'CONFIRM_REQUIRED');
  await assert.rejects(manager.resetProfile({ confirm: 'true' }), (e) => e instanceof StudioError && e.status === 400 && e.code === 'CONFIRM_REQUIRED');
  assert.equal(env.spawnCalls.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false);

  // 打开→探测 logged_in→在 dataRoot 内放置兄弟文件，验证重置只删专用 profile
  await manager.openLogin({ acknowledge: true });
  loggedInEnv(env);
  const p = await manager.probe();
  assert.equal(p.state, 'logged_in');
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/x' }];
  env.wsBehavior = 'hang'; // reset 不应等待 probe，无影响
  fs.writeFileSync(path.join(root, 'channel', 'fanqie', 'keep-sibling.txt'), 'sibling', 'utf8');
  fs.writeFileSync(path.join(root, 'channel', 'keep-channel.txt'), 'channel sibling', 'utf8');
  fs.writeFileSync(path.join(root, 'keep-root.txt'), 'root file', 'utf8');
  fs.mkdirSync(path.join(profileDir, 'Default', 'Network'), { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'Default', 'Network', 'Cookies'), 'FAKE-COOKIE-FILE-MUST-NOT-BE-READ-OR-KEPT', 'utf8');
  const child = env.lastChild;
  const consentBefore = readJson(stateFile).consent;

  const r = await manager.resetProfile({ confirm: true });
  assert.equal(child.killed, true, '重置前应关闭我方登录窗口');
  assert.equal(r.state, 'unknown');
  assert.equal(r.reasonCode, 'NOT_STARTED');
  assert.equal(r.sessionOpen, false);
  assert.equal(r.profileConfigured, false);
  assert.equal(r.available, true);
  assert.ok(!Number.isNaN(Date.parse(r.checkedAt)));
  assert.equal(fs.existsSync(profileDir), false, '专用 profile 目录应被删除');
  // 兄弟/其它文件均保留
  assert.equal(fs.readFileSync(path.join(root, 'channel', 'fanqie', 'keep-sibling.txt'), 'utf8'), 'sibling');
  assert.equal(fs.readFileSync(path.join(root, 'channel', 'keep-channel.txt'), 'utf8'), 'channel sibling');
  assert.equal(fs.readFileSync(path.join(root, 'keep-root.txt'), 'utf8'), 'root file');
  assert.ok(fs.existsSync(stateFile));
  const st = readJson(stateFile);
  assert.deepEqual(st.profile, { firstOpenedAt: null, lastOpenedAt: null, lastSeenLoggedInAt: null });
  assert.deepEqual(st.lastProbe, { at: r.checkedAt, state: 'unknown', reasonCode: 'NOT_STARTED' });
  assert.deepEqual(st.consent, consentBefore, '重置 profile 不清除同意记录');
  // 磁盘上不再有任何带 fake cookie 内容/文件名的东西
  const leftovers = walkFiles(root).filter((f) => !f.endsWith('state.json') && !f.endsWith('state.json.bak'));
  assert.ok(leftovers.every((f) => !/Cookies|Default|DevToolsActivePort|profile/i.test(path.relative(root, f))), '不得留下 profile 内容：' + leftovers.join(','));
  // 幂等：profile 已不存在时再次 reset 仍成功
  await sleep(10);
  const r2 = await manager.resetProfile({ confirm: true });
  assert.equal(r2.state, 'unknown');
  assert.equal(r2.reasonCode, 'NOT_STARTED');
  assert.equal(r2.sessionOpen, false);
  assert.deepEqual(readJson(stateFile).profile, { firstOpenedAt: null, lastOpenedAt: null, lastSeenLoggedInAt: null });

  // 删除失败（如被占用）→ 409 PROFILE_LOCKED，且不把 profile 时间戳/状态清成 NOT_STARTED
  {
    const s2 = setup(t);
    loginPageEnv(s2.env);
    await s2.manager.openLogin({ acknowledge: true });
    const before = readJson(s2.stateFile);
    const envRmFail = createEnv(9449);
    const mFail = createFanqieChannel({
      config: { dataRoot: s2.root, browserPath: s2.exe },
      deps: envRmFail.deps({ rmSync: () => { const e = new Error('simulated EBUSY'); e.code = 'EBUSY'; throw e; } }),
    });
    const err = await expectReject(mFail.resetProfile({ confirm: true }), 409, 'PROFILE_LOCKED');
    assert.match(err.message, /占用|关闭/);
    assert.ok(fs.existsSync(s2.profileDir), '删除失败时 profile 目录仍在');
    const after = readJson(s2.stateFile);
    assert.equal(after.lastProbe.reasonCode, before.lastProbe.reasonCode);
    assert.equal(after.profile.firstOpenedAt, before.profile.firstOpenedAt);
    assert.notEqual(after.lastProbe.reasonCode, 'NOT_STARTED');
  }
});

test('dispose：只移除监听，不杀用户登录窗口、不影响其它进程；重复调用安全', async (t) => {
  const { env, manager } = setup(t);
  loginPageEnv(env);
  await manager.openLogin({ acknowledge: true });
  const child = env.lastChild;
  assert.ok(child.listenerCount('exit') >= 1);
  manager.dispose();
  assert.equal(child.killed, false, 'dispose 不得杀掉用户正在登录的窗口');
  assert.equal(child.listenerCount('exit'), 0, '应移除本管理器的 exit 监听');
  assert.equal(child.listenerCount('error'), 0, '应移除本管理器的 error 监听');
  assert.doesNotThrow(() => manager.dispose());
  assert.equal(child.killed, false);
});

// ================================================================ HTTP 路由与集成（mock ctx，临时 dataRoot）

function mount(ctxRoot, configExtra, deps) {
  const routes = new Map();
  const labels = [];
  const disposers = [];
  const ctx = {
    effect(fn, label) {
      labels.push(label);
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
      return d;
    },
    webServer: {
      register(route) {
        if (routes.has(route.path)) throw new Error('duplicate route');
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
  };
  apply(ctx, { dataRoot: ctxRoot, ...(configExtra || {}) }, deps || {});
  return {
    routes,
    labels,
    dispose() { while (disposers.length) { try { disposers.pop()(); } catch { /* ignore */ } } },
  };
}

function makeReq({ method = 'GET', body, headers = {} } = {}) {
  let bufs = [];
  if (body !== undefined) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    if (buf.length > 0) bufs = [buf];
    let hasCL = false;
    for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-length') hasCL = true;
    if (!hasCL) headers = { ...headers, 'content-length': String(buf.length) };
  }
  const req = Readable.from(bufs);
  req.method = method;
  req.url = '/';
  req.headers = {};
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) req.headers[k.toLowerCase()] = v;
  return req;
}

function makeRes() {
  return {
    statusCode: 0, headers: {}, body: '', headersSent: false, writableEnded: false,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = {};
      for (const [k, v] of Object.entries(headers || {})) this.headers[k.toLowerCase()] = v;
      this.headersSent = true;
      return this;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      this.writableEnded = true;
      return this;
    },
  };
}

async function callRoute(route, opts = {}) {
  const req = makeReq(opts);
  const res = makeRes();
  await route.handler(req, res);
  let json = null;
  try { json = JSON.parse(res.body); } catch { /* ignore */ }
  return { status: res.statusCode, headers: res.headers, json, raw: res.body };
}

const HOST_HEADER = '127.0.0.1:57604';
function trusted(extra = {}) {
  return {
    host: HOST_HEADER, origin: 'http://' + HOST_HEADER, 'sec-fetch-site': 'same-origin',
    'content-type': 'application/json', 'x-novel-studio': '1', ...extra,
  };
}

test('HTTP：/state 追加 fanqieChannel；GET status 只读不建目录；open/probe/close/reset/upload 路由、防伪、405、413、错误码与能力关闭（upload 409 不写盘不启动）', async (t) => {
  const root = tmpRoot(t);
  const exe = makeFakeExe(root);
  const env = createEnv(9450);
  const m = mount(root, { browserPath: exe }, { fanqieChannelDeps: env.deps() });
  t.after(() => m.dispose());
  const P = (p) => BASE + p;
  // 11 条 exact 路由、均无 auth（默认 required），含新的 6 条番茄通道路由
  for (const p of ['/fanqie/status', '/fanqie/login/open', '/fanqie/probe', '/fanqie/login/close', '/fanqie/profile/reset', '/fanqie/upload']) {
    const r = m.routes.get(P(p));
    assert.ok(r, '应注册 ' + p);
    assert.equal(r.kind, 'exact');
    assert.equal(r.auth, undefined);
  }
  assert.equal(m.routes.size, 15); // + 自动发布 Phase 2 两条 + 档案 GET/POST 两条：/books/archive、/books/archive/save
  const stateDir = path.join(root, 'channel');
  const stateFile = path.join(stateDir, 'state.json');
  const profileDir = path.join(stateDir, 'fanqie', 'profile');

  // GET /state：追加 fanqieChannel，原有字段保留，不启动浏览器/不探测/不写盘
  const s0 = await callRoute(m.routes.get(P('/state')), { method: 'GET' });
  assert.equal(s0.status, 200);
  assert.equal(s0.json.ok, true);
  assert.ok(s0.json.fanqieChannel);
  assert.equal(s0.json.fanqieChannel.state, 'unknown');
  assert.equal(s0.json.fanqieChannel.reasonCode, 'NOT_PROBED');
  assert.equal(s0.json.fanqieChannel.available, true);
  assert.equal(s0.json.fanqieChannel.browser.path, exe);
  assert.equal(s0.json.fanqieChannel.sessionOpen, false);
  assert.deepEqual(s0.json.fanqieChannel.writeCapabilities, { draft: false, publish: false });
  for (const k of ['books', 'platforms', 'accounts', 'settings', 'vaultAvailable', 'generatedAt', 'modelSettings', 'modelRoleCatalog', 'modelDefaults', 'modelReference']) {
    assert.ok(k in s0.json, 'state 原有字段应保留：' + k);
  }
  assert.equal(env.spawnCalls.length, 0);
  assert.equal(env.fetchCalls.length, 0);
  assert.equal(fs.existsSync(stateDir), false, 'GET /state 不得创建 channel 目录');

  // GET /fanqie/status：200 {ok:true, channel}，只读不写盘；POST 等 → 405 + allow GET
  const st0 = await callRoute(m.routes.get(P('/fanqie/status')), { method: 'GET' });
  assert.equal(st0.status, 200);
  assert.deepEqual(Object.keys(st0.json).sort(), ['channel', 'ok']);
  assert.equal(st0.json.ok, true);
  assert.equal(st0.json.channel.state, 'unknown');
  assert.equal(st0.json.channel.reasonCode, 'NOT_PROBED');
  assert.equal(st0.json.channel.sessionOpen, false);
  assert.equal(st0.json.channel.profileConfigured, false);
  assert.equal(st0.json.channel.notice, CHANNEL_NOTICE);
  assert.equal(st0.json.channel.loginUrl, LOGIN_URL);
  assert.equal(st0.headers['cache-control'], 'no-store');
  for (const k of Object.keys(st0.headers)) assert.ok(!/^access-control-/i.test(k), '不得带 CORS 头');
  assert.equal(fs.existsSync(stateDir), false, 'GET /fanqie/status 不得创建 channel 目录');
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const r = await callRoute(m.routes.get(P('/fanqie/status')), { method, headers: trusted(), body: method === 'POST' || method === 'PUT' || method === 'PATCH' ? {} : undefined });
    assert.equal(r.status, 405, method);
    assert.equal(r.json.error.code, 'METHOD_NOT_ALLOWED');
    assert.equal(r.headers['allow'], 'GET');
  }
  // 所有写通道路由：GET → 405 allow POST
  for (const p of ['/fanqie/login/open', '/fanqie/probe', '/fanqie/login/close', '/fanqie/profile/reset', '/fanqie/upload']) {
    const r = await callRoute(m.routes.get(P(p)), { method: 'GET', headers: trusted() });
    assert.equal(r.status, 405, p);
    assert.equal(r.headers['allow'], 'POST', p);
  }

  // upload：固定 409 CAPABILITY_DISABLED（先过方法与防伪），不读 body、不启动、不写盘；即使 body 是任意非法内容也 409
  const uploadRoute = m.routes.get(P('/fanqie/upload'));
  const stateFilesBefore = walkFiles(root).map((f) => path.relative(root, f)).sort();
  for (const body of [{}, { mode: 'publish' }, '{bad json', '']) {
    const r = await callRoute(uploadRoute, { method: 'POST', headers: trusted(), body });
    assert.equal(r.status, 409, JSON.stringify(body).slice(0, 30));
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error.code, 'CAPABILITY_DISABLED');
    assert.equal(r.json.error.message, '当前版本仅打通登录与只读检测，尚未开启向番茄写入/发布能力（需本人登录并授权真实测试书后实测开通）');
    assert.equal(r.headers['cache-control'], 'no-store');
    for (const k of Object.keys(r.headers)) assert.ok(!/^access-control-/i.test(k));
  }
  assert.equal(env.spawnCalls.length, 0, 'upload 不得启动浏览器');
  assert.equal(env.fetchCalls.length, 0);
  assert.equal(env.wsInstances.length, 0);
  assert.deepEqual(walkFiles(root).map((f) => path.relative(root, f)).sort(), stateFilesBefore, 'upload 不得写任何文件');
  // upload 防伪负例 → 403
  for (const headers of [{ host: HOST_HEADER, 'content-type': 'application/json' }, trusted({ 'x-novel-studio': '0' }), trusted({ origin: 'https://evil.example' }), trusted({ 'content-type': 'text/plain' })]) {
    const r = await callRoute(uploadRoute, { method: 'POST', headers, body: {} });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'FORBIDDEN');
  }

  // open 防伪/校验
  const openRoute = m.routes.get(P('/fanqie/login/open'));
  assert.equal((await callRoute(openRoute, { method: 'POST', headers: {}, body: { platformId: 'fanqie', acknowledge: true } })).status, 403);
  assert.equal((await callRoute(openRoute, { method: 'POST', headers: trusted({ origin: 'https://evil.example' }), body: { platformId: 'fanqie', acknowledge: true } })).status, 403);
  assert.equal((await callRoute(openRoute, { method: 'POST', headers: trusted({ 'content-type': 'text/plain' }), body: { platformId: 'fanqie', acknowledge: true } })).status, 403);
  const badJson = await callRoute(openRoute, { method: 'POST', headers: trusted(), body: '{bad' });
  assert.equal(badJson.status, 400); assert.equal(badJson.json.error.code, 'INVALID_JSON');
  const nullBody = await callRoute(openRoute, { method: 'POST', headers: trusted(), body: 'null' });
  assert.equal(nullBody.status, 400); assert.equal(nullBody.json.error.code, 'INVALID_BODY');
  const noAck = await callRoute(openRoute, { method: 'POST', headers: trusted(), body: { platformId: 'fanqie', acknowledge: false } });
  assert.equal(noAck.status, 400); assert.equal(noAck.json.ok, false); assert.equal(noAck.json.error.code, 'ACK_REQUIRED');
  const wrongPlatform = await callRoute(openRoute, { method: 'POST', headers: trusted(), body: { platformId: 'qidian', acknowledge: true } });
  assert.equal(wrongPlatform.status, 400); assert.equal(wrongPlatform.json.error.code, 'VALIDATION_ERROR');
  assert.equal(env.spawnCalls.length, 0);
  assert.equal(fs.existsSync(stateDir), false);
  // 超大 body → 413
  const huge = JSON.stringify({ platformId: 'fanqie', acknowledge: true, pad: 'Z'.repeat(MAX_BODY_BYTES) });
  const big = await callRoute(openRoute, { method: 'POST', headers: trusted(), body: huge });
  assert.equal(big.status, 413); assert.equal(big.json.error.code, 'BODY_TOO_LARGE');
  assert.equal(env.spawnCalls.length, 0);

  // open 成功
  loginPageEnv(env);
  const opened = await callRoute(openRoute, { method: 'POST', headers: trusted(), body: { platformId: 'fanqie', acknowledge: true } });
  assert.equal(opened.status, 200, opened.raw.slice(0, 300));
  assert.equal(opened.json.ok, true);
  assert.equal(opened.json.launched, true);
  assert.equal(opened.json.alreadyOpen, false);
  assert.equal(opened.json.channel.sessionOpen, true);
  assert.equal(opened.json.channel.state, 'unknown');
  assert.equal(opened.json.channel.reasonCode, 'NOT_PROBED');
  assert.equal(opened.json.channel.profileConfigured, true);
  for (const k of Object.keys(opened.headers)) assert.ok(!/^access-control-/i.test(k));
  assert.equal(opened.headers['cache-control'], 'no-store');
  assert.equal(env.spawnCalls.length, 1);
  assert.ok(fs.existsSync(profileDir) && fs.existsSync(stateFile));
  // 再次 open → alreadyOpen:true, launched:false
  const opened2 = await callRoute(openRoute, { method: 'POST', headers: trusted(), body: { platformId: 'fanqie', acknowledge: true } });
  assert.equal(opened2.status, 200);
  assert.equal(opened2.json.launched, false);
  assert.equal(opened2.json.alreadyOpen, true);
  assert.equal(env.spawnCalls.length, 1);

  // probe：防伪 + body 必须为 JSON 对象；成功返回 not_logged_in（响应无页面正文 sentinel）
  const probeRoute = m.routes.get(P('/fanqie/probe'));
  assert.equal((await callRoute(probeRoute, { method: 'POST', headers: {}, body: {} })).status, 403);
  assert.equal((await callRoute(probeRoute, { method: 'POST', headers: trusted(), body: '[]' })).status, 400);
  const sentinel = 'SENTINEL-HTTP-PROBE-BODY-77c1';
  env.page = { href: 'https://fanqienovel.com/main/writer/login', text: `验证码登录 扫码登录 获取验证码 密码登录 登录/注册 ${sentinel}` };
  env.targets = [{ type: 'page', url: env.page.href, webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/http-probe' }];
  const probed = await callRoute(probeRoute, { method: 'POST', headers: trusted(), body: {} });
  assert.equal(probed.status, 200);
  assert.equal(probed.json.ok, true);
  assert.equal(probed.json.channel.state, 'not_logged_in');
  assert.equal(probed.json.channel.reasonCode, 'LOGIN_PATH');
  assert.equal(probed.json.channel.sessionOpen, true);
  assert.ok(!probed.raw.includes(sentinel), 'probe 响应不得包含页面正文');
  assert.ok(!fs.readFileSync(stateFile, 'utf8').includes(sentinel), 'state.json 不得包含页面正文');
  assert.equal(probed.headers['cache-control'], 'no-store');
  // /state 与 /fanqie/status 反映探针结论
  const s1 = await callRoute(m.routes.get(P('/state')), { method: 'GET' });
  assert.equal(s1.json.fanqieChannel.state, 'not_logged_in');
  assert.equal(s1.json.fanqieChannel.reasonCode, 'LOGIN_PATH');
  assert.equal(s1.json.fanqieChannel.sessionOpen, true);
  assert.ok(!s1.raw.includes(sentinel));
  const st1 = await callRoute(m.routes.get(P('/fanqie/status')), { method: 'GET' });
  assert.deepEqual(st1.json.channel, s1.json.fanqieChannel);

  // close：防伪；成功 → window_closed/CLOSED_BY_USER；再次 close → NO_ACTIVE_SESSION（幂等）
  const closeRoute = m.routes.get(P('/fanqie/login/close'));
  assert.equal((await callRoute(closeRoute, { method: 'POST', headers: {}, body: {} })).status, 403);
  assert.equal((await callRoute(closeRoute, { method: 'POST', headers: trusted(), body: 'not-json' })).status, 400);
  const closed = await callRoute(closeRoute, { method: 'POST', headers: trusted(), body: {} });
  assert.equal(closed.status, 200);
  assert.equal(closed.json.ok, true);
  assert.equal(closed.json.channel.state, 'window_closed');
  assert.equal(closed.json.channel.reasonCode, 'CLOSED_BY_USER');
  assert.equal(closed.json.channel.sessionOpen, false);
  assert.equal(env.lastChild.killed, true);
  const closed2 = await callRoute(closeRoute, { method: 'POST', headers: trusted(), body: {} });
  assert.equal(closed2.status, 200);
  assert.equal(closed2.json.channel.reasonCode, 'NO_ACTIVE_SESSION');

  // reset：防伪 + confirm；只删专用 profile 目录
  const resetRoute = m.routes.get(P('/fanqie/profile/reset'));
  assert.equal((await callRoute(resetRoute, { method: 'POST', headers: {}, body: { confirm: true } })).status, 403);
  const noConfirm = await callRoute(resetRoute, { method: 'POST', headers: trusted(), body: {} });
  assert.equal(noConfirm.status, 400);
  assert.equal(noConfirm.json.error.code, 'CONFIRM_REQUIRED');
  assert.ok(fs.existsSync(profileDir));
  fs.writeFileSync(path.join(root, 'channel', 'fanqie', 'keep.txt'), 'keep', 'utf8');
  const reset = await callRoute(resetRoute, { method: 'POST', headers: trusted(), body: { confirm: true } });
  assert.equal(reset.status, 200);
  assert.equal(reset.json.ok, true);
  assert.equal(reset.json.channel.state, 'unknown');
  assert.equal(reset.json.channel.reasonCode, 'NOT_STARTED');
  assert.equal(reset.json.channel.sessionOpen, false);
  assert.equal(reset.json.channel.profileConfigured, false);
  assert.equal(fs.existsSync(profileDir), false);
  assert.equal(fs.readFileSync(path.join(root, 'channel', 'fanqie', 'keep.txt'), 'utf8'), 'keep');
  assert.equal(env.spawnCalls.length, 1, '整个 HTTP 流程只打开过一次浏览器');
  assert.equal(env.browserCloseCalls, 0);
  assert.equal(env.wsInstances.filter((w) => w.url.includes('/devtools/browser/')).length, 0);
  assert.equal(env.evalCalls, 1, '整个流程只做过一次只读探针');
});

test('HTTP browser_missing：GET /state 与 /fanqie/status 返回 browser_missing，POST open → 503 BROWSER_MISSING 且不创建 channel 目录', async (t) => {
  const root = tmpRoot(t);
  const exe = makeFakeExe(root);
  const env = createEnv(9451);
  const m = mount(root, { browserPath: exe }, { fanqieChannelDeps: env.deps({ exists: () => false }) });
  t.after(() => m.dispose());
  const s = await callRoute(m.routes.get(BASE + '/state'), { method: 'GET' });
  assert.equal(s.status, 200);
  assert.equal(s.json.fanqieChannel.available, false);
  assert.equal(s.json.fanqieChannel.state, 'browser_missing');
  assert.equal(s.json.fanqieChannel.reasonCode, 'BROWSER_MISSING');
  assert.deepEqual(s.json.fanqieChannel.browser, { found: false, name: null, path: null });
  const st = await callRoute(m.routes.get(BASE + '/fanqie/status'), { method: 'GET' });
  assert.equal(st.status, 200);
  assert.equal(st.json.channel.state, 'browser_missing');
  assert.equal(st.json.channel.available, false);
  const opened = await callRoute(m.routes.get(BASE + '/fanqie/login/open'), { method: 'POST', headers: trusted(), body: { platformId: 'fanqie', acknowledge: true } });
  assert.equal(opened.status, 503);
  assert.equal(opened.json.ok, false);
  assert.equal(opened.json.error.code, 'BROWSER_MISSING');
  assert.equal(env.spawnCalls.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false, 'browser_missing 不得创建 channel 目录');
  // probe 无会话/无浏览器：不启动、不网络；state.json 仍不存在
  const p = await callRoute(m.routes.get(BASE + '/fanqie/probe'), { method: 'POST', headers: trusted(), body: {} });
  assert.equal(p.status, 200);
  assert.equal(p.json.channel.state, 'browser_missing');
  assert.equal(p.json.channel.reasonCode, 'BROWSER_MISSING');
  assert.equal(env.fetchCalls.length, 0);
  assert.equal(fs.existsSync(path.join(root, 'channel')), false);
});

// ================================================================ 可选活体探针（不进默认 CI）

test('可选活体探针（仅 FANQIE_LIVE_PROBE=1 时执行）：真实 Chrome headless + 临时 profile 打开公开登录页 → not_logged_in，关闭/重置后清理', { skip: process.env.FANQIE_LIVE_PROBE !== '1' }, async (t) => {
  // 只在显式设置 FANQIE_LIVE_PROBE=1 时运行：使用系统 Chrome 的 headless 模式（不显示窗口、不登录、不读用户数据），
  // 专用临时 profile 在 %TEMP% 下且用后删除。默认测试不会启动任何真实浏览器进程。
  const browser = findBrowser();
  if (!browser.found) {
    t.skip('本机未找到 Chrome/Edge');
    return;
  }
  const root = tmpRoot(t);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const children = [];
  const headlessSpawn = (exe, args, opts) => {
    // 仅在活体测试里追加 headless 参数（被测管理器本身始终以可见窗口启动）；不复用/读取任何真实用户 profile。
    const child = realSpawn(exe, ['--headless=new', '--disable-gpu', ...args], opts);
    children.push(child);
    return child;
  };
  const manager = createFanqieChannel({
    config: { dataRoot: root, browserPath: browser.path },
    deps: { spawn: headlessSpawn, devtoolsTimeoutMs: 15000, targetTimeoutMs: 20000, pollIntervalMs: 150, probeTimeoutMs: 8000, closeTimeoutMs: 4000 },
  });
  let p = null;
  try {
    const opened = await manager.openLogin({ acknowledge: true });
    assert.equal(opened.launched, true);
    assert.equal(opened.channel.sessionOpen, true);
    await sleep(3000); // 等公开登录页在真实网络下完成跳转/渲染
    p = await manager.probe();
    assert.equal(p.state, 'not_logged_in', '真实公开登录页应为未登录（reason=' + p.reasonCode + '）');
    assert.ok(['LOGIN_PATH', 'LOGIN_PAGE_MARKERS'].includes(p.reasonCode), p.reasonCode);
    assert.equal(p.sessionOpen, true);
    assert.equal(p.writeCapabilities.draft, false);
    assert.equal(p.writeCapabilities.publish, false);
    const raw = fs.readFileSync(path.join(root, 'channel', 'state.json'), 'utf8');
    const st = JSON.parse(raw);
    assert.deepEqual(Object.keys(st).sort(), ['consent', 'lastProbe', 'profile', 'schemaVersion', 'updatedAt'].sort());
    assert.equal(st.lastProbe.state, 'not_logged_in');
    assert.ok(!/cookie|password|bodyText|localStorage|SESSDATA/i.test(raw), 'state.json 不得包含 Cookie/密码/页面正文等字段');
    const closed = await manager.close();
    assert.equal(closed.state, 'window_closed');
    assert.equal(closed.reasonCode, 'CLOSED_BY_USER');
    assert.equal(closed.sessionOpen, false);
    const reset = await manager.resetProfile({ confirm: true });
    assert.equal(reset.state, 'unknown');
    assert.equal(reset.reasonCode, 'NOT_STARTED');
    assert.equal(reset.profileConfigured, false);
  } finally {
    try { await manager.close(); } catch { /* ignore */ }
    for (const c of children) { try { if (c.exitCode === null) c.kill(); } catch { /* ignore */ } }
    await sleep(300);
  }
});
