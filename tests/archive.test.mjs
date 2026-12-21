// tests/archive.test.mjs —— 每本书「创作/拆书档案」lib/archive.js + HTTP 路由测试
// 仅使用 %TEMP% 临时 dataRoot 与合成项目文件；不读写真实 novel-team 数据、不安装、不重启、不启动浏览器。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import * as store from '../lib/store.js';
import * as archiveMod from '../lib/archive.js';
import { apply, BASE, MAX_BODY_BYTES } from '../index.js';

const { getArchive, saveArchive, ARCHIVE_SECTIONS, ARCHIVE_SECTION_LABELS, ARCHIVE_LIMITS, emptyArchiveSections } = archiveMod;
const SECTION_LIMIT = 150000;
const TOTAL_LIMIT = 220000;

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-archive-test-'));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ } });
  return root;
}
function cfgOf(root) { return { dataRoot: root }; }
function writeText(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); }
function writeJson(file, value) { writeText(file, JSON.stringify(value, null, 2) + '\n'); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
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
function relFiles(root) { return walkFiles(root).map((f) => path.relative(root, f).split(path.sep).join('/')).sort(); }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function projectMeta(id = 'trial01', title = '测试书名') {
  return { schemaVersion: 1, id, title, penName: '', status: '试写', genreTags: [], synopsis: '', progress: { writtenChapters: 0, wordCount: null, note: '' }, referenceBooks: [], uploadPlatforms: [], createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z' };
}

/** 创建项目目录（含 meta.json 与 seed 源文件）。files 的键为项目内相对路径。 */
function makeProject(root, id = 'trial01', files = {}, { meta = true } = {}) {
  const dir = path.join(root, 'projects', id);
  fs.mkdirSync(dir, { recursive: true });
  if (meta) writeJson(path.join(dir, 'meta.json'), projectMeta(id));
  for (const [rel, content] of Object.entries(files)) writeText(path.join(dir, rel), content);
  return dir;
}

function seedFiles() {
  return {
    'bible/world.md': '# 世界观\n\n完全虚构的示例世界观。\n',
    'bible/characters.md': '# 人物与关系\n\n林小满 × 陆知远。\n',
    'outlines/vol01-outline.md': '# 第一卷大纲\n\n- 第1章 开场\n- 第2章 点灯\n',
    'bible/style-v2.1.md': '# 文风圣经 v2.1\n\n克制、短句、画面感。\n',
    'bible/style-v2.0.md': '# 旧文风 v2.0\n\n不应被选中。\n',
    'bible/style.md': '# 旧文风 style\n\n不应被选中。\n',
    'research/target-analysis.md': '# 对标分析\n\n拆书与对标研究内容。\n',
    'drafts-human/ch001-v1.md': '# 第1章\n\n不应进入档案。\n',
    'notes/random.md': '不应进入档案。\n',
  };
}

function assertArchiveError(fn, label, msgRe) {
  let caught = null;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, label + '：应抛出错误');
  assert.ok(caught instanceof store.StudioError, label + '：应为 StudioError，实际 ' + caught);
  assert.equal(caught.status, 400, label + '：HTTP 400');
  assert.equal(caught.code, 'INVALID_ARCHIVE', label + '：错误码 INVALID_ARCHIVE（实际 ' + caught.code + '）');
  assert.equal(typeof caught.message, 'string', label);
  assert.ok(caught.message.length > 0 && caught.message.length < 300, label + '：中文消息长度');
  assert.match(caught.message, /[\u4e00-\u9fff]/, label + '：中文消息');
  if (msgRe) assert.match(caught.message, msgRe, label + '：消息定位');
  return caught;
}

function assertUnreadable(fn, label) {
  let caught = null;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, label + '：应抛出错误');
  assert.ok(caught instanceof store.StudioError, label + '：应为 StudioError，实际 ' + caught);
  assert.equal(caught.status, 409, label + '：HTTP 409');
  assert.equal(caught.code, 'ARCHIVE_UNREADABLE', label + '：错误码（实际 ' + caught.code + '）');
  assert.match(caught.message, /[\u4e00-\u9fff]/);
  return caught;
}

// ================================================================ 1. 常量与 seed 汇编

