// lib/archive.js —— 每本书「创作/拆书档案」：<projects>/<id>/archive.json（与 meta.json 并列，独立文件避免 meta 膨胀）
// 固定 8 个 section（顺序即前端展示顺序），全部为 Markdown/纯文本字符串：
//   worldview 世界观 / systems 规则·力量·数值体系 / characters 人物与关系 / outline 大纲（全书/分卷/章纲）
//   chapters 章节拆书卡·细纲卡 / style 文风与写作圣经 / ledger 伏笔·事实·连续性账本 / research 拆书与对标研究
// 读取：archive.json 不存在时只读汇编现有项目文件作为 seed（不落盘）；存在但损坏/不合规 → 409 ARCHIVE_UNREADABLE（不覆盖）。
// 保存：原子写 archive.json（带 .bak），支持只提交部分 section（其余保留当前 archive，首次保存时保留 seed 内容），更新 updatedAt。
// 不触碰 meta.json / studio-data.json / 原始稿件/研究文件；不提供删除档案路由。

import fs from 'node:fs';
import path from 'node:path';
import {
  fail, isPlainObject, isValidId, nowIso, pathsFor, projectDir, readJsonFile, resolveConfig, writeJsonAtomic,
} from './store.js';

export const ARCHIVE_SECTIONS = Object.freeze([
  'worldview', 'systems', 'characters', 'outline', 'chapters', 'style', 'ledger', 'research',
]);
export const ARCHIVE_SECTION_LABELS = Object.freeze({
  worldview: '世界观',
  systems: '规则/力量·数值体系',
  characters: '人物与关系',
  outline: '大纲（全书/分卷/章纲）',
  chapters: '章节拆书卡/细纲卡',
  style: '文风与写作圣经',
  ledger: '伏笔/事实/连续性账本',
  research: '拆书与对标研究',
});
export const ARCHIVE_LIMITS = Object.freeze({ section: 150000, total: 220000 });

export function emptyArchiveSections() {
  const sections = {};
  for (const key of ARCHIVE_SECTIONS) sections[key] = '';
  return sections;
}

function resolveProjectForArchive(config, id) {
  const cfg = resolveConfig(config);
  const { projectsDir } = pathsFor(cfg);
  if (typeof id !== 'string' || !id || !isValidId(id)) fail(400, 'INVALID_ID', '作品 ID 不合法或缺失');
  let dir;
  try {
    dir = projectDir(projectsDir, id);
  } catch (e) {
    throw e;
  }
  let st;
  try {
    st = fs.statSync(dir);
  } catch {
    fail(404, 'BOOK_NOT_FOUND', '作品不存在');
  }
  if (!st.isDirectory()) fail(404, 'BOOK_NOT_FOUND', '作品不存在');
  return { dir, id };
}

/** 读取项目文件作为 seed；文件不存在/不是常规文件/读取失败 → null。空文件返回 ''。 */
function readProjectText(dir, relPath) {
  const abs = path.join(dir, ...relPath.split('/'));
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) return null;
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

/** seed 内容按每节/总上限做保守截断（保持 archive schema 合法；仅为极端超大源文件的防御）。 */
function clampSeededSections(rawSections) {
  const out = emptyArchiveSections();
  let remaining = ARCHIVE_LIMITS.total;
  for (const key of ARCHIVE_SECTIONS) {
    let s = typeof rawSections[key] === 'string' ? rawSections[key] : '';
    if (s.length > ARCHIVE_LIMITS.section) s = s.slice(0, ARCHIVE_LIMITS.section);
    if (s.length > remaining) s = s.slice(0, remaining);
    remaining -= s.length;
    out[key] = s;
  }
  return out;
}

/**
 * 旧项目自动汇编（只读 seed，不写盘）：
 *   worldview ← bible/world.md（存在则读，否则空）
 *   systems ← ''（留空占位）
 *   characters ← bible/characters.md
 *   outline ← outlines/vol01-outline.md
 *   style ← bible/style-v2.1.md → bible/style-v2.0.md → bible/style.md（按顺序第一个存在且可读的）
 *   chapters / ledger ← ''
 *   research ← research/target-analysis.md
 */
export function buildArchiveSeed(projectDirAbs, id) {
  const read = (rel) => readProjectText(projectDirAbs, rel) ?? '';
  const world = read('bible/world.md');
  const characters = read('bible/characters.md');
  const outline = read('outlines/vol01-outline.md');
  let style = '';
  for (const rel of ['bible/style-v2.1.md', 'bible/style-v2.0.md', 'bible/style.md']) {
    const text = readProjectText(projectDirAbs, rel);
    if (text !== null) {
      style = text;
      break;
    }
  }
  const research = read('research/target-analysis.md');
  const sections = clampSeededSections({
    worldview: world,
    systems: '',
    characters,
    outline,
    chapters: '',
    style,
    ledger: '',
    research,
  });
  return { schemaVersion: 1, id, updatedAt: '', sections };
}

function unreadableArchive() {
  fail(409, 'ARCHIVE_UNREADABLE', '创作/拆书档案文件 archive.json 已损坏或结构不合规，已拒绝读取/覆盖，请人工检查或恢复');
}

