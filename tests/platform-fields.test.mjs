// tests/platform-fields.test.mjs —— 作品信息对齐番茄上传平台（meta 新字段）：默认/读取容错/严格保存/合并/HTTP
// 仅使用 %TEMP% 临时 dataRoot；不读写真实数据、不安装、不重启、不启动浏览器。
// 开源版：首个回填用例显式开启「可选演示 seed」（NOVEL_STUDIO_SEED_DEMO=1）；默认关闭时的通用行为见 portability.test.mjs。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import * as store from '../lib/store.js';
import { apply, BASE } from '../index.js';

process.env.NOVEL_STUDIO_SEED_DEMO = '1';
delete process.env.NOVEL_STUDIO_DATA_ROOT;

const DEFAULT_READING = { main: '', theme: [], role: [], plot: [] };
const DEFAULT_CONTENT = { plot: [], emotion: [], persona: [], worldview: [] };

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-platform-test-'));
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

/** 合法旧版 meta（不含任何平台对齐新字段；title 可故意很长以测试旧数据兼容）。 */
function legacyMeta(id, over = {}) {
  return {
    schemaVersion: 1,
    id,
    title: '旧书测试标题（旧版超长书名不应因新版前端提示 15 字而被读崩或改写）',
    penName: '旧笔名',
    status: '试写',
    genreTags: ['旧标签甲', '旧标签乙'],
    synopsis: '旧简介',
    progress: { writtenChapters: 2, wordCount: null, note: '旧进度备注' },
    referenceBooks: [],
    uploadPlatforms: [],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...over,
  };
}
function writeLegacy(root, id = 'old01', over = {}) {
  const file = path.join(root, 'projects', id, 'meta.json');
  writeJson(file, legacyMeta(id, over));
  return { file, raw: fs.readFileSync(file) };
}

function assertPlatformError(fn, label, msgRe) {
  let caught = null;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, label + '：应抛出错误');
  assert.ok(caught instanceof store.StudioError, label + '：应为 StudioError，实际 ' + caught);
  assert.equal(caught.status, 400, label + '：HTTP 400');
  assert.equal(caught.code, 'INVALID_PLATFORM_FIELDS', label + '：错误码（实际 ' + caught.code + '）');
  assert.equal(typeof caught.message, 'string', label);
  assert.ok(caught.message.length > 0 && caught.message.length < 300, label + '：消息长度');
  assert.match(caught.message, /[\u4e00-\u9fff]/, label + '：中文消息');
  if (msgRe) assert.match(caught.message, msgRe, label + '：消息定位');
  return caught;
}

// ================================================================ 1. 默认值 / 回填

test('默认值：新字段默认精确（targetReader/signMode 空串、protagonists []、readingTags/contentTags 默认对象）、LIMITS.synopsis=500、LIMITS.title 仍 120 兼容旧数据；seed 与通用回填均带默认', (t) => {
  assert.deepEqual(store.TARGET_READERS, ['', '男频', '女频']);
  assert.deepEqual(store.SIGN_MODES, ['', '连载', '半连载', '完本']);
  assert.deepEqual(store.DEFAULT_READING_TAGS, DEFAULT_READING);
  assert.deepEqual(store.DEFAULT_CONTENT_TAGS, DEFAULT_CONTENT);
  assert.ok(Object.isFrozen(store.DEFAULT_READING_TAGS) && Object.isFrozen(store.DEFAULT_READING_TAGS.theme));
  assert.ok(Object.isFrozen(store.DEFAULT_CONTENT_TAGS) && Object.isFrozen(store.DEFAULT_CONTENT_TAGS.worldview));
  assert.equal(store.LIMITS.synopsis, 500);
  assert.equal(store.LIMITS.title, 120, 'title 上限保持旧值 120（15 字仅前端提示/编辑约束，不因旧长书名读崩）');
  assert.equal(store.LIMITS.protagonists, 2);
  assert.equal(store.LIMITS.protagonist, 5);
  assert.equal(store.LIMITS.platformTag, 30);

  const seed = store.buildDemoSeed();
  assert.equal(seed.targetReader, '');
  assert.equal(seed.signMode, '');
  assert.deepEqual(seed.protagonists, []);
  assert.deepEqual(seed.readingTags, DEFAULT_READING);
  assert.deepEqual(seed.contentTags, DEFAULT_CONTENT);
  assert.equal(seed.synopsis, '');
  // 每次返回全新对象/数组，修改不污染下一次默认
  seed.protagonists.push('甲');
  seed.readingTags.theme.push('x');
  seed.contentTags.plot.push('y');
  const seed2 = store.buildDemoSeed();
  assert.deepEqual(seed2.protagonists, []);
  assert.deepEqual(seed2.readingTags, DEFAULT_READING);
  assert.deepEqual(seed2.contentTags, DEFAULT_CONTENT);
  assert.deepEqual(store.DEFAULT_READING_TAGS, DEFAULT_READING);
  assert.deepEqual(store.DEFAULT_CONTENT_TAGS, DEFAULT_CONTENT);

  // 回填：trial01 专用 seed 与通用发现新写的 meta 都包含默认字段
  const root = tmpRoot(t);
  writeText(path.join(root, 'projects', 'trial01', 'proposals', 'original-pitch.md'), '# 原创立项书｜《星灯照夜》（暂定名）\n');
  writeText(path.join(root, 'projects', 'gen01', 'proposals', 'original-pitch.md'), '# 原创立项书｜《通用新书夹具》\n');
  const res = store.ensureBackfill(cfgOf(root));
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.created.sort(), ['gen01', 'trial01']);
  for (const id of ['trial01', 'gen01']) {
    const meta = readJson(path.join(root, 'projects', id, 'meta.json'));
    assert.equal(meta.targetReader, '', id);
    assert.equal(meta.signMode, '', id);
    assert.deepEqual(meta.protagonists, [], id);
    assert.deepEqual(meta.readingTags, DEFAULT_READING, id);
    assert.deepEqual(meta.contentTags, DEFAULT_CONTENT, id);
    assert.equal(meta.synopsis, '', id);
  }
  assert.deepEqual(readJson(path.join(root, 'projects', 'trial01', 'meta.json')), store.buildDemoSeed());
  assert.deepEqual(store.discoverBooks(cfgOf(root)).map((b) => b.id).sort(), ['gen01', 'trial01']);
});