test('档案 schema 常量：固定 8 节顺序/中文标签/上限；seed 按约定从项目文件汇编（world/characters/outline/style 2.1/style 2.0/style.md/research），systems/chapters/ledger 空；无关文件不进入', (t) => {
  assert.deepEqual([...ARCHIVE_SECTIONS], ['worldview', 'systems', 'characters', 'outline', 'chapters', 'style', 'ledger', 'research']);
  assert.deepEqual(Object.keys(ARCHIVE_SECTION_LABELS), [...ARCHIVE_SECTIONS]);
  assert.deepEqual(ARCHIVE_LIMITS, { section: 150000, total: 220000 });
  assert.deepEqual(Object.keys(emptyArchiveSections()), [...ARCHIVE_SECTIONS]);
  for (const v of Object.values(emptyArchiveSections())) assert.equal(v, '');
  assert.ok(ARCHIVE_SECTION_LABELS.worldview.includes('世界观'));
  assert.ok(ARCHIVE_SECTION_LABELS.systems.includes('规则'));
  assert.ok(ARCHIVE_SECTION_LABELS.characters.includes('人物'));
  assert.ok(ARCHIVE_SECTION_LABELS.outline.includes('大纲'));
  assert.ok(ARCHIVE_SECTION_LABELS.chapters.includes('章节'));
  assert.ok(ARCHIVE_SECTION_LABELS.style.includes('文风'));
  assert.ok(ARCHIVE_SECTION_LABELS.ledger.includes('连续性'));
  assert.ok(ARCHIVE_SECTION_LABELS.research.includes('对标'));

  const root = tmpRoot(t);
  const files = seedFiles();
  const dir = makeProject(root, 'trial01', files);
  const r = getArchive(cfgOf(root), 'trial01');
  assert.equal(r.seeded, true);
  assert.equal(r.archive.schemaVersion, 1);
  assert.equal(r.archive.id, 'trial01');
  assert.equal(r.archive.updatedAt, '');
  assert.deepEqual(Object.keys(r.archive.sections), [...ARCHIVE_SECTIONS]);
  assert.equal(r.archive.sections.worldview, files['bible/world.md']);
  assert.equal(r.archive.sections.characters, files['bible/characters.md']);
  assert.equal(r.archive.sections.outline, files['outlines/vol01-outline.md']);
  assert.equal(r.archive.sections.style, files['bible/style-v2.1.md']);
  assert.equal(r.archive.sections.research, files['research/target-analysis.md']);
  assert.equal(r.archive.sections.systems, '');
  assert.equal(r.archive.sections.chapters, '');
  assert.equal(r.archive.sections.ledger, '');
  assert.ok(!JSON.stringify(r.archive).includes('不应进入档案'), '草稿/笔记不进入 seed');
  // 源文件内容原样（含 Markdown 换行/标题），不修剪
  assert.ok(r.archive.sections.worldview.startsWith('# 世界观\n\n'));
  // GET 不写 archive.json、不建 .bak、不改任何文件
  assert.equal(fs.existsSync(path.join(dir, 'archive.json')), false);
  assert.equal(fs.existsSync(path.join(dir, 'archive.json.bak')), false);
  assert.deepEqual(relFiles(root), ['projects/trial01/bible/characters.md', 'projects/trial01/bible/style-v2.0.md', 'projects/trial01/bible/style-v2.1.md', 'projects/trial01/bible/style.md', 'projects/trial01/bible/world.md', 'projects/trial01/drafts-human/ch001-v1.md', 'projects/trial01/meta.json', 'projects/trial01/notes/random.md', 'projects/trial01/outlines/vol01-outline.md', 'projects/trial01/research/target-analysis.md']);
  // 再次 GET 仍 seeded:true 且不写盘
  const r2 = getArchive(cfgOf(root), 'trial01');
  assert.equal(r2.seeded, true);
  assert.deepEqual(r2.archive, r.archive);
  assert.equal(fs.existsSync(path.join(dir, 'archive.json')), false);
});

test('seed 优先级：style-v2.1 > style-v2.0 > style.md；缺失/读取失败对应空串；新项目无文件为空 sections；不要求 meta 以外文件存在', (t) => {
  // 仅 v2.0 + style.md → 用 v2.0
  {
    const root = tmpRoot(t);
    makeProject(root, 'p1', { 'bible/style-v2.0.md': 'V20', 'bible/style.md': 'V0' });
    const r = getArchive(cfgOf(root), 'p1');
    assert.equal(r.seeded, true);
    assert.equal(r.archive.sections.style, 'V20');
    assert.equal(r.archive.sections.worldview, '');
  }
  // 仅 style.md → 用 style.md
  {
    const root = tmpRoot(t);
    makeProject(root, 'p1', { 'bible/style.md': 'V0' });
    const r = getArchive(cfgOf(root), 'p1');
    assert.equal(r.archive.sections.style, 'V0');
  }
  // 无任何风格文件 → ''
  {
    const root = tmpRoot(t);
    makeProject(root, 'p1', { 'bible/world.md': '世界' });
    const r = getArchive(cfgOf(root), 'p1');
    assert.equal(r.archive.sections.style, '');
    assert.equal(r.archive.sections.worldview, '世界');
  }
  // v2.1 空文件存在（可读）→ 选空串，不回退 v2.0
  {
    const root = tmpRoot(t);
    makeProject(root, 'p1', { 'bible/style-v2.1.md': '', 'bible/style-v2.0.md': 'V20' });
    const r = getArchive(cfgOf(root), 'p1');
    assert.equal(r.archive.sections.style, '');
  }
  // v2.1 是目录（读取失败/非文件）→ 回退到存在的 v2.0
  {
    const root = tmpRoot(t);
    const dir = makeProject(root, 'p1', { 'bible/style-v2.0.md': 'V20' });
    fs.mkdirSync(path.join(dir, 'bible', 'style-v2.1.md'), { recursive: true });
    const r = getArchive(cfgOf(root), 'p1');
    assert.equal(r.archive.sections.style, 'V20');
  }
  // 新项目无任何文件 → 空 8 节、updatedAt ''、seeded:true、不写盘（不要求 meta.json 存在）
  {
    const root = tmpRoot(t);
    const dir = makeProject(root, 'brandnew', {}, { meta: false });
    const r = getArchive(cfgOf(root), 'brandnew');
    assert.equal(r.seeded, true);
    assert.deepEqual(r.archive, { schemaVersion: 1, id: 'brandnew', updatedAt: '', sections: emptyArchiveSections() });
    assert.equal(fs.existsSync(path.join(dir, 'archive.json')), false);
    assert.deepEqual(relFiles(root), []);
  }
  // seed 超大文件：按单节/总上限保守截断，仍返回合法 schema（不写盘）
  {
    const root = tmpRoot(t);
    const huge = '字'.repeat(SECTION_LIMIT + 500);
    makeProject(root, 'huge', { 'bible/world.md': huge, 'bible/characters.md': huge });
    const r = getArchive(cfgOf(root), 'huge');
    assert.equal(r.seeded, true);
    assert.equal(r.archive.sections.worldview.length, SECTION_LIMIT);
    assert.equal(r.archive.sections.characters.length, TOTAL_LIMIT - SECTION_LIMIT);
    const total = Object.values(r.archive.sections).reduce((n, s) => n + s.length, 0);
    assert.equal(total, TOTAL_LIMIT);
    assert.equal(fs.existsSync(path.join(root, 'projects', 'huge', 'archive.json')), false);
  }
});

