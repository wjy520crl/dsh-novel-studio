// index.js —— AI 小说工坊 Host 插件入口（ESM，无第三方依赖）
// 路由全部位于 /novel-studio/api/ 下，默认 auth required（省略 auth 字段即由 DSH webServer 强制认证）。
// 写接口额外校验：自定义头 x-novel-studio:1 + Sec-Fetch-Site 同源 + Origin 与 Host 一致 + application/json。

import {
  StudioError, resolveConfig, ensureBackfill, saveBook, getPublicState, isPlainObject, saveModelSettings,
} from './lib/store.js';
import {
  readVaultSnapshot, probeVaultAvailable, saveAccount, clearAccount,
} from './lib/vault.js';
import {
  createFanqieChannel, getChannelSummary, LOGIN_URL, CHANNEL_NOTICE,
} from './lib/fanqie-channel.js';
import { createFanqiePublisher } from './lib/fanqie-publish.js';
import { getArchive, saveArchive } from './lib/archive.js';

export const inject = ['webServer'];
export const BASE = '/novel-studio/api';
export const MAX_BODY_BYTES = 256 * 1024;

// ---------------------------------------------------------------- HTTP 工具

/** 统一 JSON 响应：no-store、nosniff，不添加任何 Access-Control-Allow-* 头。 */
export function sendJson(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function errorBody(code, message) {
  return { ok: false, error: { code, message } };
}

function headerOf(req, name) {
  const v = req && req.headers ? req.headers[name] : undefined;
  return Array.isArray(v) ? v[0] : v;
}

/**
 * 写请求防伪（CSRF / DNS rebinding 外沿）：
 *  - 必须带自定义头 x-novel-studio:1（跨站请求会触发预检，而本服务不发 CORS 头）；
 *  - 带 Sec-Fetch-Site 时必须为 same-origin；
 *  - 带 Origin 时必须与 Host 同源且为 http(s)（Origin 缺失的非浏览器调用在其余条件满足时允许）；
 *  - Content-Type 必须为 application/json（拒绝表单/纯文本/multipart 等简单请求）。
 */
export function isTrustedWrite(req) {
  if (!req || !req.headers) return false;
  if (headerOf(req, 'x-novel-studio') !== '1') return false;
  const site = headerOf(req, 'sec-fetch-site');
  if (site !== undefined && String(site).toLowerCase() !== 'same-origin') return false;
  const host = headerOf(req, 'host');
  const origin = headerOf(req, 'origin');
  if (origin !== undefined) {
    if (typeof host !== 'string' || !host) return false;
    let u;
    try {
      u = new URL(String(origin));
    } catch {
      return false;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.host.toLowerCase() !== host.toLowerCase()) return false;
  }
  const ct = String(headerOf(req, 'content-type') || '').split(';')[0].trim().toLowerCase();
  return ct === 'application/json';
}

/**
 * 读取 JSON 请求体：累计字节数超过上限抛 413 BODY_TOO_LARGE；只接受 JSON 对象（非数组/null）。
 * 错误信息不回显请求体内容。
 */
export async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const declared = headerOf(req, 'content-length');
  if (declared !== undefined) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) failBodyTooLarge();
  }
  const chunks = [];
  let total = 0;
  let tooLarge = false;
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        // 超限后不再缓存内容，但继续读完请求流：中途 throw 会触发异步迭代器销毁底层流，
        // 导致真实 HTTP 连接被重置、413 响应发不出去。读完再统一报错（最多丢弃请求体，不保留任何字节）。
        tooLarge = true;
        chunks.length = 0;
        continue;
      }
      chunks.push(buf);
    }
  } catch (e) {
    if (e instanceof StudioError) throw e;
    throw new StudioError(400, 'BODY_READ_FAILED', '请求体读取失败');
  }
  if (tooLarge) failBodyTooLarge();
  if (total === 0) throw new StudioError(400, 'INVALID_JSON', '请求体不能为空');
  let text = Buffer.concat(chunks).toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StudioError(400, 'INVALID_JSON', '请求体不是合法 JSON');
  }
  if (!isPlainObject(parsed)) throw new StudioError(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
  return parsed;
}