// ================================================================ 2. 旧 meta 兼容（缺省默认、不写盘、长书名/长旧简介不崩）

test('旧 meta（无新字段、长书名>15字、旧 synopsis>500）读取：补默认新字段且不改盘；title 仍只读、LIMITS.title=120；旧 genreTags 保留；保存其它字段不丢/不改旧 title、长旧 synopsis 不导致崩溃', (t) => {
  const root = tmpRoot(t);
  const longSynopsis = '旧长简介'.repeat(150); // 600 字符 > 新上限 500（旧数据读兼容）
  const longTitle = '这是一本旧版保存的非常非常长的书名超过十五个字也不应该读崩';
  assert.ok([...longTitle].length > 15);
  const { file, raw } = writeLegacy(root, 'old01', { title: longTitle, synopsis: longSynopsis, genreTags: ['古风世情', '旧分类'] });
  const cfg = cfgOf(root);
  const filesBefore = relFiles(root);

  const b = store.discoverBooks(cfg)[0];
  assert.equal(b.id, 'old01');
  assert.equal(b.title, longTitle, '旧长书名读取原样保留（不截断）');
  assert.equal(b.synopsis, longSynopsis, '旧长简介读取原样保留');
  assert.deepEqual(b.genreTags, ['古风世情', '旧分类'], '旧 genreTags 保留');
  assert.equal(b.targetReader, '');
  assert.equal(b.signMode, '');
  assert.deepEqual(b.protagonists, []);
  assert.deepEqual(b.readingTags, DEFAULT_READING);
  assert.deepEqual(b.contentTags, DEFAULT_CONTENT);
  const st = store.getPublicState(cfg, { vaultAvailable: false, entries: {} });
  assert.equal(st.books[0].title, longTitle);
  assert.deepEqual(st.books[0].readingTags, DEFAULT_READING);
  assert.deepEqual(st.books[0].contentTags, DEFAULT_CONTENT);
  assert.deepEqual(store.normalizeStoredMeta('old01', readJson(file)).protagonists, []);
  // 读取/GET state/backfill 不改盘、不建 .bak、不生成 archive.json
  assert.deepEqual(store.ensureBackfill(cfg).created, []);
  assert.deepEqual(fs.readFileSync(file), raw);
  assert.equal(fs.existsSync(file + '.bak'), false);
  assert.deepEqual(relFiles(root), filesBefore);

  // title 仍只读（不开放改写，不因 15 字提示破坏旧数据）；penName 行为不变
  assert.throws(() => store.saveBook(cfg, { id: 'old01', patch: { title: '新书名' } }), (e) => e.status === 400 && e.code === 'FIELD_READONLY');
  // 保存其它字段：长旧 title/synopsis 不被改写/截断，新默认字段写回磁盘
  const saved = store.saveBook(cfg, { id: 'old01', patch: { penName: '新笔名' } });
  assert.equal(saved.title, longTitle);
  assert.equal(saved.synopsis, longSynopsis);
  assert.equal(saved.penName, '新笔名');
  assert.equal(saved.targetReader, '');
  assert.deepEqual(saved.protagonists, []);
  assert.deepEqual(saved.readingTags, DEFAULT_READING);
  const disk = readJson(file);
  assert.equal(disk.title, longTitle);
  assert.equal(disk.synopsis, longSynopsis);
  assert.deepEqual(disk.readingTags, DEFAULT_READING);
  assert.deepEqual(disk.contentTags, DEFAULT_CONTENT);
  assert.deepEqual(readJson(file + '.bak'), legacyMeta('old01', { title: longTitle, synopsis: longSynopsis, genreTags: ['古风世情', '旧分类'] }));
  // 新建书名长于 15 字仍可（title 保存只读，且 LIMITS.title 未缩到 15）
  assert.equal(store.LIMITS.title, 120);
});