// ================================================================ 2. 首次保存 / 重读 / 持久化 / 部分更新 / .bak

test('saveArchive 首次保存才落盘：部分 sections 以 seed 为底（其它 seed 节保留）、提供节覆盖；返回 ok/archive/seeded:false；落盘 archive.json + updatedAt ISO；原稿件/meta 不改；重读 seeded:false 且不再随源文件变化', async (t) => {
  const root = tmpRoot(t);
  const files = seedFiles();
  const dir = makeProject(root, 'trial01', files);
  const metaRaw = fs.readFileSync(path.join(dir, 'meta.json'));
  const worldRaw = fs.readFileSync(path.join(dir, 'bible', 'world.md'));
  const cfg = cfgOf(root);
  const before = relFiles(root);

  const saved = saveArchive(cfg, { id: 'trial01', sections: { worldview: '# 新世界观\n\n人工重写。', ledger: '伏笔 A → 第3章回收；事实 B。' } });
  assert.equal(saved.ok, true);
  assert.equal(saved.seeded, false);
  assert.equal(saved.archive.schemaVersion, 1);
  assert.equal(saved.archive.id, 'trial01');
  assert.ok(!Number.isNaN(Date.parse(saved.archive.updatedAt)));
  assert.notEqual(saved.archive.updatedAt, '');
  assert.equal(saved.archive.sections.worldview, '# 新世界观\n\n人工重写。');
  assert.equal(saved.archive.sections.ledger, '伏笔 A → 第3章回收；事实 B。');
  // 未提供的节沿用 seed 初稿
  assert.equal(saved.archive.sections.characters, files['bible/characters.md']);
  assert.equal(saved.archive.sections.outline, files['outlines/vol01-outline.md']);
  assert.equal(saved.archive.sections.style, files['bible/style-v2.1.md']);
  assert.equal(saved.archive.sections.research, files['research/target-analysis.md']);
  assert.equal(saved.archive.sections.systems, '');
  assert.equal(saved.archive.sections.chapters, '');
  assert.deepEqual(Object.keys(saved.archive.sections), [...ARCHIVE_SECTIONS]);

  const file = path.join(dir, 'archive.json');
  assert.equal(fs.existsSync(file), true);
  assert.deepEqual(readJson(file), saved.archive);
  assert.equal(fs.existsSync(file + '.bak'), false, '首次保存无 .bak');
  assert.ok(fs.statSync(file).size > 0);
  // 原 meta / 源文件字节不变；除新增 archive.json 外无其它新增
  assert.deepEqual(fs.readFileSync(path.join(dir, 'meta.json')), metaRaw);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'bible', 'world.md')), worldRaw);
  assert.deepEqual(relFiles(root), [...before, 'projects/trial01/archive.json'].sort());

  // 重读：seeded:false，以 archive.json 为准；修改源文件不影响已保存档案
  writeText(path.join(dir, 'bible', 'world.md'), '源文件之后被改写——不应覆盖已保存档案');
  writeText(path.join(dir, 'bible', 'characters.md'), '源文件人物之后被改写');
  const again = getArchive(cfg, 'trial01');
  assert.equal(again.seeded, false);
  assert.deepEqual(again.archive, saved.archive);
  assert.equal(again.archive.sections.worldview, '# 新世界观\n\n人工重写。');
  assert.equal(again.archive.sections.characters, files['bible/characters.md'], '已保存档案不再随 seed 源文件变化');
  assert.deepEqual(readJson(file), saved.archive, 'GET 不改写已保存 archive.json');

  // 第二次保存：部分节更新，其它保留当前 archive；.bak 为上一版；updatedAt 前进
  const firstRaw = fs.readFileSync(file);
  await sleep(8);
  const saved2 = saveArchive(cfg, { id: 'trial01', sections: { style: '新文风', chapters: '第1章拆书卡' } });
  assert.equal(saved2.ok, true);
  assert.equal(saved2.seeded, false);
  assert.notEqual(saved2.archive.updatedAt, saved.archive.updatedAt);
  assert.ok(Date.parse(saved2.archive.updatedAt) >= Date.parse(saved.archive.updatedAt));
  assert.equal(saved2.archive.sections.style, '新文风');
  assert.equal(saved2.archive.sections.chapters, '第1章拆书卡');
  assert.equal(saved2.archive.sections.worldview, saved.archive.sections.worldview, '第二次保存保留第一次的覆盖值');
  assert.equal(saved2.archive.sections.ledger, saved.archive.sections.ledger);
  assert.equal(saved2.archive.sections.characters, saved.archive.sections.characters);
  assert.equal(saved2.archive.sections.research, saved.archive.sections.research);
  assert.deepEqual(readJson(file), saved2.archive);
  assert.deepEqual(fs.readFileSync(file + '.bak'), firstRaw, '.bak 为上一次 archive.json');
  const again2 = getArchive(cfg, 'trial01');
  assert.equal(again2.seeded, false);
  assert.deepEqual(again2.archive, saved2.archive);

  // 清空某节（空串）与 sections:{}（不改内容仍落盘更新时间）
  const cleared = saveArchive(cfg, { id: 'trial01', sections: { ledger: '' } });
  assert.equal(cleared.archive.sections.ledger, '');
  assert.equal(cleared.archive.sections.worldview, saved2.archive.sections.worldview);
  assert.equal(cleared.archive.sections.chapters, '第1章拆书卡');
  assert.equal(cleared.archive.sections.research, saved2.archive.sections.research);
  const prevRaw = fs.readFileSync(file);
  await sleep(6);
  const noop = saveArchive(cfg, { id: 'trial01', sections: {} });
  assert.equal(noop.ok, true);
  assert.equal(noop.seeded, false);
  assert.deepEqual(noop.archive.sections, cleared.archive.sections);
  assert.notEqual(noop.archive.updatedAt, cleared.archive.updatedAt);
  assert.deepEqual(fs.readFileSync(file + '.bak'), prevRaw);
});

