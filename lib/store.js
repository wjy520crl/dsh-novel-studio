// lib/store.js —— AI 小说工坊 Host 数据层（纯 Node 内置模块，无第三方依赖）
// 负责：数据根解析、ID 与路径防逃逸、原子写与串行队列、回填、作品校验/保存、安全状态视图。
// 安全口径：本文件不接触任何凭据明文/密文；账号状态只由 vault 的「是否存在条目」推导（由调用方传入）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------------------------------------------------------------- 常量与默认值

export const SCHEMA_VERSION = 1;
/** 跨用户可移植的默认数据根：<用户主目录>/.dsh/dsh-novel-studio（可用配置 dataRoot 或环境变量 NOVEL_STUDIO_DATA_ROOT 覆盖）。 */
export const DEFAULT_DATA_ROOT = path.join(os.homedir(), '.dsh', 'dsh-novel-studio');
/** 覆盖默认数据根的环境变量（仅当配置未显式提供 dataRoot 时生效）。 */
export const DATA_ROOT_ENV = 'NOVEL_STUDIO_DATA_ROOT';
export const DEFAULT_OPEN_LOGIN_URL = 'https://fanqienovel.com/writer/zone/';
export const DEFAULTS = Object.freeze({
  dataRoot: DEFAULT_DATA_ROOT,
  openLoginUrl: DEFAULT_OPEN_LOGIN_URL,
});

// 平台目录写死在 Host 常量中；目前仅番茄小说。新增平台只加条目，不改存储结构。
export const PLATFORMS = Object.freeze([
  Object.freeze({
    id: 'fanqie',
    name: '番茄小说',
    loginUrl: DEFAULT_OPEN_LOGIN_URL,
    credentialKinds: Object.freeze(['password', 'token', 'session']),
  }),
]);

export const BOOK_STATUSES = Object.freeze(['试写', '连载中', '暂停', '完结']);
export const UPLOAD_ROLES = Object.freeze(['primary', 'secondary']);
export const UPLOAD_STATUSES = Object.freeze(['planned', 'submitted', 'published', 'paused']);
export const ACCOUNT_STATUSES = Object.freeze(['unconfigured', 'pending_verification', 'user_confirmed']);
export const CREDENTIAL_KINDS = Object.freeze(['password', 'token', 'session']);
export const TARGET_READERS = Object.freeze(['', '男频', '女频']);
export const SIGN_MODES = Object.freeze(['', '连载', '半连载', '完本']);
export const READING_TAG_KEYS = Object.freeze(['main', 'theme', 'role', 'plot']);
export const CONTENT_TAG_KEYS = Object.freeze(['plot', 'emotion', 'persona', 'worldview']);
export const DEFAULT_READING_TAGS = deepFreeze({ main: '', theme: [], role: [], plot: [] });
export const DEFAULT_CONTENT_TAGS = deepFreeze({ plot: [], emotion: [], persona: [], worldview: [] });

// 输入长度上限（UTF-16 字符数；secret 另按 UTF-8 字节数在 vault.js 校验）
export const LIMITS = Object.freeze({
  title: 120,
  penName: 60,
  genreTags: 20,
  genreTag: 30,
  synopsis: 500,
  protagonists: 2,
  protagonist: 5,
  platformTag: 30,
  readingThemeTags: 2,
  readingRoleTags: 2,
  readingPlotTags: 2,
  contentPlotTags: 4,
  contentEmotionTags: 2,
  contentPersonaTags: 4,
  contentWorldviewTags: 1,
  referenceBooks: 20,
  referenceTitle: 120,
  referenceAuthor: 80,
  referencePlatform: 60,
  referencePoints: 20,
  referencePoint: 300,
  referenceShort: 200,
  uploadPlatforms: 20,
  scheduleDays: 7,
  bookId: 120,
  progressNote: 500,
  accountLabel: 120,
  accountNote: 500,
  url: 2048,
});

// 允许出现在 POST /books/save 的 patch 中的字段（title/id 等只读字段不在其中）
const PATCH_FIELDS = Object.freeze([
  'penName', 'status', 'genreTags', 'synopsis', 'progress', 'referenceBooks', 'uploadPlatforms', 'schedule',
  'targetReader', 'signMode', 'protagonists', 'readingTags', 'contentTags',
]);
const PATCH_SET = new Set(PATCH_FIELDS);
const PROGRESS_SET = new Set(['writtenChapters', 'wordCount', 'note']);
const REFERENCE_SET = new Set(['title', 'author', 'platformName', 'url', 'sellingPoints', 'takeaways', 'similarity', 'isolationStatus', 'evidenceDate', 'source']);
const UPLOAD_SET = new Set(['platformId', 'platformName', 'role', 'status', 'bookId', 'url', 'loginRequired']);
const SCHEDULE_KEYS = new Set(['timezone', 'write', 'upload']);
const SCHEDULE_WRITE_KEYS = new Set(['enabled', 'days', 'time']);
const SCHEDULE_UPLOAD_KEYS = new Set(['enabled', 'mode', 'days', 'time']);
const SCHEDULE_DAYS = Object.freeze([1, 2, 3, 4, 5, 6, 7]);
const SCHEDULE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// 每本书的「更新计划」默认值（仅保存配置；本轮不包含任何定时执行器/自动触发）。
export const SCHEDULE_TIMEZONE = 'Asia/Shanghai';
export const SCHEDULE_UPLOAD_MODES = Object.freeze(['scheduled', 'after_write']);
export const DEFAULT_SCHEDULE = deepFreeze({
  timezone: SCHEDULE_TIMEZONE,
  write: { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' },
  upload: { enabled: false, mode: 'scheduled', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' },
});

// ---------------------------------------------------------------- 错误与日志

/** 对外安全的业务错误：只带 HTTP 状态、错误码与可展示消息，不携带堆栈/请求体/密文。 */
export class StudioError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'StudioError';
    this.status = status;
    this.code = code;
  }
}

export function fail(status, code, message) {
  throw new StudioError(status, code, message);
}

let logger = null;
/** 注入诊断日志函数（只记录错误码与作品 ID，绝不记录凭据/请求体）。 */
export function setLogger(fn) {
  logger = typeof fn === 'function' ? fn : null;
}

function logWarn(code, id) {
  if (!logger) return;
  try {
    logger('[novel-studio] ' + code + (id ? ' id=' + id : ''));
  } catch {
    /* 日志失败不影响主流程 */
  }
}

/** 供同包其它模块记录不含秘密的诊断（仅错误码/作品 ID）。 */
export function logDiagnostic(code, id) {
  logWarn(code, id);
}

// ---------------------------------------------------------------- 基础工具

export function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function nowIso() {
  return new Date().toISOString();
}

export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id);
}

/** 只允许 http(s) 绝对链接或空串；用于配置项与作品/平台 URL。 */
export function isHttpUrl(value) {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  if (!s || s.length > LIMITS.url) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}

/** 把账号标识转成掩码：保留尾 4 位；长度 ≤4 只显示 ••••；空值返回空串。 */
export function maskAccount(label) {
  if (typeof label !== 'string') return '';
  const s = label.trim();
  if (!s) return '';
  if (s.length <= 4) return '••••';
  return '•••• ' + s.slice(-4);
}

/**
 * 解析插件配置：只保留 dataRoot 与 openLoginUrl；非法值回退默认，永不抛错。
 * dataRoot 优先级：显式配置 dataRoot > 环境变量 NOVEL_STUDIO_DATA_ROOT > 默认 ~/.dsh/dsh-novel-studio。
 * 默认 dataRoot 只在调用方真正触发读写时生效；模块加载本身不触碰磁盘。
 */
export function resolveConfig(rawConfig) {
  const raw = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  let dataRoot = DEFAULT_DATA_ROOT;
  if (typeof raw.dataRoot === 'string' && raw.dataRoot.trim()) dataRoot = raw.dataRoot.trim();
  else {
    const fromEnv = process.env[DATA_ROOT_ENV];
    if (typeof fromEnv === 'string' && fromEnv.trim()) dataRoot = fromEnv.trim();
  }
  let openLoginUrl = DEFAULT_OPEN_LOGIN_URL;
  if (isHttpUrl(raw.openLoginUrl)) openLoginUrl = raw.openLoginUrl.trim();
  return { dataRoot: path.resolve(dataRoot), openLoginUrl };
}

/** 计算指定数据根下的路径集合；不创建任何目录。 */
export function pathsFor(config) {
  const cfg = config && typeof config.dataRoot === 'string' && typeof config.openLoginUrl === 'string' ? config : resolveConfig(config);
  const dataRoot = path.resolve(cfg.dataRoot);
  const projectsDir = path.join(dataRoot, 'projects');
  return {
    dataRoot,
    projectsDir,
    studioData: path.join(dataRoot, 'studio-data.json'),
    studioDataBak: path.join(dataRoot, 'studio-data.json.bak'),
    vault: path.join(dataRoot, 'secrets.vault.json'),
    vaultBak: path.join(dataRoot, 'secrets.vault.json.bak'),
  };
}

/** 校验作品 ID 并解析其目录；确保解析结果仍直接位于 projects 根之下（防 ../ 与绝对路径逃逸）。 */
export function projectDir(projectsDir, id) {
  if (!isValidId(id)) fail(400, 'INVALID_ID', '作品 ID 不合法');
  const root = path.resolve(projectsDir);
  const dir = path.resolve(root, id);
  if (dir === root || path.dirname(dir) !== root) fail(400, 'INVALID_ID', '作品 ID 不合法');
  return dir;
}

/** 读取并解析 JSON 文件；不抛错，返回只含错误类别的诊断。 */
export function readJsonFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { exists: false, ok: false, value: null, error: 'ENOENT' };
    return { exists: true, ok: false, value: null, error: 'READ_FAILED' };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return { exists: true, ok: true, value: JSON.parse(text), error: null };
  } catch {
    return { exists: true, ok: false, value: null, error: 'PARSE_FAILED' };
  }
}

