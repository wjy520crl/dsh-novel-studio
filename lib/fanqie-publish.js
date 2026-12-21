// lib/fanqie-publish.js —— 番茄自动发布（Phase 2）：向已绑定平台书的“新章节”提交审核
// 范围与边界（仅限本人已绑定作品的新章节提交审核）：
//  · 只做「从项目定稿 Markdown 读取正文 → 由受控 runner 在专用已登录 Chrome 里新建本章 → 填序号/标题/粘贴/如实声明 AI/确认提交 → 只读回验」；
//  · 不实现建新书、存草稿、封面、定时发布；不提供任何私有写入 API；不自动登录、不绕过验证码/风控；
//  · 单任务串行：已有 running/queued 时 startJob 返回 409 PUBLISH_BUSY；同一平台书同章号已提交、或同一项目定稿哈希已成功提交过时返回 409 CHAPTER_ALREADY_SUBMITTED（带已有任务摘要）；失败/被拦截绝不自动重试；
//  · 任务文件 <dataRoot>/channel/publish-jobs.json 原子写 + .bak，最多 100 条；只保存引用、哈希、状态、结果摘要与错误码/截图相对目录，
//    绝不保存章节正文、HTML、Cookie、token 或账号；
//  · 真实 runner 复用 lib/fanqie/fanqie-flow.mjs 的 runPublishChapter（项目自研，仅依赖 Node 内置能力与本地 Chrome）。
//  · 测试只注入 fake runner 与临时 dataRoot；本模块本身不启动任何进程（只有默认 runner 在真实 startJob 后才连专用 Chrome）。

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  StudioError, fail, resolveConfig, isValidId, discoverBooks, readJsonFile, writeJsonAtomic,
} from './store.js';
import { runPublishChapter, PilotStop } from './fanqie/fanqie-flow.mjs';
import { readDraftFile, validateChapterTitle } from './fanqie/draft.mjs';

export const PUBLISH_FILE = 'publish-jobs.json';
export const MAX_PUBLISH_JOBS = 100;
export const MAX_STATUS_JOBS = 20;
export const MAX_RECENT_JOBS = 3;
// 视为“已提交/成功”的状态：用于同平台书同章号防重与候选章节过滤（兼容历史任务状态命名）。
export const SUBMITTED_LIKE_STATUSES = Object.freeze([
  'submitting', 'submitted_for_review', 'reviewing', 'submitted_unverified', 'published',
  'submitted', 'success', 'succeeded', 'verified_published',
]);
const SUBMITTED_SET = new Set(SUBMITTED_LIKE_STATUSES);
const ACTIVE_SET = new Set(['running', 'queued']);
const RETRYABLE_TERMINAL_SET = new Set(['failed', 'blocked']);

const SOURCE_EXT_RE = /\.md$/i;
const DRAFTS_HUMAN_STEM_RE = /^ch0*(\d+)-v.*$/i;
const FUTURE_CHAPTER_STEM_RE = /^ch0*(\d+)(?:[^0-9].*)?$/i;

// ---------------------------------------------------------------- 小工具

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function toPosix(p) {
  return String(p).split(path.sep).join('/');
}

function isInsideStrict(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function cleanText(v, fallback, max = 300) {
  let s = typeof v === 'string' ? v : (v && typeof v.message === 'string' ? v.message : fallback);
  s = String(s == null ? fallback : s).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return s.slice(0, max) || fallback;
}

function cleanCode(v, fallback) {
  return typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_]{1,63}$/.test(v) ? v : fallback;
}

function isSubmittedLike(job) {
  return !!job && SUBMITTED_SET.has(job.status);
}

function safeWarnings(v) {
  if (!Array.isArray(v)) return [];
  const seen = new Set();
  const out = [];
  for (const item of v) {
    if (typeof item !== 'string') continue;
    const s = item.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 200);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= 20) break;
  }
  return out;
}

function safeError(raw) {
  if (!isObj(raw)) return undefined;
  const out = {
    code: cleanCode(raw.code, 'PUBLISH_FAILED'),
    message: cleanText(raw.message, '发布失败'),
  };
  if (typeof raw.stage === 'string' && raw.stage.trim()) out.stage = raw.stage.trim().slice(0, 64);
  return out;
}