test('saveArchive 全新项目（无 seed 文件）首次部分保存：其余节为默认空串，写完整 8 节；archive.json 保存后按文件内容为准', (t) => {
  const root = tmpRoot(t);
  const dir = makeProject(root, 'brandnew', {}, { meta: false });
  const r = getArchive(cfgOf(root), 'brandnew');
  assert.equal(r.seeded, true);
  assert.deepEqual(r.archive.sections, emptyArchiveSections());
  const saved = saveArchive(cfgOf(root), { id: 'brandnew', sections: { worldview: '世界观初稿', systems: '规则：一证一验' } });
  assert.deepEqual(saved.archive.sections, { worldview: '世界观初稿', systems: '规则：一证一验', characters: '', outline: '', chapters: '', style: '', ledger: '', research: '' });
  assert.equal(fs.existsSync(path.join(dir, 'archive.json')), true);
  assert.equal(getArchive(cfgOf(root), 'brandnew').seeded, false);
  assert.deepEqual(getArchive(cfgOf(root), 'brandnew').archive.sections, saved.archive.sections);
  assert.equal(fs.existsSync(path.join(dir, 'meta.json')), false, '档案保存不创建/改写 meta.json');
});

// ================================================================ 3. 校验：id/body/sections 未知键/非字符串/单节与总上限