// ---------------------------------------------------------------- 原子写与串行队列

let writeSeq = 0;

/**
 * 原子写 JSON：先写同目录临时文件（wx 独占），再按需备份旧文件为 .bak，最后 rename 覆盖。
 * 临时文件名只含 pid 与自增序号，绝不含任何凭据或用户数据。
 * opts.backup=true 时覆盖前把旧文件复制为 <file>.bak（最多保留 1 份）。
 * opts.exclusive=true 时仅当目标不存在才落盘（用硬链接保证不覆盖，用于回填 meta.json）。
 */
export function writeJsonAtomic(file, value, opts = {}) {
  const { mode = 0o600, backup = true, exclusive = false } = opts;
  const dir = path.dirname(file);
  const text = JSON.stringify(value, null, 2) + '\n';
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  let tmp = '';
  let written = false;
  for (let attempt = 0; attempt < 3 && !written; attempt++) {
    tmp = `${file}.tmp-${process.pid}-${++writeSeq}`;
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', mode, flag: 'wx' });
      written = true;
    } catch (e) {
      if (e && e.code === 'EEXIST' && attempt < 2) continue;
      throw e;
    }
  }
  if (!written) throw new Error('TMP_WRITE_FAILED');

  try {
    if (exclusive) {
      // 独占创建：linkSync 在目标已存在时抛 EEXIST，不会覆盖任何既有文件。
      try {
        fs.linkSync(tmp, file);
      } catch (e) {
        if (e && e.code === 'EEXIST') {
          const err = new Error('FILE_EXISTS');
          err.code = 'EEXIST';
          throw err;
        }
        // 个别文件系统不支持硬链接时退化为独占复制（仍不覆盖）。
        fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL);
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 临时文件清理失败不影响已创建的目标文件 */
      }
    } else {
      if (backup && fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
      fs.renameSync(tmp, file);
    }
  } catch (e) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw e;
  }
}

// 同一 dataRoot 的异步写操作（账号保存/清除，含 DPAPI 子进程等待）共用一条队列串行执行。
// 同步操作（回填、保存作品）在单线程事件循环内不可被打断，天然串行。
const queues = new Map();

export function serialize(dataRoot, task) {
  let key = path.resolve(dataRoot);
  if (process.platform === 'win32') key = key.toLowerCase();
  const prev = queues.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(task);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

// ---------------------------------------------------------------- 字段校验

function validateKeys(obj, allowedSet, where) {
  for (const k of Object.keys(obj)) {
    if (allowedSet.has(k)) continue;
    if (k === 'title' || k === 'id' || k === 'schemaVersion' || k === 'createdAt' || k === 'updatedAt' || k === 'backfill') {
      fail(400, 'FIELD_READONLY', `${where} 中的 ${k} 为只读字段，不支持通过保存接口修改`);
    }
    fail(400, 'UNKNOWN_FIELD', `${where} 中存在不支持的字段：${String(k).slice(0, 40)}`);
  }
}

function expectString(v, field, max, opts = {}) {
  if (typeof v !== 'string') fail(400, 'VALIDATION_ERROR', `${field} 必须是字符串`);
  const s = opts.trim ? v.trim() : v;
  if (s.length > max) fail(400, 'VALIDATION_ERROR', `${field} 超过最大长度 ${max}`);
  return s;
}

function expectUrl(v, field) {
  const s = expectString(v, field, LIMITS.url).trim();
  if (s === '') return '';
  if (!isHttpUrl(s)) fail(400, 'INVALID_URL', `${field} 只允许 http:// 或 https:// 链接`);
  return s;
}

function expectEnum(v, field, allowed) {
  if (typeof v !== 'string' || !allowed.includes(v)) fail(400, 'VALIDATION_ERROR', `${field} 取值不合法`);
  return v;
}

function expectStringArray(v, field, { maxItems, maxItem }) {
  if (!Array.isArray(v)) fail(400, 'VALIDATION_ERROR', `${field} 必须是字符串数组`);
  const out = [];
  for (const item of v) {
    if (typeof item !== 'string') fail(400, 'VALIDATION_ERROR', `${field} 只能包含字符串`);
    const s = item.trim();
    if (!s) continue; // 空白条目（例如多行输入里的空行）直接忽略
    if (s.length > maxItem) fail(400, 'VALIDATION_ERROR', `${field} 单条内容超过最大长度 ${maxItem}`);
    out.push(s);
    if (out.length > maxItems) fail(400, 'VALIDATION_ERROR', `${field} 最多 ${maxItems} 条`);
  }
  return out;
}

function normalizeGenreTags(v) {
  if (!Array.isArray(v)) fail(400, 'VALIDATION_ERROR', 'genreTags 必须是字符串数组');
  const out = [];
  const seen = new Set();
  for (const item of v) {
    if (typeof item !== 'string') fail(400, 'VALIDATION_ERROR', 'genreTags 只能包含字符串');
    const s = item.trim();
    if (!s) continue;
    if (s.length > LIMITS.genreTag) fail(400, 'VALIDATION_ERROR', `genreTags 单个标签超过最大长度 ${LIMITS.genreTag}`);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length > LIMITS.genreTags) fail(400, 'VALIDATION_ERROR', `genreTags 最多 ${LIMITS.genreTags} 个`);
  }
  return out;
}

function normalizeProgress(current, raw) {
  if (!isPlainObject(raw)) fail(400, 'VALIDATION_ERROR', 'progress 必须是对象');
  validateKeys(raw, PROGRESS_SET, 'progress');
  const cur = isPlainObject(current) ? current : {};
  const out = {
    writtenChapters: Number.isInteger(cur.writtenChapters) && cur.writtenChapters >= 0 ? cur.writtenChapters : 0,
    wordCount: cur.wordCount === null || (Number.isInteger(cur.wordCount) && cur.wordCount >= 0) ? cur.wordCount : null,
    note: typeof cur.note === 'string' ? cur.note : '',
  };
  if (Object.prototype.hasOwnProperty.call(raw, 'writtenChapters')) {
    const n = raw.writtenChapters;
    if (!Number.isInteger(n) || n < 0 || n > 100000) fail(400, 'VALIDATION_ERROR', 'progress.writtenChapters 必须是 0–100000 的整数');
    out.writtenChapters = n;
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'wordCount')) {
    const n = raw.wordCount;
    if (n !== null && (!Number.isInteger(n) || n < 0 || n > 1000000000)) fail(400, 'VALIDATION_ERROR', 'progress.wordCount 必须是非负整数或 null');
    out.wordCount = n;
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'note')) {
    out.note = expectString(raw.note, 'progress.note', LIMITS.progressNote);
  }
  return out;
}

function normalizeReferenceBook(raw, index) {
  const where = `referenceBooks[${index}]`;
  if (!isPlainObject(raw)) fail(400, 'VALIDATION_ERROR', `${where} 必须是对象`);
  validateKeys(raw, REFERENCE_SET, where);
  const get = (k) => (raw[k] === undefined ? '' : raw[k]);
  const title = expectString(get('title'), `${where}.title`, LIMITS.referenceTitle, { trim: true });
  if (!title) fail(400, 'VALIDATION_ERROR', `${where}.title 不能为空`);
  return {
    title,
    author: expectString(get('author'), `${where}.author`, LIMITS.referenceAuthor, { trim: true }),
    platformName: expectString(get('platformName'), `${where}.platformName`, LIMITS.referencePlatform, { trim: true }),
    url: raw.url === undefined ? '' : expectUrl(raw.url, `${where}.url`),
    sellingPoints: raw.sellingPoints === undefined ? [] : expectStringArray(raw.sellingPoints, `${where}.sellingPoints`, { maxItems: LIMITS.referencePoints, maxItem: LIMITS.referencePoint }),
    takeaways: raw.takeaways === undefined ? [] : expectStringArray(raw.takeaways, `${where}.takeaways`, { maxItems: LIMITS.referencePoints, maxItem: LIMITS.referencePoint }),
    similarity: expectString(get('similarity'), `${where}.similarity`, LIMITS.referenceShort, { trim: true }),
    isolationStatus: expectString(get('isolationStatus'), `${where}.isolationStatus`, LIMITS.referenceShort, { trim: true }),
    evidenceDate: expectString(get('evidenceDate'), `${where}.evidenceDate`, 40, { trim: true }),
    source: expectString(get('source'), `${where}.source`, LIMITS.referenceShort, { trim: true }),
  };
}

function normalizeReferenceBooks(v) {
  if (!Array.isArray(v)) fail(400, 'VALIDATION_ERROR', 'referenceBooks 必须是数组');
  if (v.length > LIMITS.referenceBooks) fail(400, 'VALIDATION_ERROR', `referenceBooks 最多 ${LIMITS.referenceBooks} 条`);
  return v.map((item, i) => normalizeReferenceBook(item, i));
}