function safeResult(raw) {
  if (!isObj(raw)) return undefined;
  const out = {};
  if (typeof raw.chapterId === 'string' && raw.chapterId) out.chapterId = raw.chapterId.slice(0, 80);
  if (typeof raw.submittedAt === 'string' && raw.submittedAt) out.submittedAt = raw.submittedAt.slice(0, 40);
  if (typeof raw.verifyStatus === 'string' && raw.verifyStatus) out.verifyStatus = raw.verifyStatus.slice(0, 60);
  if (typeof raw.verifyState === 'string' && raw.verifyState) out.verifyState = raw.verifyState.slice(0, 30);
  if (typeof raw.verifyStatusText === 'string' && raw.verifyStatusText) out.verifyStatusText = raw.verifyStatusText.slice(0, 60);
  if (typeof raw.outDir === 'string' && raw.outDir) out.outDir = raw.outDir.slice(0, 300);
  if (Array.isArray(raw.warnings)) out.warnings = safeWarnings(raw.warnings);
  if (typeof raw.apiTip === 'string' && raw.apiTip) out.apiTip = raw.apiTip.slice(0, 200);
  if (isObj(raw.verify)) {
    out.verify = {
      status: typeof raw.verify.status === 'string' ? raw.verify.status.slice(0, 60) : 'unknown',
      state: typeof raw.verify.state === 'string' ? raw.verify.state.slice(0, 30) : 'unknown',
      text: typeof raw.verify.text === 'string' ? raw.verify.text.slice(0, 60) : '',
    };
  }
  return out;
}

/**
 * 白名单化一条任务记录（读取旧文件/seed 时同样走这里）：只保留任务元数据、结果摘要、错误码，丢弃任何未知/正文类字段。
 */
export function normalizeStoredJob(raw) {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const status = typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim().slice(0, 40) : 'failed';
  let number = raw.number;
  if (typeof number === 'string' && /^\d+$/.test(number.trim())) number = Number(number.trim());
  const job = {
    id: raw.id.trim().slice(0, 80),
    projectId: typeof raw.projectId === 'string' ? raw.projectId.slice(0, 80) : '',
    platformBookId: raw.platformBookId == null ? '' : String(raw.platformBookId).slice(0, 80),
    number: typeof number === 'number' && Number.isFinite(number) ? number : null,
    title: typeof raw.title === 'string' ? raw.title.slice(0, 120) : '',
    sourceMd: typeof raw.sourceMd === 'string' ? toPosix(raw.sourceMd).slice(0, 300) : '',
    status,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.slice(0, 40) : '',
  };
  if (typeof raw.sourceSha256 === 'string' && /^[a-f0-9]{64}$/i.test(raw.sourceSha256)) job.sourceSha256 = raw.sourceSha256.toLowerCase();
  if (typeof raw.chapterId === 'string' && raw.chapterId) job.chapterId = raw.chapterId.slice(0, 80);
  if (typeof raw.submittedAt === 'string' && raw.submittedAt) job.submittedAt = raw.submittedAt.slice(0, 40);
  if (typeof raw.verifyStatus === 'string' && raw.verifyStatus) job.verifyStatus = raw.verifyStatus.slice(0, 60);
  if (typeof raw.verifyState === 'string' && raw.verifyState) job.verifyState = raw.verifyState.slice(0, 30);
  if (typeof raw.verifyStatusText === 'string' && raw.verifyStatusText) job.verifyStatusText = raw.verifyStatusText.slice(0, 60);
  if (typeof raw.outDir === 'string' && raw.outDir) job.outDir = toPosix(raw.outDir).slice(0, 300);
  if (Array.isArray(raw.warnings)) {
    const w = safeWarnings(raw.warnings);
    if (w.length) job.warnings = w;
  }
  if (isObj(raw.error)) job.error = safeError(raw.error);
  if (isObj(raw.result)) job.result = safeResult(raw.result);
  return job;
}

