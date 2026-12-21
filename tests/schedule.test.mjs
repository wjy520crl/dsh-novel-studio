// tests/schedule.test.mjs —— 每本书「更新计划」（meta.schedule）配置：默认/读取/保存/合并/校验/HTTP
// 仅测试“配置持久化与只读返回”；本轮没有定时执行器（不自动写章、不上传、不启动 Chrome/定时器）。
// 全部使用 %TEMP% 临时 dataRoot；不读写真实 novel-team 数据、不安装、不重启。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import * as store from '../lib/store.js';
import { apply, BASE, MAX_BODY_BYTES } from '../index.js';

const DEFAULT_SCHEDULE = {
  timezone: 'Asia/Shanghai',
  write: { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' },
  upload: { enabled: false, mode: 'scheduled', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' },
};
const CUSTOM_INPUT = {
  timezone: 'Asia/Shanghai',
  write: { enabled: true, days: [5, 1, 3, 1], time: '08:15' },
  upload: { enabled: true, mode: 'after_write', days: [6, 2, 6], time: '22:30' },
};
const CUSTOM_NORMALIZED = {
  timezone: 'Asia/Shanghai',
  write: { enabled: true, days: [1, 3, 5], time: '08:15' },
  upload: { enabled: true, mode: 'after_write', days: [2, 6], time: '22:30' },
};

// ---------------------------------------------------------------- 夹具

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-schedule-test-'));
  t.after(() => {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
  });
  return root;
}

function cfgOf(root) {
  return { dataRoot: root };
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function writeJson(file, value) {
  writeText(file, JSON.stringify(value, null, 2) + '\n');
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

function relFiles(root) {
  return walkFiles(root).map((f) => path.relative(root, f).split(path.sep).join('/')).sort();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 合法的旧版 meta（无 schedule 字段），带少量可辨识的既有字段。 */
function legacyMeta(id, over = {}) {
  return {
    schemaVersion: 1,
    id,
    title: '旧书测试标题',
    penName: '旧笔名',
    status: '试写',
    genreTags: ['古言探案'],
    synopsis: '旧简介',
    progress: { writtenChapters: 2, wordCount: null, note: '旧进度备注' },
    referenceBooks: [],
    uploadPlatforms: [],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...over,
  };
}

function writeLegacyProject(root, id = 'old01', over = {}) {
  const dir = path.join(root, 'projects', id);
  const file = path.join(dir, 'meta.json');
  writeJson(file, legacyMeta(id, over));
  return { dir, file, raw: fs.readFileSync(file) };
}

function assertInvalidSchedule(fn, label, msgRe) {
  let caught = null;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, label + '：应抛出错误');
  assert.ok(caught instanceof store.StudioError, label + '：应抛 StudioError，实际 ' + caught);
  assert.equal(caught.status, 400, label + '：HTTP 400');
  assert.equal(caught.code, 'INVALID_SCHEDULE', label + '：错误码 INVALID_SCHEDULE（实际 ' + caught.code + '）');
  assert.equal(typeof caught.message, 'string', label);
  assert.ok(caught.message.length > 0 && caught.message.length < 300, label + '：中文消息长度合理');
  assert.match(caught.message, /[\u4e00-\u9fff]/, label + '：中文错误消息');
  if (msgRe) assert.match(caught.message, msgRe, label + '：消息定位字段');
  return caught;
}

// ================================================================ 1. 默认值 & normalizeSchedule 纯函数校验

test('默认计划：DEFAULT_SCHEDULE 精确且冻结；normalizeSchedule 默认/合并/排序去重/边界合法（不自动执行，仅配置）', () => {
  assert.deepEqual(store.DEFAULT_SCHEDULE, DEFAULT_SCHEDULE);
  assert.deepEqual(store.SCHEDULE_TIMEZONE, 'Asia/Shanghai');
  assert.deepEqual(store.SCHEDULE_UPLOAD_MODES, ['scheduled', 'after_write']);
  assert.ok(Object.isFrozen(store.DEFAULT_SCHEDULE));
  assert.ok(Object.isFrozen(store.DEFAULT_SCHEDULE.write));
  assert.ok(Object.isFrozen(store.DEFAULT_SCHEDULE.write.days));
  assert.ok(Object.isFrozen(store.DEFAULT_SCHEDULE.upload));
  assert.equal(store.LIMITS.scheduleDays, 7);
  assert.throws(() => { store.DEFAULT_SCHEDULE.write.enabled = true; }, TypeError);
  assert.deepEqual(store.DEFAULT_SCHEDULE, DEFAULT_SCHEDULE);

  // 空对象/缺所有字段 → 默认（新对象，不共享引用）
  const d1 = store.normalizeSchedule({});
  assert.deepEqual(d1, DEFAULT_SCHEDULE);
  assert.notEqual(d1, store.DEFAULT_SCHEDULE);
  assert.notEqual(d1.write, store.DEFAULT_SCHEDULE.write);
  assert.notEqual(d1.write.days, store.DEFAULT_SCHEDULE.write.days);
  assert.notEqual(d1.upload.days, store.DEFAULT_SCHEDULE.upload.days);
  d1.write.enabled = true;
  d1.write.days.push(8);
  d1.upload.mode = 'after_write';
  assert.deepEqual(store.normalizeSchedule({}), DEFAULT_SCHEDULE);
  assert.deepEqual(store.DEFAULT_SCHEDULE, DEFAULT_SCHEDULE);

  // 合法自定义：days 升序去重（输入不修改）、after_write 保留 days/time
  const inputCopy = JSON.parse(JSON.stringify(CUSTOM_INPUT));
  const out = store.normalizeSchedule(CUSTOM_INPUT);
  assert.deepEqual(out, CUSTOM_NORMALIZED);
  assert.deepEqual(CUSTOM_INPUT, inputCopy, 'normalizeSchedule 不修改入参');
  assert.notEqual(out.write.days, CUSTOM_INPUT.write.days);
  assert.notEqual(out.upload.days, CUSTOM_INPUT.upload.days);

  // 仅缺省部分字段：沿用 fallback（默认或自定义）
  const onlyWrite = store.normalizeSchedule({ write: { enabled: true, days: [7, 1, 7, 3], time: '07:05' } });
  assert.deepEqual(onlyWrite, {
    timezone: 'Asia/Shanghai',
    write: { enabled: true, days: [1, 3, 7], time: '07:05' },
    upload: DEFAULT_SCHEDULE.upload,
  });
  const onlyUpload = store.normalizeSchedule({ write: { time: '06:30' } });
  assert.deepEqual(onlyUpload.write, { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], time: '06:30' });
  assert.deepEqual(onlyUpload.upload, DEFAULT_SCHEDULE.upload);
  // fallback 合并：缺失字段用 fallback，不丢失自定义已有值
  const merged = store.normalizeSchedule({ upload: { days: [4] } }, CUSTOM_NORMALIZED);
  assert.deepEqual(merged, {
    timezone: 'Asia/Shanghai',
    write: CUSTOM_NORMALIZED.write,
    upload: { enabled: true, mode: 'after_write', days: [4], time: '22:30' },
  });
  assert.deepEqual(store.normalizeSchedule({ timezone: 'Asia/Shanghai' }, CUSTOM_NORMALIZED), CUSTOM_NORMALIZED);
  assert.deepEqual(store.normalizeSchedule({}, CUSTOM_NORMALIZED), CUSTOM_NORMALIZED);
  // fallback 本身不合法时回退默认基线（不抛 fallback 的错误）
  assert.deepEqual(store.normalizeSchedule({ write: { enabled: true } }, { write: { enabled: 'bad' } }), {
    timezone: 'Asia/Shanghai',
    write: { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' },
    upload: DEFAULT_SCHEDULE.upload,
  });

  // 边界合法：时间 00:00–23:59；days 单日/全选/逆序/重复去重；upload.mode=scheduled
  for (const t of ['00:00', '00:59', '09:00', '12:34', '21:00', '23:59']) {
    const r = store.normalizeSchedule({ write: { time: t }, upload: { time: t } });
    assert.equal(r.write.time, t);
    assert.equal(r.upload.time, t);
  }
  assert.deepEqual(store.normalizeSchedule({ write: { days: [1] } }).write.days, [1]);
  assert.deepEqual(store.normalizeSchedule({ write: { days: [7] } }).write.days, [7]);
  assert.deepEqual(store.normalizeSchedule({ write: { days: [7, 6, 5, 4, 3, 2, 1] } }).write.days, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(store.normalizeSchedule({ write: { days: [1, 1, 1] } }).write.days, [1]);
  assert.deepEqual(store.normalizeSchedule({ write: { days: [7, 2, 7, 4, 2] } }).write.days, [2, 4, 7]);
  const sched = store.normalizeSchedule({ upload: { enabled: true, mode: 'scheduled', days: [4, 2], time: '20:00' } });
  assert.deepEqual(sched.upload, { enabled: true, mode: 'scheduled', days: [2, 4], time: '20:00' });
  const after = store.normalizeSchedule({ upload: { enabled: true, mode: 'after_write', days: [3, 1], time: '19:30' } });
  assert.deepEqual(after.upload, { enabled: true, mode: 'after_write', days: [1, 3], time: '19:30' });
  assert.deepEqual(store.normalizeSchedule(CUSTOM_INPUT, undefined), CUSTOM_NORMALIZED);
});

test('normalizeSchedule 严格白名单/类型/越界校验：未知字段、错误 timezone/mode/time/enabled/days 均 400 INVALID_SCHEDULE 中文消息（纯函数不落盘）', () => {
  const full = () => JSON.parse(JSON.stringify(CUSTOM_NORMALIZED));
  const cases = [
    ['null', null, /schedule 必须是对象/],
    ['数组', [], /schedule 必须是对象/],
    ['字符串', 'Asia/Shanghai', /schedule 必须是对象/],
    ['数字', 1, /schedule 必须是对象/],
    ['布尔', true, /schedule 必须是对象/],
    ['顶层未知字段', { ...full(), enabled: true }, /不支持的字段：enabled/],
    ['顶层未知字段2', { ...full(), foo: 1 }, /不支持的字段：foo/],
    ['顶层未知字段3', { timezone: 'Asia/Shanghai', write: null === null ? { enabled: true, days: [1], time: '09:00' } : {}, upload: { enabled: true, mode: 'scheduled', days: [1], time: '21:00' }, extra: 'x' }, /不支持的字段：extra/],
    ['timezone UTC', { timezone: 'UTC' }, /schedule\.timezone 仅支持 Asia\/Shanghai/],
    ['timezone 小写', { timezone: 'asia/shanghai' }, /schedule\.timezone/],
    ['timezone 美国', { timezone: 'America/New_York' }, /schedule\.timezone/],
    ['timezone 空串', { timezone: '' }, /schedule\.timezone/],
    ['timezone 带空格', { timezone: ' Asia/Shanghai ' }, /schedule\.timezone/],
    ['timezone null', { timezone: null }, /schedule\.timezone/],
    ['timezone 数字', { timezone: 8 }, /schedule\.timezone/],
    ['timezone 数组', { timezone: ['Asia/Shanghai'] }, /schedule\.timezone/],
    ['write null', { write: null }, /schedule\.write 必须是对象/],
    ['write 数组', { write: [] }, /schedule\.write 必须是对象/],
    ['write 字符串', { write: '09:00' }, /schedule\.write 必须是对象/],
    ['write 未知字段', { write: { enabled: true, days: [1], time: '09:00', mode: 'x' } }, /schedule\.write 存在不支持的字段：mode/],
    ['write 未知字段2', { write: { cron: '* * * * *' } }, /schedule\.write 存在不支持的字段：cron/],
    ['upload null', { upload: null }, /schedule\.upload 必须是对象/],
    ['upload 数组', { upload: [] }, /schedule\.upload 必须是对象/],
    ['upload 字符串', { upload: 'after_write' }, /schedule\.upload 必须是对象/],
    ['upload 未知字段', { upload: { enabled: false, days: [1], time: '21:00', extra: 1 } }, /schedule\.upload 存在不支持的字段：extra/],
    ['write.enabled 字符串', { write: { enabled: 'true' } }, /schedule\.write\.enabled 必须是布尔值/],
    ['write.enabled 数字', { write: { enabled: 1 } }, /schedule\.write\.enabled 必须是布尔值/],
    ['write.enabled 0', { write: { enabled: 0 } }, /schedule\.write\.enabled 必须是布尔值/],
    ['write.enabled null', { write: { enabled: null } }, /schedule\.write\.enabled 必须是布尔值/],
    ['write.enabled 对象', { write: { enabled: {} } }, /schedule\.write\.enabled 必须是布尔值/],
    ['upload.enabled 字符串', { upload: { enabled: 'false' } }, /schedule\.upload\.enabled 必须是布尔值/],
    ['upload.enabled 1', { upload: { enabled: 1 } }, /schedule\.upload\.enabled 必须是布尔值/],
    ['upload.enabled null', { upload: { enabled: null } }, /schedule\.upload\.enabled 必须是布尔值/],
  ];
  // days 非法
  const badDays = [
    ['write', '空数组', []],
    ['write', '字符串', '1,2,3'],
    ['write', '对象', { 1: true }],
    ['write', '数字', 1],
    ['write', 'null', null],
    ['write', '含 0', [0]],
    ['write', '含 8', [8]],
    ['write', '含负数', [-1]],
    ['write', '含小数 1.5', [1.5]],
    ['write', '含字符串 "1"', ['1']],
    ['write', '含字符串 "周一"', ['周一']],
    ['write', '含 null', [null]],
    ['write', '含布尔', [true]],
    ['write', '含对象', [{}]],
    ['write', 'NaN', [NaN]],
    ['write', 'Infinity', [Infinity]],
    ['write', '混合 [1,"2"]', [1, '2']],
    ['write', '多一个越界 [1,2,3,4,5,6,7,8]', [1, 2, 3, 4, 5, 6, 7, 8]],
    ['upload', '空数组', []],
    ['upload', '含 0', [0]],
    ['upload', '含 8', [8]],
    ['upload', '含小数', [2.2]],
    ['upload', '含字符串', ['3']],
    ['upload', '非数组', '1,2'],
    ['upload', 'null', null],
  ];
  for (const [kind, label, days] of badDays) {
    const raw = kind === 'write' ? { write: { days } } : { upload: { days } };
    const re = days !== null && Array.isArray(days) && days.length === 0 ? /不能为空/ : /days 只能包含 1–7 的整数|days 必须是数组|days 不能为空/;
    cases.push([`${kind}.days ${label}`, raw, re]);
  }
  // time 非法
  for (const bad of ['9:00', '09:0', '24:00', '23:60', '12:60', '00:60', '09:00:00', '0900', ' 09:00', '09:00 ', '09:00pm', '09:00\n', '09：00', 'ab:cd', '', null, 900, true, ['09:00']]) {
    cases.push([`write.time ${JSON.stringify(bad)}`, { write: { time: bad } }, /schedule\.write\.time 必须是 24 小时制 HH:MM/]);
    cases.push([`upload.time ${JSON.stringify(bad)}`, { upload: { time: bad } }, /schedule\.upload\.time 必须是 24 小时制 HH:MM/]);
  }
  // mode 非法
  for (const bad of ['daily', 'weekly', '', 'Scheduled', 'AFTER_WRITE', 'after-write', 'afterWrite', 'after_write ', null, true, 1, ['scheduled']]) {
    cases.push([`upload.mode ${JSON.stringify(bad)}`, { upload: { mode: bad } }, /schedule\.upload\.mode 只能是 scheduled.*after_write/]);
  }
  for (const [label, raw, re] of cases) {
    assertInvalidSchedule(() => store.normalizeSchedule(raw), label, re);
  }
  // 错误不会修改 DEFAULT
  assert.deepEqual(store.DEFAULT_SCHEDULE, DEFAULT_SCHEDULE);
});

// ================================================================ 2. 读取旧 meta：缺失/损坏归一化默认、不改盘

test('读取旧 meta（无 schedule）→ discoverBooks/getPublicState/GET state 返回默认计划，不主动写盘、不建 .bak；ensureBackfill 不覆盖旧 meta', (t) => {
  const root = tmpRoot(t);
  const { file, raw } = writeLegacyProject(root, 'old01');
  const beforeFiles = relFiles(root);
  const cfg = cfgOf(root);

  const books = store.discoverBooks(cfg);
  assert.equal(books.length, 1);
  assert.equal(books[0].id, 'old01');
  assert.deepEqual(books[0].schedule, DEFAULT_SCHEDULE, '旧 meta 无 schedule：读取归一化默认');
  assert.equal(books[0].title, '旧书测试标题');
  assert.equal(books[0].penName, '旧笔名');
  assert.deepEqual(books[0].uploadPlatforms, []);

  const state = store.getPublicState(cfg, { vaultAvailable: false, entries: {} });
  assert.deepEqual(state.books[0].schedule, DEFAULT_SCHEDULE);
  // normalizeStoredMeta 直接调用同样包含默认 schedule
  assert.deepEqual(store.normalizeStoredMeta('old01', readJson(file)).schedule, DEFAULT_SCHEDULE);

  // 回填：已存在 meta（即使旧缺 schedule）绝不覆盖、不创建 .bak、不改 mtime/bytes
  const result = store.ensureBackfill(cfg);
  assert.deepEqual(result.created, []);
  assert.deepEqual(fs.readFileSync(file), raw, '读取/回填不得改写旧 meta.json');
  assert.equal(fs.existsSync(file + '.bak'), false);
  assert.deepEqual(relFiles(root), beforeFiles);
  // 再次读取仍是同一默认，磁盘仍是旧文件
  assert.deepEqual(store.getPublicState(cfg, {}).books[0].schedule, DEFAULT_SCHEDULE);
  assert.deepEqual(fs.readFileSync(file), raw);
});

test('已存 schedule 损坏/类型错/未知字段 → 读取回退默认 schedule，但整本 meta 仍可读、其它字段保留、不改盘；部分合法字段归一化合并；保存其它字段时写回规范 schedule；meta JSON 本身坏仍按原逻辑不可读', async (t) => {
  const badValues = [
    null, [], 'x', 1, true,
    { timezone: 'UTC' }, { timezone: 'Asia/Shanghai ', write: { enabled: false, days: [1], time: '09:00' }, upload: { enabled: false, mode: 'scheduled', days: [1], time: '21:00' } },
    { write: { enabled: 'yes' } }, { write: null }, { write: [] }, { write: { enabled: true, days: [], time: '09:00' } },
    { write: { enabled: true, days: [0], time: '09:00' } }, { write: { enabled: true, days: [1, 8], time: '09:00' } },
    { write: { enabled: true, days: [1.5], time: '09:00' } }, { write: { enabled: true, days: ['1'], time: '09:00' } },
    { write: { enabled: true, days: [1], time: '24:00' } }, { write: { enabled: true, days: [1], time: '9:00' } },
    { write: { enabled: true, days: [1], time: '09:00', extra: 1 } }, { write: { cron: '* * * * *' } },
    { upload: { enabled: 1 } }, { upload: { enabled: true, mode: 'hourly', days: [1], time: '21:00' } },
    { upload: { enabled: true, mode: 'scheduled', days: [], time: '21:00' } }, { upload: { enabled: true, mode: 'scheduled', days: [1], time: '25:00' } },
    { upload: { enabled: true, mode: 'scheduled', days: [1], time: '21:00', unknown: 1 } },
    { schedule: { enabled: true } }, { foo: 'bar' },
  ];
  for (let i = 0; i < badValues.length; i++) {
    const root = tmpRoot(t);
    const file = path.join(root, 'projects', 'bad01', 'meta.json');
    writeJson(file, legacyMeta('bad01', { title: '保留书名' + i, penName: '保留笔名', schedule: badValues[i] }));
    const raw = fs.readFileSync(file);
    const books = store.discoverBooks(cfgOf(root));
    assert.equal(books.length, 1, `badValues[${i}] 整本 meta 仍可读`);
    assert.equal(books[0].title, '保留书名' + i, `badValues[${i}] 其它字段保留`);
    assert.equal(books[0].penName, '保留笔名');
    assert.deepEqual(books[0].schedule, DEFAULT_SCHEDULE, `badValues[${i}] 损坏 schedule 回退默认`);
    assert.deepEqual(store.getPublicState(cfgOf(root), {}).books[0].schedule, DEFAULT_SCHEDULE);
    assert.deepEqual(fs.readFileSync(file), raw, `badValues[${i}] 读取不改盘`);
    assert.equal(fs.existsSync(file + '.bak'), false);
  }

  // 部分合法的已存 schedule：缺失字段用默认补齐并归一化（days 升序去重）
  {
    const root = tmpRoot(t);
    const file = path.join(root, 'projects', 'part01', 'meta.json');
    writeJson(file, legacyMeta('part01', { schedule: { write: { enabled: true, days: [5, 1, 5], time: '08:30' } } }));
    const raw = fs.readFileSync(file);
    const b = store.discoverBooks(cfgOf(root))[0];
    assert.deepEqual(b.schedule, {
      timezone: 'Asia/Shanghai',
      write: { enabled: true, days: [1, 5], time: '08:30' },
      upload: DEFAULT_SCHEDULE.upload,
    });
    assert.deepEqual(fs.readFileSync(file), raw);
    // 保存其它字段：损坏/缺省的 schedule 被规范化写回（读时归一化默认，保存时写回）
    const saved = store.saveBook(cfgOf(root), { id: 'part01', patch: { synopsis: '保存时写回规范 schedule' } });
    assert.deepEqual(saved.schedule, b.schedule);
    assert.equal(saved.synopsis, '保存时写回规范 schedule');
    assert.deepEqual(readJson(file).schedule, b.schedule);
    assert.deepEqual(readJson(file + '.bak').schedule, { write: { enabled: true, days: [5, 1, 5], time: '08:30' } });
  }
  // 已存 schedule 完全损坏 + 保存其它字段 → 磁盘写回默认规范 schedule
  {
    const root = tmpRoot(t);
    const file = path.join(root, 'projects', 'badfix01', 'meta.json');
    writeJson(file, legacyMeta('badfix01', { schedule: { write: { enabled: 'yes' }, bogus: true } }));
    const saved = store.saveBook(cfgOf(root), { id: 'badfix01', patch: { penName: '修复时保存' } });
    assert.deepEqual(saved.schedule, DEFAULT_SCHEDULE);
    assert.equal(saved.penName, '修复时保存');
    assert.deepEqual(readJson(file).schedule, DEFAULT_SCHEDULE);
    assert.deepEqual(store.getPublicState(cfgOf(root), {}).books[0].schedule, DEFAULT_SCHEDULE);
  }
  // meta.json 本身不是合法 JSON：整本仍 unreadable（不被 schedule 逻辑放过）
  {
    const root = tmpRoot(t);
    const file = path.join(root, 'projects', 'broken01', 'meta.json');
    writeText(file, '{ this is not valid json');
    const raw = fs.readFileSync(file);
    assert.deepEqual(store.discoverBooks(cfgOf(root)), []);
    assert.throws(() => store.saveBook(cfgOf(root), { id: 'broken01', patch: { schedule: CUSTOM_NORMALIZED } }), (e) => e instanceof store.StudioError && e.status === 409 && e.code === 'META_UNREADABLE');
    assert.deepEqual(fs.readFileSync(file), raw);
  }
});

// ================================================================ 3. saveBook：合法自定义写回、持久化、重复保存更新

test('saveBook schedule 合法自定义：days 排序去重、写回 meta、updatedAt 更新、旧字段保留、.bak 为旧文件、重读 state 一致；重复保存更新 persisted；不创建任何额外文件（无执行器）', async (t) => {
  const root = tmpRoot(t);
  const { file, raw } = writeLegacyProject(root, 'old01');
  const cfg = cfgOf(root);
  const input = JSON.parse(JSON.stringify(CUSTOM_INPUT));
  const saved = store.saveBook(cfg, { id: 'old01', patch: { schedule: input } });
  assert.deepEqual(saved.schedule, CUSTOM_NORMALIZED);
  assert.deepEqual(input, CUSTOM_INPUT, 'saveBook 不修改请求体对象');
  assert.equal(saved.penName, '旧笔名');
  assert.equal(saved.title, '旧书测试标题');
  assert.equal(saved.status, '试写');
  assert.deepEqual(saved.genreTags, ['古言探案']);
  assert.equal(saved.synopsis, '旧简介');
  assert.deepEqual(saved.progress, { writtenChapters: 2, wordCount: null, note: '旧进度备注' });
  assert.equal(saved.updatedAt !== '2026-12-20T00:00:00.000Z', true);
  assert.ok(!Number.isNaN(Date.parse(saved.updatedAt)));

  const disk = readJson(file);
  assert.deepEqual(disk, saved);
  assert.deepEqual(disk.schedule, CUSTOM_NORMALIZED);
  assert.deepEqual(fs.readFileSync(file + '.bak'), raw, '.bak 为保存前的旧文件（无 schedule）');
  assert.deepEqual(store.discoverBooks(cfg)[0].schedule, CUSTOM_NORMALIZED);
  assert.deepEqual(store.getPublicState(cfg, {}).books[0].schedule, CUSTOM_NORMALIZED);
  // 只新增了 meta.json + .bak；schedule.enabled=true 不会触发任何执行器/额外文件
  assert.deepEqual(relFiles(root), ['projects/old01/meta.json', 'projects/old01/meta.json.bak']);

  // 重复保存：更新 schedule 与 updatedAt，.bak 滚动为上一版
  const first = fs.readFileSync(file);
  await sleep(8);
  const saved2 = store.saveBook(cfg, { id: 'old01', patch: { schedule: { write: { enabled: false, days: [7, 2], time: '07:30' }, upload: { enabled: false, days: [1] } } } });
  assert.deepEqual(saved2.schedule, {
    timezone: 'Asia/Shanghai',
    write: { enabled: false, days: [2, 7], time: '07:30' },
    upload: { enabled: false, mode: 'after_write', days: [1], time: '22:30' },
  });
  assert.notEqual(saved2.updatedAt, saved.updatedAt);
  assert.ok(Date.parse(saved2.updatedAt) >= Date.parse(saved.updatedAt));
  assert.deepEqual(readJson(file), saved2);
  assert.deepEqual(fs.readFileSync(file + '.bak'), first);
  assert.deepEqual(relFiles(root), ['projects/old01/meta.json', 'projects/old01/meta.json.bak']);
});

// ================================================================ 4. 部分 patch.schedule 合并 & 其它 patch 不丢 schedule

test('patch.schedule 部分合并：缺失字段沿用当前 book 的 schedule（不重置成默认）；{schedule:{}} 不变；其它 patch 字段与上传平台/进度保存均不丢 schedule；新书从默认合并', (t) => {
  const root = tmpRoot(t);
  writeLegacyProject(root, 'old01');
  const cfg = cfgOf(root);
  // 先写入完整自定义
  const s0 = store.saveBook(cfg, { id: 'old01', patch: { schedule: CUSTOM_NORMALIZED } }).schedule;
  assert.deepEqual(s0, CUSTOM_NORMALIZED);

  // 仅改 write.enabled：write 的 days/time 与整个 upload 保留
  const s1 = store.saveBook(cfg, { id: 'old01', patch: { schedule: { write: { enabled: false } } } });
  assert.deepEqual(s1.schedule, {
    timezone: 'Asia/Shanghai',
    write: { enabled: false, days: [1, 3, 5], time: '08:15' },
    upload: CUSTOM_NORMALIZED.upload,
  });

  // 仅改 upload.days（未排序重复）：upload 其它字段、write 全部保留
  const s2 = store.saveBook(cfg, { id: 'old01', patch: { schedule: { upload: { days: [7, 2, 7] } } } });
  assert.deepEqual(s2.schedule, {
    timezone: 'Asia/Shanghai',
    write: { enabled: false, days: [1, 3, 5], time: '08:15' },
    upload: { enabled: true, mode: 'after_write', days: [2, 7], time: '22:30' },
  });

  // 仅传 timezone：全部计划保持
  const s3 = store.saveBook(cfg, { id: 'old01', patch: { schedule: { timezone: 'Asia/Shanghai' } } });
  assert.deepEqual(s3.schedule, s2.schedule);

  // 仅改 upload.mode → scheduled：mode 变，其它保留
  const s4 = store.saveBook(cfg, { id: 'old01', patch: { schedule: { upload: { mode: 'scheduled' } } } });
  assert.deepEqual(s4.schedule, {
    timezone: 'Asia/Shanghai',
    write: { enabled: false, days: [1, 3, 5], time: '08:15' },
    upload: { enabled: true, mode: 'scheduled', days: [2, 7], time: '22:30' },
  });

  // {schedule:{}}：内容不变但算一次显式保存（updatedAt 更新、落盘）
  const beforeEmpty = fs.readFileSync(path.join(root, 'projects', 'old01', 'meta.json'));
  const s5 = store.saveBook(cfg, { id: 'old01', patch: { schedule: {} } });
  assert.deepEqual(s5.schedule, s4.schedule);
  assert.notEqual(s5.updatedAt, s4.updatedAt);
  assert.deepEqual(readJson(path.join(root, 'projects', 'old01', 'meta.json')), s5);
  assert.deepEqual(fs.readFileSync(path.join(root, 'projects', 'old01', 'meta.json.bak')), beforeEmpty);

  // 同时改 write.time 与 upload.enabled
  const s6 = store.saveBook(cfg, { id: 'old01', patch: { schedule: { write: { time: '06:05' }, upload: { enabled: false } } } });
  assert.deepEqual(s6.schedule, {
    timezone: 'Asia/Shanghai',
    write: { enabled: false, days: [1, 3, 5], time: '06:05' },
    upload: { enabled: false, mode: 'scheduled', days: [2, 7], time: '22:30' },
  });

  // 其它 patch 字段不丢 schedule：笔名/简介/进度/上传平台/参考书等
  const sPen = store.saveBook(cfg, { id: 'old01', patch: { penName: '新笔名' } });
  assert.deepEqual(sPen.schedule, s6.schedule);
  assert.equal(sPen.penName, '新笔名');
  const sSyn = store.saveBook(cfg, { id: 'old01', patch: { synopsis: '新简介', status: '连载中' } });
  assert.deepEqual(sSyn.schedule, s6.schedule);
  assert.equal(sSyn.synopsis, '新简介');
  assert.equal(sSyn.status, '连载中');
  const sProg = store.saveBook(cfg, { id: 'old01', patch: { progress: { writtenChapters: 9 } } });
  assert.deepEqual(sProg.schedule, s6.schedule);
  assert.equal(sProg.progress.writtenChapters, 9);
  const sUp = store.saveBook(cfg, { id: 'old01', patch: { uploadPlatforms: [{ platformId: 'fanqie', bookId: 'B-100' }] } });
  assert.deepEqual(sUp.schedule, s6.schedule);
  assert.equal(sUp.uploadPlatforms[0].bookId, 'B-100');
  const sEmptyPatch = store.saveBook(cfg, { id: 'old01', patch: {} });
  assert.deepEqual(sEmptyPatch.schedule, s6.schedule);
  assert.deepEqual(store.getPublicState(cfg, {}).books[0].schedule, s6.schedule);
  assert.deepEqual(readJson(path.join(root, 'projects', 'old01', 'meta.json')).schedule, s6.schedule);

  // 全新旧书（无 schedule/无保存历史）：仅传 upload.mode → 其它从默认继承，当前书默认
  const root2 = tmpRoot(t);
  writeLegacyProject(root2, 'new01');
  const n1 = store.saveBook(cfgOf(root2), { id: 'new01', patch: { schedule: { upload: { mode: 'after_write' } } } });
  assert.deepEqual(n1.schedule, {
    timezone: 'Asia/Shanghai',
    write: DEFAULT_SCHEDULE.write,
    upload: { enabled: false, mode: 'after_write', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' },
  });
  // 仅改 write.days → upload 从当前（after_write）保留
  const n2 = store.saveBook(cfgOf(root2), { id: 'new01', patch: { schedule: { write: { days: [6, 7] } } } });
  assert.deepEqual(n2.schedule.write, { enabled: false, days: [6, 7], time: '09:00' });
  assert.deepEqual(n2.schedule.upload, { enabled: false, mode: 'after_write', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' });
});

// ================================================================ 5. saveBook schedule 非法矩阵：400 INVALID_SCHEDULE 且不落盘

test('saveBook schedule 非法：未知字段/类型错/越界/空 days/坏 time/坏 timezone/坏 mode/非对象 全部 400 INVALID_SCHEDULE 中文消息，整笔 patch 不落盘（不改 meta/.bak/updatedAt）', (t) => {
  const root = tmpRoot(t);
  const { file: _file } = writeLegacyProject(root, 'old01');
  const cfg = cfgOf(root);
  // 先保存一份自定义作为当前值
  const base = store.saveBook(cfg, { id: 'old01', patch: { schedule: CUSTOM_NORMALIZED } });
  assert.deepEqual(base.schedule, CUSTOM_NORMALIZED);
  const metaFile = path.join(root, 'projects', 'old01', 'meta.json');
  const before = fs.readFileSync(metaFile);
  const bakBefore = fs.readFileSync(metaFile + '.bak');
  const beforeUpdatedAt = readJson(metaFile).updatedAt;
  const beforeFiles = relFiles(root);

  const bads = [
    ['null', null, /schedule 必须是对象/],
    ['数组', [], /schedule 必须是对象/],
    ['字符串', 'Asia/Shanghai', /schedule 必须是对象/],
    ['数字', 9, /schedule 必须是对象/],
    ['布尔', false, /schedule 必须是对象/],
    ['undefined', undefined, /schedule 必须是对象/],
    ['顶层未知字段', { unknown: true }, /不支持的字段：unknown/],
    ['顶层 enabled', { enabled: true }, /不支持的字段：enabled/],
    ['顶层 cron', { ...CUSTOM_NORMALIZED, cron: '0 9 * * *' }, /不支持的字段：cron/],
    ['timezone UTC', { timezone: 'UTC' }, /schedule\.timezone/],
    ['timezone 空', { timezone: '' }, /schedule\.timezone/],
    ['timezone null', { timezone: null }, /schedule\.timezone/],
    ['write null', { write: null }, /schedule\.write 必须是对象/],
    ['write 数组', { write: [] }, /schedule\.write 必须是对象/],
    ['write 未知字段', { write: { enabled: true, days: [1], time: '09:00', foo: 1 } }, /schedule\.write 存在不支持的字段：foo/],
    ['write.enabled 字符串', { write: { enabled: 'yes' } }, /schedule\.write\.enabled 必须是布尔值/],
    ['write.enabled 1', { write: { enabled: 1 } }, /schedule\.write\.enabled 必须是布尔值/],
    ['write.enabled null', { write: { enabled: null } }, /schedule\.write\.enabled 必须是布尔值/],
    ['write.days 空', { write: { days: [] } }, /不能为空/],
    ['write.days null', { write: { days: null } }, /必须是数组/],
    ['write.days 字符串', { write: { days: '1,2' } }, /必须是数组/],
    ['write.days 数字', { write: { days: 1 } }, /必须是数组/],
    ['write.days 含 0', { write: { days: [0, 1] } }, /只能包含 1–7 的整数/],
    ['write.days 含 8', { write: { days: [1, 8] } }, /只能包含 1–7 的整数/],
    ['write.days 负数', { write: { days: [-1] } }, /只能包含 1–7 的整数/],
    ['write.days 小数', { write: { days: [1.5] } }, /只能包含 1–7 的整数/],
    ['write.days 字符串项', { write: { days: ['1'] } }, /只能包含 1–7 的整数/],
    ['write.days 布尔项', { write: { days: [true] } }, /只能包含 1–7 的整数/],
    ['write.days null项', { write: { days: [null] } }, /只能包含 1–7 的整数/],
    ['write.time 24:00', { write: { time: '24:00' } }, /schedule\.write\.time 必须是 24 小时制 HH:MM/],
    ['write.time 9:00', { write: { time: '9:00' } }, /schedule\.write\.time/],
    ['write.time 09:60', { write: { time: '09:60' } }, /schedule\.write\.time/],
    ['write.time 23:60', { write: { time: '23:60' } }, /schedule\.write\.time/],
    ['write.time 空', { write: { time: '' } }, /schedule\.write\.time/],
    ['write.time null', { write: { time: null } }, /schedule\.write\.time/],
    ['write.time 数字', { write: { time: 900 } }, /schedule\.write\.time/],
    ['upload null', { upload: null }, /schedule\.upload 必须是对象/],
    ['upload 数组', { upload: [] }, /schedule\.upload 必须是对象/],
    ['upload 未知字段', { upload: { enabled: true, days: [1], time: '21:00', extra: 1 } }, /schedule\.upload 存在不支持的字段：extra/],
    ['upload.enabled 字符串', { upload: { enabled: 'true' } }, /schedule\.upload\.enabled 必须是布尔值/],
    ['upload.enabled 0', { upload: { enabled: 0 } }, /schedule\.upload\.enabled 必须是布尔值/],
    ['upload.mode daily', { upload: { mode: 'daily' } }, /schedule\.upload\.mode 只能是 scheduled.*after_write/],
    ['upload.mode 空', { upload: { mode: '' } }, /schedule\.upload\.mode/],
    ['upload.mode 大写', { upload: { mode: 'AFTER_WRITE' } }, /schedule\.upload\.mode/],
    ['upload.mode null', { upload: { mode: null } }, /schedule\.upload\.mode/],
    ['upload.mode 布尔', { upload: { mode: true } }, /schedule\.upload\.mode/],
    ['upload.days 空', { upload: { days: [] } }, /不能为空/],
    ['upload.days 含 9', { upload: { days: [9] } }, /只能包含 1–7 的整数/],
    ['upload.days 字符串项', { upload: { days: ['2'] } }, /只能包含 1–7 的整数/],
    ['upload.time 24:00', { upload: { time: '24:00' } }, /schedule\.upload\.time/],
    ['upload.time 21:0', { upload: { time: '21:0' } }, /schedule\.upload\.time/],
    ['upload.time 数字', { upload: { time: 2100 } }, /schedule\.upload\.time/],
  ];
  for (const [label, bad, re] of bads) {
    // 同笔 patch 附带合法 synopsis：整笔应拒绝，synopsis 也不能写入
    assertInvalidSchedule(() => store.saveBook(cfg, { id: 'old01', patch: { schedule: bad, synopsis: '不应被写入的简介' } }), label, re);
    assert.deepEqual(fs.readFileSync(metaFile), before, label + '：meta 字节不变');
    assert.deepEqual(fs.readFileSync(metaFile + '.bak'), bakBefore, label + '：.bak 字节不变');
    assert.equal(readJson(metaFile).updatedAt, beforeUpdatedAt, label + '：updatedAt 不变');
    assert.equal(readJson(metaFile).synopsis, '旧简介', label + '：同笔其它字段不得写入');
    assert.deepEqual(relFiles(root), beforeFiles, label + '：不得产生新文件');
  }
  // 落盘仍为原自定义 schedule；后续合法保存仍可工作
  assert.deepEqual(readJson(metaFile).schedule, CUSTOM_NORMALIZED);
  const ok = store.saveBook(cfg, { id: 'old01', patch: { synopsis: '合法保存' } });
  assert.deepEqual(ok.schedule, CUSTOM_NORMALIZED);
  assert.equal(ok.synopsis, '合法保存');

  // 原有 patch 白名单错误码不变：未知顶层字段 UNKNOWN_FIELD / 只读字段 FIELD_READONLY
  assert.throws(() => store.saveBook(cfg, { id: 'old01', patch: { unknownField: 1 } }), (e) => e.status === 400 && e.code === 'UNKNOWN_FIELD');
  assert.throws(() => store.saveBook(cfg, { id: 'old01', patch: { title: 'x' } }), (e) => e.status === 400 && e.code === 'FIELD_READONLY');
  assert.throws(() => store.saveBook(cfg, { id: 'old01', patch: { createdAt: '2026-01-01' } }), (e) => e.status === 400 && e.code === 'FIELD_READONLY');
});

// ================================================================ 6. 回填（默认通用发现）包含默认 schedule

test('回填：默认不启用演示 seed，通用发现新写的 meta.json（含名为 trial01 的目录）都包含默认 schedule；既有旧 meta 不被 backfill 改写；再次回填幂等', (t) => {
  const root = tmpRoot(t);
  const trialDir = path.join(root, 'projects', 'trial01');
  writeText(path.join(trialDir, 'proposals', 'original-pitch.md'), '# 原创立项书｜《星灯照夜》（暂定名）\n\n> 测试夹具\n');
  writeText(path.join(trialDir, 'research', 'reference-notes.md'), '# 对标分析：测试夹具\n');
  const genDir = path.join(root, 'projects', 'gen01');
  writeText(path.join(genDir, 'proposals', 'original-pitch.md'), '# 原创立项书｜《新书夹具标题》\n');
  const old = writeLegacyProject(root, 'old01');
  const cfg = cfgOf(root);

  const res = store.ensureBackfill(cfg);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.created.sort(), ['gen01', 'trial01']);
  const trialMeta = readJson(path.join(trialDir, 'meta.json'));
  assert.deepEqual(trialMeta.schedule, DEFAULT_SCHEDULE, 'trial01 新 meta 含默认 schedule');
  // 开源版默认按通用规则发现：只读取既有立项书/草稿，不写入任何演示用的参考书、标签或平台绑定
  assert.equal(trialMeta.title, '星灯照夜');
  assert.deepEqual(trialMeta.genreTags, []);
  assert.deepEqual(trialMeta.referenceBooks, []);
  assert.deepEqual(trialMeta.uploadPlatforms, []);
  assert.deepEqual(trialMeta.progress, { writtenChapters: 0, wordCount: null, note: '' });
  assert.deepEqual(trialMeta.backfill, { version: 1, sources: ['proposals/original-pitch.md'] });
  assert.equal(trialMeta.targetReader, '');
  assert.equal(trialMeta.signMode, '');
  assert.deepEqual(trialMeta.protagonists, []);
  assert.deepEqual(trialMeta.readingTags, { main: '', theme: [], role: [], plot: [] });
  assert.deepEqual(trialMeta.contentTags, { plot: [], emotion: [], persona: [], worldview: [] });
  const genMeta = readJson(path.join(genDir, 'meta.json'));
  assert.deepEqual(genMeta.schedule, DEFAULT_SCHEDULE, '通用新 meta 含默认 schedule');
  assert.equal(genMeta.title, '新书夹具标题');
  // 既有旧 meta 不被回填改写（磁盘仍无 schedule）
  assert.deepEqual(fs.readFileSync(old.file), old.raw);
  assert.equal('schedule' in readJson(old.file), false);
  assert.equal(fs.existsSync(old.file + '.bak'), false);
  // discoverBooks 全部带合法 schedule（旧文件读取补默认）
  const books = store.discoverBooks(cfg);
  assert.equal(books.length, 3);
  for (const b of books) {
    assert.deepEqual(b.schedule, DEFAULT_SCHEDULE, b.id);
    assert.deepEqual(store.normalizeSchedule(b.schedule), DEFAULT_SCHEDULE);
  }
  // 再次回填：不创建也不改写
  const filesBefore = relFiles(root);
  const res2 = store.ensureBackfill(cfg);
  assert.deepEqual(res2.created, []);
  assert.deepEqual(relFiles(root), filesBefore);
  assert.deepEqual(fs.readFileSync(old.file), old.raw);
  // 可保存新书 schedule（gen01）并重读
  const saved = store.saveBook(cfg, { id: 'gen01', patch: { schedule: { write: { enabled: true, days: [1, 3, 5], time: '10:30' }, upload: { enabled: true, mode: 'after_write' } } } });
  assert.deepEqual(saved.schedule, {
    timezone: 'Asia/Shanghai',
    write: { enabled: true, days: [1, 3, 5], time: '10:30' },
    upload: { enabled: true, mode: 'after_write', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' },
  });
  assert.deepEqual(readJson(path.join(genDir, 'meta.json')).schedule, saved.schedule);
});

// ================================================================ 7. HTTP（index 不改，GET /state 自动带出；POST /books/save 校验/持久化）

function mount(ctxRoot) {
  const routes = new Map();
  const disposers = [];
  const ctx = {
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
      return d;
    },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path); } },
  };
  apply(ctx, { dataRoot: ctxRoot }, { probeVaultAvailable: async () => false });
  return { routes, dispose() { while (disposers.length) { try { disposers.pop()(); } catch { /* ignore */ } } } };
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

test('HTTP：GET /state 的 books 自动含默认 schedule；POST /books/save 合法 schedule 200 并持久化/重读；非法 schedule 400 INVALID_SCHEDULE 不落盘；无执行副作用', async (t) => {
  const root = tmpRoot(t);
  const legacy = writeLegacyProject(root, 'old01');
  const m = mount(root);
  t.after(() => m.dispose());
  const stateRoute = m.routes.get(BASE + '/state');
  const saveRoute = m.routes.get(BASE + '/books/save');
  assert.ok(stateRoute && saveRoute);

  // GET /state：books[0].schedule = 默认（旧 meta 未改盘）
  const st0 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st0.status, 200);
  const b0 = st0.json.books.find((b) => b.id === 'old01');
  assert.deepEqual(b0.schedule, DEFAULT_SCHEDULE);
  assert.equal('schedule' in st0.json.settings, false, 'schedule 是每本书字段，不在 settings 顶层');
  assert.deepEqual(fs.readFileSync(legacy.file), legacy.raw, 'GET /state 不改旧 meta');
  assert.equal(fs.existsSync(legacy.file + '.bak'), false);

  // POST /books/save 部分 schedule → 缺失沿用当前默认；200 {ok:true, book}
  const body = { id: 'old01', patch: { schedule: { write: { enabled: true, days: [5, 1, 5], time: '08:45' }, upload: { enabled: true, mode: 'after_write' } } } };
  const saved = await callRoute(saveRoute, { method: 'POST', headers: trusted(), body });
  assert.equal(saved.status, 200, saved.raw.slice(0, 300));
  assert.equal(saved.headers['cache-control'], 'no-store');
  assert.equal(saved.json.ok, true);
  const expected = {
    timezone: 'Asia/Shanghai',
    write: { enabled: true, days: [1, 5], time: '08:45' },
    upload: { enabled: true, mode: 'after_write', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' },
  };
  assert.deepEqual(saved.json.book.schedule, expected);
  assert.deepEqual(readJson(legacy.file).schedule, expected, 'POST 保存写回 meta.json');
  assert.deepEqual(fs.readFileSync(legacy.file + '.bak'), legacy.raw);
  for (const k of Object.keys(saved.headers)) assert.ok(!/^access-control-/i.test(k));

  // 再次 GET /state 反映已保存 schedule
  const st1 = await callRoute(stateRoute, { method: 'GET' });
  assert.deepEqual(st1.json.books.find((b) => b.id === 'old01').schedule, expected);

  // 其它 patch 不丢 schedule
  const pen = await callRoute(saveRoute, { method: 'POST', headers: trusted(), body: { id: 'old01', patch: { penName: 'HTTP 新笔名' } } });
  assert.equal(pen.status, 200);
  assert.equal(pen.json.book.penName, 'HTTP 新笔名');
  assert.deepEqual(pen.json.book.schedule, expected);

  // 非法 schedule → 400 {ok:false,error:{code:'INVALID_SCHEDULE',message}}，不落盘、不改 .bak、不改其它字段
  const before = fs.readFileSync(legacy.file);
  const bak = fs.readFileSync(legacy.file + '.bak');
  for (const bad of [{ upload: { mode: 'hourly' } }, { write: { days: [] } }, { write: { time: '25:00' } }, { timezone: 'UTC' }, { schedule: { enabled: true } }, { write: { enabled: 'yes' } }, { unknown: 1 }]) {
    const res = await callRoute(saveRoute, { method: 'POST', headers: trusted(), body: { id: 'old01', patch: { schedule: bad, synopsis: '不该写入' } } });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(res.json.ok, false);
    assert.equal(res.json.error.code, 'INVALID_SCHEDULE');
    assert.match(res.json.error.message, /[\u4e00-\u9fff]/);
    assert.deepEqual(fs.readFileSync(legacy.file), before, '非法 schedule 不改 meta');
    assert.deepEqual(fs.readFileSync(legacy.file + '.bak'), bak, '非法 schedule 不改 .bak');
    assert.equal(readJson(legacy.file).synopsis, '旧简介');
  }
  // 防伪仍生效（缺 x-novel-studio → 403，不读取/不校验 schedule）
  const forbidden = await callRoute(saveRoute, { method: 'POST', headers: { host: HOST, origin: 'http://' + HOST, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: { id: 'old01', patch: { schedule: expected } } });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(fs.readFileSync(legacy.file), before);
  // 无任何自动执行/额外文件
  assert.deepEqual(relFiles(root).filter((f) => f.startsWith('projects/old01/')), ['projects/old01/meta.json', 'projects/old01/meta.json.bak']);
});