function normalizeUploadPlatform(raw, index, seen) {
  const where = `uploadPlatforms[${index}]`;
  if (!isPlainObject(raw)) fail(400, 'VALIDATION_ERROR', `${where} 必须是对象`);
  validateKeys(raw, UPLOAD_SET, where);
  if (typeof raw.platformId !== 'string') fail(400, 'VALIDATION_ERROR', `${where}.platformId 必须是字符串`);
  const platform = PLATFORMS.find((p) => p.id === raw.platformId.trim());
  if (!platform) fail(400, 'VALIDATION_ERROR', `${where}.platformId 不是受支持的平台`);
  if (seen.has(platform.id)) fail(400, 'VALIDATION_ERROR', `uploadPlatforms 中平台 ${platform.id} 重复`);
  seen.add(platform.id);
  // platformName 由 Host 平台目录统一给出，客户端传值只做类型校验，不作为事实来源。
  if (raw.platformName !== undefined) expectString(raw.platformName, `${where}.platformName`, LIMITS.referencePlatform);
  const role = raw.role === undefined ? 'secondary' : expectEnum(raw.role, `${where}.role`, UPLOAD_ROLES);
  const status = raw.status === undefined ? 'planned' : expectEnum(raw.status, `${where}.status`, UPLOAD_STATUSES);
  const bookId = raw.bookId === undefined ? '' : expectString(raw.bookId, `${where}.bookId`, LIMITS.bookId, { trim: true });
  const url = raw.url === undefined ? '' : expectUrl(raw.url, `${where}.url`);
  let loginRequired = true;
  if (raw.loginRequired !== undefined) {
    if (typeof raw.loginRequired !== 'boolean') fail(400, 'VALIDATION_ERROR', `${where}.loginRequired 必须是布尔值`);
    loginRequired = raw.loginRequired;
  }
  return { platformId: platform.id, platformName: platform.name, role, status, bookId, url, loginRequired };
}

function normalizeUploadPlatforms(v) {
  if (!Array.isArray(v)) fail(400, 'VALIDATION_ERROR', 'uploadPlatforms 必须是数组');
  if (v.length > LIMITS.uploadPlatforms) fail(400, 'VALIDATION_ERROR', `uploadPlatforms 最多 ${LIMITS.uploadPlatforms} 条`);
  const seen = new Set();
  return v.map((item, i) => normalizeUploadPlatform(item, i, seen));
}

function cloneSchedule(s) {
  return {
    timezone: s.timezone,
    write: { enabled: s.write.enabled, days: [...s.write.days], time: s.write.time },
    upload: { enabled: s.upload.enabled, mode: s.upload.mode, days: [...s.upload.days], time: s.upload.time },
  };
}

function defaultScheduleCopy() {
  return cloneSchedule(DEFAULT_SCHEDULE);
}

/**
 * 规范化并校验每本书的「更新计划」schedule（纯配置，不触发任何定时执行）。
 * 严格白名单：顶层仅 timezone/write/upload；write 仅 enabled/days/time；upload 仅 enabled/mode/days/time。
 * 缺失字段沿用 fallback（默认 DEFAULT_SCHEDULE）；适合 patch.schedule 的部分合并。
 * 任何未知字段、类型错误、越界、非法 timezone/mode、空 days 都抛 StudioError(400, 'INVALID_SCHEDULE', 中文消息)。
 * days 接受 ISO 星期整数 1–7（1=周一…7=周日），重复值按升序去重，输出非空升序唯一数组。
 */
export function normalizeSchedule(raw, fallback) {
  let base = DEFAULT_SCHEDULE;
  if (fallback !== undefined) {
    try {
      base = normalizeSchedule(fallback, undefined);
    } catch {
      base = DEFAULT_SCHEDULE;
    }
  }
  if (!isPlainObject(raw)) fail(400, 'INVALID_SCHEDULE', 'schedule 必须是对象');
  for (const k of Object.keys(raw)) {
    if (SCHEDULE_KEYS.has(k)) continue;
    fail(400, 'INVALID_SCHEDULE', `schedule 存在不支持的字段：${String(k).slice(0, 40)}`);
  }
  let timezone = base.timezone;
  if (raw.timezone !== undefined) {
    if (typeof raw.timezone !== 'string' || raw.timezone !== SCHEDULE_TIMEZONE) {
      fail(400, 'INVALID_SCHEDULE', `schedule.timezone 仅支持 ${SCHEDULE_TIMEZONE}`);
    }
    timezone = raw.timezone;
  }
  const normalizeDays = (v, where) => {
    if (!Array.isArray(v)) fail(400, 'INVALID_SCHEDULE', `${where} 必须是数组（ISO 星期 1=周一…7=周日）`);
    if (v.length === 0) fail(400, 'INVALID_SCHEDULE', `${where} 不能为空，至少选择 1 天（1=周一…7=周日）`);
    const seen = new Set();
    for (const d of v) {
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 7) {
        fail(400, 'INVALID_SCHEDULE', `${where} 只能包含 1–7 的整数（1=周一…7=周日）`);
      }
      seen.add(d);
    }
    return [...seen].sort((a, b) => a - b);
  };
  const normalizePart = (part, basePart, where, kind) => {
    if (part === undefined) return kind === 'write'
      ? { enabled: basePart.enabled, days: [...basePart.days], time: basePart.time }
      : { enabled: basePart.enabled, mode: basePart.mode, days: [...basePart.days], time: basePart.time };
    if (!isPlainObject(part)) fail(400, 'INVALID_SCHEDULE', `${where} 必须是对象`);
    const allowed = kind === 'write' ? SCHEDULE_WRITE_KEYS : SCHEDULE_UPLOAD_KEYS;
    for (const k of Object.keys(part)) {
      if (allowed.has(k)) continue;
      fail(400, 'INVALID_SCHEDULE', `${where} 存在不支持的字段：${String(k).slice(0, 40)}`);
    }
    let enabled = basePart.enabled;
    if (part.enabled !== undefined) {
      if (typeof part.enabled !== 'boolean') fail(400, 'INVALID_SCHEDULE', `${where}.enabled 必须是布尔值`);
      enabled = part.enabled;
    }
    const days = part.days !== undefined ? normalizeDays(part.days, `${where}.days`) : [...basePart.days];
    let time = basePart.time;
    if (part.time !== undefined) {
      if (typeof part.time !== 'string' || !SCHEDULE_TIME_RE.test(part.time)) {
        fail(400, 'INVALID_SCHEDULE', `${where}.time 必须是 24 小时制 HH:MM（00:00–23:59）`);
      }
      time = part.time;
    }
    if (kind === 'upload') {
      let mode = basePart.mode;
      if (part.mode !== undefined) {
        if (typeof part.mode !== 'string' || !SCHEDULE_UPLOAD_MODES.includes(part.mode)) {
          fail(400, 'INVALID_SCHEDULE', `${where}.mode 只能是 scheduled（按计划时间上传）或 after_write（新章定稿后上传）`);
        }
        mode = part.mode;
      }
      return { enabled, mode, days, time };
    }
    return { enabled, days, time };
  };
  const write = normalizePart(raw.write, base.write, 'schedule.write', 'write');
  const upload = normalizePart(raw.upload, base.upload, 'schedule.upload', 'upload');
  return { timezone, write, upload };
}

/** 读取已落盘 meta 的 schedule：缺失 → 默认；值异常/损坏 → 回退默认（绝不影响整本 meta 可读，不改盘）。 */
function scheduleFromStored(raw) {
  if (!Object.prototype.hasOwnProperty.call(raw, 'schedule') || raw.schedule === undefined) return defaultScheduleCopy();
  try {
    return normalizeSchedule(raw.schedule, DEFAULT_SCHEDULE);
  } catch {
    return defaultScheduleCopy();
  }
}

// ---------------------------------------------------------------- 作品信息对齐番茄上传平台（严格保存校验；读取容错归一化）

function defaultReadingTagsCopy() {
  return { main: '', theme: [], role: [], plot: [] };
}

function defaultContentTagsCopy() {
  return { plot: [], emotion: [], persona: [], worldview: [] };
}

function normalizeTargetReader(v) {
  if (typeof v !== 'string' || !TARGET_READERS.includes(v)) {
    fail(400, 'INVALID_PLATFORM_FIELDS', 'targetReader 只能为 ""、"男频" 或 "女频"');
  }
  return v;
}

function normalizeSignMode(v) {
  if (typeof v !== 'string' || !SIGN_MODES.includes(v)) {
    fail(400, 'INVALID_PLATFORM_FIELDS', 'signMode 只能为 ""、"连载"、"半连载" 或 "完本"');
  }
  return v;
}