/** 安全摘要（给 API/状态用）：不含 sourceSha256/aiDeclaration/任何绝对路径或正文。 */
export function safeJobSummary(job) {
  const j = normalizeStoredJob(job);
  if (!j) return null;
  const out = {
    id: j.id,
    projectId: j.projectId,
    platformBookId: j.platformBookId,
    number: j.number,
    title: j.title,
    sourceMd: j.sourceMd,
    status: j.status,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
  };
  if (j.chapterId) out.chapterId = j.chapterId;
  if (j.submittedAt) out.submittedAt = j.submittedAt;
  if (j.verifyStatus) out.verifyStatus = j.verifyStatus;
  if (j.verifyState) out.verifyState = j.verifyState;
  if (j.verifyStatusText) out.verifyStatusText = j.verifyStatusText;
  if (j.outDir) out.outDir = j.outDir;
  if (Array.isArray(j.warnings) && j.warnings.length) out.warnings = [...j.warnings];
  if (j.error) out.error = { ...j.error };
  if (j.result) out.result = JSON.parse(JSON.stringify(j.result));
  return out;
}

// 把 runner 回读到的“实际状态文本”映射为稳定的 verifyState；verifyStatus 保留实际文本（无文本时回退为 verifyState）。
// 只有文本确实为已发布/已公开/发布成功时才映射 published；绝不把审核中写成已发布。
function mapVerifyStatus(rawText) {
  const statusText = typeof rawText === 'string' ? rawText.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  let verifyState = 'unknown';
  if (/不通过|未通过|驳回/.test(statusText)) verifyState = 'rejected';
  else if (/已发布|已公开|发布成功|已上线/.test(statusText)) verifyState = 'published';
  else if (/审核中|待审核|审核/.test(statusText)) verifyState = 'reviewing';
  else if (/草稿/.test(statusText)) verifyState = 'draft';
  else if (/已提交|提交成功/.test(statusText)) verifyState = 'submitted';
  else if (statusText) verifyState = 'other';
  return { verifyState, verifyStatus: statusText || verifyState, verifyStatusText: statusText };
}

function pickVerifyStatusText(res) {
  const verify = isObj(res.verify) ? res.verify : {};
  if (isObj(verify.targetRow) && typeof verify.targetRow.status === 'string') return verify.targetRow.status;
  if (typeof verify.statusText === 'string') return verify.statusText;
  if (typeof verify.status === 'string') return verify.status;
  if (typeof res.verifyStatusText === 'string') return res.verifyStatusText;
  if (typeof res.verifyStatus === 'string') return res.verifyStatus;
  return '';
}

// ---------------------------------------------------------------- 发布器

/**
 * 创建番茄自动发布器。
 * @param {{config?: object, runner?: Function, workspaceRoot?: string, clock?: Function}} options
 *   runner 可注入测试 fake：async (profileDir, chapter, {execute:true, workspaceRoot, outDir}) => result
 *   chapter = { bookId: <platformBookId>, number, title, sourceMd: <绝对定稿路径>, aiDeclaration: 'yes' }（新章不传 draftId）
 */