// ================================================================ 3. 合法保存 / 整值替换 / 回读 / 其它 patch 不丢

test('saveBook 平台字段：合法值 trim/去重/上限内保存并写回，重读 discoverBooks/getPublicState 一致；readingTags/contentTags/protagonists 整值替换（缺省子键归默认）；空对象/空数组合法；其它 patch 不丢', (t) => {
  const root = tmpRoot(t);
  const { file, raw } = writeLegacy(root, 'old01');
  const cfg = cfgOf(root);
  const patch = {
    targetReader: '女频',
    signMode: '半连载',
    protagonists: [' 林小满 ', '陆知远', '林小满', ' 陆知远  '], // 去重去空白 → 2 个
    readingTags: {
      main: ' 古言探案 ',
      theme: ['古代权谋', ' 古代言情 ', '古代权谋'],
      role: [' 团宠 '],
      plot: ['破案', '今穿古', '破案'],
    },
    contentTags: {
      plot: ['权谋', '破案', '无后宫', '今穿古', '权谋'],
      emotion: ['甜宠', '双向奔赴'],
      persona: ['双强', '团宠', '马甲', '群像', '双强'],
      worldview: ['古代架空'],
    },
    synopsis: '简'.repeat(500), // 新上限恰好 500
  };
  const saved = store.saveBook(cfg, { id: 'old01', patch });
  assert.equal(saved.targetReader, '女频');
  assert.equal(saved.signMode, '半连载');
  assert.deepEqual(saved.protagonists, ['林小满', '陆知远']);
  assert.deepEqual(saved.readingTags, {
    main: '古言探案',
    theme: ['古代权谋', '古代言情'],
    role: ['团宠'],
    plot: ['破案', '今穿古'],
  });
  assert.deepEqual(saved.contentTags, {
    plot: ['权谋', '破案', '无后宫', '今穿古'],
    emotion: ['甜宠', '双向奔赴'],
    persona: ['双强', '团宠', '马甲', '群像'],
    worldview: ['古代架空'],
  });
  assert.equal(saved.synopsis.length, 500);
  assert.equal(saved.penName, '旧笔名');
  assert.deepEqual(saved.genreTags, ['旧标签甲', '旧标签乙'], '未传 genreTags 保留旧值');
  assert.equal(saved.title, legacyMeta('old01').title);
  assert.notEqual(saved.updatedAt, '2026-12-20T00:00:00.000Z');
  assert.ok(!Number.isNaN(Date.parse(saved.updatedAt)));
  const disk = readJson(file);
  assert.deepEqual(disk, saved);
  assert.deepEqual(fs.readFileSync(file + '.bak'), raw);
  assert.deepEqual(store.discoverBooks(cfg)[0], saved);
  assert.deepEqual(store.getPublicState(cfg, {}).books[0], saved);

  // 非字符串/含空白/未知键已在上例之外；整值替换语义：
  // readingTags 只传 main → theme/role/plot 归默认 []（不保留旧值）；contentTags {} → 全默认；protagonists [] → 清空
  const r1 = store.saveBook(cfg, { id: 'old01', patch: { readingTags: { main: ' 新主分类 ' } } });
  assert.deepEqual(r1.readingTags, { main: '新主分类', theme: [], role: [], plot: [] });
  assert.deepEqual(r1.contentTags, saved.contentTags, '未传 contentTags 保留');
  assert.deepEqual(r1.protagonists, saved.protagonists);
  const r2 = store.saveBook(cfg, { id: 'old01', patch: { contentTags: {} } });
  assert.deepEqual(r2.contentTags, DEFAULT_CONTENT);
  assert.deepEqual(r2.readingTags, r1.readingTags, '未传 readingTags 保留');
  const r3 = store.saveBook(cfg, { id: 'old01', patch: { readingTags: {} } });
  assert.deepEqual(r3.readingTags, DEFAULT_READING);
  assert.deepEqual(r3.contentTags, DEFAULT_CONTENT);
  const r4 = store.saveBook(cfg, { id: 'old01', patch: { protagonists: [] } });
  assert.deepEqual(r4.protagonists, []);
  // 允许回填空串/空组/去重后在上限内
  const r5 = store.saveBook(cfg, { id: 'old01', patch: { targetReader: '男频', signMode: '完本', protagonists: ['甲甲甲甲甲'], readingTags: { main: '', theme: [], role: ['甲乙丙丁戊'], plot: ['甲', '甲', '乙'] }, contentTags: { plot: ['一', '二', '三', '四', '一'], emotion: [], persona: [], worldview: [] } } });
  assert.equal(r5.targetReader, '男频');
  assert.equal(r5.signMode, '完本');
  assert.deepEqual(r5.protagonists, ['甲甲甲甲甲'], '5 字符边界合法');
  assert.deepEqual(r5.readingTags, { main: '', theme: [], role: ['甲乙丙丁戊'], plot: ['甲', '乙'] }, '30 字符边界合法、去重');
  assert.deepEqual(r5.contentTags, { plot: ['一', '二', '三', '四'], emotion: [], persona: [], worldview: [] }, 'plot 上限 4 去重后合法');
  assert.equal(r5.targetReader, '男频');
  const r6 = store.saveBook(cfg, { id: 'old01', patch: { targetReader: '女频', signMode: '连载', protagonists: ['甲'], readingTags: { main: '甲'.repeat(30) }, contentTags: { emotion: ['甲', '乙'], persona: ['一', '二', '三', '四'], worldview: ['世'] } } });
  assert.equal(r6.targetReader, '女频');
  assert.equal(r6.signMode, '连载');
  assert.deepEqual(r6.protagonists, ['甲']);
  assert.equal(r6.readingTags.main.length, 30);
  assert.equal(r6.targetReader, '女频');
  assert.deepEqual(r6.contentTags.emotion, ['甲', '乙']);
  assert.deepEqual(r6.contentTags.persona, ['一', '二', '三', '四']);
  assert.deepEqual(r6.contentTags.worldview, ['世']);
  assert.deepEqual(store.discoverBooks(cfg)[0], r6);

  // 其它 patch（笔名/状态/旧 genreTags/简介/进度/参考书/上传平台/schedule）不丢新字段
  const r7 = store.saveBook(cfg, { id: 'old01', patch: { penName: '改笔名', status: '连载中', genreTags: ['新分类A', '新分类B'], synopsis: '短简介', progress: { writtenChapters: 10 }, schedule: { write: { enabled: true, days: [1, 3], time: '08:00' } } } });
  assert.equal(r7.targetReader, '女频');
  assert.equal(r7.signMode, '连载');
  assert.deepEqual(r7.protagonists, ['甲']);
  assert.deepEqual(r7.readingTags, r6.readingTags);
  assert.deepEqual(r7.contentTags, r6.contentTags);
  assert.deepEqual(r7.genreTags, ['新分类A', '新分类B'], '旧 genreTags patch 仍支持');
  assert.deepEqual(r7.schedule.write, { enabled: true, days: [1, 3], time: '08:00' });
  // 再改平台字段不丢 schedule/genreTags
  const r8 = store.saveBook(cfg, { id: 'old01', patch: { targetReader: '', signMode: '', protagonists: ['新主角'] } });
  assert.equal(r8.targetReader, '');
  assert.equal(r8.signMode, '');
  assert.deepEqual(r8.protagonists, ['新主角']);
  assert.deepEqual(r8.genreTags, ['新分类A', '新分类B']);
  assert.deepEqual(r8.schedule, r7.schedule);
  assert.deepEqual(readJson(file), r8);
});