function normalizeProtagonists(v) {
  if (!Array.isArray(v)) fail(400, 'INVALID_PLATFORM_FIELDS', 'protagonists 必须是字符串数组（最多 2 个主角名）');
  const out = [];
  const seen = new Set();
  for (const item of v) {
    if (typeof item !== 'string') fail(400, 'INVALID_PLATFORM_FIELDS', 'protagonists 只能包含字符串');
    const s = item.trim();
    if (s.length === 0) fail(400, 'INVALID_PLATFORM_FIELDS', 'protagonists 每项 trim 后不能为空');
    if (s.length > LIMITS.protagonist) fail(400, 'INVALID_PLATFORM_FIELDS', `protagonists 单个主角名最多 ${LIMITS.protagonist} 个字符`);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  if (out.length > LIMITS.protagonists) fail(400, 'INVALID_PLATFORM_FIELDS', `protagonists 最多 ${LIMITS.protagonists} 个主角名`);
  return out;
}

function normalizePlatformTagList(v, field, maxItems) {
  if (!Array.isArray(v)) fail(400, 'INVALID_PLATFORM_FIELDS', `${field} 必须是字符串数组`);
  const out = [];
  const seen = new Set();
  for (const item of v) {
    if (typeof item !== 'string') fail(400, 'INVALID_PLATFORM_FIELDS', `${field} 只能包含字符串`);
    const s = item.trim();
    if (s.length === 0) fail(400, 'INVALID_PLATFORM_FIELDS', `${field} 每个标签 trim 后不能为空`);
    if (s.length > LIMITS.platformTag) fail(400, 'INVALID_PLATFORM_FIELDS', `${field} 单个标签最多 ${LIMITS.platformTag} 个字符`);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  if (out.length > maxItems) fail(400, 'INVALID_PLATFORM_FIELDS', `${field} 最多 ${maxItems} 个标签`);
  return out;
}

function normalizeReadingTags(v) {
  if (!isPlainObject(v)) fail(400, 'INVALID_PLATFORM_FIELDS', 'readingTags 必须是对象');
  for (const k of Object.keys(v)) {
    if (READING_TAG_KEYS.includes(k)) continue;
    fail(400, 'INVALID_PLATFORM_FIELDS', `readingTags 存在不支持的字段：${String(k).slice(0, 40)}`);
  }
  let main = '';
  if (v.main !== undefined) {
    if (typeof v.main !== 'string') fail(400, 'INVALID_PLATFORM_FIELDS', 'readingTags.main 必须是字符串（可为空）');
    main = v.main.trim();
    if (main.length > LIMITS.platformTag) fail(400, 'INVALID_PLATFORM_FIELDS', `readingTags.main 最多 ${LIMITS.platformTag} 个字符（可为空）`);
  }
  const theme = v.theme === undefined ? [] : normalizePlatformTagList(v.theme, 'readingTags.theme', LIMITS.readingThemeTags);
  const role = v.role === undefined ? [] : normalizePlatformTagList(v.role, 'readingTags.role', LIMITS.readingRoleTags);
  const plot = v.plot === undefined ? [] : normalizePlatformTagList(v.plot, 'readingTags.plot', LIMITS.readingPlotTags);
  return { main, theme, role, plot };
}

function normalizeContentTags(v) {
  if (!isPlainObject(v)) fail(400, 'INVALID_PLATFORM_FIELDS', 'contentTags 必须是对象');
  for (const k of Object.keys(v)) {
    if (CONTENT_TAG_KEYS.includes(k)) continue;
    fail(400, 'INVALID_PLATFORM_FIELDS', `contentTags 存在不支持的字段：${String(k).slice(0, 40)}`);
  }
  const plot = v.plot === undefined ? [] : normalizePlatformTagList(v.plot, 'contentTags.plot', LIMITS.contentPlotTags);
  const emotion = v.emotion === undefined ? [] : normalizePlatformTagList(v.emotion, 'contentTags.emotion', LIMITS.contentEmotionTags);
  const persona = v.persona === undefined ? [] : normalizePlatformTagList(v.persona, 'contentTags.persona', LIMITS.contentPersonaTags);
  const worldview = v.worldview === undefined ? [] : normalizePlatformTagList(v.worldview, 'contentTags.worldview', LIMITS.contentWorldviewTags);
  return { plot, emotion, persona, worldview };
}

/** 读取已落盘 meta 的平台对齐字段：缺省 → 默认；单个字段损坏 → 该字段回退默认（不影响整本 meta 与其它字段，不改盘）。 */
function platformFieldsFromStored(src) {
  const tryOr = (fn, raw, fallback) => {
    if (raw === undefined) return fallback;
    try { return fn(raw); } catch { return fallback; }
  };
  const reading = (() => {
    if (src.readingTags === undefined) return defaultReadingTagsCopy();
    try { return normalizeReadingTags(src.readingTags); } catch { return defaultReadingTagsCopy(); }
  })();
  const content = (() => {
    if (src.contentTags === undefined) return defaultContentTagsCopy();
    try { return normalizeContentTags(src.contentTags); } catch { return defaultContentTagsCopy(); }
  })();
  return {
    targetReader: tryOr(normalizeTargetReader, src.targetReader, ''),
    signMode: tryOr(normalizeSignMode, src.signMode, ''),
    protagonists: tryOr(normalizeProtagonists, src.protagonists, []),
    readingTags: reading,
    contentTags: content,
  };
}

/** 可选演示 seed 的开关环境变量：仅当值为 "1" 且存在 projects/trial01 目录时才用于回填。 */
export const DEMO_SEED_ENV = 'NOVEL_STUDIO_SEED_DEMO';
export const DEMO_PROJECT_ID = 'trial01';

/**
 * 可选演示 seed：全部为虚构占位内容，不对应任何真实作品、账号或平台数据；每次返回全新对象。
 * 默认不启用；只有设置 NOVEL_STUDIO_SEED_DEMO=1（或在 ensureBackfill 中显式传 {seedDemo:true}）时，
 * 缺失 meta.json 的 projects/trial01 目录才会写入该示例。
 */
export function buildDemoSeed() {
  return {
    schemaVersion: 1,
    id: 'trial01',
    title: '星灯照夜（示例）',
    penName: '',
    status: '试写',
    genreTags: ['示例题材'],
    synopsis: '',
    targetReader: '',
    signMode: '',
    protagonists: [],
    readingTags: defaultReadingTagsCopy(),
    contentTags: defaultContentTagsCopy(),
    progress: {
      writtenChapters: 3,
      wordCount: null,
      note: '示例数据：已有 ch001–ch003 三章草稿，仅供演示与测试，可在界面中修改或删除。',
    },
    referenceBooks: [
      {
        title: '长夜观星录（虚构示例）',
        author: '示例作者',
        platformName: '番茄小说',
        url: '',
        sellingPoints: [
          '虚构示例：仅用于演示参考母本字段，不对应任何真实作品',
          '所有书名、作者、数据均为占位内容，请在界面中替换为自己的资料',
        ],
        takeaways: [
          '只借鉴抽象的叙事结构，不复用任何人物、地名、专有名词、情节桥段或对白',
        ],
        similarity: '低/抽象层：仅作结构参考，不做同题仿写',
        isolationStatus: '原创隔离已声明',
        evidenceDate: '2026-01-01',
        source: 'examples/trial01/README.md',
      },
    ],
    uploadPlatforms: [
      {
        platformId: 'fanqie',
        platformName: '番茄小说',
        role: 'primary',
        status: 'planned',
        bookId: '',
        url: '',
        loginRequired: true,
      },
    ],
    schedule: defaultScheduleCopy(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    backfill: { version: 1, sources: ['proposals/original-pitch.md', 'examples/trial01/README.md'] },
  };
}

/** 从立项书首行 `# 原创立项书｜《…》` 提取书名；取不到返回空串。 */
function titleFromPitch(text) {
  const firstLine = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).find((l) => l.trim() !== '') || '';
  const m = firstLine.match(/^#\s*原创立项书\s*[｜|]\s*《([^》]+)》/);
  return m && m[1].trim() ? m[1].trim().slice(0, LIMITS.title) : '';
}

/** 通用发现的最小 meta：只读取已有文件，不编造参考书/平台；无法确认的字段留空或 null。 */
export function buildGenericMeta(projectsDir, id) {
  const dir = projectDir(projectsDir, id);
  const sources = [];
  let title = id;

  const pitchFile = path.join(dir, 'proposals', 'original-pitch.md');
  try {
    if (fs.existsSync(pitchFile)) {
      const found = titleFromPitch(fs.readFileSync(pitchFile, 'utf8'));
      if (found) {
        title = found;
        sources.push('proposals/original-pitch.md');
      }
    }
  } catch {
    /* 读取失败回退目录名，不阻断回填 */
  }

  // 统计 drafts* 目录下的 chNNN* 条目，按章号去重（同一章的不同版本/不同目录只计一次）。
  const chapters = new Set();
  let sawDraftsDir = false;
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory() || !/^drafts(?:[-_].*)?$/.test(ent.name)) continue;
      sawDraftsDir = true;
      let files = [];
      try {
        files = fs.readdirSync(path.join(dir, ent.name), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const f of files) {
        const m = f.name.match(/^ch0*(\d+)(?:[^0-9].*)?$/i);
        if (m) chapters.add(String(parseInt(m[1], 10)));
      }
    }
  } catch {
    /* 目录读取失败按 0 章处理 */
  }
  if (sawDraftsDir) sources.push('drafts*/chNNN*');

  const now = nowIso();
  return {
    schemaVersion: 1,
    id,
    title,
    penName: '',
    status: '试写',
    genreTags: [],
    synopsis: '',
    targetReader: '',
    signMode: '',
    protagonists: [],
    readingTags: defaultReadingTagsCopy(),
    contentTags: defaultContentTagsCopy(),
    progress: { writtenChapters: chapters.size, wordCount: null, note: '' },
    referenceBooks: [],
    uploadPlatforms: [],
    schedule: defaultScheduleCopy(),
    createdAt: now,
    updatedAt: now,
    backfill: { version: 1, sources },
  };
}

/**
 * 幂等回填：只创建缺失的 meta.json，绝不覆盖既有文件（包括无法解析的 meta）。
 * 默认所有已有作品目录都按通用规则生成最小 meta（从立项书/草稿等既有文件发现信息，不编造内容）。
 * 只有显式启用演示（process.env.NOVEL_STUDIO_SEED_DEMO === '1' 或 options.seedDemo === true）且目录为 trial01 时，
 * 才写入虚构的演示 seed；projects 目录不存在时不会创建任何文件。
 * 返回 {created, errors}，单个作品失败只记诊断，不影响其它作品。
 */
export function ensureBackfill(config, options = {}) {
  const cfg = resolveConfig(config);
  const { projectsDir } = pathsFor(cfg);
  const result = { created: [], errors: [] };
  const seedDemo = options && typeof options.seedDemo === 'boolean'
    ? options.seedDemo
    : process.env[DEMO_SEED_ENV] === '1';

  let entries;
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch (e) {
    if (!(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR'))) logWarn('BACKFILL_READ_FAILED');
    return result;
  }

  for (const ent of entries) {
    if (!ent.isDirectory() || !isValidId(ent.name)) continue;
    const id = ent.name;
    let dir;
    try {
      dir = projectDir(projectsDir, id);
    } catch {
      continue;
    }
    const metaFile = path.join(dir, 'meta.json');
    if (fs.existsSync(metaFile)) {
      // 已存在即永不覆盖；仅对损坏文件留诊断。
      const existing = readJsonFile(metaFile);
      if (!existing.ok) logWarn(existing.error === 'PARSE_FAILED' ? 'META_UNREADABLE' : 'META_READ_FAILED', id);
      continue;
    }
    try {
      const meta = seedDemo && id === 'trial01' ? buildDemoSeed() : buildGenericMeta(projectsDir, id);
      try {
        writeJsonAtomic(metaFile, meta, { exclusive: true, backup: false, mode: 0o600 });
        result.created.push(id);
      } catch (e) {
        if (e && e.code === 'EEXIST') continue; // 已被其它调用创建：视为已存在，不覆盖
        throw e;
      }
    } catch {
      result.errors.push(id);
      logWarn('BACKFILL_WRITE_FAILED', id);
    }
  }
  return result;
}

// ---------------------------------------------------------------- 读取作品

/** 把已存在的 meta 补上缺失的默认字段（不修改原文件、不覆盖已有值）。 */
export function normalizeStoredMeta(id, raw) {
  const src = isPlainObject(raw) ? raw : {};
  const progress = isPlainObject(src.progress) ? src.progress : {};
  const platform = platformFieldsFromStored(src);
  const book = {
    schemaVersion: typeof src.schemaVersion === 'number' ? src.schemaVersion : 1,
    id,
    title: typeof src.title === 'string' && src.title !== '' ? src.title : id,
    penName: typeof src.penName === 'string' ? src.penName : '',
    status: typeof src.status === 'string' && src.status !== '' ? src.status : '试写',
    genreTags: Array.isArray(src.genreTags) ? src.genreTags.filter((t) => typeof t === 'string') : [],
    synopsis: typeof src.synopsis === 'string' ? src.synopsis : '',
    progress: {
      writtenChapters: typeof progress.writtenChapters === 'number' ? progress.writtenChapters : 0,
      wordCount: typeof progress.wordCount === 'number' ? progress.wordCount : null,
      note: typeof progress.note === 'string' ? progress.note : '',
    },
    referenceBooks: Array.isArray(src.referenceBooks) ? src.referenceBooks.filter(isPlainObject) : [],
    uploadPlatforms: Array.isArray(src.uploadPlatforms) ? src.uploadPlatforms.filter(isPlainObject) : [],
    targetReader: platform.targetReader,
    signMode: platform.signMode,
    protagonists: platform.protagonists,
    readingTags: platform.readingTags,
    contentTags: platform.contentTags,
    schedule: scheduleFromStored(src),
    createdAt: typeof src.createdAt === 'string' ? src.createdAt : '',
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : '',
  };
  if (isPlainObject(src.backfill)) book.backfill = src.backfill;
  return book;
}

function readMeta(config, id) {
  const { projectsDir } = pathsFor(config);
  const dir = projectDir(projectsDir, id);
  const file = path.join(dir, 'meta.json');
  const res = readJsonFile(file);
  if (!res.exists) return { exists: false, ok: false, book: null };
  if (!res.ok || !isPlainObject(res.value)) return { exists: true, ok: false, book: null };
  return { exists: true, ok: true, book: normalizeStoredMeta(id, res.value) };
}

/** 发现所有作品：只返回存在且可解析的 meta.json；损坏文件不覆盖、不返回。 */
export function discoverBooks(config) {
  const cfg = resolveConfig(config);
  const { projectsDir } = pathsFor(cfg);
  let entries;
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const books = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !isValidId(ent.name)) continue;
    let meta;
    try {
      meta = readMeta(cfg, ent.name);
    } catch {
      continue;
    }
    if (meta.exists && meta.ok) books.push(meta.book);
    else if (meta.exists && !meta.ok) logWarn('META_UNREADABLE', ent.name);
  }
  books.sort((a, b) => {
    const ta = String(a.createdAt || '');
    const tb = String(b.createdAt || '');
    if (ta !== tb) return ta < tb ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return books;
}

// ---------------------------------------------------------------- 保存作品

/**
 * 保存作品（POST /books/save 的业务核心）。只允许修改已存在作品的 patch 白名单字段。
 * body: { id, patch: { penName?, status?, genreTags?, synopsis?, progress?, referenceBooks?, uploadPlatforms?, schedule?, targetReader?, signMode?, protagonists?, readingTags?, contentTags? } }
 * 校验失败抛 StudioError（带 status/code）；成功原子写并返回完整安全 book（含新 updatedAt）。
 */
export function saveBook(config, body) {
  const cfg = resolveConfig(config);
  // 先幂等回填，保证已存在但尚无 meta 的作品可被保存；失败不影响后续判断。
  try {
    ensureBackfill(cfg);
  } catch {
    /* ignore */
  }

  if (!isPlainObject(body)) fail(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
  validateKeys(body, new Set(['id', 'patch']), 'body');

  const id = body.id;
  if (!isValidId(id)) fail(400, 'INVALID_ID', '作品 ID 不合法');
  const patch = body.patch;
  if (!isPlainObject(patch)) fail(400, 'VALIDATION_ERROR', 'patch 必须是对象');

  // 先做字段白名单检查（title 明确报只读，其余未知字段报 UNKNOWN_FIELD），不校验值也不回显值。
  for (const k of Object.keys(patch)) {
    if (PATCH_SET.has(k)) continue;
    if (k === 'title' || k === 'id' || k === 'schemaVersion' || k === 'createdAt' || k === 'updatedAt' || k === 'backfill') {
      fail(400, 'FIELD_READONLY', `${k} 为只读字段，不支持通过保存接口修改`);
    }
    fail(400, 'UNKNOWN_FIELD', `patch 中存在不支持的字段：${String(k).slice(0, 40)}`);
  }

  const { projectsDir } = pathsFor(cfg);
  let dir;
  try {
    dir = projectDir(projectsDir, id);
  } catch (e) {
    throw e;
  }
  if (!fs.existsSync(dir)) fail(404, 'BOOK_NOT_FOUND', '作品不存在');
  const meta = readMeta(cfg, id);
  if (!meta.exists) fail(404, 'BOOK_NOT_FOUND', '作品不存在');
  if (!meta.ok) fail(409, 'META_UNREADABLE', '作品元数据文件无法解析，已拒绝覆盖');

  const keys = Object.keys(patch);
  if (keys.length === 0) {
    // 空 patch：无改动，不落盘、不改 updatedAt，直接返回当前作品。
    return meta.book;
  }

  const next = { ...meta.book };
  for (const key of keys) {
    const value = patch[key];
    switch (key) {
      case 'penName':
        next.penName = expectString(value, 'penName', LIMITS.penName, { trim: true });
        break;
      case 'status':
        next.status = expectEnum(value, 'status', BOOK_STATUSES);
        break;
      case 'genreTags':
        next.genreTags = normalizeGenreTags(value);
        break;
      case 'synopsis':
        next.synopsis = expectString(value, 'synopsis', LIMITS.synopsis);
        break;
      case 'progress':
        next.progress = normalizeProgress(meta.book.progress, value);
        break;
      case 'referenceBooks':
        next.referenceBooks = normalizeReferenceBooks(value);
        break;
      case 'uploadPlatforms':
        next.uploadPlatforms = normalizeUploadPlatforms(value);
        break;
      case 'schedule':
        next.schedule = normalizeSchedule(value, meta.book.schedule);
        break;
      case 'targetReader':
        next.targetReader = normalizeTargetReader(value);
        break;
      case 'signMode':
        next.signMode = normalizeSignMode(value);
        break;
      case 'protagonists':
        next.protagonists = normalizeProtagonists(value);
        break;
      case 'readingTags':
        next.readingTags = normalizeReadingTags(value);
        break;
      case 'contentTags':
        next.contentTags = normalizeContentTags(value);
        break;
      default:
        // 已被白名单拦截，不会到达
        fail(400, 'UNKNOWN_FIELD', 'patch 中存在不支持的字段');
    }
  }
  next.updatedAt = nowIso();

  try {
    writeJsonAtomic(path.join(dir, 'meta.json'), next, { backup: true, mode: 0o600 });
  } catch {
    fail(500, 'WRITE_FAILED', '写入作品元数据失败，请检查数据目录权限');
  }
  return next;
}

// ---------------------------------------------------------------- 模型设置：静态模型目录、岗位目录与默认分配
// 设计口径（预填默认值 + 用户完全可配）：
//  - 页面/状态默认提供一套“预填”的 v0.3 默认方案（26 岗初始分配；三台内置模型），让用户一打开就看到已填好的起手配置；
//  - 但预填值只是初始值，不是强制规则：没有任何岗位/政策限制，所有 26 岗均可由用户自由改配或清空；
//    任意岗位的主用可留空 '' 或选任意启用模型，备用对所有岗位可选；保存后以用户显式设置为准，回读时不覆盖。
//  - 后端只做存在性/启用/引用完整性/类型校验，并只按非空主用/备用引用做保护；不调用任何模型。
//  - v0.3 历史参考（modelReference）与预填默认同值，作为只读参考随 state 返回；旧文件已保存的分配（含全空/部分/自定义）原样保留。

export const BUILTIN_MODEL_IDS = Object.freeze(['local-strata', 'api-main', 'api-flash-1017']);
export const MODEL_ID_PATTERN = /^[a-z][a-z0-9_-]{1,47}$/;
const MODEL_PROVIDER_PATTERN = /^[A-Za-z0-9._:/-]+$/;
export const MODEL_KINDS = Object.freeze(['local', 'api']);
export const MODEL_LIMITS = Object.freeze({ modelsMin: 1, modelsMax: 12, name: 60, provider: 120, model: 120, note: 300 });
const MODEL_ENTRY_SET = new Set(['id', 'name', 'kind', 'provider', 'model', 'note', 'enabled']);
const ASSIGNMENT_ENTRY_SET = new Set(['modelId', 'backupModelId']);

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) deepFreeze(value[k]);
    Object.freeze(value);
  }
  return value;
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

// 内置模型：id 为 local-strata / api-main / api-flash-1017 即 builtin（只由服务端派生，不接受客户端提交）。
// api-flash-1017 是第三款内置模型（API 备选），只入池可选：默认 assignments 仍为 v0.3 预填 26 岗，不会自动改配到它。
export const DEFAULT_MODELS = deepFreeze([
  {
    id: 'local-strata',
    name: '本地 Strata · Qwen4-35B-A3B-Balanced',
    kind: 'local',
    provider: 'qwen4-35b-a3b-balanced',
    model: 'qwen4-35b-a3b-balanced',
    note: '本机显卡推理；主笔与流程/账本岗',
    enabled: true,
    builtin: true,
  },
  {
    id: 'api-main',
    name: '主模型 API · DeepSeek-V4.1-Flash-1214',
    kind: 'api',
    provider: 'qwen',
    model: 'deepseek-v4.1-flash-1214',
    note: '与主会话同一路线；润色、去AI味与高价值创作岗',
    enabled: true,
    builtin: true,
  },
  {
    id: 'api-flash-1017',
    name: 'DeepSeek-V4.1-Flash-1017',
    kind: 'api',
    provider: 'qwen',
    model: 'deepseek-v4.1-flash-1017',
    note: 'API 备选 · 与主模型同源 provider qwen',
    enabled: true,
    builtin: true,
  },
]);

// 26 个 AI 岗位（人类作者/决策者不占模型，不在目录内）。顺序即前端分组/展示顺序。
// 元组：[id, dept, name, duty]；目录只保留纯描述信息，不含 policy / supportsBackup / defaultModelId 等预设或强制字段。
const MODEL_ROLE_DEFS = [
  ['M01', '总编室', '总编', '立项排期·派活巡检·熔断升级·终验签发'],
  ['M02', '总编室', '内容主编', '文风圣经·终审裁决·定稿会签'],
  ['A01', '市场策划中心', '市场趋势研究员', '公开榜单·赛道热度·读者情绪周报'],
  ['A02', '市场策划中心', '拆书分析师', '拆结构/节奏/爽点·方法论卡'],
  ['A03', '市场策划中心', '选题策划师', '差异化空位·立项书与卖点'],
  ['B01', '故事设计中心', '世界观架构师', '世界规则·势力·体系设定圣经'],
  ['B02', '故事设计中心', '力量数值设计师', '等级·资源经济·战力刻度'],
  ['B03', '故事设计中心', '角色设计师', '功能位·动机·口癖·never_do·关系网'],
  ['B04', '故事设计中心', '大纲架构师', '主线·分卷断点·高潮分布·伏笔总图'],
  ['B05', '故事设计中心', '章纲编剧', '节拍·场景·必写/禁偏·章末钩'],
  ['C01', '写作制作中心', '主笔写手', '正文初稿与修订·一章一人'],
  ['C02', '写作制作中心', '润色师', '语感·节奏·画面感·只出diff'],
  ['C03', '写作制作中心', '台词医生', '关键对白·高光台词精修（按需）'],
  ['C04', '写作制作中心', '考据员', '历史·职业·民俗·术语查证（按需）'],
  ['D01', '数据档案中心', '设定管理员·账房', '世界书·人物·时间线·事实/伏笔账'],
  ['D02', '数据档案中心', '版本发布管理员', '版本归档·发布材料·AI标识清单'],
  ['E01', '质量审校中心', '连续性审校', '时间线·因果·伤势·知情权'],
  ['E02', '质量审校中心', '人设审校', 'OOC·动机·口癖·never_do'],
  ['E03', '质量审校中心', '数值审校', '等级·战力·资源·经济一致性'],
  ['E04', '质量审校中心', '剧情节奏审校', '主线推进·爽点回收·钩子·防注水'],
  ['E05', '质量审校中心', '文字校对', '错别字·病句·标点·称谓'],
  ['E06', '质量审校中心', '去AI味审校', 'AI味初筛与审校·文风风险单'],
  ['E07', '质量审校中心', '合规原创审查员', '内容安全·原创对照·AI标识与格式'],
  ['E08', '质量审校中心', '读者模拟试读团', '爽感型/逻辑型/路人型试读·弃书点'],
  ['F01', '运营增长中心', '书名简介包装师', '书名·简介·标签·封面文案'],
  ['F02', '运营增长中心', '数据复盘师', '追读·留存·评论复盘（上线后）'],
];

export const MODEL_ROLE_CATALOG = deepFreeze(MODEL_ROLE_DEFS.map(([id, dept, name, duty]) => ({ id, dept, name, duty })));
export const MODEL_ROLE_IDS = Object.freeze(MODEL_ROLE_CATALOG.map((r) => r.id));
const MODEL_ROLE_SET = new Set(MODEL_ROLE_IDS);

// v0.3 默认/历史参考方案：同时用作新安装的“预填默认值”与 GET /state 的只读 modelReference，供用户对照；
// 预填值不是强制规则、不参与任何岗位政策校验，用户可逐岗改配或清空；保存后以用户设置为准。
export const MODEL_REFERENCE = deepFreeze({
  note: 'v0.3 历史参考方案（仅参考，不自动生效）',
  assignments: {
    M01: { modelId: 'local-strata' },
    M02: { modelId: 'api-main' },
    A01: { modelId: 'local-strata' },
    A02: { modelId: 'api-main' },
    A03: { modelId: 'api-main' },
    B01: { modelId: 'api-main' },
    B02: { modelId: 'api-main' },
    B03: { modelId: 'api-main' },
    B04: { modelId: 'api-main' },
    B05: { modelId: 'api-main' },
    C01: { modelId: 'local-strata' },
    C02: { modelId: 'api-main' },
    C03: { modelId: 'api-main' },
    C04: { modelId: 'local-strata' },
    D01: { modelId: 'local-strata' },
    D02: { modelId: 'local-strata' },
    E01: { modelId: 'local-strata', backupModelId: 'api-main' },
    E02: { modelId: 'local-strata', backupModelId: 'api-main' },
    E03: { modelId: 'local-strata' },
    E04: { modelId: 'api-main' },
    E05: { modelId: 'local-strata' },
    E06: { modelId: 'api-main' },
    E07: { modelId: 'api-main' },
    E08: { modelId: 'api-main' },
    F01: { modelId: 'api-main' },
    F02: { modelId: 'local-strata' },
  },
});

/**
 * 默认 modelSettings（全新对象）：三台内置模型 + 26 岗预填 v0.3 默认方案（与 MODEL_REFERENCE.assignments 同值）。
 * 这套默认值只是让页面一打开就“已填好”的初始值/重置目标，不是强制规则：保存校验保持完全自由，
 * 用户可逐岗改配到任意启用模型或清空为 ''，保存后以用户显式设置为准。未保存过时 updatedAt 为空串。
 * 旧 studio-data.json 里已保存的 assignments（含全空/部分/自定义）不会被此默认值覆盖。
 */
export function buildDefaultModelSettings() {
  const assignments = {};
  for (const role of MODEL_ROLE_CATALOG) {
    const preset = MODEL_REFERENCE.assignments[role.id];
    assignments[role.id] = preset.backupModelId
      ? { modelId: preset.modelId, backupModelId: preset.backupModelId }
      : { modelId: preset.modelId };
  }
  return { updatedAt: '', models: deepClone(DEFAULT_MODELS), assignments };
}

function expectModelField(value, field, max, pattern) {
  if (typeof value !== 'string') fail(400, 'VALIDATION_ERROR', `${field} 必须是字符串`);
  const s = value.trim();
  if (!s) fail(400, 'VALIDATION_ERROR', `${field} 不能为空`);
  if (s.length > max) fail(400, 'VALIDATION_ERROR', `${field} 超过最大长度 ${max}`);
  if (!pattern.test(s)) fail(400, 'VALIDATION_ERROR', `${field} 含有不支持的字符（仅允许字母、数字和 . _ : / -）`);
  return s;
}

/**
 * 校验并规范化 models：1–12 项、id 唯一、三台内置模型必须保留且 kind 固定、输出顺序为 [内置三项, 自定义…]。
 * allowBuiltin 仅供读取已落盘配置时使用（忽略磁盘上的 builtin 值并重新派生）；保存入口默认拒绝客户端提交 builtin。
 */
function validateModels(modelsRaw, { allowBuiltin = false } = {}) {
  if (!Array.isArray(modelsRaw)) fail(400, 'VALIDATION_ERROR', 'models 必须是数组');
  if (modelsRaw.length < MODEL_LIMITS.modelsMin) fail(400, 'VALIDATION_ERROR', 'models 不能为空，至少保留内置模型 local-strata、api-main 与 api-flash-1017');
  if (modelsRaw.length > MODEL_LIMITS.modelsMax) fail(400, 'VALIDATION_ERROR', `models 最多 ${MODEL_LIMITS.modelsMax} 个模型`);

  const parsed = new Map();
  modelsRaw.forEach((raw, index) => {
    const where = `models[${index}]`;
    if (!isPlainObject(raw)) fail(400, 'VALIDATION_ERROR', `${where} 必须是对象`);
    for (const k of Object.keys(raw)) {
      if (MODEL_ENTRY_SET.has(k)) continue;
      if (k === 'builtin') {
        if (allowBuiltin) continue; // 读取已存配置：忽略落盘的 builtin，下面按 id 重新派生
        fail(400, 'FIELD_READONLY', `${where}.builtin 为服务器派生字段，不接受客户端提交`);
      }
      fail(400, 'UNKNOWN_FIELD', `${where} 存在不支持的字段：${String(k).slice(0, 40)}`);
    }
    if (typeof raw.id !== 'string' || !MODEL_ID_PATTERN.test(raw.id)) {
      fail(400, 'VALIDATION_ERROR', `${where}.id 不合法（须匹配 ^[a-z][a-z0-9_-]{1,47}$）`);
    }
    const id = raw.id;
    if (parsed.has(id)) fail(400, 'VALIDATION_ERROR', `模型 id 重复：${id}`);
    const label = `模型 ${id}`;
    if (typeof raw.name !== 'string' || !raw.name.trim()) fail(400, 'VALIDATION_ERROR', `${label} 的 name 不能为空`);
    const name = raw.name.trim();
    if (name.length > MODEL_LIMITS.name) fail(400, 'VALIDATION_ERROR', `${label} 的 name 超过最大长度 ${MODEL_LIMITS.name}`);
    if (typeof raw.kind !== 'string' || !MODEL_KINDS.includes(raw.kind)) fail(400, 'VALIDATION_ERROR', `${label} 的 kind 只能为 local 或 api`);
    const kind = raw.kind;
    const provider = expectModelField(raw.provider, `${label} 的 provider`, MODEL_LIMITS.provider, MODEL_PROVIDER_PATTERN);
    const model = expectModelField(raw.model, `${label} 的 model`, MODEL_LIMITS.model, MODEL_PROVIDER_PATTERN);
    let note = '';
    if (raw.note !== undefined) {
      if (typeof raw.note !== 'string') fail(400, 'VALIDATION_ERROR', `${label} 的 note 必须是字符串`);
      if (raw.note.length > MODEL_LIMITS.note) fail(400, 'VALIDATION_ERROR', `${label} 的 note 超过最大长度 ${MODEL_LIMITS.note}`);
      note = raw.note;
    }
    let enabled = true;
    if (raw.enabled !== undefined) {
      if (typeof raw.enabled !== 'boolean') fail(400, 'VALIDATION_ERROR', `${label} 的 enabled 必须是布尔值`);
      enabled = raw.enabled;
    }
    const builtin = BUILTIN_MODEL_IDS.includes(id);
    if (builtin) {
      const expectedKind = id === 'local-strata' ? 'local' : 'api';
      if (kind !== expectedKind) fail(400, 'VALIDATION_ERROR', `内置模型 ${id} 的 kind 固定为 ${expectedKind}，不可修改`);
    }
    parsed.set(id, { id, name, kind, provider, model, note, enabled, builtin });
  });

  for (const bid of BUILTIN_MODEL_IDS) {
    if (!parsed.has(bid)) fail(400, 'VALIDATION_ERROR', `必须保留内置模型 ${bid}，不可删除或重命名 id`);
  }
  // 内置顺序固定（local-strata、api-main、api-flash-1017），自定义模型保持提交顺序。
  const ordered = BUILTIN_MODEL_IDS.map((bid) => parsed.get(bid));
  for (const m of parsed.values()) if (!m.builtin) ordered.push(m);
  return ordered;
}

/**
 * 校验 assignments 的结构：覆盖全部 26 岗、无多余/未知岗位、每项只允许 modelId 与可选 backupModelId（均须为字符串）。
 *  - modelId 允许空串 ''（该岗位未分配）或合法模型 id；所有岗位默认/允许未分配。
 *  - backupModelId 对所有岗位都可选：空串/null/省略视为不设备用（不保存该字段）；非空必须是合法模型 id，
 *    且该岗位必须已有主用模型（primary 为空则拒绝「请先选择主用模型」），并且不能与主用相同。
 * 暂不检查模型引用是否存在/启用（由 checkAssignmentReferences 完成）；不做任何岗位/政策限制。
 */
function validateAssignmentsStructure(assignRaw) {
  if (!isPlainObject(assignRaw)) fail(400, 'VALIDATION_ERROR', 'assignments 必须是对象');
  const unknown = Object.keys(assignRaw).filter((k) => !MODEL_ROLE_SET.has(k));
  if (unknown.length) fail(400, 'VALIDATION_ERROR', `assignments 包含未知岗位：${unknown.map((k) => String(k).slice(0, 24)).join('、')}`);
  const missing = MODEL_ROLE_IDS.filter((rid) => !Object.prototype.hasOwnProperty.call(assignRaw, rid));
  if (missing.length) fail(400, 'VALIDATION_ERROR', `assignments 缺少岗位分配：${missing.join('、')}`);

  const out = {};
  for (const role of MODEL_ROLE_CATALOG) {
    const entry = assignRaw[role.id];
    if (!isPlainObject(entry)) fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 的分配必须是对象`);
    for (const k of Object.keys(entry)) {
      if (ASSIGNMENT_ENTRY_SET.has(k)) continue;
      fail(400, 'UNKNOWN_FIELD', `岗位 ${role.id} 的分配存在不支持的字段：${String(k).slice(0, 40)}`);
    }
    const rawPrimary = entry.modelId;
    if (typeof rawPrimary !== 'string') fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 的 modelId 必须是字符串（空串表示未分配）`);
    const primary = rawPrimary;
    if (primary !== '' && !MODEL_ID_PATTERN.test(primary)) {
      fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 的 modelId 不合法（须为模型 id 或留空表示未分配）`);
    }
    const rawBackup = entry.backupModelId;
    let backup = '';
    if (rawBackup !== undefined && rawBackup !== null && rawBackup !== '') {
      if (typeof rawBackup !== 'string' || !MODEL_ID_PATTERN.test(rawBackup)) {
        fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 的 backupModelId 不合法（须为模型 id 或留空）`);
      }
      if (primary === '') fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 设置了备用模型，请先选择该岗位的主用模型`);
      if (rawBackup === primary) fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 的 backupModelId 不能与 modelId 相同`);
      backup = rawBackup;
    }
    // 所有岗位都可保存主用 + 可选备用；未分配（primary 为空）且无备用时仅保留 {modelId:''}。
    out[role.id] = backup ? { modelId: primary, backupModelId: backup } : { modelId: primary };
  }
  return out;
}