function failBodyTooLarge() {
  throw new StudioError(413, 'BODY_TOO_LARGE', '请求体过大（上限 256KB）');
}

// ---------------------------------------------------------------- 插件入口

/**
 * DSH Host 入口。deps 仅供后端单测注入（probeVaultAvailable / protectSecret），生产调用只需 (ctx, rawConfig)。
 */
export function apply(ctx, rawConfig, deps = {}) {
  const config = resolveConfig(rawConfig);
  const ops = deps && typeof deps === 'object' ? deps : {};

  // 番茄通道管理器（单例，apply 时创建一次）：只做专用 Chrome 登录窗口 + 只读探针 + 状态持久化。
  // 依赖注入仅用于测试（fanqieChannelDeps 可覆盖 spawn/fetch/WebSocket/计时等）；生产零注入使用 Node 内置能力。
  const channelConfig = { ...config };
  if (rawConfig && typeof rawConfig === 'object' && typeof rawConfig.browserPath === 'string' && rawConfig.browserPath.trim()) {
    channelConfig.browserPath = rawConfig.browserPath;
  }
  const channelDeps = {
    ...ops,
    ...(ops.fanqieChannelDeps && typeof ops.fanqieChannelDeps === 'object' ? ops.fanqieChannelDeps : {}),
  };
  let fanqieChannel = null;
  ctx.effect(() => {
    fanqieChannel = createFanqieChannel({ config: channelConfig, deps: channelDeps });
    return () => {
      try { if (fanqieChannel) fanqieChannel.dispose(); } catch { /* ignore */ }
    };
  }, 'novel-studio: fanqie-channel');

  // 番茄自动发布（Phase 2）服务：只读任务记录/候选章节；真实发布仅在 POST /fanqie/publish/chapter 且任务校验通过后由 runner 执行。
  // deps.publisherRunner 仅供测试注入 fake runner（生产使用 lib/fanqie/fanqie-flow.mjs 的 runPublishChapter）。
  const fanqiePublisher = createFanqiePublisher({
    config: channelConfig,
    runner: typeof ops.publisherRunner === 'function' ? ops.publisherRunner : undefined,
    workspaceRoot: typeof ops.publisherWorkspaceRoot === 'string' ? ops.publisherWorkspaceRoot : (typeof ops.workspaceRoot === 'string' ? ops.workspaceRoot : undefined),
  });

  // 启动时同步回填一次（规模很小）；后续 GET /state 会再次幂等调用，保证无需重启即可发现新 meta。
  try {
    ensureBackfill(config);
  } catch {
    console.warn('[novel-studio] backfill-failed');
  }

  const register = (routePath, handler) => ctx.effect(
    () => ctx.webServer.register({
      kind: 'exact',
      path: BASE + routePath,
      // 不设置 auth：默认 'required'，由 DSH webServer 执行认证准入。
      handler: async (req, res) => {
        try {
          await handler(req, res);
        } catch (e) {
          if (e instanceof StudioError) {
            if (!res.headersSent) {
              const payload = errorBody(e.code, e.message);
              // 发布防重：在统一错误形状之外附带已有任务摘要（existingJob 与 job 同值，便于前端直接展示）。
              if (e.existingJob) {
                payload.existingJob = e.existingJob;
                payload.job = e.existingJob;
              }
              sendJson(res, e.status, payload, e.status === 405 ? { allow: e.allow || '' } : {});
            }
            else try { res.end(); } catch { /* ignore */ }
            return;
          }
          // 未预期错误：只记录通用标记，不打印堆栈/请求体/凭据；对外返回通用 500。
          console.warn('[novel-studio] internal-error');
          if (!res.headersSent) sendJson(res, 500, errorBody('NOVEL_STUDIO_ERROR', '服务器内部错误'));
          else try { res.end(); } catch { /* ignore */ }
        }
      },
    }),
    'novel-studio: ' + routePath,
  );

  const requireMethod = (req, method) => {
    if (req.method !== method) {
      const e = new StudioError(405, 'METHOD_NOT_ALLOWED', `只支持 ${method}`);
      e.allow = method;
      throw e;
    }
  };

  const requireTrustedWrite = (req) => {
    if (!isTrustedWrite(req)) {
      throw new StudioError(403, 'FORBIDDEN', '需要同源页面发起的 JSON 请求');
    }
  };

  // GET /novel-studio/api/state —— 安全状态视图（绝不含明文、密文、accountLabel 原文）
  register('/state', async (req, res) => {
    requireMethod(req, 'GET');
    try {
      ensureBackfill(config);
    } catch {
      console.warn('[novel-studio] backfill-failed');
    }
    const snapshot = readVaultSnapshot(config);
    let vaultAvailable = false;
    try {
      const probe = typeof ops.probeVaultAvailable === 'function' ? ops.probeVaultAvailable : probeVaultAvailable;
      vaultAvailable = (await probe()) === true;
    } catch {
      vaultAvailable = false;
    }
    const state = getPublicState(config, {
      vaultAvailable,
      entries: snapshot.entries,
      vaultWarning: snapshot.warning,
    });
    // 追加番茄通道安全摘要（只读 state.json + 轻量路径探测，不启动浏览器、不发网络请求、不写盘）；原有字段不变。
    try {
      state.fanqieChannel = getChannelSummary(config, fanqieChannel);
    } catch {
      state.fanqieChannel = {
        available: false,
        state: 'error',
        reasonCode: 'SUMMARY_FAILED',
        checkedAt: null,
        browser: { found: false, name: null, path: null },
        profileConfigured: false,
        sessionOpen: false,
        writeCapabilities: { draft: false, publish: false },
        notice: CHANNEL_NOTICE,
        loginUrl: LOGIN_URL,
      };
    }
    // 追加番茄自动发布（Phase 2）只读状态：已绑定作品 + 候选定稿 + 最近任务（≤3）+ 运行中任务 id（若有）。
    // 只读 publish-jobs.json 与项目文件，不启动浏览器、不调用 runner、不写盘；原有字段不变。
    try {
      const ps = fanqiePublisher.getStatus();
      const publishState = {
        boundBooks: ps.boundBooks,
        candidates: ps.candidates,
        recentJobs: Array.isArray(ps.jobs) ? ps.jobs.slice(0, 3) : [],
      };
      if (ps.activeJobId) publishState.activeJobId = ps.activeJobId;
      state.fanqiePublish = publishState;
    } catch {
      state.fanqiePublish = { boundBooks: [], candidates: [], recentJobs: [] };
    }
    sendJson(res, 200, state);
  });

  // POST /novel-studio/api/books/save —— 修改已有作品的白名单字段
  register('/books/save', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const book = saveBook(config, body);
    sendJson(res, 200, { ok: true, book });
  });

  // GET /novel-studio/api/books/archive?id=<id> —— 读取每本书的创作/拆书档案（不存在时只读汇编 seed，不写盘）
  register('/books/archive', async (req, res) => {
    requireMethod(req, 'GET');
    let id = null;
    try {
      id = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('id');
    } catch {
      id = null;
    }
    if (id === null || id === '') throw new StudioError(400, 'INVALID_ID', '缺少作品 ID（查询参数 id）');
    const result = getArchive(config, id);
    sendJson(res, 200, { ok: true, archive: result.archive, seeded: result.seeded });
  });

  // POST /novel-studio/api/books/archive/save —— 保存档案（允许部分 sections；首次保存才落盘 archive.json）
  register('/books/archive/save', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const saved = saveArchive(config, body);
    sendJson(res, 200, { ok: true, archive: saved.archive, seeded: false });
  });

  // POST /novel-studio/api/accounts/save —— DPAPI 加密保存登录信息（只回安全视图）
  register('/accounts/save', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const account = await saveAccount(config, body, { protectSecret: ops.protectSecret });
    sendJson(res, 200, { ok: true, account });
  });

  // POST /novel-studio/api/accounts/clear —— 删除密文条目与账号元数据（幂等）
  register('/accounts/clear', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const account = await clearAccount(config, body);
    sendJson(res, 200, { ok: true, account });
  });

  // POST /novel-studio/api/model-settings/save —— 保存架构模型分配（只写 studio-data.json，不接触保险库）
  register('/model-settings/save', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const modelSettings = saveModelSettings(config, body);
    sendJson(res, 200, { ok: true, modelSettings });
  });

  // ---------------------------------------------------------------- 番茄通道（Phase 1A：登录窗口 + 只读探针）
  // 说明：这里不提供任何作品提交/草稿写入/私有 API；唯一上传占位路由固定 409 CAPABILITY_DISABLED，
  // 不读取请求体、不启动浏览器、不写盘、不导航。全部路由默认 auth required。

  const channel = () => {
    if (!fanqieChannel) throw new StudioError(503, 'CHANNEL_UNAVAILABLE', '番茄通道尚未初始化，请稍后重试');
    return fanqieChannel;
  };

  // GET /novel-studio/api/fanqie/status —— 只读安全摘要；不启动浏览器、不探测、不写盘
  register('/fanqie/status', async (req, res) => {
    requireMethod(req, 'GET');
    sendJson(res, 200, { ok: true, channel: channel().status() });
  });

  // POST /novel-studio/api/fanqie/login/open —— 打开可见的专用 Chrome 登录窗口
  register('/fanqie/login/open', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const result = await channel().openLogin(body);
    sendJson(res, 200, {
      ok: true,
      launched: result.launched === true,
      alreadyOpen: result.alreadyOpen === true,
      channel: result.channel,
    });
  });

  // POST /novel-studio/api/fanqie/probe —— 只读 CDP 探针（仅取 URL + 可见文本前 6000 字分类，不落正文）
  register('/fanqie/probe', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    await readJson(req, MAX_BODY_BYTES);
    const result = await channel().probe();
    sendJson(res, 200, { ok: true, channel: result });
  });

  // POST /novel-studio/api/fanqie/login/close —— 仅关闭本插件启动并记录的子进程
  register('/fanqie/login/close', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    await readJson(req, MAX_BODY_BYTES);
    const result = await channel().close();
    sendJson(res, 200, { ok: true, channel: result });
  });

  // POST /novel-studio/api/fanqie/profile/reset —— 确认后仅删除专用 profile 目录（不影响其它 Chrome/用户数据）
  register('/fanqie/profile/reset', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const result = await channel().resetProfile(body);
    sendJson(res, 200, { ok: true, channel: result });
  });

  // POST /novel-studio/api/fanqie/upload —— Phase 1A 能力位关闭：固定 409，不读请求体/不启动浏览器/不写盘
  register('/fanqie/upload', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    throw new StudioError(409, 'CAPABILITY_DISABLED', '当前版本仅打通登录与只读检测，尚未开启向番茄写入/发布能力（需本人登录并授权真实测试书后实测开通）');
  });

  // ---------------------------------------------------------------- 番茄自动发布（Phase 2：仅向已绑定平台书的新章节提交审核）

  // GET /novel-studio/api/fanqie/publish/status —— 只读：boundBooks / candidates / jobs（recent first ≤20）/ activeJobId?
  register('/fanqie/publish/status', async (req, res) => {
    requireMethod(req, 'GET');
    const status = fanqiePublisher.getStatus();
    sendJson(res, 200, { ok: true, ...status });
  });

  // POST /novel-studio/api/fanqie/publish/chapter —— 校验后异步启动一个“新章节提交审核”任务，立即返回 202 + running job
  register('/fanqie/publish/chapter', async (req, res) => {
    requireMethod(req, 'POST');
    requireTrustedWrite(req);
    const body = await readJson(req, MAX_BODY_BYTES);
    const job = fanqiePublisher.startJob(body);
    sendJson(res, 202, { ok: true, job });
  });
}