export function createFanqiePublisher({ config, runner, workspaceRoot, clock } = {}) {
  const cfg = resolveConfig(config);
  const dataRoot = cfg.dataRoot;
  const projectsDir = path.join(dataRoot, 'projects');
  const channelDir = path.join(dataRoot, 'channel');
  const profileDir = path.join(channelDir, 'fanqie', 'profile');
  const auditRoot = path.join(channelDir, 'audit');
  const jobsFile = path.join(channelDir, PUBLISH_FILE);
  const workspace = path.resolve(typeof workspaceRoot === 'string' && workspaceRoot.trim() ? workspaceRoot : path.dirname(dataRoot));
  const runnerFn = typeof runner === 'function' ? runner : runPublishChapter;
  const usingDefaultRunner = typeof runner !== 'function';

  // 仅内存：当前真实运行中的 job id 与 Promise（用于 waitIdle 与额外并发保护）。
  let activeJobId = null;
  let activePromise = null;

  function nowIso() {
    if (typeof clock === 'function') {
      try {
        const v = clock();
        const d = v instanceof Date ? v : new Date(v);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
      } catch { /* fall back to real clock */ }
    }
    return new Date().toISOString();
  }

  function loadJobs() {
    const r = readJsonFile(jobsFile);
    if (!r.exists || !r.ok || !isObj(r.value) || !Array.isArray(r.value.jobs)) return [];
    const jobs = [];
    for (const raw of r.value.jobs) {
      const j = normalizeStoredJob(raw);
      if (j) jobs.push(j);
    }
    return jobs.slice(-MAX_PUBLISH_JOBS);
  }

  function persistJobs(jobs) {
    const clean = jobs.slice(-MAX_PUBLISH_JOBS).map(normalizeStoredJob).filter(Boolean);
    try {
      writeJsonAtomic(jobsFile, { schemaVersion: 1, updatedAt: nowIso(), jobs: clean }, { mode: 0o600, backup: true });
    } catch {
      fail(500, 'JOBS_WRITE_FAILED', '写入发布任务记录失败，请检查数据目录权限');
    }
  }

  function newJobId() {
    return `fj_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
  }

  function safeBooks() {
    try {
      return discoverBooks(cfg);
    } catch {
      return [];
    }
  }

  // 已绑定番茄小说平台书号的作品（bookId 非空且平台为 fanqie）。
  function computeBoundBooks() {
    const out = [];
    for (const b of safeBooks()) {
      const ups = Array.isArray(b.uploadPlatforms) ? b.uploadPlatforms : [];
      const fq = ups.find((u) => isObj(u) && u.platformId === 'fanqie' && typeof u.bookId === 'string' && u.bookId.trim());
      if (!fq) continue;
      out.push({ projectId: b.id, title: b.title, platformBookId: fq.bookId.trim(), platformName: '番茄小说' });
    }
    return out;
  }

  // 候选章节：drafts-human/chNNN-v*.md（并要求章号未出现在该项目的已提交任务里）+ 未来的 final/ch*.md、chapters/ch*.md。
  function computeCandidates(jobs) {
    const submittedByProject = new Map(); // projectId -> Set<number>
    for (const j of jobs) {
      if (!isSubmittedLike(j) || typeof j.projectId !== 'string') continue;
      const n = Number(j.number);
      if (!Number.isInteger(n)) continue;
      if (!submittedByProject.has(j.projectId)) submittedByProject.set(j.projectId, new Set());
      submittedByProject.get(j.projectId).add(n);
    }
    const out = [];
    const scan = (projectId, relDir, stemRe) => {
      const dir = path.join(projectsDir, projectId, relDir);
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const name = ent.name;
        if (!SOURCE_EXT_RE.test(name)) continue;
        const stem = name.replace(SOURCE_EXT_RE, '');
        const m = stemRe === 'drafts-human' ? DRAFTS_HUMAN_STEM_RE.exec(stem) : FUTURE_CHAPTER_STEM_RE.exec(stem);
        if (!m) continue;
        const chapterNumber = Number.parseInt(m[1], 10);
        if (!Number.isInteger(chapterNumber) || chapterNumber < 1) continue;
        const sub = submittedByProject.get(projectId);
        if (sub && sub.has(chapterNumber)) continue; // 已提交过的章号不再作为候选
        let st;
        try {
          st = fs.statSync(path.join(dir, name));
        } catch {
          continue;
        }
        if (!st.isFile()) continue;
        out.push({
          projectId,
          relativePath: `${relDir}/${name}`,
          fileName: name,
          chapterNumber,
          mtime: st.mtime.toISOString(),
          mtimeMs: Math.round(st.mtimeMs),
          size: st.size,
        });
      }
    };
    for (const b of safeBooks()) {
      const id = b.id;
      if (!isValidId(id)) continue;
      scan(id, 'drafts-human', 'drafts-human');
      scan(id, 'final', 'future');
      scan(id, 'chapters', 'future');
    }
    out.sort((a, b) => {
      if (a.projectId !== b.projectId) return a.projectId < b.projectId ? -1 : 1;
      if (a.chapterNumber !== b.chapterNumber) return a.chapterNumber - b.chapterNumber;
      return a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0;
    });
    return out;
  }

  // ------------------------------------------------------------ 输入校验

  function validateInput(body, jobs) {
    if (!isObj(body)) fail(400, 'INVALID_BODY', '请求体必须是 JSON 对象');

    // projectId：格式合法 + 作品存在（meta.json 可解析）→ 否则 400 / 404
    if (typeof body.projectId !== 'string' || !body.projectId.trim()) fail(400, 'INVALID_PROJECT_ID', '缺少 projectId（作品 ID）');
    const projectId = body.projectId.trim();
    if (!isValidId(projectId)) fail(400, 'INVALID_PROJECT_ID', 'projectId 不合法');
    const project = safeBooks().find((b) => b.id === projectId);
    if (!project) fail(404, 'PROJECT_NOT_FOUND', '作品不存在或元数据无法读取');

    // 平台绑定：meta.uploadPlatforms 中必须有 fanqie 且 bookId 非空
    const ups = Array.isArray(project.uploadPlatforms) ? project.uploadPlatforms : [];
    const fanqie = ups.find((u) => isObj(u) && u.platformId === 'fanqie');
    const boundBookId = fanqie && typeof fanqie.bookId === 'string' ? fanqie.bookId.trim() : '';
    if (!fanqie || !boundBookId) {
      fail(400, 'PLATFORM_NOT_BOUND', '作品尚未绑定番茄小说平台书号，请先在作品详情的上传平台中填写平台书目 ID 并保存');
    }
    if (boundBookId.length > 64) fail(400, 'INVALID_PLATFORM_BOOK_ID', '平台书目 ID 格式不合法');
    // 可选 body.platformBookId：必须与已绑定值完全一致
    if (Object.prototype.hasOwnProperty.call(body, 'platformBookId') && body.platformBookId !== undefined) {
      if (typeof body.platformBookId !== 'string' || body.platformBookId.trim() !== boundBookId) {
        fail(400, 'PLATFORM_BOOK_MISMATCH', '平台书目 ID 与作品已绑定值不一致，已拒绝');
      }
    }
    const platformBookId = boundBookId;

    // number：1–9999 的正整数（数字或纯数字字符串；与 validateChapterNumber 的 4 位上限一致）
    let number = body.number;
    if (typeof number === 'string' && /^\d+$/.test(number.trim())) number = Number(number.trim());
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 9999) {
      fail(400, 'INVALID_CHAPTER_NUMBER', '章节序号 number 必须是 1–9999 的正整数');
    }

    // title：trim 后 5–30 字符（按 validateChapterTitle；Unicode 码点计数），不允许换行/控制字符
    if (typeof body.title !== 'string') fail(400, 'INVALID_TITLE', '章节标题 title 必须是字符串');
    const title = body.title.trim();
    if (/[\u0000-\u001f\u007f]/.test(title)) fail(400, 'INVALID_TITLE', '章节标题不能包含换行或控制字符');
    const tv = validateChapterTitle(title);
    if (!tv.ok) fail(400, 'INVALID_TITLE', `章节标题不合法：${tv.reason}（须为 5–30 个字符）`);

    // aiDeclaration：必须如实声明 "yes"
    if (body.aiDeclaration !== 'yes') {
      fail(400, 'AI_DECLARATION_REQUIRED', 'AI 辅助创作必须如实声明：aiDeclaration 必须为 "yes"');
    }

    // confirm：必须显式勾选且确认书名与作品书名完全一致
    if (!isObj(body.confirm) || body.confirm.checked !== true) {
      fail(400, 'CONFIRM_REQUIRED', '请先核对章节与书名并勾选确认（confirm.checked:true）');
    }
    if (typeof body.confirm.bookTitle !== 'string' || body.confirm.bookTitle !== project.title) {
      fail(400, 'CONFIRM_MISMATCH', '确认书名与作品书名不一致，已拒绝发布');
    }

    // sourceMd：项目目录内 .md 常规文件；normalize + realpath containment，拒绝 .. 段与符号链接逃逸
    if (typeof body.sourceMd !== 'string' || !body.sourceMd.trim()) {
      fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 必须是作品目录内的 .md 定稿文件路径');
    }
    const rawSource = body.sourceMd.trim();
    if (rawSource.includes('\0')) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 含非法字符');
    if (rawSource.split(/[\\/]+/).includes('..')) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 不得包含 .. 路径段');
    const projectAbs = path.resolve(projectsDir, projectId);
    const resolved = path.resolve(projectAbs, rawSource);
    if (!isInsideStrict(projectAbs, resolved)) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 解析后必须位于作品目录内');
    if (!SOURCE_EXT_RE.test(resolved)) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 仅支持 .md 定稿文件');
    let lst;
    try {
      lst = fs.lstatSync(resolved);
    } catch {
      fail(400, 'SOURCE_NOT_FOUND', '定稿文件不存在');
    }
    if (lst.isSymbolicLink()) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 不得为符号链接');
    if (!lst.isFile()) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 必须是常规文件');
    let realProject;
    let realFile;
    try {
      realProject = fs.realpathSync(projectAbs);
      realFile = fs.realpathSync(resolved);
    } catch {
      fail(400, 'SOURCE_NOT_FOUND', '定稿文件无法读取');
    }
    if (!isInsideStrict(realProject, realFile)) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 真实路径超出作品目录，已拒绝');
    let src;
    try {
      src = readDraftFile(realFile);
    } catch {
      fail(400, 'SOURCE_UNREADABLE', '定稿文件无法读取（请确认是 UTF-8 文本）');
    }
    if (!src || !Array.isArray(src.paragraphs) || src.paragraphs.length === 0 || !String(src.body || '').trim()) {
      fail(400, 'EMPTY_SOURCE', '定稿文件正文为空，无法发布');
    }
    const relativeSource = toPosix(path.relative(projectAbs, resolved));
    if (relativeSource.startsWith('..') || path.isAbsolute(relativeSource)) fail(400, 'INVALID_SOURCE_PATH', 'sourceMd 必须位于作品目录内');
    const sourceSha256 = /^[a-f0-9]{64}$/i.test(String(src.sourceSha256 || '')) ? String(src.sourceSha256).toLowerCase() : null;
    if (!sourceSha256) fail(400, 'SOURCE_UNREADABLE', '定稿文件无法读取');

    return {
      projectId,
      projectTitle: project.title,
      platformBookId,
      number,
      title,
      aiDeclaration: 'yes',
      sourceMd: relativeSource,
      sourceAbs: realFile,
      sourceSha256,
    };
  }

  // ------------------------------------------------------------ 任务结果收尾

  function applySuccess(job, res) {
    const r = isObj(res) ? res : {};
    const outcome = isObj(r.outcome) ? r.outcome : {};
    const api = isObj(outcome.api) ? outcome.api : {};
    const verify = isObj(r.verify) ? r.verify : {};
    const chapterId = String(r.chapterId || verify.chapterId || api.item_id || '').trim();
    const { verifyState, verifyStatus, verifyStatusText } = mapVerifyStatus(pickVerifyStatusText(r));
    const submittedAt = (typeof outcome.clickedAt === 'string' && outcome.clickedAt)
      || (typeof r.submittedAt === 'string' && r.submittedAt)
      || nowIso();
    const warnings = safeWarnings(r.warnings);
    const settings = isObj(r.settings) ? r.settings : {};
    if (isObj(settings.ai) && settings.ai.present === false) {
      warnings.push('AI_FIELD_ABSENT: 发布设置弹窗未渲染 AI 声明字段，请人工核对平台是否已如实记录');
    }
    if (isObj(verify.draftBox) && verify.draftBox.hasTargetTitle === true) {
      warnings.push('DRAFT_BOX_STILL_CONTAINS_TITLE: 提交后草稿箱仍出现本章标题，请人工核对平台状态');
    }
    if (Array.isArray(verify.dialogs) && verify.dialogs.length > 0) {
      warnings.push('VERIFY_PAGE_HAS_VISIBLE_DIALOGS: 验证页面存在可见弹窗，请人工核对');
    }
    const uniqWarnings = safeWarnings(warnings);

    job.status = 'submitted_for_review';
    job.updatedAt = nowIso();
    delete job.error;
    if (chapterId) job.chapterId = chapterId;
    job.submittedAt = submittedAt;
    job.verifyStatus = verifyStatus;
    job.verifyState = verifyState;
    if (verifyStatusText) job.verifyStatusText = verifyStatusText;
    if (uniqWarnings.length) job.warnings = uniqWarnings;
    else delete job.warnings;
    const result = {
      chapterId: chapterId || undefined,
      submittedAt,
      verifyStatus,
      verifyState,
      verifyStatusText: verifyStatusText || undefined,
      outDir: job.outDir,
      warnings: uniqWarnings,
      verify: { status: verifyStatus, state: verifyState, text: verifyStatusText },
    };
    if (typeof api.tips === 'string' && api.tips.trim()) result.apiTip = api.tips.trim().slice(0, 200);
    job.result = safeResult(result);
  }

  function applyFailure(job, err) {
    const pilot = err instanceof PilotStop || (err && err.name === 'PilotStop');
    const code = pilot
      ? cleanCode(err && err.code, 'PILOT_STOP')
      : cleanCode(err && err.code, 'PUBLISH_FAILED');
    const stage = (err && typeof err.stage === 'string' && err.stage) || (err && isObj(err.details) && typeof err.details.stage === 'string' && err.details.stage) || undefined;
    job.status = pilot ? 'blocked' : 'failed';
    job.error = safeError({ code, message: (err && err.message) || '发布失败', stage });
    job.updatedAt = nowIso();
    delete job.result;
  }

  function invokeRunner(chapter, outDirAbs) {
    // 仅默认真实 runner 执行前置检查：必须已有专用登录 Chrome 的 DevToolsActivePort；不做任何自动打开/登录/重试。
    // 注入 runner（测试/替身）不经过此检查。
    if (usingDefaultRunner && !fs.existsSync(path.join(profileDir, 'DevToolsActivePort'))) {
      const e = new Error('未检测到已打开的番茄通道登录窗口，请先打开登录窗口并由本人完成登录后再发布新章节');
      e.name = 'PilotStop';
      e.code = 'CHANNEL_NOT_OPEN';
      e.stage = 'precheck';
      return Promise.reject(e);
    }
    return Promise.resolve().then(() => runnerFn(profileDir, chapter, {
      execute: true,
      workspaceRoot: workspace,
      outDir: outDirAbs,
      keepOpen: false,
    }));
  }

  // ------------------------------------------------------------ 启动任务

  /**
   * 校验并启动一个“新章节提交审核”任务：先同步持久化 running 任务，再在后台仅调用一次 runner。
   * 成功返回任务安全摘要（status:'running'）；校验失败/并发/重复抛 StudioError（400/404/409）。
   */
  function startJob(input) {
    const jobs = loadJobs();
    // 单任务串行：内存 active 或磁盘中任意 running/queued（含上次进程遗留）都视为忙。
    const active = jobs.find((j) => ACTIVE_SET.has(j.status));
    if (active || activeJobId) {
      fail(409, 'PUBLISH_BUSY', `已有发布任务正在进行或排队（${(active && active.id) || activeJobId}），请等待完成后再提交下一章`);
    }

    const norm = validateInput(input, jobs);

    // 防重 1：同一平台书 + 同一章节序号，已处于已提交/成功类状态 → 拒绝并带已有任务摘要。
    const sameChapter = jobs.find((j) => isSubmittedLike(j)
      && String(j.platformBookId) === String(norm.platformBookId)
      && Number(j.number) === norm.number);
    if (sameChapter) {
      const err = new StudioError(409, 'CHAPTER_ALREADY_SUBMITTED', `平台书的第 ${norm.number} 章已提交过（任务 ${sameChapter.id}，状态 ${sameChapter.status}），为避免重复发布已拒绝`);
      err.existingJob = safeJobSummary(sameChapter);
      throw err;
    }
    // 防重 2：同一作品 + 同一 sourceMd 内容哈希曾成功提交过（即使换了章号/文件名也拒绝）。
    const sameSource = jobs.find((j) => isSubmittedLike(j)
      && j.projectId === norm.projectId
      && typeof j.sourceSha256 === 'string' && j.sourceSha256 === norm.sourceSha256);
    if (sameSource) {
      const err = new StudioError(409, 'CHAPTER_ALREADY_SUBMITTED', `该定稿文件内容（${norm.sourceMd}，哈希一致）已在任务 ${sameSource.id} 成功提交过，为避免重复发布已拒绝`);
      err.existingJob = safeJobSummary(sameSource);
      throw err;
    }

    // 最多 100 条：先清理最旧的 failed/blocked 终态记录腾出空间；若仍满（全是进行中/已提交记录）则拒绝新任务。
    while (jobs.length >= MAX_PUBLISH_JOBS) {
      const idx = jobs.findIndex((j) => RETRYABLE_TERMINAL_SET.has(j.status));
      if (idx < 0) break;
      jobs.splice(idx, 1);
    }
    if (jobs.length >= MAX_PUBLISH_JOBS) {
      fail(409, 'JOB_LIMIT_REACHED', `发布任务记录已达上限（${MAX_PUBLISH_JOBS} 条），请先归档/清理旧记录后再试`);
    }

    const id = newJobId();
    const at = nowIso();
    const outDirAbs = path.join(auditRoot, id);
    const relOutDir = toPosix(path.relative(workspace, outDirAbs));
    const job = {
      id,
      projectId: norm.projectId,
      platformBookId: norm.platformBookId,
      number: norm.number,
      title: norm.title,
      sourceMd: norm.sourceMd,
      sourceSha256: norm.sourceSha256,
      status: 'running',
      createdAt: at,
      updatedAt: at,
      outDir: relOutDir,
    };
    jobs.push(job);
    // 关键顺序：先持久化 running，再调用 runner；此后只调用一次，不重试。
    persistJobs(jobs);

    const chapter = {
      bookId: norm.platformBookId,
      number: norm.number,
      title: norm.title,
      sourceMd: norm.sourceAbs,
      aiDeclaration: 'yes',
    };
    try {
      fs.mkdirSync(outDirAbs, { recursive: true });
    } catch { /* 审计目录创建失败不阻断 runner；runner 自己也按需创建截图目录 */ }

    activeJobId = id;
    const runPromise = (async () => {
      let res = null;
      let thrown = null;
      try {
        res = await invokeRunner(chapter, outDirAbs);
        if (res == null || (isObj(res) && res.ok === false)) {
          const e = new Error(isObj(res) && typeof res.message === 'string' ? res.message : '发布运行器返回失败结果');
          e.name = 'PublishRunnerError';
          e.code = (isObj(res) && typeof res.code === 'string' && res.code) || 'PUBLISH_FAILED';
          if (isObj(res) && typeof res.stage === 'string') e.stage = res.stage;
          thrown = e;
        }
      } catch (e) {
        thrown = e || new Error('发布失败');
      }
      try {
        const latest = loadJobs();
        const target = latest.find((j) => j.id === id);
        if (target) {
          if (thrown) applyFailure(target, thrown);
          else applySuccess(target, res);
          persistJobs(latest);
        }
      } catch {
        // 状态收尾写盘失败：只记录通用标记，不打印正文/凭据/堆栈，不影响宿主其它功能。
        console.warn('[novel-studio] publish-result-persist-failed');
      } finally {
        if (activeJobId === id) activeJobId = null;
      }
    })();
    activePromise = runPromise;
    runPromise.finally(() => { if (activePromise === runPromise) activePromise = null; }).catch(() => {});
    return safeJobSummary(job);
  }

  // ------------------------------------------------------------ 查询

  function getJob(id) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const job = loadJobs().find((j) => j.id === id.trim());
    return job ? safeJobSummary(job) : null;
  }

  function sortRecent(jobs) {
    return [...jobs].sort((a, b) => {
      const ta = Date.parse(a.createdAt) || 0;
      const tb = Date.parse(b.createdAt) || 0;
      if (ta !== tb) return tb - ta;
      const ua = Date.parse(a.updatedAt) || 0;
      const ub = Date.parse(b.updatedAt) || 0;
      if (ua !== ub) return ub - ua;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
  }

  function listJobs() {
    return sortRecent(loadJobs()).map(safeJobSummary).filter(Boolean);
  }

  /**
   * 安全状态：已绑定作品、候选定稿文件、最近任务（recent first，最多 20 条）与当前 activeJobId（若有）。
   * 只读：不启动浏览器、不调用 runner、不写盘。
   */
  function getStatus() {
    const jobs = loadJobs();
    const active = jobs.find((j) => ACTIVE_SET.has(j.status)) || (activeJobId ? jobs.find((j) => j.id === activeJobId) : null);
    const out = {
      boundBooks: computeBoundBooks(),
      candidates: computeCandidates(jobs),
      jobs: sortRecent(jobs).slice(0, MAX_STATUS_JOBS).map(safeJobSummary).filter(Boolean),
    };
    if (active) out.activeJobId = active.id;
    return out;
  }

  /** 等待当前内存中的任务结束（含状态落盘）；没有任务时立即返回。 */
  async function waitIdle() {
    while (activePromise) {
      try { await activePromise; } catch { /* ignore */ }
    }
  }

  return { getStatus, startJob, getJob, listJobs, waitIdle };
}

export default createFanqiePublisher;