test('saveArchive 校验：缺/非法 id 400 INVALID_ID、项目不存在 404 BOOK_NOT_FOUND；body 非对象 INVALID_BODY；sections 缺失/非对象/未知键/非字符串/单节>150000/总>220000 → 400 INVALID_ARCHIVE 中文消息且不落盘、不改 meta/.bak；合法边界 150000 与 220000 可保存', (t) => {
  const root = tmpRoot(t);
  const dir = makeProject(root, 'p1', seedFiles());
  const cfg = cfgOf(root);
  const metaRaw = fs.readFileSync(path.join(dir, 'meta.json'));

  // id 校验
  for (const bad of [undefined, null, '', '   ', '../p1', 'p1/../p1', 'P1', 'a b', 'p1/x', 123, [], {}]) {
    const body = { id: bad, sections: { worldview: 'x' } };
    if (bad === undefined) { delete body.id; delete body.sections; }
    let caught = null; try { saveArchive(cfg, body); } catch (e) { caught = e; }
    assert.ok(caught, JSON.stringify(bad) + ' 应抛错');
    assert.ok(caught instanceof store.StudioError);
    assert.equal(caught.status, 400, JSON.stringify(bad));
    assert.equal(caught.code, 'INVALID_ID', JSON.stringify(bad));
    assert.match(caught.message, /[\u4e00-\u9fff]/);
  }
  for (const fn of [() => saveArchive(cfg, { id: 'nope99', sections: {} }), () => getArchive(cfg, 'nope99')]) {
    let caught = null; try { fn(); } catch (e) { caught = e; }
    assert.ok(caught instanceof store.StudioError);
    assert.equal(caught.status, 404);
    assert.equal(caught.code, 'BOOK_NOT_FOUND');
  }
  for (const id of [undefined, '', '../p1', 'P1', 1]) {
    let caught = null; try { getArchive(cfg, id); } catch (e) { caught = e; }
    assert.ok(caught instanceof store.StudioError);
    assert.equal(caught.status, 400);
    assert.equal(caught.code, 'INVALID_ID');
  }
  // body 非对象 → 400 INVALID_BODY
  for (const bad of [null, [], 'x', 1, true]) {
    let caught = null; try { saveArchive(cfg, bad); } catch (e) { caught = e; }
    assert.ok(caught instanceof store.StudioError && caught.status === 400 && caught.code === 'INVALID_BODY', JSON.stringify(bad));
  }
  // 初始无 archive.json，任何失败都不得创建它
  const noWrite = (label) => {
    assert.equal(fs.existsSync(path.join(dir, 'archive.json')), false, label + '：不得创建 archive.json');
    assert.equal(fs.existsSync(path.join(dir, 'archive.json.bak')), false, label + '：不得创建 .bak');
    assert.deepEqual(fs.readFileSync(path.join(dir, 'meta.json')), metaRaw, label + '：meta 不变');
  };

  const bads = [
    ['sections 缺失', { id: 'p1' }, /sections 必须是对象/],
    ['sections null', { id: 'p1', sections: null }, /sections 必须是对象/],
    ['sections 数组', { id: 'p1', sections: [] }, /sections 必须是对象/],
    ['sections 字符串', { id: 'p1', sections: 'x' }, /sections 必须是对象/],
    ['未知节 meta', { id: 'p1', sections: { meta: 'x' } }, /不支持的档案分区：meta/],
    ['未知节 synopsis', { id: 'p1', sections: { synopsis: 'x' } }, /不支持的档案分区：synopsis/],
    ['未知节 extra', { id: 'p1', sections: { worldview: 'ok', extra: '' } }, /不支持的档案分区：extra/],
    ['节值为 null', { id: 'p1', sections: { worldview: null } }, /sections\.worldview 必须是字符串/],
    ['节值为数字', { id: 'p1', sections: { systems: 1 } }, /sections\.systems 必须是字符串/],
    ['节值为数组', { id: 'p1', sections: { characters: [] } }, /sections\.characters 必须是字符串/],
    ['节值为对象', { id: 'p1', sections: { outline: {} } }, /sections\.outline 必须是字符串/],
    ['节值为布尔', { id: 'p1', sections: { style: true } }, /sections\.style 必须是字符串/],
    ['节值 undefined', { id: 'p1', sections: { ledger: undefined } }, /sections\.ledger 必须是字符串/],
    ['顶层未知字段', { id: 'p1', sections: {}, extra: 1 }, /不支持的字段：extra/],
    ['worldview 超单节 150001', { id: 'p1', sections: { worldview: '字'.repeat(SECTION_LIMIT + 1) } }, /超过单节上限 150000/],
    ['research 超单节 150001', { id: 'p1', sections: { research: 'a'.repeat(SECTION_LIMIT + 1) } }, /超过单节上限 150000/],
  ];
  for (const [label, body, re] of bads) {
    assertArchiveError(() => saveArchive(cfg, body), label, re);
    noWrite(label);
  }
  // 合并后总上限 >220000（每节均 ≤150000）：两节分别 150000 + 70001 = 220001
  assertArchiveError(() => saveArchive(cfg, { id: 'p1', sections: { worldview: '甲'.repeat(SECTION_LIMIT), research: '乙'.repeat(TOTAL_LIMIT - SECTION_LIMIT + 1) } }), '总上限 220001', /总内容超过上限 220000/);
  noWrite('总上限 220001');
  // 多节总和超限（4 节各 60000 = 240000）
  assertArchiveError(() => saveArchive(cfg, { id: 'p1', sections: { worldview: 'a'.repeat(60000), systems: 'b'.repeat(60000), characters: 'c'.repeat(60000), outline: 'd'.repeat(60000) } }), '四节 240000', /总内容超过上限 220000/);
  noWrite('四节 240000');

  // 边界合法：单节 150000（其余 seed 原会超总限，因此显式把其它会带入的 seed 节清空覆盖）
  const one = saveArchive(cfg, { id: 'p1', sections: { worldview: '甲'.repeat(SECTION_LIMIT), characters: '', outline: '', style: '', research: '' } });
  assert.equal(one.archive.sections.worldview.length, SECTION_LIMIT);
  assert.equal(one.archive.sections.characters, '');
  const totalAfterOne = Object.values(one.archive.sections).reduce((n, s) => n + s.length, 0);
  assert.equal(totalAfterOne, SECTION_LIMIT);
  // 再加 research 70000 → 总计 220000 恰好合法
  const two = saveArchive(cfg, { id: 'p1', sections: { research: '乙'.repeat(TOTAL_LIMIT - SECTION_LIMIT) } });
  assert.equal(two.archive.sections.worldview.length, SECTION_LIMIT);
  assert.equal(two.archive.sections.research.length, TOTAL_LIMIT - SECTION_LIMIT);
  assert.equal(Object.values(two.archive.sections).reduce((n, s) => n + s.length, 0), TOTAL_LIMIT);
  assert.deepEqual(readJson(path.join(dir, 'archive.json')), two.archive);
  // 已有总 220000，再在其它节加 1 字符 → 400，不改 archive.json/.bak
  const before = fs.readFileSync(path.join(dir, 'archive.json'));
  const bakBefore = fs.readFileSync(path.join(dir, 'archive.json.bak'));
  assertArchiveError(() => saveArchive(cfg, { id: 'p1', sections: { ledger: 'x' } }), '已有 220000 再加 1', /总内容超过上限 220000/);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'archive.json')), before);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'archive.json.bak')), bakBefore);
  assert.equal(readJson(path.join(dir, 'archive.json')).sections.ledger, '');
  // 减少某个节后即可再加
  const reduced = saveArchive(cfg, { id: 'p1', sections: { worldview: '甲'.repeat(1000), ledger: 'xA' + 'x'.repeat(TOTAL_LIMIT - 1000 - 70000 - 2) } });
  assert.equal(Object.values(reduced.archive.sections).reduce((n, s) => n + s.length, 0), TOTAL_LIMIT);
  assert.equal(reduced.archive.sections.ledger.length, TOTAL_LIMIT - 1000 - 70000);
});

// ================================================================ 4. 损坏 archive.json → 409 ARCHIVE_UNREADABLE（不 seed、不覆盖）