// ================================================================ 4. 已存字段损坏读取容错（逐字段回退默认，整本仍可读）

test('已存平台字段损坏/部分合法：逐个字段容错归一化（坏字段回退默认、其它合法字段保留、整本 meta 仍可读、不改盘）；坏字段在下次保存时写回规范默认', (t) => {
  const badCases = [
    ['targetReader 非法', { targetReader: '其他' }, 'targetReader', ''],
    ['targetReader 非字符串', { targetReader: 1 }, 'targetReader', ''],
    ['signMode 非法', { signMode: '连载中' }, 'signMode', ''],
    ['signMode null', { signMode: null }, 'signMode', ''],
    ['protagonists 非数组', { protagonists: '甲乙' }, 'protagonists', []],
    ['protagonists 超 2 个', { protagonists: ['甲', '乙', '丙'] }, 'protagonists', []],
    ['protagonists 单项超 5 字', { protagonists: ['一二三四五六'] }, 'protagonists', []],
    ['protagonists 含空白项', { protagonists: ['甲', '   '] }, 'protagonists', []],
    ['protagonists 非字符串项', { protagonists: [1] }, 'protagonists', []],
    ['readingTags 非对象', { readingTags: [] }, 'readingTags', DEFAULT_READING],
    ['readingTags null', { readingTags: null }, 'readingTags', DEFAULT_READING],
    ['readingTags 未知键', { readingTags: { main: '古言', genre: ['x'] } }, 'readingTags', DEFAULT_READING],
    ['readingTags main 超 30', { readingTags: { main: '甲'.repeat(31) } }, 'readingTags', DEFAULT_READING],
    ['readingTags main 非字符串', { readingTags: { main: 123 } }, 'readingTags', DEFAULT_READING],
    ['readingTags theme 超 2', { readingTags: { theme: ['甲', '乙', '丙'] } }, 'readingTags', DEFAULT_READING],
    ['readingTags theme 空项', { readingTags: { theme: [''] } }, 'readingTags', DEFAULT_READING],
    ['readingTags theme 非数组', { readingTags: { theme: '甲' } }, 'readingTags', DEFAULT_READING],
    ['readingTags theme 超长', { readingTags: { theme: ['甲'.repeat(31)] } }, 'readingTags', DEFAULT_READING],
    ['readingTags role 非字符串项', { readingTags: { role: [1] } }, 'readingTags', DEFAULT_READING],
    ['readingTags plot 超 2', { readingTags: { plot: ['甲', '乙', '丙'] } }, 'readingTags', DEFAULT_READING],
    ['contentTags 非对象', { contentTags: 'x' }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags 未知键', { contentTags: { plot: ['甲'], other: [] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags plot 超 4', { contentTags: { plot: ['1', '2', '3', '4', '5'] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags plot 含空项', { contentTags: { plot: ['甲', ' '] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags plot 非字符串项', { contentTags: { plot: [1] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags plot 超长', { contentTags: { plot: ['甲'.repeat(31)] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags emotion 超 2', { contentTags: { emotion: ['1', '2', '3'] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags persona 超 4', { contentTags: { persona: ['1', '2', '3', '4', '5'] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags worldview 超 1', { contentTags: { worldview: ['1', '2'] } }, 'contentTags', DEFAULT_CONTENT],
    ['contentTags worldview 非数组', { contentTags: { worldview: '1' } }, 'contentTags', DEFAULT_CONTENT],
  ];
  for (let i = 0; i < badCases.length; i++) {
    const [label, badFields, field, expected] = badCases[i];
    const root = tmpRoot(t);
    // 同时放一个合法字段，验证坏字段回退不会影响其它合法平台字段
    const meta = legacyMeta('bad01', {
      // 合法对照字段放在坏字段不同字段上；若坏的是 targetReader 则合法 signMode 等
      targetReader: '男频', signMode: '完本', protagonists: ['合法主角'], readingTags: { main: '合法主类', theme: ['合法主题'], role: [], plot: [] }, contentTags: { plot: ['合法情节'], emotion: [], persona: [], worldview: [] },
      ...badFields,
    });
    const file = path.join(root, 'projects', 'bad01', 'meta.json');
    writeJson(file, meta);
    const raw = fs.readFileSync(file);
    const books = store.discoverBooks(cfgOf(root));
    assert.equal(books.length, 1, label + '：整本 meta 仍可读');
    const b = books[0];
    const expectedVal = field === 'protagonists' || field === 'readingTags' || field === 'contentTags' ? JSON.parse(JSON.stringify(expected)) : expected;
    assert.deepEqual(b[field], expectedVal, label + '：坏字段回退默认');
    // 其它合法平台字段保留（选择与坏字段不同的一个合法字段校验）
    if (field !== 'targetReader') assert.equal(b.targetReader, '男频', label);
    if (field !== 'signMode') assert.equal(b.signMode, '完本', label);
    if (field !== 'protagonists') assert.deepEqual(b.protagonists, ['合法主角'], label);
    if (field !== 'readingTags') assert.deepEqual(b.readingTags, { main: '合法主类', theme: ['合法主题'], role: [], plot: [] }, label);
    if (field !== 'contentTags') assert.deepEqual(b.contentTags, { plot: ['合法情节'], emotion: [], persona: [], worldview: [] }, label);
    assert.equal(b.title, meta.title);
    assert.deepEqual(fs.readFileSync(file), raw, label + '：读取不改盘');
    assert.equal(fs.existsSync(file + '.bak'), false);
    // 保存其它字段 → 坏字段以规范默认写回，合法字段保留
    const saved = store.saveBook(cfgOf(root), { id: 'bad01', patch: { penName: '修复保存' } });
    assert.deepEqual(saved[field], expectedVal, label + '：保存写回规范值');
    assert.deepEqual(readJson(file)[field], expectedVal, label + '：落盘规范值');
  }
  // 部分合法对象：缺失子键补默认，合法子键保留（按节容错归一化）
  {
    const root = tmpRoot(t);
    const file = path.join(root, 'projects', 'part01', 'meta.json');
    writeJson(file, legacyMeta('part01', { readingTags: { main: ' 古言探案 ', theme: [' 权谋 ', '权谋'] }, contentTags: { plot: ['破案', ' 破案 '], worldview: ['架空'] }, protagonists: [' 林小满 ', '林小满'], targetReader: '女频', signMode: '连载' }));
    const raw = fs.readFileSync(file);
    const b = store.discoverBooks(cfgOf(root))[0];
    assert.equal(b.targetReader, '女频');
    assert.equal(b.signMode, '连载');
    assert.deepEqual(b.protagonists, ['林小满']);
    assert.deepEqual(b.readingTags, { main: '古言探案', theme: ['权谋'], role: [], plot: [] });
    assert.deepEqual(b.contentTags, { plot: ['破案'], emotion: [], persona: [], worldview: ['架空'] });
    assert.deepEqual(fs.readFileSync(file), raw);
  }
});

// ================================================================ 5. 保存非法矩阵：400 INVALID_PLATFORM_FIELDS，整笔不落盘

test('saveBook 平台字段非法矩阵：targetReader/signMode/protagonists/readingTags/contentTags 的类型/枚举/超限/空项/未知键全部 400 INVALID_PLATFORM_FIELDS 中文消息；同笔其它字段不写入；meta/.bak/updatedAt 不变；synopsis>500 仍 400 VALIDATION_ERROR', (t) => {
  const root = tmpRoot(t);
  const { file } = writeLegacy(root, 'old01');
  const cfg = cfgOf(root);
  // 先保存一份合法平台字段作为当前值
  const base = store.saveBook(cfg, {
    id: 'old01',
    patch: {
      targetReader: '女频', signMode: '半连载', protagonists: ['林小满', '陆知远'],
      readingTags: { main: '古言探案', theme: ['古代权谋'], role: ['团宠'], plot: ['破案'] },
      contentTags: { plot: ['权谋'], emotion: ['甜宠'], persona: ['双强'], worldview: ['古代架空'] },
      synopsis: '基准简介',
    },
  });
  assert.equal(base.targetReader, '女频');
  const before = fs.readFileSync(file);
  const bakBefore = fs.readFileSync(file + '.bak');
  const beforeUpdatedAt = readJson(file).updatedAt;
  const beforeFiles = relFiles(root);
  const reject = (label, patch, re) => {
    assertPlatformError(() => store.saveBook(cfg, { id: 'old01', patch: { ...patch, penName: '不应写入的笔名' } }), label, re);
    assert.deepEqual(fs.readFileSync(file), before, label + '：meta 字节不变');
    assert.deepEqual(fs.readFileSync(file + '.bak'), bakBefore, label + '：.bak 不变');
    assert.equal(readJson(file).updatedAt, beforeUpdatedAt, label + '：updatedAt 不变');
    assert.equal(readJson(file).penName, '旧笔名', label + '：同笔 penName 未写入');
    assert.deepEqual(relFiles(root), beforeFiles, label + '：不产生新文件');
  };

  // targetReader
  for (const bad of ['男', '女频 ', ' 男频', '男频女频', 'MALE', 'female', '其他', null, 1, true, [], {}, ['男频']]) {
    reject(`targetReader=${JSON.stringify(bad)}`, { targetReader: bad }, /targetReader/);
  }
  reject('targetReader undefined（键存在）', { targetReader: undefined }, /targetReader/);
  // signMode
  for (const bad of ['连载中', '完本 ', ' 连载', '全本', '连载|半连载', 'serial', null, 1, false, [], {}]) {
    reject(`signMode=${JSON.stringify(bad)}`, { signMode: bad }, /signMode/);
  }
  reject('signMode undefined（键存在）', { signMode: undefined }, /signMode/);
  // protagonists
  for (const bad of ['甲乙', null, 1, {}, ['甲', '乙', '丙'], ['甲', '乙', '丙', '丁'], ['一二三四五六'], [''], ['   '], ['甲', ''], ['甲', 1], [null], [true], [{}], ['甲'.repeat(6)]]) {
    reject(`protagonists=${JSON.stringify(bad)}`, { protagonists: bad }, /protagonists/);
  }
  reject('protagonists undefined', { protagonists: undefined }, /protagonists/);
  // readingTags
  for (const bad of [null, [], '古言', 1, true, { genre: ['x'] }, { main: '古言', extra: 1 }, { main: 123 }, { main: null }, { main: ['古言'] }, { main: '甲'.repeat(31) }, { main: '  ' + '甲'.repeat(31) }, { theme: '权谋' }, { theme: null }, { theme: ['甲', '乙', '丙'] }, { theme: ['甲', '甲', '乙', '丙'] }, { theme: [''] }, { theme: ['  '] }, { theme: ['甲', ''] }, { theme: [1] }, { theme: ['甲'.repeat(31)] }, { role: ['甲', '乙', '丙'] }, { role: [''] }, { role: [null] }, { plot: ['甲', '乙', '丙'] }, { plot: ['甲', '乙', '甲', '丙'] }, { plot: ['甲'.repeat(31)] }, { plot: { a: 'x' } }]) {
    reject(`readingTags=${JSON.stringify(bad)}`, { readingTags: bad }, /readingTags/);
  }
  reject('readingTags undefined', { readingTags: undefined }, /readingTags/);
  // contentTags
  for (const bad of [null, [], '权谋', 1, false, { other: [] }, { plot: ['权谋'], extra: 1 }, { plot: ['1', '2', '3', '4', '5'] }, { plot: ['1', '2', '1', '3', '4', '5'] }, { plot: '权谋' }, { plot: null }, { plot: [''] }, { plot: ['  '] }, { plot: ['甲', ''] }, { plot: [1] }, { plot: ['甲'.repeat(31)] }, { emotion: ['1', '2', '3'] }, { emotion: ['1', '1', '2', '3'] }, { emotion: [''] }, { emotion: '甜宠' }, { persona: ['1', '2', '3', '4', '5'] }, { persona: ['1', '2', '1', '3', '4', '5'] }, { persona: ['甲'.repeat(31)] }, { persona: [{}] }, { worldview: ['1', '2'] }, { worldview: ['1', '1', '2'] }, { worldview: '架空' }, { worldview: [''] }, { worldview: [1] }]) {
    reject(`contentTags=${JSON.stringify(bad)}`, { contentTags: bad }, /contentTags/);
  }
  reject('contentTags undefined', { contentTags: undefined }, /contentTags/);
  // 任一合法字段 + 非法字段：整笔校验先失败或任何错误都不应落盘
  reject('合法 targetReader + 非法 signMode', { targetReader: '男频', signMode: '全本' }, /signMode/);

  // 落盘仍为基准值
  assert.deepEqual(readJson(file).targetReader, '女频');
  assert.deepEqual(readJson(file).protagonists, ['林小满', '陆知远']);
  // synopsis：新上限 500；501 与非字符串仍 400 VALIDATION_ERROR（既有字段错误码不变），整笔不落盘
  for (const bad of ['简'.repeat(501), '简'.repeat(1000), 123, null, [], {}]) {
    assert.throws(() => store.saveBook(cfg, { id: 'old01', patch: { synopsis: bad, targetReader: '男频' } }), (e) => {
      assert.ok(e instanceof store.StudioError);
      assert.equal(e.status, 400);
      assert.equal(e.code, 'VALIDATION_ERROR');
      return true;
    });
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(readJson(file).targetReader, '女频');
  }
  // 旧白名单/只读字段行为不变：未知顶层字段 UNKNOWN_FIELD，title FIELD_READONLY
  assert.throws(() => store.saveBook(cfg, { id: 'old01', patch: { hacked: 1 } }), (e) => e.status === 400 && e.code === 'UNKNOWN_FIELD');
  assert.throws(() => store.saveBook(cfg, { id: 'old01', patch: { title: '新书名' } }), (e) => e.status === 400 && e.code === 'FIELD_READONLY');
});

// ================================================================ 6. HTTP（index /state 自动带出；POST /books/save 可保存/拒绝）

function mount(ctxRoot) {
  const routes = new Map();
  const disposers = [];
  const ctx = {
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d; },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } },
  };
  apply(ctx, { dataRoot: ctxRoot }, { probeVaultAvailable: async () => false });
  return { routes, dispose() { while (disposers.length) { try { disposers.pop()(); } catch { /* ignore */ } } } };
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
async function callRoute(route, opts = {}) {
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

test('HTTP：GET /state 自动带出新字段默认；POST /books/save 合法平台字段 200 并持久化/重读；非法 400 INVALID_PLATFORM_FIELDS 不落盘；旧字段/防伪不回归', async (t) => {
  const root = tmpRoot(t);
  const legacy = writeLegacy(root, 'old01');
  const m = mount(root);
  t.after(() => m.dispose());
  const stateRoute = m.routes.get(BASE + '/state');
  const saveRoute = m.routes.get(BASE + '/books/save');
  assert.ok(stateRoute && saveRoute);

  const st0 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st0.status, 200);
  const b0 = st0.json.books.find((b) => b.id === 'old01');
  assert.equal(b0.targetReader, '');
  assert.equal(b0.signMode, '');
  assert.deepEqual(b0.protagonists, []);
  assert.deepEqual(b0.readingTags, DEFAULT_READING);
  assert.deepEqual(b0.contentTags, DEFAULT_CONTENT);
  assert.equal(b0.title, legacyMeta('old01').title, '旧长书名在 state 中保留，不截断到 15 字');
  assert.deepEqual(fs.readFileSync(legacy.file), legacy.raw, 'GET /state 不改旧 meta');
  assert.equal(fs.existsSync(legacy.file + '.bak'), false);

  const patch = {
    targetReader: '男频',
    signMode: '完本',
    protagonists: [' 林小满 ', '陆知远', '林小满'],
    readingTags: { main: ' 古言探案 ', theme: ['权谋', '破案', '权谋'], role: ['团宠'], plot: ['今穿古'] },
    contentTags: { plot: ['权谋', '破案'], emotion: ['甜宠'], persona: ['双强'], worldview: ['架空'] },
    synopsis: '新简介'.repeat(10),
  };
  const saved = await callRoute(saveRoute, { method: 'POST', headers: trusted(), body: { id: 'old01', patch } });
  assert.equal(saved.status, 200, saved.raw.slice(0, 300));
  assert.equal(saved.json.ok, true);
  assert.equal(saved.headers['cache-control'], 'no-store');
  assert.equal(saved.json.book.targetReader, '男频');
  assert.equal(saved.json.book.signMode, '完本');
  assert.deepEqual(saved.json.book.protagonists, ['林小满', '陆知远']);
  assert.deepEqual(saved.json.book.readingTags, { main: '古言探案', theme: ['权谋', '破案'], role: ['团宠'], plot: ['今穿古'] });
  assert.deepEqual(saved.json.book.contentTags, { plot: ['权谋', '破案'], emotion: ['甜宠'], persona: ['双强'], worldview: ['架空'] });
  assert.deepEqual(readJson(legacy.file).contentTags, saved.json.book.contentTags);
  assert.deepEqual(fs.readFileSync(legacy.file + '.bak'), legacy.raw);
  const st1 = await callRoute(stateRoute, { method: 'GET' });
  assert.deepEqual(st1.json.books.find((b) => b.id === 'old01').readingTags, saved.json.book.readingTags);
  assert.deepEqual(st1.json.books.find((b) => b.id === 'old01').contentTags, saved.json.book.contentTags);

  // 其它接口 patch 不丢新字段
  const other = await callRoute(saveRoute, { method: 'POST', headers: trusted(), body: { id: 'old01', patch: { penName: 'HTTP笔名', schedule: { write: { enabled: true, days: [1, 2], time: '07:00' } } } } });
  assert.equal(other.status, 200);
  assert.equal(other.json.book.penName, 'HTTP笔名');
  assert.equal(other.json.book.targetReader, '男频');
  assert.deepEqual(other.json.book.protagonists, ['林小满', '陆知远']);
  assert.deepEqual(other.json.book.contentTags, saved.json.book.contentTags);
  assert.equal(other.json.book.schedule.write.enabled, true);

  // 非法平台字段 → 400 INVALID_PLATFORM_FIELDS；整笔不落盘
  const before = fs.readFileSync(legacy.file);
  const bak = fs.readFileSync(legacy.file + '.bak');
  for (const bad of [{ targetReader: '男性' }, { signMode: '全本' }, { protagonists: ['甲', '乙', '丙'] }, { protagonists: ['一二三四五六'] }, { readingTags: { theme: ['甲', '乙', '丙'] } }, { readingTags: { main: 1 } }, { readingTags: { extra: 1 } }, { contentTags: { plot: ['1', '2', '3', '4', '5'] } }, { contentTags: { unknown: [] } }, { synopsis: '简'.repeat(501) }]) {
    const res = await callRoute(saveRoute, { method: 'POST', headers: trusted(), body: { id: 'old01', patch: { ...bad, penName: '不应写' } } });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(res.json.ok, false);
    const expectedCode = 'synopsis' in bad ? 'VALIDATION_ERROR' : 'INVALID_PLATFORM_FIELDS';
    assert.equal(res.json.error.code, expectedCode, JSON.stringify(bad));
    assert.match(res.json.error.message, /[\u4e00-\u9fff]/);
    assert.deepEqual(fs.readFileSync(legacy.file), before);
    assert.deepEqual(fs.readFileSync(legacy.file + '.bak'), bak);
    assert.equal(readJson(legacy.file).penName, 'HTTP笔名');
  }
  // 防伪仍生效
  const forbidden = await callRoute(saveRoute, { method: 'POST', headers: { host: HOST, origin: 'http://' + HOST, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: { id: 'old01', patch: { targetReader: '女频' } } });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(fs.readFileSync(legacy.file), before);
});