/** 严格解析已存在的 archive.json；损坏/非法类型/未知键/超限/id 不符 → 409 ARCHIVE_UNREADABLE（不静默用 seed 覆盖）。 */
function parseStoredArchive(id, value) {
  if (!isPlainObject(value)) unreadableArchive();
  const allowedTop = new Set(['schemaVersion', 'id', 'updatedAt', 'sections']);
  for (const k of Object.keys(value)) if (!allowedTop.has(k)) unreadableArchive();
  if (value.schemaVersion !== 1) unreadableArchive();
  if (value.id !== id) unreadableArchive();
  if (value.updatedAt !== undefined && typeof value.updatedAt !== 'string') unreadableArchive();
  if (!isPlainObject(value.sections)) unreadableArchive();
  for (const k of Object.keys(value.sections)) {
    if (!ARCHIVE_SECTIONS.includes(k)) unreadableArchive();
  }
  const sections = emptyArchiveSections();
  let total = 0;
  for (const key of ARCHIVE_SECTIONS) {
    const v = value.sections[key];
    if (v === undefined) continue; // 手工/旧存档缺节：按空串读取，下次保存写全 8 节
    if (typeof v !== 'string') unreadableArchive();
    if (v.length > ARCHIVE_LIMITS.section) unreadableArchive();
    total += v.length;
    if (total > ARCHIVE_LIMITS.total) unreadableArchive();
    sections[key] = v;
  }
  return {
    schemaVersion: 1,
    id,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
    sections,
  };
}

/**
 * 读取一本书的创作/拆书档案。
 * @returns {{archive:{schemaVersion:1,id:string,updatedAt:string,sections:object}, seeded:boolean}}
 *   archive.json 不存在 → 返回项目文件汇编的 seed 初稿（seeded:true，updatedAt:''），不写盘；
 *   存在且有效 → 按 archive.json 内容返回（seeded:false）；存在但损坏 → 抛 StudioError(409,'ARCHIVE_UNREADABLE')。
 *   id 缺失/非法 → 400 INVALID_ID；项目不存在 → 404 BOOK_NOT_FOUND。
 */
export function getArchive(config, id) {
  const { dir, id: pid } = resolveProjectForArchive(config, id);
  const file = path.join(dir, 'archive.json');
  const res = readJsonFile(file);
  if (!res.exists) {
    return { archive: buildArchiveSeed(dir, pid), seeded: true };
  }
  if (!res.ok) unreadableArchive();
  return { archive: parseStoredArchive(pid, res.value), seeded: false };
}

/**
 * 保存创作/拆书档案。body: { id, sections: { <8 个固定键中的任意子集>: string } }。
 * 允许部分 sections（只更新提供键；其余保留当前 archive——不存在时以 seed 初稿为当前内容），首次保存即落盘完整 8 节。
 * 校验：body 仅 id/sections；id 合法且项目存在；sections 为对象；键只能是 8 节；值为字符串；每节 ≤150000 字符、总和 ≤220000 字符。
 * 非法 → 400 INVALID_ARCHIVE（中文消息）且不落盘；archive.json 已存在但损坏 → 409 ARCHIVE_UNREADABLE（不覆盖）。返回 {ok:true,archive,seeded:false}。
 */
export function saveArchive(config, body) {
  const cfg = resolveConfig(config);
  if (!isPlainObject(body)) fail(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
  for (const k of Object.keys(body)) {
    if (k === 'id' || k === 'sections') continue;
    fail(400, 'INVALID_ARCHIVE', `请求体存在不支持的字段：${String(k).slice(0, 40)}`);
  }
  const { dir, id } = resolveProjectForArchive(cfg, body.id);
  if (!isPlainObject(body.sections)) fail(400, 'INVALID_ARCHIVE', 'sections 必须是对象（只允许 8 个固定档案分区）');
  const provided = body.sections;
  for (const k of Object.keys(provided)) {
    if (!ARCHIVE_SECTIONS.includes(k)) {
      fail(400, 'INVALID_ARCHIVE', `sections 存在不支持的档案分区：${String(k).slice(0, 40)}（只允许 ${ARCHIVE_SECTIONS.join('/')}）`);
    }
    if (typeof provided[k] !== 'string') fail(400, 'INVALID_ARCHIVE', `sections.${k} 必须是字符串（Markdown/纯文本）`);
    if (provided[k].length > ARCHIVE_LIMITS.section) fail(400, 'INVALID_ARCHIVE', `sections.${k} 超过单节上限 ${ARCHIVE_LIMITS.section} 字符`);
  }

  const file = path.join(dir, 'archive.json');
  const existing = readJsonFile(file);
  let base;
  if (!existing.exists) base = buildArchiveSeed(dir, id);
  else if (!existing.ok) unreadableArchive();
  else base = parseStoredArchive(id, existing.value);

  const sections = emptyArchiveSections();
  for (const key of ARCHIVE_SECTIONS) {
    sections[key] = Object.prototype.hasOwnProperty.call(provided, key) ? provided[key] : base.sections[key];
  }
  let total = 0;
  for (const key of ARCHIVE_SECTIONS) {
    total += sections[key].length;
    if (total > ARCHIVE_LIMITS.total) fail(400, 'INVALID_ARCHIVE', `档案总内容超过上限 ${ARCHIVE_LIMITS.total} 字符（当前合并后至少 ${total} 字符）`);
  }
  const archive = { schemaVersion: 1, id, updatedAt: nowIso(), sections };
  try {
    writeJsonAtomic(file, archive, { backup: true, mode: 0o600 });
  } catch {
    fail(500, 'WRITE_FAILED', '写入创作/拆书档案失败，请检查数据目录权限');
  }
  return { ok: true, archive, seeded: false };
}