test('archive.json 已存在但损坏/不合规：getArchive 与 saveArchive 都 409 ARCHIVE_UNREADABLE，绝不静默 seed 或覆盖损坏文件、不建 .bak；合法但缺节的存档宽容补空并可按 archive 内容继续保存', (t) => {
  const goodSections = emptyArchiveSections();
  goodSections.worldview = '现存内容';
  const cases = [
    ['非法 JSON', '{ this is not json'],
    ['空文件', ''],
    ['顶层 null', 'null'],
    ['顶层数组', '[]'],
    ['顶层字符串', '"x"'],
    ['顶层数字', '1'],
    ['缺 sections', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '' })],
    ['sections 是数组', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: [] })],
    ['sections 是 null', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: null })],
    ['未知 section 键', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: { ...goodSections, evil: 'x' } })],
    ['节值非字符串', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: { ...goodSections, worldview: 123 } })],
    ['节值为 null', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: { ...goodSections, systems: null } })],
    ['节值超单节', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: { ...goodSections, worldview: '字'.repeat(SECTION_LIMIT + 1) } })],
    ['总内容超上限', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: { ...goodSections, worldview: '甲'.repeat(SECTION_LIMIT), research: '乙'.repeat(TOTAL_LIMIT - SECTION_LIMIT + 1) } })],
    ['id 不符', JSON.stringify({ schemaVersion: 1, id: 'other', updatedAt: '', sections: goodSections })],
    ['缺 id', JSON.stringify({ schemaVersion: 1, updatedAt: '', sections: goodSections })],
    ['schemaVersion 为 2', JSON.stringify({ schemaVersion: 2, id: 'p1', updatedAt: '', sections: goodSections })],
    ['缺 schemaVersion', JSON.stringify({ id: 'p1', updatedAt: '', sections: goodSections })],
    ['updatedAt 非字符串', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: 123, sections: goodSections })],
    ['顶层未知字段', JSON.stringify({ schemaVersion: 1, id: 'p1', updatedAt: '', sections: goodSections, extra: 1 })],
  ];
  for (let i = 0; i < cases.length; i++) {
    const [label, rawText] = cases[i];
    const root = tmpRoot(t);
    const dir = makeProject(root, 'p1', seedFiles());
    const file = path.join(dir, 'archive.json');
    writeText(file, rawText);
    const raw = fs.readFileSync(file);
    assertUnreadable(() => getArchive(cfgOf(root), 'p1'), label + ' GET');
    assertUnreadable(() => saveArchive(cfgOf(root), { id: 'p1', sections: { worldview: '尝试覆盖' } }), label + ' SAVE');
    assert.deepEqual(fs.readFileSync(file), raw, label + '：损坏文件保持原样供人工恢复');
    assert.equal(fs.existsSync(file + '.bak'), false, label + '：不得创建 .bak/覆盖');
    assert.equal(fs.existsSync(path.join(dir, 'meta.json')), true);
  }
  // 合法但缺部分节（手工存档）→ 缺节按空串读取（seeded:false），保存后补全 8 节
  {
    const root = tmpRoot(t);
    const dir = makeProject(root, 'p1', seedFiles());
    const file = path.join(dir, 'archive.json');
    writeJson(file, { schemaVersion: 1, id: 'p1', updatedAt: '2026-12-20T00:00:00.000Z', sections: { worldview: '只存了世界观', ledger: '只存了账本' } });
    const r = getArchive(cfgOf(root), 'p1');
    assert.equal(r.seeded, false);
    assert.deepEqual(r.archive.sections, { worldview: '只存了世界观', systems: '', characters: '', outline: '', chapters: '', style: '', ledger: '只存了账本', research: '' });
    assert.equal(r.archive.updatedAt, '2026-12-20T00:00:00.000Z');
    assert.deepEqual(readJson(file).sections, { worldview: '只存了世界观', ledger: '只存了账本' }, 'GET 不改写文件');
    const saved = saveArchive(cfgOf(root), { id: 'p1', sections: { research: '补充研究' } });
    assert.equal(saved.archive.sections.research, '补充研究');
    assert.equal(saved.archive.sections.worldview, '只存了世界观');
    assert.equal(saved.archive.sections.ledger, '只存了账本');
    assert.deepEqual(Object.keys(readJson(file).sections), [...ARCHIVE_SECTIONS]);
    assert.equal(fs.existsSync(file + '.bak'), true);
    assert.deepEqual(readJson(file + '.bak').sections, { worldview: '只存了世界观', ledger: '只存了账本' });
  }
});

// ================================================================ 5. HTTP