/** 检查所有非空 primary/backup 引用都指向 models 中存在且 enabled 的模型；空串表示未分配，跳过。 */
function checkAssignmentReferences(assignments, models) {
  const byId = new Map(models.map((m) => [m.id, m]));
  for (const role of MODEL_ROLE_CATALOG) {
    const entry = assignments[role.id];
    for (const field of ['modelId', 'backupModelId']) {
      const id = entry[field];
      if (id === undefined || id === '') continue;
      const found = byId.get(id);
      if (!found) fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 的 ${field} 引用了不存在的模型：${id}`);
      if (!found.enabled) fail(400, 'VALIDATION_ERROR', `岗位 ${role.id} 的 ${field} 引用的模型已停用：${id}`);
    }
  }
}

/**
 * 旧版 studio-data.json 迁移：历史版本的 modelSettings.models 可能只包含前两台内置模型（local-strata、api-main）。
 * 读取/规范化时自动补齐缺失的第三台内置模型 api-flash-1017（默认定义，enabled:true），且：
 *  · 已有内置模型的用户改名/provider/model/note/enabled（含停用）、自定义模型、assignments 全部保持不变；
 *  · 若旧数据里把 'api-flash-1017' 当作自定义模型（builtin 不为 true 且有旧版两台内置）→ 内置优先，替换为内置默认定义；
 *  · 若补齐后超过 12 个模型：仅在不影响任何非空主用/备用引用的前提下，从尾部移除未引用的自定义模型腾出位置；
 *  · 仅在内存归一化中生效，不改写磁盘；之后 GET /state 即显示 3 台内置，下一次正常保存（模型设置或账号保存）写回三台内置。
 * 保存入口（saveModelSettings）不调用本迁移：客户端提交 models 时必须显式保留三台内置，缺 api-flash-1017 会被 400 拒绝。
 */
function migrateLegacyBuiltinModels(modelsRaw, assignmentsRaw) {
  if (!Array.isArray(modelsRaw)) return modelsRaw;
  const ids = new Set();
  for (const m of modelsRaw) if (isPlainObject(m) && typeof m.id === 'string') ids.add(m.id);
  const hasLegacyPair = ids.has('local-strata') && ids.has('api-main');
  const newBuiltin = DEFAULT_MODELS.find((m) => m.id === 'api-flash-1017');
  const idx = modelsRaw.findIndex((m) => isPlainObject(m) && m.id === 'api-flash-1017');
  let out = modelsRaw;
  let changed = false;
  if (idx >= 0) {
    // 仅当旧数据显式把该 id 当自定义模型（builtin:false）且有旧版两台内置时才替换；
    // 正常新格式/提交体（builtin 被省略或为 true）保留用户对该内置模型的改名/停用等编辑。
    if (hasLegacyPair && modelsRaw[idx].builtin === false) {
      out = modelsRaw.slice();
      out[idx] = deepClone(newBuiltin);
      changed = true;
    }
  } else if (hasLegacyPair) {
    out = modelsRaw.concat([deepClone(newBuiltin)]);
    changed = true;
  }
  if (!changed) return out;
  if (out.length > MODEL_LIMITS.modelsMax) {
    const referenced = new Set();
    if (isPlainObject(assignmentsRaw)) {
      for (const a of Object.values(assignmentsRaw)) {
        if (!isPlainObject(a)) continue;
        if (typeof a.modelId === 'string' && a.modelId) referenced.add(a.modelId);
        if (typeof a.backupModelId === 'string' && a.backupModelId) referenced.add(a.backupModelId);
      }
    }
    out = out.slice();
    for (let i = out.length - 1; i >= 0 && out.length > MODEL_LIMITS.modelsMax; i--) {
      const m = out[i];
      if (isPlainObject(m) && !BUILTIN_MODEL_IDS.includes(m.id) && !referenced.has(m.id)) out.splice(i, 1);
    }
  }
  return out;
}

/**
 * 规范化并校验 modelSettings（供测试/状态使用）。
 * 输入 {models, assignments, updatedAt?}；输出 {updatedAt, models, assignments}。
 * models 中的 builtin 字段一律忽略并按 id 重新派生（不信任输入值；传 allowBuiltin:false 可改为拒绝，保存入口即如此）。
 * 默认会把“只有旧版两台内置”的历史快照迁移为三台内置（migrateLegacy:false 可关闭）；保存入口另行严格校验三台内置必须齐全。
 * 校验失败抛 StudioError(400)；不写盘、不做“被引用模型不可删除”的差量检查（该检查在 saveModelSettings 中结合现有配置进行）。
 */
export function normalizeModelSettings(input, options = {}) {
  if (!isPlainObject(input)) fail(400, 'VALIDATION_ERROR', 'modelSettings 必须是对象');
  const allowBuiltin = !(options && options.allowBuiltin === false);
  const migrateLegacy = !(options && options.migrateLegacy === false);
  const rawModels = migrateLegacy ? migrateLegacyBuiltinModels(input.models, input.assignments) : input.models;
  const models = validateModels(rawModels, { allowBuiltin });
  if (!models.some((m) => m.enabled)) fail(400, 'VALIDATION_ERROR', '至少需要保留一个启用的模型');
  const assignments = validateAssignmentsStructure(input.assignments);
  checkAssignmentReferences(assignments, models);
  return { updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : '', models, assignments };
}

/** 读取 studio-data.json 中已存的 modelSettings：缺失或损坏时回退默认值（不改写磁盘）。 */
function readStoredModelSettings(raw) {
  if (raw === undefined) return buildDefaultModelSettings();
  try {
    // 已落盘配置里的 builtin 是服务端派生值：读取时忽略并重新派生，其余字段仍严格校验。
    return normalizeModelSettings(raw);
  } catch {
    logWarn('MODEL_SETTINGS_UNREADABLE');
    return buildDefaultModelSettings();
  }
}

/**
 * 保存架构模型分配（POST /model-settings/save 的业务核心）。
 * body: {models:[...], assignments:{...}} 或 {resetDefaults:true}（忽略其它字段恢复默认并落盘）。
 * 只写 studio-data.json（带 .bak），保留 accounts/settings，不接触保险库。返回规范化后的 modelSettings（含新 updatedAt）。
 */
export function saveModelSettings(config, body) {
  const cfg = resolveConfig(config);
  if (!isPlainObject(body)) fail(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
  const { studioData } = pathsFor(cfg);
  const studio = readStudioData(cfg);
  const now = nowIso();
  let modelSettings;

  if (Object.prototype.hasOwnProperty.call(body, 'resetDefaults') && typeof body.resetDefaults !== 'boolean') {
    fail(400, 'VALIDATION_ERROR', 'resetDefaults 必须是布尔值');
  }
  if (body.resetDefaults === true) {
    modelSettings = buildDefaultModelSettings();
    modelSettings.updatedAt = now;
  } else {
    for (const k of Object.keys(body)) {
      if (k === 'models' || k === 'assignments' || k === 'resetDefaults') continue;
      fail(400, 'UNKNOWN_FIELD', `请求体存在不支持的字段：${String(k).slice(0, 40)}`);
    }
    const models = validateModels(body.models);
    if (!models.some((m) => m.enabled)) fail(400, 'VALIDATION_ERROR', '至少需要保留一个启用的模型');
    const assignments = validateAssignmentsStructure(body.assignments);

    // 删除检查：现有配置中的自定义模型若未出现在本次 models 中，且仍被本次 assignments 的非空主用/备用引用 → 409 并列出岗位。
    // 若已把相关岗位改配到其它模型或清空为未分配，则允许同时删除该自定义模型；未被任何非空分配引用的模型可自由删除/停用。
    const existingModels = studio.modelSettings && Array.isArray(studio.modelSettings.models) ? studio.modelSettings.models : [];
    const newIds = new Set(models.map((m) => m.id));
    for (const old of existingModels) {
      if (!old || newIds.has(old.id) || old.builtin) continue;
      const users = [];
      for (const role of MODEL_ROLE_CATALOG) {
        const entry = assignments[role.id];
        if (entry.modelId === old.id) users.push(role.id);
        if (entry.backupModelId === old.id) users.push(role.id + '（备用）');
      }
      if (users.length) {
        fail(409, 'MODEL_IN_USE', `模型「${old.name}」（${old.id}）正被岗位 ${users.join('、')} 使用，不能删除；请先为这些岗位改配其它模型`);
      }
    }
    checkAssignmentReferences(assignments, models);
    modelSettings = { updatedAt: now, models, assignments };
  }

  const nextStudio = {
    schemaVersion: 1,
    updatedAt: now,
    settings: studio.settings,
    accounts: studio.accounts,
    modelSettings,
  };
  try {
    writeJsonAtomic(studioData, nextStudio, { mode: 0o600, backup: true });
  } catch {
    fail(500, 'WRITE_FAILED', '保存模型设置失败，请检查数据目录权限');
  }
  return modelSettings;
}

// ---------------------------------------------------------------- 应用级数据与安全视图

/** 读取 studio-data.json；缺失或损坏时返回内存默认值（不主动覆盖磁盘，下次保存先备份旧文件）。 */
export function readStudioData(config) {
  const cfg = resolveConfig(config);
  const { studioData } = pathsFor(cfg);
  const defaults = {
    schemaVersion: 1,
    updatedAt: '',
    settings: { defaultUploadPlatform: 'fanqie' },
    accounts: [],
    modelSettings: buildDefaultModelSettings(),
  };
  const res = readJsonFile(studioData);
  if (!res.exists) return defaults;
  if (!res.ok || !isPlainObject(res.value)) {
    logWarn('STUDIO_DATA_UNREADABLE');
    return defaults;
  }
  const raw = res.value;
  const settings = isPlainObject(raw.settings) ? raw.settings : {};
  const accounts = Array.isArray(raw.accounts)
    ? raw.accounts.filter((a) => isPlainObject(a) && typeof a.platformId === 'string').map((a) => ({ ...a }))
    : [];
  return {
    schemaVersion: 1,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    settings: { defaultUploadPlatform: PLATFORMS.some((p) => p.id === settings.defaultUploadPlatform) ? settings.defaultUploadPlatform : 'fanqie' },
    accounts,
    modelSettings: readStoredModelSettings(raw.modelSettings),
  };
}

/**
 * 账号安全视图：字段严格限定为
 * platformId, accountMasked, credentialKind, status, note, updatedAt, hasCredential。
 * 永不包含 secret / accountLabel 原文 / blob。hasCredential 以 vault 中是否存在条目为准。
 */
export function accountSafeView(platform, record, vaultEntry) {
  const hasCredential = !!(vaultEntry && typeof vaultEntry === 'object');
  const rec = isPlainObject(record) ? record : null;
  const label = rec && typeof rec.accountLabel === 'string' ? rec.accountLabel : '';
  const storedMask = rec && typeof rec.accountMasked === 'string' ? rec.accountMasked : '';
  let status = rec && ACCOUNT_STATUSES.includes(rec.status) ? rec.status : 'unconfigured';
  if (hasCredential) {
    if (status === 'unconfigured') status = 'pending_verification';
  } else {
    status = 'unconfigured';
  }
  let credentialKind = 'password';
  if (rec && CREDENTIAL_KINDS.includes(rec.credentialKind)) credentialKind = rec.credentialKind;
  else if (vaultEntry && CREDENTIAL_KINDS.includes(vaultEntry.kind)) credentialKind = vaultEntry.kind;
  const updatedAt = rec && typeof rec.updatedAt === 'string' && rec.updatedAt
    ? rec.updatedAt
    : (hasCredential && typeof vaultEntry.updatedAt === 'string' ? vaultEntry.updatedAt : '');
  return {
    platformId: platform.id,
    accountMasked: label ? maskAccount(label) : storedMask,
    credentialKind,
    status,
    note: rec && typeof rec.note === 'string' ? rec.note : '',
    updatedAt,
    hasCredential,
  };
}

/**
 * 组装 GET /state 的完整安全视图。
 * vaultInfo: { vaultAvailable:boolean, entries:{fanqie:{kind,updatedAt}}, vaultWarning?:string }
 * 只读取 vault 条目是否存在，不解密、不返回密文。
 */
export function getPublicState(config, vaultInfo = {}) {
  const cfg = resolveConfig(config);
  const info = isPlainObject(vaultInfo) ? vaultInfo : {};
  const studio = readStudioData(cfg);
  const entries = isPlainObject(info.entries) ? info.entries : {};
  const books = discoverBooks(cfg);
  const platforms = PLATFORMS.map((p) => ({
    id: p.id,
    name: p.name,
    loginUrl: p.id === 'fanqie' ? cfg.openLoginUrl : p.loginUrl,
    credentialKinds: [...p.credentialKinds],
  }));
  const accounts = PLATFORMS.map((p) => {
    const rec = studio.accounts.find((a) => a.platformId === p.id) || null;
    return accountSafeView(p, rec, entries[p.id]);
  });
  const state = {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    books,
    platforms,
    accounts,
    settings: { defaultUploadPlatform: studio.settings.defaultUploadPlatform },
    vaultAvailable: info.vaultAvailable === true,
    generatedAt: nowIso(),
    // 架构模型分配：当前保存值（无保存时用预填的 v0.3 默认方案）+ 纯描述性岗位目录 + 预填默认基线 + v0.3 只读参考；
    // 均不影响 books/platforms/accounts。预填值只是初始值，用户可自由改配/清空，保存后以用户设置为准。
    modelSettings: deepClone(studio.modelSettings),
    modelRoleCatalog: deepClone(MODEL_ROLE_CATALOG),
    modelDefaults: {
      models: deepClone(DEFAULT_MODELS),
      assignments: buildDefaultModelSettings().assignments,
    },
    // 历史参考方案（与预填默认同值，仅参考/不参与任何强制校验）：供前端“查看参考”展示。
    modelReference: deepClone(MODEL_REFERENCE),
  };
  if (info.vaultWarning) state.vaultWarning = 'unreadable';
  return state;
}