function mount(ctxRoot) {
  const routes = new Map();
  const labels = [];
  const disposers = [];
  const ctx = {
    effect(fn, label) { labels.push(label); const d = fn(); if (typeof d === 'function') disposers.push(d); return d; },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } },
  };
  apply(ctx, { dataRoot: ctxRoot }, { probeVaultAvailable: async () => false });
  return { routes, labels, dispose() { while (disposers.length) { try { disposers.pop()(); } catch { /* ignore */ } } } };
}
function makeReq({ method = 'GET', body, headers = {}, url = '/' } = {}) {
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
  req.url = url;
  req.headers = {};
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) req.headers[k.toLowerCase()] = v;
  return req;
}
function makeRes() {
  return {
    statusCode: 0, headers: {}, body: '', headersSent: false,
    writeHead(status, headers) {
      this.statusCode = status; this.headers = {};
      for (const [k, v] of Object.entries(headers || {})) this.headers[k.toLowerCase()] = v;
      this.headersSent = true;
      return this;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      return this;
    },
  };
}
async function call(route, opts = {}) {
  const req = makeReq(opts);
  const res = makeRes();
  await route.handler(req, res);
  let json = null;
  try { json = JSON.parse(res.body); } catch { /* ignore */ }
  return { status: res.statusCode, headers: res.headers, json, raw: res.body };
}
const HOST = '127.0.0.1:57604';
function trusted(extra = {}) {
  return { host: HOST, origin: 'http://' + HOST, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-novel-studio': '1', ...extra };
}

test('HTTP 路由：GET /books/archive?id=（默认 auth required；缺/非法 id 400、未知项目 404、缺失时只读 seed 不写盘）；POST /books/archive/save（200 落盘/重读、405/403/413/400/404/409、防伪与 JSON 校验）；GET /state 不返回大档案；路由/标签顺序', async (t) => {
  const root = tmpRoot(t);
  const files = seedFiles();
  const dir = makeProject(root, 'trial01', files);
  makeProject(root, 'empty02', {}, { meta: false });
  const m = mount(root);
  t.after(() => m.dispose());
  const getRoute = m.routes.get(BASE + '/books/archive');
  const saveRoute = m.routes.get(BASE + '/books/archive/save');
  const stateRoute = m.routes.get(BASE + '/state');
  assert.ok(getRoute && saveRoute && stateRoute);
  // 路由注册/标签顺序（在 /books/save 之后）
  assert.equal(getRoute.kind, 'exact');
  assert.equal(getRoute.auth, undefined);
  assert.equal(saveRoute.kind, 'exact');
  assert.equal(saveRoute.auth, undefined);
  assert.equal(m.routes.size, 15);
  const idxSave = m.labels.indexOf('novel-studio: /books/save');
  assert.equal(m.labels[idxSave + 1], 'novel-studio: /books/archive');
  assert.equal(m.labels[idxSave + 2], 'novel-studio: /books/archive/save');
  assert.equal(m.labels[idxSave + 3], 'novel-studio: /accounts/save');

  // GET：方法错误 405 allow GET；缺 id/空 id 400；未知项目 404；seed 内容；不写盘不建 .bak
  assert.equal((await call(getRoute, { method: 'POST', headers: trusted(), body: { id: 'trial01', sections: {} } })).status, 405);
  assert.equal((await call(getRoute, { method: 'POST', headers: trusted(), body: {} })).headers['allow'], 'GET');
  for (const url of ['/novel-studio/api/books/archive', '/novel-studio/api/books/archive?', '/novel-studio/api/books/archive?id=']) {
    const r = await call(getRoute, { method: 'GET', url });
    assert.equal(r.status, 400, url);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error.code, 'INVALID_ID');
    assert.equal(typeof r.json.error.message, 'string');
  }
  for (const url of ['/novel-studio/api/books/archive?id=../trial01', '/novel-studio/api/books/archive?id=TRIAL01', '/novel-studio/api/books/archive?id=a%20b']) {
    const r = await call(getRoute, { method: 'GET', url });
    assert.equal(r.status, 400, url);
    assert.equal(r.json.error.code, 'INVALID_ID');
  }
  const nf = await call(getRoute, { method: 'GET', url: '/novel-studio/api/books/archive?id=nope99' });
  assert.equal(nf.status, 404);
  assert.equal(nf.json.error.code, 'BOOK_NOT_FOUND');
  const g0 = await call(getRoute, { method: 'GET', url: '/novel-studio/api/books/archive?id=trial01' });
  assert.equal(g0.status, 200);
  assert.equal(g0.headers['cache-control'], 'no-store');
  for (const k of Object.keys(g0.headers)) assert.ok(!/^access-control-/i.test(k), '不得有 CORS 头');
  assert.equal(g0.json.ok, true);
  assert.equal(g0.json.seeded, true);
  assert.equal(g0.json.archive.id, 'trial01');
  assert.equal(g0.json.archive.schemaVersion, 1);
  assert.equal(g0.json.archive.updatedAt, '');
  assert.equal(g0.json.archive.sections.worldview, files['bible/world.md']);
  assert.equal(g0.json.archive.sections.characters, files['bible/characters.md']);
  assert.equal(g0.json.archive.sections.outline, files['outlines/vol01-outline.md']);
  assert.equal(g0.json.archive.sections.style, files['bible/style-v2.1.md']);
  assert.equal(g0.json.archive.sections.research, files['research/target-analysis.md']);
  assert.equal(fs.existsSync(path.join(dir, 'archive.json')), false, 'GET 不得写 archive.json');
  assert.equal(fs.existsSync(path.join(dir, 'archive.json.bak')), false);
  const gEmpty = await call(getRoute, { method: 'GET', url: '/novel-studio/api/books/archive?id=empty02' });
  assert.equal(gEmpty.status, 200);
  assert.equal(gEmpty.json.seeded, true);
  assert.deepEqual(gEmpty.json.archive.sections, emptyArchiveSections());
  assert.equal(fs.existsSync(path.join(root, 'projects', 'empty02', 'archive.json')), false);
  // GET /state 不返回大档案（不含 seed 内容 sentinel / archive 字段）
  const st = await call(stateRoute, { method: 'GET' });
  assert.equal(st.status, 200);
  assert.equal('archive' in st.json, false);
  assert.ok(!JSON.stringify(st.json).includes('完全虚构的示例世界观'), 'GET /state 不应内联档案内容');
  assert.ok(!JSON.stringify(st.json.books).includes('"archive"'));

  // POST：方法/防伪/JSON 校验
  assert.equal((await call(saveRoute, { method: 'GET' })).status, 405);
  assert.equal((await call(saveRoute, { method: 'GET' })).headers['allow'], 'POST');
  for (const headers of [{}, { host: HOST, origin: 'http://' + HOST, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, trusted({ 'x-novel-studio': '0' }), trusted({ origin: 'https://evil.example' }), trusted({ 'sec-fetch-site': 'cross-site' }), trusted({ 'content-type': 'text/plain' })]) {
    const r = await call(saveRoute, { method: 'POST', headers, body: { id: 'trial01', sections: { worldview: '不应写入' } } });
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.equal(r.json.error.code, 'FORBIDDEN');
  }
  assert.equal((await call(saveRoute, { method: 'POST', headers: trusted(), body: '{bad' })).json.error.code, 'INVALID_JSON');
  assert.equal((await call(saveRoute, { method: 'POST', headers: trusted(), body: 'null' })).json.error.code, 'INVALID_BODY');
  assert.equal((await call(saveRoute, { method: 'POST', headers: trusted(), body: '[]' })).status, 400);
  const big = await call(saveRoute, { method: 'POST', headers: trusted(), body: JSON.stringify({ id: 'trial01', sections: { worldview: 'a'.repeat(MAX_BODY_BYTES) } }) });
  assert.equal(big.status, 413);
  assert.equal(big.json.error.code, 'BODY_TOO_LARGE');
  assert.equal(fs.existsSync(path.join(dir, 'archive.json')), false, '上述失败不得写入');

  // POST 合法保存（部分 sections，含中文/换行）
  const body = { id: 'trial01', sections: { worldview: '# 世界观\n\n通过 HTTP 保存。', systems: '规则体系 v1', ledger: '伏笔账本' } };
  const saved = await call(saveRoute, { method: 'POST', headers: trusted(), body });
  assert.equal(saved.status, 200, saved.raw.slice(0, 300));
  assert.equal(saved.headers['cache-control'], 'no-store');
  for (const k of Object.keys(saved.headers)) assert.ok(!/^access-control-/i.test(k));
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.seeded, false);
  assert.equal(saved.json.archive.id, 'trial01');
  assert.equal(saved.json.archive.sections.worldview, body.sections.worldview);
  assert.equal(saved.json.archive.sections.systems, '规则体系 v1');
  assert.equal(saved.json.archive.sections.ledger, '伏笔账本');
  assert.equal(saved.json.archive.sections.characters, files['bible/characters.md']);
  assert.equal(saved.json.archive.sections.outline, files['outlines/vol01-outline.md']);
  assert.equal(saved.json.archive.sections.style, files['bible/style-v2.1.md']);
  assert.equal(saved.json.archive.sections.research, files['research/target-analysis.md']);
  assert.ok(!Number.isNaN(Date.parse(saved.json.archive.updatedAt)));
  assert.deepEqual(readJson(path.join(dir, 'archive.json')), saved.json.archive);
  // GET 重读：seeded:false、内容一致
  const g1 = await call(getRoute, { method: 'GET', url: '/novel-studio/api/books/archive?id=trial01' });
  assert.equal(g1.status, 200);
  assert.equal(g1.json.seeded, false);
  assert.deepEqual(g1.json.archive, saved.json.archive);

  // POST 校验失败：未知键/非字符串/超限 → 400 INVALID_ARCHIVE，不改盘
  const rawAfterSave = fs.readFileSync(path.join(dir, 'archive.json'));
  for (const badBody of [
    { id: 'trial01', sections: { evil: 'x' } },
    { id: 'trial01', sections: { worldview: 1 } },
    { id: 'trial01', sections: { worldview: 'a'.repeat(SECTION_LIMIT + 1) } },
    { id: 'trial01', sections: { worldview: 'a'.repeat(150000), research: 'b'.repeat(70001) } },
    { id: 'trial01', sections: null },
    { id: 'trial01' },
    { id: 'trial01', sections: {}, extra: 1 },
  ]) {
    const r = await call(saveRoute, { method: 'POST', headers: trusted(), body: badBody });
    assert.equal(r.status, 400, JSON.stringify(badBody).slice(0, 80));
    assert.equal(r.json.error.code, 'INVALID_ARCHIVE');
    assert.match(r.json.error.message, /[\u4e00-\u9fff]/);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'archive.json')), rawAfterSave, '失败不得改写 archive.json');
  }
  // POST 未知项目 404、非法 id 400
  const p404 = await call(saveRoute, { method: 'POST', headers: trusted(), body: { id: 'nope99', sections: {} } });
  assert.equal(p404.status, 404);
  assert.equal(p404.json.error.code, 'BOOK_NOT_FOUND');
  const p400 = await call(saveRoute, { method: 'POST', headers: trusted(), body: { id: '../trial01', sections: {} } });
  assert.equal(p400.status, 400);
  assert.equal(p400.json.error.code, 'INVALID_ID');

  // 损坏 archive.json：HTTP GET 与 POST 均 409 ARCHIVE_UNREADABLE，保持损坏文件原样
  const corruptDir = makeProject(root, 'corrupt01', seedFiles());
  const corruptFile = path.join(corruptDir, 'archive.json');
  writeText(corruptFile, '{broken');
  const corruptGet = await call(getRoute, { method: 'GET', url: '/novel-studio/api/books/archive?id=corrupt01' });
  assert.equal(corruptGet.status, 409);
  assert.equal(corruptGet.json.error.code, 'ARCHIVE_UNREADABLE');
  assert.equal(corruptGet.json.ok, false);
  const corruptPost = await call(saveRoute, { method: 'POST', headers: trusted(), body: { id: 'corrupt01', sections: { worldview: '尝试覆盖' } } });
  assert.equal(corruptPost.status, 409);
  assert.equal(corruptPost.json.error.code, 'ARCHIVE_UNREADABLE');
  assert.equal(fs.readFileSync(corruptFile, 'utf8'), '{broken');
  assert.equal(fs.existsSync(corruptFile + '.bak'), false);
});
