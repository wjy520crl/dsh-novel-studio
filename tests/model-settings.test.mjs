// tests/model-settings.test.mjs —— 架构模型分配（modelSettings）后端测试
// 口径（预填默认值 + 所有岗位均可由用户自由设置）：
//  - 新安装/缺 modelSettings/resetDefaults:true 时，预填一套 v0.3 默认方案（26 岗初始分配），页面一打开就已填好；
//  - 预填值只是初始值，不是强制规则：无政策限制，所有岗位均可自由改配/清空，任意岗位可设主用 + 可选备用/复核；
//  - 保存后以用户显式设置为准；旧 studio-data.json 里已保存的分配（含全空/部分/自定义）原样保留，不被预填默认覆盖；
//  - modelReference 保留同值只读参考；岗位目录仍只有 id/dept/name/duty（无 policy/supportsBackup/defaultModelId 等字段）。
// 运行：node --test tests/model-settings.test.mjs（或 node --test tests/*.test.mjs）
// 安全：所有 dataRoot 均为 %TEMP% 下的临时目录；账号测试只用合成元数据与假加密器/假密文，不读写真实数据或凭据。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import * as store from '../lib/store.js';
import * as vault from '../lib/vault.js';
import { apply, BASE, MAX_BODY_BYTES } from '../index.js';

const { StudioError } = store;

// ---------------------------------------------------------------- 通用夹具

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-model-test-'));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignore */
    }
  });
  return root;
}

function cfgOf(root) {
  return { dataRoot: root, openLoginUrl: 'https://fanqienovel.com/writer/zone/' };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function expectStudioError(fn, status, code) {
  let caught = null;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof StudioError, '应抛出 StudioError，实际：' + (caught && caught.stack ? caught.stack.split('\n')[0] : caught));
  assert.equal(caught.status, status, 'HTTP 状态码：' + caught.message);
  if (code !== undefined) {
    const codes = Array.isArray(code) ? code : [code];
    assert.ok(codes.includes(caught.code), `错误码应为 ${codes.join('/')}，实际 ${caught.code}（${caught.message}）`);
  }
  assert.equal(typeof caught.message, 'string');
  assert.ok(caught.message.length > 0 && caught.message.length < 300);
  return caught;
}

/** 去掉服务端派生字段 builtin，得到可提交给保存接口的模型对象。 */
function submittable(models) {
  return models.map((m) => {
    const { builtin, ...rest } = m;
    return { ...rest };
  });
}

/** 显式“全空分配”的提交体：两台内置模型 + 26 岗全部 {modelId:''}（用于验证用户可自由清空/部分分配保存；不是默认值）。 */
function defaultBody() {
  return { models: submittable(EXPECTED_MODELS), assignments: JSON.parse(JSON.stringify(EMPTY_ASSIGNMENTS)) };
}

/** v0.3 旧版默认/历史参考提交体（仅用于模拟“旧版已保存数据”或对照）。 */
function v03Body() {
  return { models: submittable(EXPECTED_MODELS), assignments: JSON.parse(JSON.stringify(V03_ASSIGNMENTS)) };
}

function customModel(id, over = {}) {
  return {
    id,
    name: '自定义模型 ' + id,
    kind: 'api',
    provider: 'openai-compatible',
    model: 'custom-model-v1',
    note: '测试用自定义模型',
    enabled: true,
    ...over,
  };
}

/** 在现有 body 的自定义模型末尾追加模型并返回它。 */
function addCustom(body, id, over = {}) {
  const m = customModel(id, over);
  body.models.push(m);
  return m;
}

/** 给若干岗位设置主用（和可选备用）。 */
function assign(body, roleId, modelId, backupModelId) {
  const entry = { modelId };
  if (backupModelId !== undefined && backupModelId !== null && backupModelId !== '') entry.backupModelId = backupModelId;
  body.assignments[roleId] = entry;
}

// ---------------------------------------------------------------- 测试用的独立事实表（纯岗位描述 + v0.3 历史参考）

const EXPECTED_MODELS = [
  {
    id: 'local-strata', name: '本地 Strata · Qwen4-35B-A3B-Balanced', kind: 'local', provider: 'qwen4-35b-a3b-balanced',
    model: 'qwen4-35b-a3b-balanced', note: '本机显卡推理；主笔与流程/账本岗', enabled: true, builtin: true,
  },
  {
    id: 'api-main', name: '主模型 API · DeepSeek-V4.1-Flash-1214', kind: 'api', provider: 'qwen',
    model: 'deepseek-v4.1-flash-1214', note: '与主会话同一路线；润色、去AI味与高价值创作岗', enabled: true, builtin: true,
  },
  {
    id: 'api-flash-1017', name: 'DeepSeek-V4.1-Flash-1017', kind: 'api', provider: 'qwen',
    model: 'deepseek-v4.1-flash-1017', note: 'API 备选 · 与主模型同源 provider qwen', enabled: true, builtin: true,
  },
];

// 26 个岗位只保留描述字段：无 policy / supportsBackup / defaultModelId / defaultBackupModelId 等预设或强制字段。
const EXPECTED_CATALOG = [
  { id: 'M01', dept: '总编室', name: '总编', duty: '立项排期·派活巡检·熔断升级·终验签发' },
  { id: 'M02', dept: '总编室', name: '内容主编', duty: '文风圣经·终审裁决·定稿会签' },
  { id: 'A01', dept: '市场策划中心', name: '市场趋势研究员', duty: '公开榜单·赛道热度·读者情绪周报' },
  { id: 'A02', dept: '市场策划中心', name: '拆书分析师', duty: '拆结构/节奏/爽点·方法论卡' },
  { id: 'A03', dept: '市场策划中心', name: '选题策划师', duty: '差异化空位·立项书与卖点' },
  { id: 'B01', dept: '故事设计中心', name: '世界观架构师', duty: '世界规则·势力·体系设定圣经' },
  { id: 'B02', dept: '故事设计中心', name: '力量数值设计师', duty: '等级·资源经济·战力刻度' },
  { id: 'B03', dept: '故事设计中心', name: '角色设计师', duty: '功能位·动机·口癖·never_do·关系网' },
  { id: 'B04', dept: '故事设计中心', name: '大纲架构师', duty: '主线·分卷断点·高潮分布·伏笔总图' },
  { id: 'B05', dept: '故事设计中心', name: '章纲编剧', duty: '节拍·场景·必写/禁偏·章末钩' },
  { id: 'C01', dept: '写作制作中心', name: '主笔写手', duty: '正文初稿与修订·一章一人' },
  { id: 'C02', dept: '写作制作中心', name: '润色师', duty: '语感·节奏·画面感·只出diff' },
  { id: 'C03', dept: '写作制作中心', name: '台词医生', duty: '关键对白·高光台词精修（按需）' },
  { id: 'C04', dept: '写作制作中心', name: '考据员', duty: '历史·职业·民俗·术语查证（按需）' },
  { id: 'D01', dept: '数据档案中心', name: '设定管理员·账房', duty: '世界书·人物·时间线·事实/伏笔账' },
  { id: 'D02', dept: '数据档案中心', name: '版本发布管理员', duty: '版本归档·发布材料·AI标识清单' },
  { id: 'E01', dept: '质量审校中心', name: '连续性审校', duty: '时间线·因果·伤势·知情权' },
  { id: 'E02', dept: '质量审校中心', name: '人设审校', duty: 'OOC·动机·口癖·never_do' },
  { id: 'E03', dept: '质量审校中心', name: '数值审校', duty: '等级·战力·资源·经济一致性' },
  { id: 'E04', dept: '质量审校中心', name: '剧情节奏审校', duty: '主线推进·爽点回收·钩子·防注水' },
  { id: 'E05', dept: '质量审校中心', name: '文字校对', duty: '错别字·病句·标点·称谓' },
  { id: 'E06', dept: '质量审校中心', name: '去AI味审校', duty: 'AI味初筛与审校·文风风险单' },
  { id: 'E07', dept: '质量审校中心', name: '合规原创审查员', duty: '内容安全·原创对照·AI标识与格式' },
  { id: 'E08', dept: '质量审校中心', name: '读者模拟试读团', duty: '爽感型/逻辑型/路人型试读·弃书点' },
  { id: 'F01', dept: '运营增长中心', name: '书名简介包装师', duty: '书名·简介·标签·封面文案' },
  { id: 'F02', dept: '运营增长中心', name: '数据复盘师', duty: '追读·留存·评论复盘（上线后）' },
];

const EXPECTED_ROLE_IDS = EXPECTED_CATALOG.map((r) => r.id);

const EMPTY_ASSIGNMENTS = Object.fromEntries(EXPECTED_ROLE_IDS.map((id) => [id, { modelId: '' }]));

// v0.3 历史参考方案（仅作 state.modelReference 参考，不是默认值、不自动生效、不参与校验）。
const V03_ASSIGNMENTS = {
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
};

const EXPECTED_REFERENCE = Object.freeze({
  note: 'v0.3 历史参考方案（仅参考，不自动生效）',
  assignments: V03_ASSIGNMENTS,
});

/** 给测试根写入含合成账号元数据的 studio-data.json（不创建 vault）。 */
function writeStudioWithAccount(root, extra = {}) {
  const studioFile = path.join(root, 'studio-data.json');
  writeJson(studioFile, {
    schemaVersion: 1,
    updatedAt: '2026-12-21T08:00:00.000Z',
    settings: { defaultUploadPlatform: 'fanqie' },
    accounts: [{
      platformId: 'fanqie', accountLabel: '13800005678', accountMasked: '•••• 5678', credentialKind: 'password',
      status: 'user_confirmed', note: '合成测试账号元数据', updatedAt: '2026-12-21T08:00:00.000Z',
    }],
    ...extra,
  });
  return studioFile;
}

const FAKE_BLOB = Buffer.from('FAKE-TEST-ONLY-CIPHERTEXT-PLACEHOLDER-0123456789', 'utf8').toString('base64');

// ================================================================ 默认值与目录

test('默认值：DEFAULT_MODELS 三项精确（含 api-flash-1017）、岗位目录只剩纯描述字段、默认 26 岗预填 v0.3 方案（2 必选/13 建议/9 本地/2 工具混合）且可自由修改', () => {
  // 模型默认值（三台内置模型保留，仍是可编辑/可禁用但不可删除；api-flash-1017 仅入池可选，不自动改配任何岗位）
  assert.deepEqual(store.DEFAULT_MODELS, EXPECTED_MODELS);
  assert.deepEqual(store.BUILTIN_MODEL_IDS, ['local-strata', 'api-main', 'api-flash-1017']);
  assert.equal(store.DEFAULT_MODELS.length, 3);
  assert.deepEqual(store.DEFAULT_MODELS[2], {
    id: 'api-flash-1017', name: 'DeepSeek-V4.1-Flash-1017', kind: 'api', provider: 'qwen',
    model: 'deepseek-v4.1-flash-1017', note: 'API 备选 · 与主模型同源 provider qwen', enabled: true, builtin: true,
  });
  assert.ok(store.DEFAULT_MODELS.every((m) => m.builtin === true && m.enabled === true));

  // 岗位目录：26 项，仅 id/dept/name/duty；不再含 policy、supportsBackup、defaultModelId、defaultBackupModelId 等
  assert.equal(store.MODEL_ROLE_CATALOG.length, 26);
  assert.deepEqual(store.MODEL_ROLE_CATALOG, EXPECTED_CATALOG);
  assert.deepEqual(store.MODEL_ROLE_IDS, EXPECTED_ROLE_IDS);
  for (const role of store.MODEL_ROLE_CATALOG) {
    assert.deepEqual(Object.keys(role).sort(), ['dept', 'duty', 'id', 'name'], role.id);
    for (const forbidden of ['policy', 'supportsBackup', 'defaultModelId', 'defaultBackupModelId', 'referenceModelId']) {
      assert.equal(forbidden in role, false, role.id + ' 不应含 ' + forbidden);
    }
  }
  assert.equal('MODEL_POLICIES' in store, false); // 不再导出/提供任何岗位政策枚举

  // 分组顺序与各组岗位数不变
  const depts = [];
  for (const role of store.MODEL_ROLE_CATALOG) if (depts[depts.length - 1] !== role.dept) depts.push(role.dept);
  assert.deepEqual(depts, ['总编室', '市场策划中心', '故事设计中心', '写作制作中心', '数据档案中心', '质量审校中心', '运营增长中心']);
  const deptCounts = {};
  for (const role of store.MODEL_ROLE_CATALOG) deptCounts[role.dept] = (deptCounts[role.dept] || 0) + 1;
  assert.deepEqual(deptCounts, { 总编室: 2, 市场策划中心: 3, 故事设计中心: 5, 写作制作中心: 4, 数据档案中心: 2, 质量审校中心: 8, 运营增长中心: 2 });
  assert.ok(!store.MODEL_ROLE_CATALOG.some((r) => r.id === 'H' || r.name === '出品人'));

  // v0.3 只读历史参考：仅作为 modelReference 存在，26 岗结构与映射原样保留
  assert.deepEqual(store.MODEL_REFERENCE, EXPECTED_REFERENCE);
  assert.equal(store.MODEL_REFERENCE.note, 'v0.3 历史参考方案（仅参考，不自动生效）');
  assert.deepEqual(Object.keys(store.MODEL_REFERENCE.assignments), EXPECTED_ROLE_IDS);
  assert.deepEqual(store.MODEL_REFERENCE.assignments, V03_ASSIGNMENTS);

  // 默认 modelSettings（预填默认值）：三台内置模型 + 26 岗预填 v0.3 方案（与 MODEL_REFERENCE 同值）。
  // 这只是让页面一打开就“已填好”的初始值，不是强制规则：保存校验保持完全自由，用户可逐岗改配或清空。
  const d = store.buildDefaultModelSettings();
  assert.equal(d.updatedAt, '');
  assert.deepEqual(d.models, EXPECTED_MODELS);
  assert.deepEqual(d.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017']);
  // 新模型只入池可选：默认 26 岗分配仍与 v0.3 参考完全一致，没有任何岗位被自动改配到 api-flash-1017
  assert.equal(Object.values(d.assignments).some((a) => a.modelId === 'api-flash-1017' || a.backupModelId === 'api-flash-1017'), false);
  assert.deepEqual(d.assignments, V03_ASSIGNMENTS);
  assert.equal(Object.keys(d.assignments).length, 26);
  assert.deepEqual(Object.keys(d.assignments), EXPECTED_ROLE_IDS);
  // 指定岗位的预填值
  assert.deepEqual(d.assignments.M01, { modelId: 'local-strata' });
  assert.deepEqual(d.assignments.M02, { modelId: 'api-main' });
  assert.deepEqual(d.assignments.C01, { modelId: 'local-strata' }); // 主笔默认本地
  assert.deepEqual(d.assignments.C02, { modelId: 'api-main' }); // 润色师默认 API
  assert.deepEqual(d.assignments.E06, { modelId: 'api-main' }); // 去AI味默认 API
  assert.deepEqual(d.assignments.E01, { modelId: 'local-strata', backupModelId: 'api-main' });
  assert.deepEqual(d.assignments.E02, { modelId: 'local-strata', backupModelId: 'api-main' });
  assert.deepEqual(d.assignments.E03, { modelId: 'local-strata' });
  assert.deepEqual(d.assignments.E05, { modelId: 'local-strata' });
  assert.deepEqual(d.assignments.F02, { modelId: 'local-strata' });
  assert.deepEqual(d.assignments.F01, { modelId: 'api-main' });
  // 统计：API 必选 2（C02/E06）；API 建议 13（M02、A02、A03、B01–B05、C03、E04、E07、E08、F01）；
  // 本地 9（M01、A01、C01、C04、D01、D02、E01、E02、F02）；工具混合 2（E03、E05，默认同样为 local-strata）。
  const apiRequired = ['C02', 'E06'];
  const apiRecommended = ['M02', 'A02', 'A03', 'B01', 'B02', 'B03', 'B04', 'B05', 'C03', 'E04', 'E07', 'E08', 'F01'];
  const localRoles = ['M01', 'A01', 'C01', 'C04', 'D01', 'D02', 'E01', 'E02', 'F02'];
  const toolHybrid = ['E03', 'E05'];
  assert.equal(apiRequired.length, 2);
  assert.equal(apiRecommended.length, 13);
  assert.equal(localRoles.length, 9);
  assert.equal(toolHybrid.length, 2);
  for (const rid of [...apiRequired, ...apiRecommended]) assert.equal(d.assignments[rid].modelId, 'api-main', rid + ' 应预填 api-main');
  for (const rid of [...localRoles, ...toolHybrid]) assert.equal(d.assignments[rid].modelId, 'local-strata', rid + ' 应预填 local-strata');
  const allRids = [...apiRequired, ...apiRecommended, ...localRoles, ...toolHybrid];
  assert.equal(new Set(allRids).size, 26);
  assert.deepEqual([...allRids].sort(), [...EXPECTED_ROLE_IDS].sort());
  const allModelIds = EXPECTED_ROLE_IDS.map((rid) => d.assignments[rid].modelId);
  assert.equal(allModelIds.filter((x) => x === 'api-main').length, 15); // 2 必选 + 13 建议
  assert.equal(allModelIds.filter((x) => x === 'local-strata').length, 11); // 9 本地 + 2 工具混合
  // 仅 E01/E02 预填非空备用 api-main；其它岗位只有 modelId
  assert.deepEqual(EXPECTED_ROLE_IDS.filter((rid) => 'backupModelId' in d.assignments[rid]), ['E01', 'E02']);
  for (const rid of EXPECTED_ROLE_IDS) {
    const keys = rid === 'E01' || rid === 'E02' ? ['modelId', 'backupModelId'] : ['modelId'];
    assert.deepEqual(Object.keys(d.assignments[rid]), keys, rid);
  }
  assert.deepEqual(d.assignments, JSON.parse(JSON.stringify(store.MODEL_REFERENCE.assignments)));

  // 常量与目录深度冻结；每次 buildDefaultModelSettings 返回全新对象
  assert.ok(Object.isFrozen(store.DEFAULT_MODELS) && Object.isFrozen(store.DEFAULT_MODELS[0]));
  assert.ok(Object.isFrozen(store.MODEL_ROLE_CATALOG) && Object.isFrozen(store.MODEL_ROLE_CATALOG[0]));
  assert.ok(Object.isFrozen(store.MODEL_REFERENCE) && Object.isFrozen(store.MODEL_REFERENCE.assignments.E01));
  const d2 = store.buildDefaultModelSettings();
  assert.notEqual(d, d2);
  assert.notEqual(d.models, d2.models);
  assert.notEqual(d.models[0], d2.models[0]);
  assert.notEqual(d.assignments, d2.assignments);
  assert.notEqual(d.assignments.M01, d2.assignments.M01);
  d.models[0].name = '被改坏';
  d.models.push({ id: 'x' });
  d.assignments.M01.modelId = 'api-main';
  const d3 = store.buildDefaultModelSettings();
  assert.deepEqual(d3, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.equal(store.DEFAULT_MODELS[0].name, EXPECTED_MODELS[0].name);
  assert.equal(store.MODEL_REFERENCE.assignments.M01.modelId, 'local-strata');
});

test('state 新字段：默认 modelSettings 预填 v0.3 / modelRoleCatalog 纯描述 / modelDefaults 预填 v0.3 / modelReference 同值，其它既有字段不变', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: {} });
  assert.equal(state.ok, true);
  assert.equal(state.schemaVersion, 1);
  assert.deepEqual(state.books, []);
  assert.deepEqual(state.accounts, [{ platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false }]);
  assert.deepEqual(state.settings, { defaultUploadPlatform: 'fanqie' });
  assert.equal(state.vaultAvailable, true);
  assert.deepEqual(state.platforms, [{ id: 'fanqie', name: '番茄小说', loginUrl: 'https://fanqienovel.com/writer/zone/', credentialKinds: ['password', 'token', 'session'] }]);

  // 新字段
  assert.deepEqual(state.modelSettings, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state.modelRoleCatalog, EXPECTED_CATALOG);
  assert.deepEqual(state.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state.modelReference, EXPECTED_REFERENCE);
  assert.equal(Object.keys(state.modelDefaults).sort().join(','), 'assignments,models');
  assert.equal(Object.keys(state.modelSettings).sort().join(','), 'assignments,models,updatedAt');
  assert.equal(Object.keys(state.modelReference).sort().join(','), 'assignments,note');
  for (const m of state.modelSettings.models) assert.deepEqual(Object.keys(m).sort(), ['builtin', 'enabled', 'id', 'kind', 'model', 'name', 'note', 'provider']);
  for (const role of state.modelRoleCatalog) assert.deepEqual(Object.keys(role).sort(), ['dept', 'duty', 'id', 'name']);
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(state.modelSettings.assignments[rid], V03_ASSIGNMENTS[rid], rid);
  assert.deepEqual(state.modelSettings.assignments.E01, { modelId: 'local-strata', backupModelId: 'api-main' });
  assert.deepEqual(state.modelSettings.assignments.E02, { modelId: 'local-strata', backupModelId: 'api-main' });
  // state 不因调用而写盘
  assert.deepEqual(fs.readdirSync(root), []);

  // 返回的是副本：修改 state 里的模型/目录/参考/默认不影响下一次 state（也不会污染常量/历史参考）
  state.modelSettings.models[0].name = '污染';
  state.modelSettings.assignments.M01.modelId = 'api-main';
  state.modelRoleCatalog[0].name = '污染';
  state.modelDefaults.models[0].name = '污染';
  state.modelDefaults.assignments.M01.modelId = 'api-main';
  state.modelDefaults.assignments.E01.backupModelId = 'custom-x';
  state.modelReference.assignments.M01.modelId = 'api-main';
  state.modelReference.note = '污染';
  const state2 = store.getPublicState(cfg, {});
  assert.deepEqual(state2.modelSettings, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state2.modelRoleCatalog, EXPECTED_CATALOG);
  assert.deepEqual(state2.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state2.modelReference, EXPECTED_REFERENCE);
  assert.deepEqual(store.MODEL_REFERENCE, EXPECTED_REFERENCE);
});

test('旧 studio-data 兼容：无 modelSettings → 预填 v0.3 默认且不改盘；已保存的 v0.3/全空/部分/自定义分配原样保留；损坏值回退预填默认', (t) => {
  // (1) 旧文件只有 settings + accounts：返回预填 v0.3 默认分配，文件字节不变
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);
  const before = fs.readFileSync(studioFile);
  const state = store.getPublicState(cfg, { vaultAvailable: false, entries: {} });
  assert.deepEqual(state.modelSettings, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state.modelReference, EXPECTED_REFERENCE);
  assert.equal(state.settings.defaultUploadPlatform, 'fanqie');
  assert.equal(state.accounts[0].accountMasked, '•••• 5678');
  assert.equal(state.accounts[0].hasCredential, false);
  assert.deepEqual(fs.readFileSync(studioFile), before);
  assert.deepEqual(Object.keys(readJson(studioFile)).sort(), ['accounts', 'schemaVersion', 'settings', 'updatedAt']);
  const sd = store.readStudioData(cfg);
  assert.deepEqual(sd.modelSettings, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.equal(sd.accounts[0].accountLabel, '13800005678');

  // (2) 缺失 studio-data.json → 预填 v0.3 默认
  const rootEmpty = tmpRoot(t);
  assert.deepEqual(store.readStudioData(cfgOf(rootEmpty)).modelSettings, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(fs.readdirSync(rootEmpty), []);

  // (3) 旧版曾保存过的 v0.3 分配：保留不改写、不迁移，也不影响 modelReference/modelDefaults
  const rLegacy = tmpRoot(t);
  const legacyStored = {
    updatedAt: '2026-12-21T09:00:00.000Z',
    models: EXPECTED_MODELS,
    assignments: V03_ASSIGNMENTS,
  };
  const legacyFile = writeStudioWithAccount(rLegacy, { modelSettings: legacyStored });
  const legacyRaw = fs.readFileSync(legacyFile);
  const legacyState = store.getPublicState(cfgOf(rLegacy), { vaultAvailable: false, entries: {} });
  assert.deepEqual(legacyState.modelSettings, legacyStored, '旧版已保存的 v0.3 分配必须原样保留');
  assert.equal(legacyState.modelSettings.assignments.C01.modelId, 'local-strata');
  assert.equal(legacyState.modelSettings.assignments.C02.modelId, 'api-main');
  assert.deepEqual(legacyState.modelSettings.assignments.E01, { modelId: 'local-strata', backupModelId: 'api-main' });
  assert.deepEqual(legacyState.modelSettings.assignments.M01, { modelId: 'local-strata' });
  assert.deepEqual(legacyState.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(legacyState.modelReference, EXPECTED_REFERENCE);
  assert.equal(legacyState.modelSettings.updatedAt, '2026-12-21T09:00:00.000Z');
  assert.deepEqual(fs.readFileSync(legacyFile), legacyRaw, '读取旧 v0.3 数据不得改写文件');
  assert.deepEqual(store.readStudioData(cfgOf(rLegacy)).modelSettings, legacyStored);
  // 同时通过新的 normalizeModelSettings 读旧数据也等于原值
  assert.deepEqual(store.normalizeModelSettings(legacyStored), legacyStored);

  // (3b) 旧文件里用户保存过的“全空分配”原样保留（不会被预填默认覆盖）；默认基线仍为预填 v0.3
  const rEmptySaved = tmpRoot(t);
  const emptyStored = { updatedAt: '2026-12-21T10:10:00.000Z', models: EXPECTED_MODELS, assignments: EMPTY_ASSIGNMENTS };
  const emptySavedFile = writeStudioWithAccount(rEmptySaved, { modelSettings: emptyStored });
  const emptySavedRaw = fs.readFileSync(emptySavedFile);
  const stEmptySaved = store.getPublicState(cfgOf(rEmptySaved), { vaultAvailable: false, entries: {} });
  assert.deepEqual(stEmptySaved.modelSettings, emptyStored, '用户保存的全空分配必须原样保留，不得被默认值覆盖');
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(stEmptySaved.modelSettings.assignments[rid], { modelId: '' }, rid);
  assert.deepEqual(stEmptySaved.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(fs.readFileSync(emptySavedFile), emptySavedRaw);
  assert.deepEqual(store.readStudioData(cfgOf(rEmptySaved)).modelSettings, emptyStored);

  // (3c) 旧文件里用户保存过的“部分分配/自定义模型”原样保留（未分配岗位保持为空，不自动补齐预填值）
  const rPartialSaved = tmpRoot(t);
  const partialAssignments = {
    ...EMPTY_ASSIGNMENTS,
    C01: { modelId: 'api-main', backupModelId: 'local-strata' },
    M01: { modelId: 'custom-old' },
    F02: { modelId: 'local-strata' },
  };
  const partialStored = {
    updatedAt: '2026-12-21T10:20:00.000Z',
    models: [EXPECTED_MODELS[0], EXPECTED_MODELS[1], EXPECTED_MODELS[2], { ...customModel('custom-old', { kind: 'api' }), builtin: false }],
    assignments: partialAssignments,
  };
  const partialSavedFile = writeStudioWithAccount(rPartialSaved, { modelSettings: partialStored });
  const partialSavedRaw = fs.readFileSync(partialSavedFile);
  const stPartialSaved = store.getPublicState(cfgOf(rPartialSaved), { vaultAvailable: false, entries: {} });
  assert.deepEqual(stPartialSaved.modelSettings, partialStored);
  assert.deepEqual(stPartialSaved.modelSettings.assignments.M01, { modelId: 'custom-old' });
  assert.deepEqual(stPartialSaved.modelSettings.assignments.C01, { modelId: 'api-main', backupModelId: 'local-strata' });
  assert.deepEqual(stPartialSaved.modelSettings.assignments.F02, { modelId: 'local-strata' });
  assert.deepEqual(stPartialSaved.modelSettings.assignments.C02, { modelId: '' }); // 未分配岗位不被自动补成 api-main
  assert.deepEqual(stPartialSaved.modelSettings.assignments.E01, { modelId: '' });
  assert.deepEqual(stPartialSaved.modelRoleCatalog, EXPECTED_CATALOG);
  assert.deepEqual(stPartialSaved.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(fs.readFileSync(partialSavedFile), partialSavedRaw);

  // (4) 旧文件也可能含自定义模型与任意岗位的备用分配（新口径保存的）：原样读回
  const r4 = tmpRoot(t);
  const custom = { ...customModel('custom-1', { kind: 'local' }), builtin: false };
  const stored = {
    updatedAt: '2026-12-21T09:30:00.000Z',
    models: [EXPECTED_MODELS[0], EXPECTED_MODELS[1], EXPECTED_MODELS[2], custom],
    assignments: { ...EMPTY_ASSIGNMENTS, C04: { modelId: 'custom-1' }, M01: { modelId: 'local-strata', backupModelId: 'custom-1' }, C02: { modelId: '' } },
  };
  writeStudioWithAccount(r4, { modelSettings: stored });
  assert.deepEqual(store.readStudioData(cfgOf(r4)).modelSettings, stored);
  assert.deepEqual(store.getPublicState(cfgOf(r4), {}).modelSettings, stored);

  // (5) 损坏/不符合新校验的已存 modelSettings → 回退预填 v0.3 默认值（不抛错、不改盘）
  const badValues = [
    null, 'text', [], {},
    { updatedAt: 'x' },
    { models: [], assignments: EMPTY_ASSIGNMENTS },
    { models: EXPECTED_MODELS, assignments: {} },
    { models: EXPECTED_MODELS, assignments: { ...EMPTY_ASSIGNMENTS, F02: undefined } },
    { models: EXPECTED_MODELS, assignments: { ...EMPTY_ASSIGNMENTS, H: { modelId: 'local-strata' } } },
    { models: EXPECTED_MODELS, assignments: { ...EMPTY_ASSIGNMENTS, C01: { modelId: 'ghost-model' } } },
    { models: EXPECTED_MODELS, assignments: { ...EMPTY_ASSIGNMENTS, C01: { modelId: '', backupModelId: 'api-main' } } },
    { models: EXPECTED_MODELS, assignments: { ...EMPTY_ASSIGNMENTS, C01: { modelId: 'api-main', backupModelId: 'api-main' } } },
    { models: EXPECTED_MODELS, assignments: { ...EMPTY_ASSIGNMENTS, C01: { modelId: 123 } } },
    { models: EXPECTED_MODELS.map((m) => (m.id === 'local-strata' ? { ...m, enabled: false } : m)), assignments: V03_ASSIGNMENTS },
    { models: [EXPECTED_MODELS[0]], assignments: EMPTY_ASSIGNMENTS },
    { models: [{ ...EXPECTED_MODELS[0], kind: 'api' }, EXPECTED_MODELS[1]], assignments: EMPTY_ASSIGNMENTS },
    { models: [{ ...EXPECTED_MODELS[0], extra: 1 }, EXPECTED_MODELS[1]], assignments: EMPTY_ASSIGNMENTS },
    { models: EXPECTED_MODELS, assignments: { ...EMPTY_ASSIGNMENTS, C01: { modelId: 'local-strata', backupModelId: 'ghost-x' } } },
  ];
  for (let i = 0; i < badValues.length; i++) {
    const r = tmpRoot(t);
    const f = writeStudioWithAccount(r, { modelSettings: badValues[i] });
    const rawBefore = fs.readFileSync(f);
    const st = store.getPublicState(cfgOf(r), { vaultAvailable: false, entries: {} });
    assert.deepEqual(st.modelSettings, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS }, 'badValues[' + i + ']');
    assert.equal(st.accounts[0].accountMasked, '•••• 5678');
    assert.deepEqual(fs.readFileSync(f), rawBefore, 'badValues[' + i + '] 读取不得改盘');
  }
});

// ================================================================ normalizeModelSettings

test('第三台内置迁移：旧版仅两台内置的已存数据读取时自动补 api-flash-1017（保留旧内置改名/provider/停用、自定义模型与分配、不改盘）；保存写回三个；缺第三内置的保存仍 400；冲突 id 内置优先', (t) => {
  // (1) 旧版真实形态：models 仅 [local-strata(已编辑), api-main(已停用且未被引用), custom-legacy]
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);
  const oldLocal = { ...EXPECTED_MODELS[0], name: '我的本地改名', provider: 'my-local-provider', model: 'my-local-model', note: '我的本地备注', enabled: true, builtin: true };
  const oldApi = { ...EXPECTED_MODELS[1], name: '我的主 API 改名', note: '主 API 备注', enabled: false, builtin: true };
  const oldCustom = { ...customModel('custom-legacy', { kind: 'api', provider: 'my-provider', model: 'my-model', note: '旧自定义模型' }), builtin: false };
  const oldAssignments = { ...EMPTY_ASSIGNMENTS, C01: { modelId: 'local-strata' }, M01: { modelId: 'custom-legacy', backupModelId: 'local-strata' }, F02: { modelId: 'local-strata' } };
  const oldStored = { updatedAt: '2026-12-21T11:00:00.000Z', models: [oldLocal, oldApi, oldCustom], assignments: oldAssignments };
  const rawFile = readJson(studioFile);
  rawFile.modelSettings = oldStored;
  fs.writeFileSync(studioFile, JSON.stringify(rawFile, null, 2) + '\n');
  const diskBefore = fs.readFileSync(studioFile);

  const state = store.getPublicState(cfg, { vaultAvailable: false, entries: {} });
  assert.equal(state.modelSettings.models.length, 4);
  assert.deepEqual(state.modelSettings.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-legacy']);
  assert.deepEqual(state.modelSettings.models[0], oldLocal, '旧内置的改名/provider/model/note/enabled 必须原样保留');
  assert.deepEqual(state.modelSettings.models[1], oldApi, '旧内置的改名与停用状态必须原样保留');
  assert.deepEqual(state.modelSettings.models[2], EXPECTED_MODELS[2], '缺失的第三台内置以默认定义补齐（enabled:true, builtin 派生 true）');
  assert.deepEqual(state.modelSettings.models[3], oldCustom, '旧自定义模型原样保留');
  assert.deepEqual(state.modelSettings.assignments, oldAssignments, '旧分配不变；不自动把任何岗位改配到新内置');
  assert.equal(state.modelSettings.updatedAt, '2026-12-21T11:00:00.000Z');
  assert.deepEqual(state.modelDefaults.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017']);
  assert.deepEqual(state.modelDefaults.assignments, V03_ASSIGNMENTS);
  assert.equal(Object.values(state.modelReference.assignments).some((a) => a.modelId === 'api-flash-1017' || a.backupModelId === 'api-flash-1017'), false);
  assert.deepEqual(store.readStudioData(cfg).modelSettings, state.modelSettings);
  assert.deepEqual(store.normalizeModelSettings(oldStored).models, state.modelSettings.models);
  assert.deepEqual(fs.readFileSync(studioFile), diskBefore, '读取迁移只在内存归一化，不主动改写磁盘');
  assert.equal(fs.existsSync(studioFile + '.bak'), false, '只读访问不得创建 .bak');

  // 下一次保存（模型设置保存，客户端提交规范化后的 4 个模型去掉 builtin）→ 写回三个内置 + 旧自定义；.bak 为迁移前旧文件
  const saved = store.saveModelSettings(cfg, { models: submittable(state.modelSettings.models), assignments: state.modelSettings.assignments });
  assert.deepEqual(saved.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-legacy']);
  assert.equal(saved.models[2].id, 'api-flash-1017');
  assert.equal(saved.models[2].enabled, true);
  assert.equal(saved.models[2].builtin, true);
  assert.equal(saved.models[2].provider, 'qwen');
  assert.equal(saved.models[2].model, 'deepseek-v4.1-flash-1017');
  assert.deepEqual(saved.models[0], oldLocal);
  assert.deepEqual(saved.models[1], oldApi);
  assert.deepEqual(saved.models[3], oldCustom);
  assert.deepEqual(saved.assignments, oldAssignments);
  const diskAfter = readJson(studioFile);
  assert.deepEqual(diskAfter.modelSettings, saved, '保存后落盘包含三台内置');
  assert.deepEqual(fs.readFileSync(studioFile + '.bak'), diskBefore, '.bak 为保存前的旧两内置格式原文件');
  assert.deepEqual(diskAfter.accounts, rawFile.accounts, '迁移/保存不丢账号');

  // (2) 缺第三内置的保存提交不迁移、直接 400（内置集合为 3 个必须齐全），且不改盘
  {
    const r2 = tmpRoot(t);
    const c2 = cfgOf(r2);
    const f2 = writeStudioWithAccount(r2);
    const before2 = fs.readFileSync(f2);
    const missing = { models: submittable([EXPECTED_MODELS[0], EXPECTED_MODELS[1]]), assignments: EMPTY_ASSIGNMENTS };
    const err = expectStudioError(() => store.saveModelSettings(c2, missing), 400, 'VALIDATION_ERROR');
    assert.match(err.message, /api-flash-1017/);
    assert.deepEqual(fs.readFileSync(f2), before2);
    // 通过 HTTP 保存同样 400（同源 trusted 由既有 HTTP 用例覆盖；此处验证业务入口）
  }

  // (3) 旧数据里已有自定义 id='api-flash-1017'（旧版允许）→ 内置优先：替换为内置默认定义（enabled:true, kind:api, provider qwen），其它自定义/分配保留
  {
    const r3 = tmpRoot(t);
    const c3 = cfgOf(r3);
    const f3 = writeStudioWithAccount(r3);
    const conflictCustom = { ...customModel('api-flash-1017', { kind: 'local', name: '旧自定义占坑', provider: 'old-provider', model: 'old-model', note: '旧备注', enabled: false }), builtin: false };
    const otherCustom = { ...customModel('custom-other'), builtin: false };
    const conflictAssignments = { ...EMPTY_ASSIGNMENTS, C01: { modelId: 'api-flash-1017' }, M01: { modelId: 'custom-other', backupModelId: 'api-flash-1017' } };
    const conflictStored = { updatedAt: '2026-12-21T11:10:00.000Z', models: [EXPECTED_MODELS[0], EXPECTED_MODELS[1], conflictCustom, otherCustom], assignments: conflictAssignments };
    const rf = readJson(f3);
    rf.modelSettings = conflictStored;
    fs.writeFileSync(f3, JSON.stringify(rf, null, 2) + '\n');
    const before3 = fs.readFileSync(f3);
    const st3 = store.getPublicState(c3, { vaultAvailable: false, entries: {} });
    assert.deepEqual(st3.modelSettings.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-other']);
    assert.deepEqual(st3.modelSettings.models[2], EXPECTED_MODELS[2], '冲突的自定义 id 被内置默认定义取代（内置优先）');
    assert.equal(st3.modelSettings.models[2].builtin, true);
    assert.equal(st3.modelSettings.models[2].kind, 'api');
    assert.equal(st3.modelSettings.models[2].provider, 'qwen');
    assert.equal(st3.modelSettings.models[2].model, 'deepseek-v4.1-flash-1017');
    assert.equal(st3.modelSettings.models[2].enabled, true);
    assert.deepEqual(st3.modelSettings.models[3], otherCustom);
    assert.deepEqual(st3.modelSettings.assignments, conflictAssignments, '分配保留，原引用该 id 的岗位现在指向内置新模型');
    assert.deepEqual(fs.readFileSync(f3), before3, '冲突迁移也只发生在内存，不主动改盘');
    const saved3 = store.saveModelSettings(c3, { models: submittable(st3.modelSettings.models), assignments: st3.modelSettings.assignments });
    assert.deepEqual(saved3.models[2], EXPECTED_MODELS[2]);
    assert.equal(readJson(f3).modelSettings.models[2].provider, 'qwen');
  }

  // (4) 用户已在旧数据中显式编辑/停用第三内置（builtin:true）→ 迁移不覆盖其编辑（只补缺失的新内置）
  {
    const r4 = tmpRoot(t);
    const c4 = cfgOf(r4);
    const f4 = writeStudioWithAccount(r4);
    const editedThird = { ...EXPECTED_MODELS[2], name: '我的 1017 备选', provider: 'qwen-custom', model: 'deepseek-v4.1-flash-1017-custom', note: '我改的备注', enabled: false, builtin: true };
    const rf = readJson(f4);
    rf.modelSettings = { updatedAt: '2026-12-21T11:20:00.000Z', models: [EXPECTED_MODELS[0], EXPECTED_MODELS[1], editedThird], assignments: EMPTY_ASSIGNMENTS };
    fs.writeFileSync(f4, JSON.stringify(rf, null, 2) + '\n');
    const st4 = store.getPublicState(c4, { vaultAvailable: false, entries: {} });
    assert.deepEqual(st4.modelSettings.models[2], editedThird, '第三内置已被用户编辑/停用时不得被迁移重置为默认');
    assert.equal(st4.modelSettings.models.length, 3);
  }
});

test('normalizeModelSettings：内置顺序固定、自定义顺序保留、builtin 服务端派生；空 modelId / 任意岗位 backup / 部分分配均合法', () => {
  const customA = customModel('custom-a');
  delete customA.note;
  delete customA.enabled;
  const body = {
    updatedAt: '2026-12-21T10:00:00.000Z',
    models: [
      customA,
      { ...submittable([EXPECTED_MODELS[1]])[0] },
      { ...submittable([EXPECTED_MODELS[2]])[0] },
      { ...submittable([EXPECTED_MODELS[0]])[0], name: '  改名的本地  ' },
      customModel('custom-b', { kind: 'local', enabled: false }),
    ],
    assignments: {
      ...EMPTY_ASSIGNMENTS,
      C02: { modelId: 'local-strata' }, // 任意岗位任意模型（这里 C02→local-strata 也合法）
      C01: { modelId: 'custom-a', backupModelId: 'api-main' }, // 非 E01/E02 岗位也可设备用
      M01: { modelId: 'api-main', backupModelId: 'local-strata' },
      F02: { modelId: 'custom-a', backupModelId: '' }, // 空备用省略
      E01: { modelId: '', backupModelId: '' }, // 未分配 + 空备用 → 未分配
      D01: { modelId: '' }, // 显式未分配
      A01: { modelId: 'custom-a', backupModelId: null }, // null 视为不设备用
      B01: { modelId: 'custom-a', backupModelId: undefined },
    },
  };
  const out = store.normalizeModelSettings(body);
  assert.deepEqual(out.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-a', 'custom-b']);
  assert.equal(out.models[0].name, '改名的本地');
  assert.deepEqual(out.models.map((m) => m.builtin), [true, true, true, false, false]);
  assert.equal(out.models[2].provider, 'qwen');
  assert.equal(out.models[2].model, 'deepseek-v4.1-flash-1017');
  assert.equal(out.models[3].note, '');
  assert.equal(out.models[3].enabled, true);
  assert.equal(out.models[4].builtin, false);
  assert.equal(out.models[4].enabled, false);
  assert.equal(out.updatedAt, '2026-12-21T10:00:00.000Z');

  // 任意岗位任意模型/备用：只校验存在、启用、不与主用相同、主用非空
  assert.deepEqual(out.assignments.C02, { modelId: 'local-strata' });
  assert.deepEqual(out.assignments.C01, { modelId: 'custom-a', backupModelId: 'api-main' });
  assert.deepEqual(out.assignments.M01, { modelId: 'api-main', backupModelId: 'local-strata' });
  assert.deepEqual(out.assignments.F02, { modelId: 'custom-a' });
  assert.deepEqual(out.assignments.E01, { modelId: '' });
  assert.deepEqual(out.assignments.D01, { modelId: '' });
  assert.deepEqual(out.assignments.A01, { modelId: 'custom-a' });
  assert.deepEqual(out.assignments.B01, { modelId: 'custom-a' });
  // 未在输入中设置的岗位保持未分配
  for (const rid of ['M02', 'A02', 'B02', 'C03', 'C04', 'E06', 'F01']) {
    assert.deepEqual(out.assignments[rid], { modelId: '' }, rid);
    assert.equal('backupModelId' in out.assignments[rid], false);
  }
  // 输出恰好 26 个键，每项仅 modelId/可选 backupModelId；空备用绝不保存
  assert.equal(Object.keys(out.assignments).length, 26);
  assert.deepEqual(Object.keys(out.assignments), EXPECTED_ROLE_IDS);
  for (const rid of EXPECTED_ROLE_IDS) {
    const keys = Object.keys(out.assignments[rid]);
    assert.ok(keys.includes('modelId'));
    assert.ok(keys.every((k) => k === 'modelId' || k === 'backupModelId'), rid);
    if ('backupModelId' in out.assignments[rid]) assert.ok(typeof out.assignments[rid].backupModelId === 'string' && out.assignments[rid].backupModelId.length > 0, rid);
  }
  // 自定义模型未参与分配也合法
  assert.equal('custom-b' in out.assignments, false);

  // 全部 26 岗均可设置非空备用：主用 api-main、备用 local-strata
  const allBackup = { models: submittable(EXPECTED_MODELS), assignments: Object.fromEntries(EXPECTED_ROLE_IDS.map((rid) => [rid, { modelId: 'api-main', backupModelId: 'local-strata' }])) };
  const outAllBackup = store.normalizeModelSettings(allBackup);
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(outAllBackup.assignments[rid], { modelId: 'api-main', backupModelId: 'local-strata' }, rid);

  // 全部未分配（空）也是合法状态：即使自定义模型全部停用，只要至少一个内置模型启用
  const allEmpty = {
    models: [submittable([EXPECTED_MODELS[0]])[0], { ...submittable([EXPECTED_MODELS[1]])[0], enabled: false }, submittable([EXPECTED_MODELS[2]])[0], customModel('custom-off', { enabled: false })],
    assignments: EXPECTED_ROLE_IDS.map((rid) => [rid, { modelId: '' }]),
  };
  allEmpty.assignments = Object.fromEntries(allEmpty.assignments);
  const outEmpty = store.normalizeModelSettings(allEmpty);
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(outEmpty.assignments[rid], { modelId: '' }, rid);
  // 全部未分配但模型全新（含启用）也合法
  assert.deepEqual(store.normalizeModelSettings({ models: submittable(EXPECTED_MODELS), assignments: EMPTY_ASSIGNMENTS }).assignments, EMPTY_ASSIGNMENTS);

  // 缺省项与默认值
  assert.equal(store.normalizeModelSettings({ models: submittable(EXPECTED_MODELS), assignments: EMPTY_ASSIGNMENTS }).updatedAt, '');
  assert.equal(store.normalizeModelSettings({ updatedAt: 123, models: submittable(EXPECTED_MODELS), assignments: EMPTY_ASSIGNMENTS }).updatedAt, '');

  // 输入中带 builtin：默认忽略并重新派生（不信任客户端值）；{allowBuiltin:false} 时拒绝
  {
    const forged = {
      models: [
        { ...EXPECTED_MODELS[0], builtin: false },
        { ...EXPECTED_MODELS[1], builtin: false },
        { ...EXPECTED_MODELS[2], builtin: false },
        { ...customModel('custom-forged'), builtin: true },
      ],
      assignments: { ...EMPTY_ASSIGNMENTS, C01: { modelId: 'custom-forged' } },
    };
    const outForged = store.normalizeModelSettings(forged);
    assert.deepEqual(outForged.models, [...EXPECTED_MODELS, { ...customModel('custom-forged'), builtin: false }]);
    assert.equal(outForged.models[3].builtin, false);
    // 旧版只有两台内置的输入经默认 normalize 会自动补齐第三台（迁移）
    const outLegacy = store.normalizeModelSettings({
      models: [submittable([EXPECTED_MODELS[0]])[0], submittable([EXPECTED_MODELS[1]])[0]],
      assignments: EMPTY_ASSIGNMENTS,
    });
    assert.deepEqual(outLegacy.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017']);
    assert.deepEqual(outLegacy.models[2], EXPECTED_MODELS[2]);
    assert.deepEqual(outLegacy.assignments, EMPTY_ASSIGNMENTS);
    expectStudioError(() => store.normalizeModelSettings(forged, { allowBuiltin: false }), 400, 'FIELD_READONLY');
    // 未知字段（builtin 之外）仍拒绝
    const withUnknown = JSON.parse(JSON.stringify(forged));
    withUnknown.models[0].hacked = true;
    expectStudioError(() => store.normalizeModelSettings(withUnknown), 400, 'UNKNOWN_FIELD');
  }

  // 不修改传入对象（structuredClone 保留值为 undefined 的键，避免 JSON 序列化丢键造成假差异）
  const bodyCopy = structuredClone(body);
  store.normalizeModelSettings(body);
  assert.deepEqual(body, bodyCopy);

  // 缺参数 / 策略错误
  expectStudioError(() => store.normalizeModelSettings(null), 400, 'VALIDATION_ERROR');
  expectStudioError(() => store.normalizeModelSettings([]), 400, 'VALIDATION_ERROR');
  expectStudioError(() => store.normalizeModelSettings({ models: [], assignments: EMPTY_ASSIGNMENTS }), 400, 'VALIDATION_ERROR');
  expectStudioError(() => store.normalizeModelSettings({ models: submittable(EXPECTED_MODELS).map((m) => ({ ...m, enabled: false })), assignments: EMPTY_ASSIGNMENTS }), 400, 'VALIDATION_ERROR');
});

// ================================================================ saveModelSettings：正常路径

test('saveModelSettings：任意岗位任意模型显式保存；空 modelId 与部分分配成功且不自动补全；持久化/保留 accounts/settings/.bak/不碰 vault', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);
  const vaultFile = path.join(root, 'secrets.vault.json');
  const initialRaw = fs.readFileSync(studioFile);
  const initialAccounts = readJson(studioFile).accounts;

  // 显式设置一部分岗位，其余保持未分配：C01（原本地主笔）→ API 模型；C02（原 API 必选）→ 本地 Strata；
  // M01 主用 custom-a + 备用 custom-b；C02 主用 local-strata + 备用 api-main；F02 主用 custom-b；其它 22 岗不分配。
  const body = defaultBody();
  body.models[0].name = '  本地主力（改名）  ';
  body.models[0].provider = 'local-provider.v2';
  body.models[0].model = 'qwen-local-v2';
  body.models[0].note = '改过的备注';
  body.models[1].name = '主 API（改名）';
  body.models[1].note = '';
  addCustom(body, 'custom-a', { kind: 'local', name: '  自定义甲  ' });
  addCustom(body, 'custom-b', { enabled: true });
  addCustom(body, 'custom-off', { enabled: false });
  assign(body, 'C01', 'api-main');
  assign(body, 'C02', 'local-strata', 'api-main');
  assign(body, 'M01', 'custom-a', 'custom-b');
  assign(body, 'F02', 'custom-b');
  // 其余岗位保持 {modelId:''}
  const expectedAssignments = {
    ...EMPTY_ASSIGNMENTS,
    C01: { modelId: 'api-main' },
    C02: { modelId: 'local-strata', backupModelId: 'api-main' },
    M01: { modelId: 'custom-a', backupModelId: 'custom-b' },
    F02: { modelId: 'custom-b' },
  };

  const before = Date.now();
  const saved = store.saveModelSettings(cfg, body);
  const after = Date.now();

  // 返回值规范化
  assert.deepEqual(Object.keys(saved).sort(), ['assignments', 'models', 'updatedAt']);
  assert.equal(saved.updatedAt, new Date(saved.updatedAt).toISOString());
  assert.ok(Date.parse(saved.updatedAt) >= before - 1000 && Date.parse(saved.updatedAt) <= after + 1000);
  assert.notEqual(saved.updatedAt, '');
  assert.deepEqual(saved.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-a', 'custom-b', 'custom-off']);
  assert.deepEqual(saved.models[0], {
    id: 'local-strata', name: '本地主力（改名）', kind: 'local', provider: 'local-provider.v2', model: 'qwen-local-v2',
    note: '改过的备注', enabled: true, builtin: true,
  });
  assert.deepEqual(saved.models[1], {
    id: 'api-main', name: '主 API（改名）', kind: 'api', provider: 'qwen', model: 'deepseek-v4.1-flash-1214', note: '', enabled: true, builtin: true,
  });
  assert.deepEqual(saved.models[2], EXPECTED_MODELS[2]); // 第三台内置原样保留
  assert.deepEqual(saved.models[3], {
    id: 'custom-a', name: '自定义甲', kind: 'local', provider: 'openai-compatible', model: 'custom-model-v1', note: '测试用自定义模型', enabled: true, builtin: false,
  });
  assert.equal(saved.models[4].id, 'custom-b');
  assert.equal(saved.models[4].builtin, false);
  assert.equal(saved.models[5].id, 'custom-off');
  assert.equal(saved.models[5].enabled, false);
  assert.equal(saved.models[5].builtin, false);
  assert.deepEqual(saved.models.map((m) => m.builtin), [true, true, true, false, false, false]);

  // 分配：显式设置的岗位被准确保存（含非 E01/E02 岗位的备用），其余岗位保持未分配、不被自动补全
  assert.deepEqual(saved.assignments, expectedAssignments);
  assert.equal(Object.keys(saved.assignments).length, 26);
  for (const rid of EXPECTED_ROLE_IDS) {
    if (rid === 'C01') assert.deepEqual(saved.assignments[rid], { modelId: 'api-main' });
    else if (rid === 'C02') assert.deepEqual(saved.assignments[rid], { modelId: 'local-strata', backupModelId: 'api-main' });
    else if (rid === 'M01') assert.deepEqual(saved.assignments[rid], { modelId: 'custom-a', backupModelId: 'custom-b' });
    else if (rid === 'F02') assert.deepEqual(saved.assignments[rid], { modelId: 'custom-b' });
    else assert.deepEqual(saved.assignments[rid], { modelId: '' }, rid + ' 未分配岗位不得被自动补全');
  }
  for (const rid of ['C01', 'C04', 'M02', 'E01', 'E02', 'E06', 'F01']) {
    if (!['C02', 'M01'].includes(rid)) assert.equal('backupModelId' in saved.assignments[rid], false, rid);
  }

  // 落盘：studio-data.json 含 accounts（原样保留）、settings、modelSettings；两个 updatedAt 同步
  const disk = readJson(studioFile);
  assert.equal(disk.schemaVersion, 1);
  assert.equal(disk.updatedAt, saved.updatedAt);
  assert.deepEqual(disk.modelSettings, saved);
  assert.deepEqual(disk.accounts, initialAccounts);
  assert.deepEqual(disk.settings, { defaultUploadPlatform: 'fanqie' });
  // .bak 为保存前的旧文件内容（含旧 accounts、不含 modelSettings）
  assert.ok(fs.existsSync(studioFile + '.bak'));
  assert.deepEqual(fs.readFileSync(studioFile + '.bak'), initialRaw);
  assert.ok(!('modelSettings' in readJson(studioFile + '.bak')));
  // 绝不创建/修改 vault 与 meta；不留 tmp
  assert.equal(fs.existsSync(vaultFile), false);
  assert.ok(fs.readdirSync(root).every((n) => !/\.tmp-/.test(n)));

  // state：modelSettings 反映已保存值；modelDefaults 仍是预填 v0.3 基线；modelReference 同值只读参考；accounts/settings 不变
  const state = store.getPublicState(cfg, { vaultAvailable: false, entries: {} });
  assert.deepEqual(state.modelSettings, saved);
  assert.deepEqual(state.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state.modelRoleCatalog, EXPECTED_CATALOG);
  assert.deepEqual(state.modelReference, EXPECTED_REFERENCE);
  assert.equal(state.settings.defaultUploadPlatform, 'fanqie');
  assert.equal(state.accounts[0].accountMasked, '•••• 5678');
  assert.equal(state.accounts[0].note, '合成测试账号元数据');
  assert.equal(state.books.length, 0);

  // 再次保存：.bak 滚动为上一次保存后的内容；删除未被任何非空分配引用的 custom-off 允许
  const savedRaw1 = fs.readFileSync(studioFile);
  const body2 = JSON.parse(JSON.stringify(body));
  body2.models = body2.models.filter((m) => m.id !== 'custom-off');
  const saved2 = store.saveModelSettings(cfg, body2);
  assert.deepEqual(saved2.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-a', 'custom-b']);
  assert.deepEqual(saved2.assignments, expectedAssignments);
  assert.deepEqual(fs.readFileSync(studioFile + '.bak'), savedRaw1);
  assert.deepEqual(readJson(studioFile).modelSettings, saved2);
  assert.deepEqual(store.readStudioData(cfg).modelSettings, saved2);

  // 部分分配 -> 全部清空为未分配：保存成功，原自定义模型保留、25/26 岗为空
  const cleared = JSON.parse(JSON.stringify(body2));
  for (const rid of EXPECTED_ROLE_IDS) cleared.assignments[rid] = { modelId: '' };
  cleared.assignments.E01 = { modelId: '', backupModelId: '' };
  const savedEmpty = store.saveModelSettings(cfg, cleared);
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(savedEmpty.assignments[rid], { modelId: '' }, rid);
  assert.deepEqual(savedEmpty.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-a', 'custom-b']);
  assert.deepEqual(readJson(studioFile).accounts, initialAccounts);
  assert.equal(readJson(studioFile).modelSettings.assignments.C01.modelId, '');
});

test('saveModelSettings：所有 26 岗都可设主用 + 备用（不再限 E01/E02），任意已启用模型可任意分配', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);

  // (1) 所有 26 岗：主用 api-main，备用 local-strata（全部非空 backup）
  const allBackup = defaultBody();
  for (const rid of EXPECTED_ROLE_IDS) assign(allBackup, rid, 'api-main', 'local-strata');
  const saved = store.saveModelSettings(cfg, allBackup);
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(saved.assignments[rid], { modelId: 'api-main', backupModelId: 'local-strata' }, rid);
  assert.deepEqual(readJson(studioFile).modelSettings, saved);

  // (2) 自定义模型 + 混合任意分配：C01→custom-x（原本地主笔）、C02→local-strata（原 API 必选）、E06→custom-y（备用 custom-x）、
  //     M01→未分配、其余岗位各不相同；全部 26 岗仍保留键
  const mix = defaultBody();
  addCustom(mix, 'custom-x', { kind: 'local' });
  addCustom(mix, 'custom-y', { kind: 'api' });
  assign(mix, 'C01', 'custom-x', 'local-strata');
  assign(mix, 'C02', 'local-strata', 'api-main');
  assign(mix, 'E06', 'custom-y', 'custom-x');
  assign(mix, 'E01', 'api-main', 'custom-y');
  assign(mix, 'M02', 'custom-y');
  assign(mix, 'M01', '');
  const savedMix = store.saveModelSettings(cfg, mix);
  assert.deepEqual(savedMix.assignments.C01, { modelId: 'custom-x', backupModelId: 'local-strata' });
  assert.deepEqual(savedMix.assignments.C02, { modelId: 'local-strata', backupModelId: 'api-main' });
  assert.deepEqual(savedMix.assignments.E06, { modelId: 'custom-y', backupModelId: 'custom-x' });
  assert.deepEqual(savedMix.assignments.E01, { modelId: 'api-main', backupModelId: 'custom-y' });
  assert.deepEqual(savedMix.assignments.M02, { modelId: 'custom-y' });
  assert.deepEqual(savedMix.assignments.M01, { modelId: '' });
  for (const rid of ['A01', 'A02', 'A03', 'B01', 'B02', 'B03', 'B04', 'B05', 'C03', 'C04', 'D01', 'D02', 'E02', 'E03', 'E04', 'E05', 'E07', 'E08', 'F01', 'F02']) {
    assert.deepEqual(savedMix.assignments[rid], { modelId: '' }, rid);
  }
  assert.deepEqual(readJson(studioFile).modelSettings, savedMix);

  // (3) 取消某岗位备用（空串/null/省略）→ 仅保留主用；取消主用（无备用）→ 未分配
  const drop = JSON.parse(JSON.stringify(mix));
  drop.assignments.C01 = { modelId: 'custom-x', backupModelId: '' };
  drop.assignments.C02 = { modelId: 'local-strata', backupModelId: null };
  delete drop.assignments.E06.backupModelId;
  const savedDrop = store.saveModelSettings(cfg, drop);
  assert.deepEqual(savedDrop.assignments.C01, { modelId: 'custom-x' });
  assert.deepEqual(savedDrop.assignments.C02, { modelId: 'local-strata' });
  assert.deepEqual(savedDrop.assignments.E06, { modelId: 'custom-y' });
  const unassign = JSON.parse(JSON.stringify(drop));
  unassign.assignments.M02 = { modelId: '' };
  unassign.assignments.E01 = { modelId: '' };
  const savedUnassign = store.saveModelSettings(cfg, unassign);
  assert.deepEqual(savedUnassign.assignments.M02, { modelId: '' });
  assert.deepEqual(savedUnassign.assignments.E01, { modelId: '' });
  assert.equal('backupModelId' in savedUnassign.assignments.M02, false);
  assert.equal('backupModelId' in savedUnassign.assignments.E01, false);
});

test('saveModelSettings：内置 name/provider/model/note 可改；未被非空分配引用的模型（含内置）可停用；resetDefaults:true 恢复内置 + v0.3 预填分配', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);
  const accountsBefore = readJson(studioFile).accounts;

  // 把全部岗位改配到 api-main（未分配任何 custom、未引用 local-strata）、加自定义模型，并禁用 local-strata
  const disableLocal = defaultBody();
  disableLocal.models[0].enabled = false;
  disableLocal.models[1].name = 'API 新名字';
  disableLocal.models[1].provider = 'qwen';
  disableLocal.models[1].model = 'deepseek-v4.1-flash-1214';
  disableLocal.models[1].note = 'API 备注已更新';
  addCustom(disableLocal, 'custom-z', { kind: 'local', provider: 'ollama', model: 'qwen3:32b', note: '自定义本地兜底', enabled: true });
  assign(disableLocal, 'M01', 'api-main', 'custom-z');
  assign(disableLocal, 'C02', 'api-main', 'custom-z');
  assign(disableLocal, 'E01', 'api-main', 'custom-z');
  const savedDisabled = store.saveModelSettings(cfg, disableLocal);
  assert.equal(savedDisabled.models[0].enabled, false);
  assert.equal(savedDisabled.models[0].builtin, true);
  assert.equal(savedDisabled.models[1].builtin, true);
  assert.equal(savedDisabled.models[1].name, 'API 新名字');
  assert.equal(savedDisabled.models[1].note, 'API 备注已更新');
  assert.equal(savedDisabled.models[2].builtin, true); // api-flash-1017 未被引用，保持启用
  assert.equal(savedDisabled.models[2].enabled, true);
  assert.equal(savedDisabled.models[3].id, 'custom-z');
  assert.equal(savedDisabled.models[3].builtin, false);
  assert.equal(savedDisabled.models[3].enabled, true);
  assert.deepEqual(savedDisabled.assignments.M01, { modelId: 'api-main', backupModelId: 'custom-z' });
  assert.deepEqual(savedDisabled.assignments.C02, { modelId: 'api-main', backupModelId: 'custom-z' });
  assert.deepEqual(savedDisabled.assignments.E01, { modelId: 'api-main', backupModelId: 'custom-z' });
  // 其余 23 岗仍未分配
  for (const rid of EXPECTED_ROLE_IDS) {
    if (!['M01', 'C02', 'E01'].includes(rid)) assert.deepEqual(savedDisabled.assignments[rid], { modelId: '' }, rid);
  }
  assert.deepEqual(readJson(studioFile).modelSettings, savedDisabled);
  assert.deepEqual(readJson(studioFile).accounts, accountsBefore);

  // resetDefaults:true 忽略其它字段（即使带未知字段/非法 models/assignments）→ 三台内置（恢复默认 enabled/name/...）+ v0.3 预填 26 岗
  const resetRawBefore = fs.readFileSync(studioFile);
  const reset = store.saveModelSettings(cfg, {
    resetDefaults: true,
    models: 'ignored-and-invalid',
    assignments: { garbage: true },
    unknownTop: 123,
  });
  assert.deepEqual(Object.keys(reset).sort(), ['assignments', 'models', 'updatedAt']);
  assert.equal(reset.updatedAt, new Date(reset.updatedAt).toISOString());
  assert.notEqual(reset.updatedAt, '');
  assert.deepEqual(reset.models, EXPECTED_MODELS); // 内置模型回到出厂 enabled:true 与默认名称等
  assert.deepEqual(reset.assignments, V03_ASSIGNMENTS); // 恢复为预填的 v0.3 默认方案（不是全空）
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(reset.assignments[rid], V03_ASSIGNMENTS[rid], rid);
  assert.deepEqual(reset.assignments.E01, { modelId: 'local-strata', backupModelId: 'api-main' });
  assert.deepEqual(reset.assignments.E02, { modelId: 'local-strata', backupModelId: 'api-main' });
  assert.deepEqual(reset.assignments.C01, { modelId: 'local-strata' });
  assert.deepEqual(reset.assignments.C02, { modelId: 'api-main' });
  assert.deepEqual(reset.assignments.E06, { modelId: 'api-main' });
  assert.equal(Object.values(reset.assignments).filter((a) => a.modelId === 'api-main').length, 15);
  assert.equal(Object.values(reset.assignments).filter((a) => a.modelId === 'local-strata').length, 11);
  const diskAfterReset = readJson(studioFile);
  assert.equal(diskAfterReset.updatedAt, reset.updatedAt);
  assert.deepEqual(diskAfterReset.modelSettings, reset);
  assert.deepEqual(diskAfterReset.accounts, accountsBefore);
  assert.deepEqual(diskAfterReset.settings, { defaultUploadPlatform: 'fanqie' });
  assert.deepEqual(fs.readFileSync(studioFile + '.bak'), resetRawBefore);
  // state：modelSettings = 重置结果；modelDefaults 为预填 v0.3 基线；modelReference 同值只读参考
  const state = store.getPublicState(cfg, {});
  assert.deepEqual(state.modelSettings, reset);
  assert.deepEqual(state.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state.modelReference, EXPECTED_REFERENCE);

  // resetDefaults:false → 走正常校验路径（缺 models 报 400）；非布尔 resetDefaults → 400，且不改盘
  expectStudioError(() => store.saveModelSettings(cfg, { resetDefaults: false, assignments: EMPTY_ASSIGNMENTS }), 400, 'VALIDATION_ERROR');
  expectStudioError(() => store.saveModelSettings(cfg, { resetDefaults: 'yes' }), 400, 'VALIDATION_ERROR');
  expectStudioError(() => store.saveModelSettings(cfg, { resetDefaults: 1 }), 400, 'VALIDATION_ERROR');
  assert.deepEqual(readJson(studioFile).modelSettings, reset);

  // 另一场景：只禁用未被引用的内置 api-main（所有非空分配只引用 local-strata）也合法；内置至少保留一个启用
  const r2 = tmpRoot(t);
  const c2 = cfgOf(r2);
  writeStudioWithAccount(r2);
  const onlyLocal = defaultBody();
  onlyLocal.models[1].enabled = false; // api-main 未被任何非空分配引用
  assign(onlyLocal, 'C01', 'local-strata');
  assign(onlyLocal, 'C02', 'local-strata');
  const savedOnlyLocal = store.saveModelSettings(c2, onlyLocal);
  assert.equal(savedOnlyLocal.models[1].enabled, false);
  assert.deepEqual(savedOnlyLocal.assignments.C01, { modelId: 'local-strata' });
  assert.deepEqual(savedOnlyLocal.assignments.C02, { modelId: 'local-strata' });
  // 未引用任何模型的 custom 可自由禁用/删除
  const savedOnlyLocal2Body = JSON.parse(JSON.stringify(onlyLocal));
  addCustom(savedOnlyLocal2Body, 'custom-unused', { enabled: true });
  const savedWithUnused = store.saveModelSettings(c2, savedOnlyLocal2Body);
  assert.equal(savedWithUnused.models.find((m) => m.id === 'custom-unused').enabled, true);
  const disableUnused = JSON.parse(JSON.stringify(savedOnlyLocal2Body));
  disableUnused.models.find((m) => m.id === 'custom-unused').enabled = false;
  assert.equal(store.saveModelSettings(c2, disableUnused).models.find((m) => m.id === 'custom-unused').enabled, false);
  const deleteUnused = JSON.parse(JSON.stringify(disableUnused));
  deleteUnused.models = deleteUnused.models.filter((m) => m.id !== 'custom-unused');
  assert.deepEqual(store.saveModelSettings(c2, deleteUnused).models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017']);
});

test('saveModelSettings：被非空主用/备用引用的模型不可删除（409 列岗位）也不可停用（400）；清空引用后即可删除/停用', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);

  // 保存带自定义模型的配置：custom-p 被 C04 主用；custom-b 被 M02 备用（非 E01/E02 岗位现在也可作备用）；custom-free 未被引用
  const base = defaultBody();
  addCustom(base, 'custom-p');
  addCustom(base, 'custom-b');
  addCustom(base, 'custom-free', { enabled: false });
  assign(base, 'C04', 'custom-p');
  assign(base, 'M02', 'api-main', 'custom-b');
  const saved = store.saveModelSettings(cfg, base);
  assert.deepEqual(saved.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-p', 'custom-b', 'custom-free']);
  const bakAfterFirst = fs.readFileSync(studioFile + '.bak');
  const snap = fs.readFileSync(studioFile);

  // (1) 删除被主用引用的 custom-p（assignments 未改）→ 409，消息含 C04，不含 M02
  {
    const body = JSON.parse(JSON.stringify(base));
    body.models = body.models.filter((m) => m.id !== 'custom-p');
    const err = expectStudioError(() => store.saveModelSettings(cfg, body), 409, 'MODEL_IN_USE');
    assert.match(err.message, /custom-p/);
    assert.match(err.message, /C04/);
    assert.doesNotMatch(err.message, /M02/);
    assert.deepEqual(fs.readFileSync(studioFile), snap);
    assert.deepEqual(fs.readFileSync(studioFile + '.bak'), bakAfterFirst);
  }

  // (2) 删除被备用引用的 custom-b（M02 主用 api-main、备用 custom-b）→ 409，消息含 M02（备用），不含 C04
  {
    const body = JSON.parse(JSON.stringify(base));
    body.models = body.models.filter((m) => m.id !== 'custom-b');
    const err = expectStudioError(() => store.saveModelSettings(cfg, body), 409, 'MODEL_IN_USE');
    assert.match(err.message, /custom-b/);
    assert.match(err.message, /M02（备用）/);
    assert.doesNotMatch(err.message, /C04/);
    assert.deepEqual(fs.readFileSync(studioFile), snap);
  }

  // (3) 同一自定义模型被多个岗位主用/备用引用 → 全部列出
  {
    const r2 = tmpRoot(t);
    const c2 = cfgOf(r2);
    writeStudioWithAccount(r2);
    const b0 = defaultBody();
    addCustom(b0, 'custom-shared');
    assign(b0, 'C03', 'custom-shared');
    assign(b0, 'M02', 'custom-shared');
    assign(b0, 'E01', 'local-strata', 'custom-shared');
    assign(b0, 'F02', 'api-main', 'custom-shared');
    store.saveModelSettings(c2, b0);
    const b1 = JSON.parse(JSON.stringify(b0));
    b1.models = b1.models.filter((m) => m.id !== 'custom-shared');
    const err = expectStudioError(() => store.saveModelSettings(c2, b1), 409, 'MODEL_IN_USE');
    assert.match(err.message, /C03/);
    assert.match(err.message, /M02/);
    assert.match(err.message, /E01（备用）/);
    assert.match(err.message, /F02（备用）/);
  }

  // (4) 停用被引用的自定义模型（主用或备用）→ 400 指出岗位与已停用，不落盘
  {
    const b = JSON.parse(JSON.stringify(base));
    b.models = b.models.map((m) => (m.id === 'custom-p' ? { ...m, enabled: false } : m));
    const err = expectStudioError(() => store.saveModelSettings(cfg, b), 400, 'VALIDATION_ERROR');
    assert.match(err.message, /C04/);
    assert.match(err.message, /modelId/);
    assert.match(err.message, /已停用/);
    assert.deepEqual(fs.readFileSync(studioFile), snap);
  }
  {
    const b = JSON.parse(JSON.stringify(base));
    b.models = b.models.map((m) => (m.id === 'custom-b' ? { ...m, enabled: false } : m));
    const err = expectStudioError(() => store.saveModelSettings(cfg, b), 400, 'VALIDATION_ERROR');
    assert.match(err.message, /M02/);
    assert.match(err.message, /backupModelId/);
    assert.match(err.message, /已停用/);
    assert.deepEqual(fs.readFileSync(studioFile), snap);
  }

  // (5) 只改被引用自定义模型的 name/其它字段、不动引用 → 正常保存
  {
    const b = JSON.parse(JSON.stringify(base));
    b.models = b.models.map((m) => (m.id === 'custom-p' ? { ...m, name: '仍被引用但改名', note: '新备注' } : m));
    const ok = store.saveModelSettings(cfg, b);
    assert.equal(ok.models.find((m) => m.id === 'custom-p').name, '仍被引用但改名');
    assert.equal(ok.models.find((m) => m.id === 'custom-p').note, '新备注');
    assert.deepEqual(ok.assignments.C04, { modelId: 'custom-p' });
    // 恢复基准状态，继续后续步骤
    store.saveModelSettings(cfg, base);
  }

  // (6) 将被引用岗位改配/清空后即可同时删除自定义模型；未引用的 custom-free 可自由删除
  {
    const b = JSON.parse(JSON.stringify(base));
    b.models = b.models.filter((m) => m.id !== 'custom-p' && m.id !== 'custom-free');
    // C04 清空为未分配，M02 仍以 custom-b 为备用（保留 custom-b）
    b.assignments.C04 = { modelId: '' };
    const ok = store.saveModelSettings(cfg, b);
    assert.deepEqual(ok.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-b']);
    assert.deepEqual(ok.assignments.C04, { modelId: '' });
    assert.deepEqual(ok.assignments.M02, { modelId: 'api-main', backupModelId: 'custom-b' });
  }
  {
    const b = JSON.parse(JSON.stringify(base));
    b.models = b.models.filter((m) => m.id !== 'custom-p' && m.id !== 'custom-b' && m.id !== 'custom-free');
    b.assignments.C04 = { modelId: 'api-main' };
    b.assignments.M02 = { modelId: 'api-main' };
    const ok = store.saveModelSettings(cfg, b);
    assert.deepEqual(ok.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017']);
    assert.deepEqual(ok.assignments.C04, { modelId: 'api-main' });
    assert.deepEqual(ok.assignments.M02, { modelId: 'api-main' });
  }

  // (7) 未被引用的启用中自定义模型可停用（至少保留一个启用的内置模型）；未被引用的内置可停用但永远不可删除
  {
    const r3 = tmpRoot(t);
    const c3 = cfgOf(r3);
    writeStudioWithAccount(r3);
    const allEmpty = defaultBody();
    addCustom(allEmpty, 'custom-idle', { enabled: true });
    const okSave = store.saveModelSettings(c3, allEmpty);
    assert.equal(okSave.models.find((m) => m.id === 'custom-idle').enabled, true);
    const disableIdle = JSON.parse(JSON.stringify(allEmpty));
    disableIdle.models.find((m) => m.id === 'custom-idle').enabled = false;
    const okDisable = store.saveModelSettings(c3, disableIdle);
    assert.equal(okDisable.models.find((m) => m.id === 'custom-idle').enabled, false);
    assert.deepEqual(okDisable.assignments, EMPTY_ASSIGNMENTS);
    // 删除内置模型永远拒绝（即使没有任何岗位引用它）
    for (const bid of ['local-strata', 'api-main', 'api-flash-1017']) {
      const bad = JSON.parse(JSON.stringify(allEmpty));
      bad.models = bad.models.filter((m) => m.id !== bid);
      const err = expectStudioError(() => store.saveModelSettings(c3, bad), 400, 'VALIDATION_ERROR');
      assert.match(err.message, new RegExp(bid));
    }
    // 未被引用的内置可停用；但全部禁用 → 400
    const disableApi = JSON.parse(JSON.stringify(allEmpty));
    disableApi.models.find((m) => m.id === 'api-main').enabled = false;
    assert.equal(store.saveModelSettings(c3, disableApi).models.find((m) => m.id === 'api-main').enabled, false);
    // 以 custom-idle 已停用的 disableIdle 为底，再停用三台内置 → 全部模型停用 → 400
    const disableAll = JSON.parse(JSON.stringify(disableIdle));
    disableAll.models.find((m) => m.id === 'api-main').enabled = false;
    disableAll.models.find((m) => m.id === 'api-flash-1017').enabled = false;
    disableAll.models.find((m) => m.id === 'local-strata').enabled = false;
    expectStudioError(() => store.saveModelSettings(c3, disableAll), 400, 'VALIDATION_ERROR');
  }
});

// ================================================================ 负例矩阵

test('负例（models）：空数组、超量、非法 id/重名/删除或改名内置/改内置 kind、字段非法、超长、未知字段、builtin、全部禁用均拒绝且不落盘', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);
  // 合法基线：改名本地 + C01→local-strata（使 local-strata 被引用），其余未分配
  const base = defaultBody();
  base.models[0].name = '基线本地名';
  assign(base, 'C01', 'local-strata');
  store.saveModelSettings(cfg, base);
  const before = fs.readFileSync(studioFile);
  const bakBefore = fs.readFileSync(studioFile + '.bak');

  const rejected = (name, mutate, code = 'VALIDATION_ERROR') => {
    const body = JSON.parse(JSON.stringify(base));
    mutate(body);
    const err = expectStudioError(() => store.saveModelSettings(cfg, body), 400, code);
    assert.deepEqual(fs.readFileSync(studioFile), before, name + '：失败不得改盘');
    assert.deepEqual(fs.readFileSync(studioFile + '.bak'), bakBefore, name + '：失败不得改动 .bak');
    return err;
  };
  const idx = (body, id) => body.models.findIndex((m) => m.id === id);

  // 数量与数组形态
  rejected('models 非数组 null', (b) => { b.models = null; });
  rejected('models 非数组 对象', (b) => { b.models = { 'local-strata': {} }; });
  rejected('models 非数组 字符串', (b) => { b.models = 'x'; });
  rejected('models 非数组 数字', (b) => { b.models = 3; });
  rejected('models 空数组', (b) => { b.models = []; });
  rejected('models 缺少字段', (b) => { delete b.models; });
  rejected('models 13 项（3 内置 + 10 自定义，超上限 12）', (b) => { for (let i = 0; i < 10; i++) b.models.push(customModel('extra-' + i)); });
  rejected('models 含非对象项 null', (b) => { b.models.push(null); });
  rejected('models 含非对象项 字符串', (b) => { b.models[1] = 'api'; });
  rejected('models 含非对象项 数组', (b) => { b.models[1] = []; });

  // id 与内置保留
  rejected('删除内置 local-strata', (b) => { b.models.splice(idx(b, 'local-strata'), 1); });
  rejected('删除内置 api-main', (b) => { b.models.splice(idx(b, 'api-main'), 1); });
  rejected('删除内置 api-flash-1017', (b) => { b.models.splice(idx(b, 'api-flash-1017'), 1); });
  rejected('重命名内置 local-strata id', (b) => { b.models.push(customModel('local-strata-2', { kind: 'local' })); b.models.splice(idx(b, 'local-strata'), 1); });
  rejected('重命名内置 api-main id', (b) => { b.models.push(customModel('api-main-2')); b.models.splice(idx(b, 'api-main'), 1); });
  rejected('重命名内置 api-flash-1017 id', (b) => { b.models.push(customModel('api-flash-1017-2')); b.models.splice(idx(b, 'api-flash-1017'), 1); });
  rejected('重名（两个 custom-x）', (b) => { b.models.push(customModel('custom-x')); b.models.push(customModel('custom-x')); });
  rejected('自定义 id 与内置冲突（重复 api-main）', (b) => { b.models.push(customModel('api-main')); });
  rejected('自定义 id 与内置冲突（重复 api-flash-1017）', (b) => { b.models.push(customModel('api-flash-1017')); });
  for (const badId of ['A', 'Abc', '1abc', '-abc', '_abc', 'a', 'ab c', 'ab.c', 'ab/c', '中文', '', 'a'.repeat(49), ' ab', 'ab ']) {
    rejected('非法自定义 id：' + JSON.stringify(badId), (b) => { b.models.push(customModel(badId)); });
  }
  rejected('id 非字符串', (b) => { b.models.push(customModel(123)); });
  rejected('id 缺失', (b) => { const m = customModel('ok-id'); delete m.id; b.models.push(m); });

  // 内置 kind 固定
  rejected('内置 local-strata 的 kind 改为 api', (b) => { b.models[idx(b, 'local-strata')].kind = 'api'; });
  rejected('内置 api-main 的 kind 改为 local', (b) => { b.models[idx(b, 'api-main')].kind = 'local'; });
  rejected('内置 api-flash-1017 的 kind 改为 local', (b) => { b.models[idx(b, 'api-flash-1017')].kind = 'local'; });

  // kind
  for (const badKind of ['other', 'LOCAL', 'API', '', '云', null, 1, undefined]) {
    rejected('自定义 kind 非法：' + String(badKind), (b) => { const m = customModel('custom-k'); if (badKind === undefined) delete m.kind; else m.kind = badKind; b.models.push(m); });
  }

  // name
  for (const [label, mutate] of [
    ['name 缺失', (b) => { const m = customModel('custom-n'); delete m.name; b.models.push(m); }],
    ['name 空串', (b) => { b.models.push(customModel('custom-n', { name: '' })); }],
    ['name 纯空白', (b) => { b.models.push(customModel('custom-n', { name: '   ' })); }],
    ['name 61 字符', (b) => { b.models.push(customModel('custom-n', { name: '名'.repeat(61) })); }],
    ['name 非字符串', (b) => { b.models.push(customModel('custom-n', { name: 123 })); }],
    ['内置 name 61 字符', (b) => { b.models[0].name = '名'.repeat(61); }],
    ['内置 name 空串', (b) => { b.models[1].name = ' '; }],
  ]) rejected('name 非法：' + label, mutate);

  // provider
  for (const bad of ['', '   ', 'a b', '中文', 'qwen@maas', 'qwen!', 'qwen?x', 'qwen#1', 'q'.repeat(121), 123, null, undefined]) {
    rejected('provider 非法：' + String(bad), (b) => { const m = customModel('custom-pv'); if (bad === undefined) delete m.provider; else m.provider = bad; b.models.push(m); });
  }
  rejected('内置 provider 非法', (b) => { b.models[0].provider = 'bad provider'; });

  // model
  for (const bad of ['', '   ', 'a b', '模型', 'model@v1', 'm'.repeat(121), 123, null, undefined]) {
    rejected('model 非法：' + String(bad), (b) => { const m = customModel('custom-md'); if (bad === undefined) delete m.model; else m.model = bad; b.models.push(m); });
  }
  rejected('内置 model 非法', (b) => { b.models[1].model = 'deepseek v4'; });

  // note / enabled
  rejected('note 301 字符', (b) => { b.models.push(customModel('custom-nt', { note: '注'.repeat(301) })); });
  rejected('note 非字符串', (b) => { b.models.push(customModel('custom-nt', { note: 123 })); });
  rejected('内置 note 非字符串', (b) => { b.models[0].note = ['x']; });
  for (const bad of ['true', 1, 0, null, [], {}]) {
    rejected('enabled 非布尔：' + JSON.stringify(bad), (b) => { b.models.push(customModel('custom-en', { enabled: bad })); });
  }

  // 未知/服务器派生字段
  rejected('模型项含 builtin:true', (b) => { b.models[0].builtin = true; }, 'FIELD_READONLY');
  rejected('模型项含 builtin:false（自定义）', (b) => { b.models.push({ ...customModel('custom-bi'), builtin: false }); }, 'FIELD_READONLY');
  rejected('模型项含未知字段', (b) => { b.models.push({ ...customModel('custom-uk'), extra: 1 }); }, 'UNKNOWN_FIELD');
  rejected('内置模型项含未知字段', (b) => { b.models[1].url = 'https://example.com'; }, 'UNKNOWN_FIELD');

  // 至少一个启用模型
  rejected('全部模型禁用', (b) => { for (const m of b.models) m.enabled = false; });

  // 被非空引用的内置/自定义模型禁用 → 400 且说明岗位
  {
    const err = rejected('禁用被主用引用的内置 local-strata', (b) => { b.models[idx(b, 'local-strata')].enabled = false; });
    assert.match(err.message, /C01/);
    assert.match(err.message, /已停用/);
  }
  {
    // 追加一个被备用引用的自定义模型到基线
    const body = JSON.parse(JSON.stringify(base));
    body.models.push(customModel('custom-used'));
    body.models.push(customModel('custom-used-primary'));
    assign(body, 'C04', 'custom-used-primary');
    assign(body, 'M01', 'api-main', 'custom-used'); // 非 E01/E02 岗位的备用引用同样受保护
    store.saveModelSettings(cfg, body);
    const snap = fs.readFileSync(studioFile);
    const snapBak = fs.readFileSync(studioFile + '.bak');
    const b2 = JSON.parse(JSON.stringify(body));
    b2.models.find((m) => m.id === 'custom-used').enabled = false;
    const err = expectStudioError(() => store.saveModelSettings(cfg, b2), 400, 'VALIDATION_ERROR');
    assert.match(err.message, /M01/);
    assert.match(err.message, /backupModelId/);
    assert.match(err.message, /custom-used/);
    assert.match(err.message, /已停用/);
    assert.deepEqual(fs.readFileSync(studioFile), snap);
    assert.deepEqual(fs.readFileSync(studioFile + '.bak'), snapBak);
  }

  // 边界合法：模型 12 个（3 内置 + 9 自定义）、name 60、note 300、provider/model 120 合法字符
  {
    const r = tmpRoot(t);
    const c = cfgOf(r);
    writeStudioWithAccount(r);
    const b = defaultBody();
    for (let i = 0; i < 9; i++) {
      b.models.push(customModel('extra-' + String(i).padStart(2, '0'), { name: '名'.repeat(60), provider: 'Qwen4-35B_A3B.Balanced:v1/x-y', model: 'm'.repeat(120), note: '注'.repeat(300) }));
    }
    const ok = store.saveModelSettings(c, b);
    assert.equal(ok.models.length, 12);
    assert.equal(ok.models[11].name.length, 60);
    assert.equal(ok.models[11].note.length, 300);
    assert.equal(ok.models[11].provider, 'Qwen4-35B_A3B.Balanced:v1/x-y');
    assert.equal(ok.models[11].model.length, 120);
    assert.equal(ok.models[11].builtin, false);
    assert.deepEqual(ok.assignments, EMPTY_ASSIGNMENTS);
  }
});

test('负例（assignments 与引用）：未知/缺少岗位、条目形态/类型、引用不存在/未启用、空主用带备用、backup=primary 均拒绝且不落盘', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);
  const base = defaultBody();
  assign(base, 'C01', 'local-strata');
  assign(base, 'E01', 'api-main', 'local-strata');
  store.saveModelSettings(cfg, base);
  const before = fs.readFileSync(studioFile);
  const bakBefore = fs.readFileSync(studioFile + '.bak');

  const rejected = (name, mutate, code = 'VALIDATION_ERROR', status = 400) => {
    const body = JSON.parse(JSON.stringify(base));
    mutate(body);
    const err = expectStudioError(() => store.saveModelSettings(cfg, body), status, code);
    assert.deepEqual(fs.readFileSync(studioFile), before, name + '：失败不得改盘');
    assert.deepEqual(fs.readFileSync(studioFile + '.bak'), bakBefore, name + '：失败不得改动 .bak');
    assert.ok(!/仅\s*E01|只允许\s*E01|E02\s*可以设置|不支持备用模型/.test(err.message), name + '：不应再有岗位政策/备用限制话术');
    return err;
  };

  // assignments 形态
  rejected('assignments 缺失', (b) => { delete b.assignments; });
  for (const bad of [null, [], 'x', 1, true]) rejected('assignments 非对象：' + JSON.stringify(bad), (b) => { b.assignments = bad; });

  // 未知 role
  for (const badRole of ['H', 'Z99', 'm01', 'C021', '', 'M01 ', '中文', '__proto__']) {
    const err = rejected('未知岗位：' + badRole, (b) => { Object.defineProperty(b.assignments, badRole, { value: { modelId: 'local-strata' }, enumerable: true, writable: true, configurable: true }); });
    assert.ok(err.message.includes('未知岗位'), err.message);
  }
  // 缺少 role
  {
    const err = rejected('缺少 F02', (b) => { delete b.assignments.F02; });
    assert.match(err.message, /缺少岗位分配/);
    assert.match(err.message, /F02/);
  }
  {
    const err = rejected('缺少多个岗位 M01/E06/F02', (b) => { delete b.assignments.M01; delete b.assignments.E06; delete b.assignments.F02; });
    assert.match(err.message, /M01/);
    assert.match(err.message, /E06/);
    assert.match(err.message, /F02/);
  }
  rejected('空 assignments', (b) => { b.assignments = {}; });

  // 条目形态 / modelId 类型
  for (const bad of [null, [], 'local-strata', 1, true]) {
    rejected('岗位条目非对象：' + JSON.stringify(bad), (b) => { b.assignments.C01 = bad; });
  }
  rejected('岗位条目缺少 modelId', (b) => { b.assignments.C01 = {}; });
  for (const bad of [null, 123, true, [], {}]) rejected('岗位 modelId 非字符串：' + JSON.stringify(bad), (b) => { b.assignments.C01 = { modelId: bad }; });
  for (const bad of ['Local-Strata', ' local-strata', 'local-strata ', 'local.strata', '中文', 'a', 'x'.repeat(49), 'ghost model']) {
    rejected('岗位 modelId 非法格式：' + JSON.stringify(bad), (b) => { b.assignments.C01 = { modelId: bad }; });
  }
  rejected('岗位条目含未知字段', (b) => { b.assignments.C01 = { modelId: 'local-strata', note: 'x' }; }, 'UNKNOWN_FIELD');
  rejected('岗位条目含未知字段 enabled', (b) => { b.assignments.C01 = { modelId: 'local-strata', enabled: true }; }, 'UNKNOWN_FIELD');
  rejected('岗位条目含自带 builtin', (b) => { b.assignments.C01 = { modelId: 'local-strata', builtin: false }; }, 'UNKNOWN_FIELD');
  rejected('岗位条目含目录/政策字段', (b) => { b.assignments.E01 = { modelId: 'local-strata', backupModelId: 'api-main', supportsBackup: true, policy: 'local' }; }, 'UNKNOWN_FIELD');

  // backupModelId 类型（所有岗位都允许该键，但必须为字符串或空）
  for (const bad of [123, true, [], {}, ' ', 'API Main', 'a']) {
    rejected('岗位 backupModelId 非法：' + JSON.stringify(bad), (b) => { b.assignments.M01 = { modelId: 'local-strata', backupModelId: bad }; });
  }
  // 未分配岗位（primary 为空）不能单独设置备用 → 明确拒绝并提示先选主用
  for (const rid of ['M01', 'M02', 'C01', 'C02', 'E01', 'E02', 'E06', 'F02']) {
    const err = rejected('空主用 + 非空备用：' + rid, (b) => { b.assignments[rid] = { modelId: '', backupModelId: 'api-main' }; });
    assert.match(err.message, new RegExp(rid));
    assert.match(err.message, /请先选择该岗位的主用模型/);
  }
  rejected('空主用 + 备用 nonexistent', (b) => { b.assignments.C01 = { modelId: '', backupModelId: 'ghost-backup' }; });
  // backup 与主用相同（任意岗位、内置/自定义）
  for (const rid of ['M01', 'C01', 'C02', 'E01', 'E02', 'F02']) {
    const err = rejected('backup=primary：' + rid, (b) => { b.assignments[rid] = { modelId: 'api-main', backupModelId: 'api-main' }; });
    assert.match(err.message, new RegExp(rid));
    assert.match(err.message, /不能与 modelId 相同/);
  }
  rejected('backup=primary（自定义模型）', (b) => {
    b.models.push(customModel('custom-same'));
    b.assignments.M01 = { modelId: 'custom-same', backupModelId: 'custom-same' };
  });
  rejected('backup=primary（C01 主用 local-strata）', (b) => { b.assignments.C01 = { modelId: 'local-strata', backupModelId: 'local-strata' }; });

  // 引用不存在 / 已停用的模型
  {
    const err = rejected('modelId 引用不存在模型', (b) => { b.assignments.C01 = { modelId: 'ghost-model' }; });
    assert.match(err.message, /C01/);
    assert.match(err.message, /ghost-model/);
    assert.match(err.message, /不存在/);
  }
  rejected('modelId 引用不存在模型（原本地岗位 C01 填 api-typo）', (b) => { b.assignments.C01 = { modelId: 'api-typo' }; });
  rejected('backupModelId 引用不存在模型', (b) => { b.assignments.E01 = { modelId: 'local-strata', backupModelId: 'ghost-backup' }; });
  rejected('backupModelId 引用不存在模型（非 E01/E02 岗位 M01）', (b) => { b.assignments.M01 = { modelId: 'local-strata', backupModelId: 'ghost-backup' }; });
  rejected('modelId 指向已禁用自定义模型', (b) => {
    b.models.push(customModel('custom-off', { enabled: false }));
    b.assignments.C04 = { modelId: 'custom-off' };
  });
  rejected('backupModelId 指向已禁用自定义模型', (b) => {
    b.models.push(customModel('custom-off', { enabled: false }));
    b.assignments.M01 = { modelId: 'local-strata', backupModelId: 'custom-off' };
  });
  rejected('backupModelId 指向已禁用自定义模型（E02）', (b) => {
    b.models.push(customModel('custom-off', { enabled: false }));
    b.assignments.E02 = { modelId: 'local-strata', backupModelId: 'custom-off' };
  });
  rejected('modelId 指向已禁用的内置 api-main', (b) => { b.models[1].enabled = false; }); // E01 主用 api-main 引用已停用

  // 负例之外的合法边界：任意岗位（逐个 26 岗）带非空备用都能保存
  for (const rid of EXPECTED_ROLE_IDS) {
    const r = tmpRoot(t);
    const c = cfgOf(r);
    writeStudioWithAccount(r);
    const b = defaultBody();
    addCustom(b, 'custom-backup', { kind: 'local', enabled: true });
    b.assignments[rid] = { modelId: 'local-strata', backupModelId: 'custom-backup' };
    const ok = store.saveModelSettings(c, b);
    assert.deepEqual(ok.assignments[rid], { modelId: 'local-strata', backupModelId: 'custom-backup' }, rid);
    for (const other of EXPECTED_ROLE_IDS) if (other !== rid) assert.deepEqual(ok.assignments[other], { modelId: '' }, other);
  }
  // 空串/null/省略 backup 对所有岗位均接受并省略；空 modelId 所有岗位均可保存
  for (const empty of ['', null, undefined]) {
    const r = tmpRoot(t);
    const c = cfgOf(r);
    writeStudioWithAccount(r);
    const b = defaultBody();
    addCustom(b, 'custom-opt', { enabled: true });
    for (const rid of EXPECTED_ROLE_IDS) {
      b.assignments[rid] = { modelId: rid === 'F02' ? '' : 'local-strata' };
      if (empty === undefined) { /* 省略 backup */ } else b.assignments[rid].backupModelId = empty;
    }
    // 再挑几个岗位显式带非空备用
    b.assignments.M01 = { modelId: 'local-strata', backupModelId: 'custom-opt' };
    b.assignments.C02 = { modelId: 'api-main', backupModelId: 'custom-opt' };
    b.assignments.F02 = { modelId: 'api-main', backupModelId: 'custom-opt' };
    const ok = store.saveModelSettings(c, b);
    for (const rid of EXPECTED_ROLE_IDS) {
      if (['M01', 'C02', 'F02'].includes(rid)) assert.ok('backupModelId' in ok.assignments[rid], rid);
      else {
        assert.equal('backupModelId' in ok.assignments[rid], false, rid);
        assert.deepEqual(ok.assignments[rid], { modelId: 'local-strata' }, rid);
      }
    }
    assert.deepEqual(ok.assignments.M01, { modelId: 'local-strata', backupModelId: 'custom-opt' });
    assert.deepEqual(ok.assignments.C02, { modelId: 'api-main', backupModelId: 'custom-opt' });
    assert.deepEqual(ok.assignments.F02, { modelId: 'api-main', backupModelId: 'custom-opt' });
  }
});

test('负例（body / resetDefaults）：非对象、缺少 models/assignments、未知顶层字段、resetDefaults 非布尔，均不落盘', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = writeStudioWithAccount(root);
  const base = defaultBody();
  assign(base, 'C01', 'local-strata');
  store.saveModelSettings(cfg, base);
  const before = fs.readFileSync(studioFile);
  const bakBefore = fs.readFileSync(studioFile + '.bak');

  for (const badBody of [null, [], 'x', 123, true]) {
    expectStudioError(() => store.saveModelSettings(cfg, badBody), 400, 'INVALID_BODY');
  }
  expectStudioError(() => store.saveModelSettings(cfg, { assignments: base.assignments }), 400, 'VALIDATION_ERROR');
  expectStudioError(() => store.saveModelSettings(cfg, { models: base.models }), 400, 'VALIDATION_ERROR');
  expectStudioError(() => store.saveModelSettings(cfg, {}), 400, 'VALIDATION_ERROR');
  for (const extra of ['foo', 'updatedAt', 'modelSettings', 'reset', 'accounts', 'settings', 'builtin', 'version', 'modelReference']) {
    const body = { ...JSON.parse(JSON.stringify(base)), [extra]: 1 };
    expectStudioError(() => store.saveModelSettings(cfg, body), 400, 'UNKNOWN_FIELD');
  }
  for (const badReset of ['yes', 1, 0, null, {}, []]) {
    expectStudioError(() => store.saveModelSettings(cfg, { resetDefaults: badReset, models: base.models, assignments: base.assignments }), 400, 'VALIDATION_ERROR');
  }
  // 以上全部拒绝后磁盘保持基线
  assert.deepEqual(fs.readFileSync(studioFile), before);
  assert.deepEqual(fs.readFileSync(studioFile + '.bak'), bakBefore);
  assert.deepEqual(readJson(studioFile).modelSettings, store.normalizeModelSettings({ ...base, updatedAt: readJson(studioFile).modelSettings.updatedAt }));
});

// ================================================================ 账号/保险库回归

test('回归：保存模型设置 → 保存账号 → 清除账号 → 模型分配仍在且持久化（accounts/settings/密文逻辑不受影响）', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = path.join(root, 'studio-data.json');
  const vaultFile = path.join(root, 'secrets.vault.json');
  writeStudioWithAccount(root);
  const canary = 'TEST-ONLY-model-regression-' + 'x'.repeat(8);
  const fakeProtect = async (plain) => {
    assert.equal(plain, canary);
    return FAKE_BLOB;
  };

  // (1) 保存一份显式模型分配（含自定义模型、非 E01/E02 岗位的备用；其余未分配）
  const body = defaultBody();
  body.models[0].name = '回归测试本地模型';
  addCustom(body, 'custom-reg', { kind: 'local' });
  assign(body, 'C02', 'local-strata');
  assign(body, 'C04', 'custom-reg');
  assign(body, 'E02', 'local-strata', 'api-main');
  assign(body, 'M01', 'api-main', 'custom-reg');
  const savedModels = store.saveModelSettings(cfg, body);
  assert.equal(readJson(studioFile).modelSettings.updatedAt, savedModels.updatedAt);
  const savedModelsCopy = JSON.parse(JSON.stringify(readJson(studioFile).modelSettings));
  assert.deepEqual(savedModelsCopy, savedModels);
  assert.equal(fs.existsSync(studioFile + '.bak'), true);
  assert.equal(fs.existsSync(vaultFile), false);
  assert.deepEqual(savedModels.assignments.C01, { modelId: '' }); // 其它岗位没有被自动补全
  assert.deepEqual(savedModels.assignments.M01, { modelId: 'api-main', backupModelId: 'custom-reg' });

  // (2) 保存账号（注入假加密器与合成密文）
  const account1 = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '13800005678', credentialKind: 'password', secret: canary, note: '回归账号' }, { protectSecret: fakeProtect });
  assert.equal(account1.accountMasked, '•••• 5678');
  assert.equal(account1.status, 'pending_verification');
  assert.equal(account1.hasCredential, true);
  {
    const disk = readJson(studioFile);
    assert.deepEqual(disk.modelSettings, savedModels, '保存账号后 modelSettings 必须原样保留（含 updatedAt）');
    assert.equal(disk.settings.defaultUploadPlatform, 'fanqie');
    assert.equal(disk.accounts.length, 1);
    assert.equal(disk.accounts[0].accountLabel, '13800005678');
    assert.equal(disk.accounts[0].status, 'pending_verification');
    assert.equal(disk.updatedAt, account1.updatedAt);
    assert.notEqual(disk.updatedAt, disk.modelSettings.updatedAt);
    assert.equal(readJson(vaultFile).entries.fanqie.blob, FAKE_BLOB);
    const state = store.getPublicState(cfg, { vaultAvailable: true, entries: vault.readVaultSnapshot(cfg).entries });
    assert.deepEqual(state.modelSettings, savedModels);
    assert.equal(state.accounts[0].hasCredential, true);
    assert.equal(state.accounts[0].accountMasked, '•••• 5678');
    assert.equal(state.settings.defaultUploadPlatform, 'fanqie');
    assert.deepEqual(state.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  }

  // (3) 仅更新账号元数据（secret 空串）
  const account2 = await vault.saveAccount(cfg, { platformId: 'fanqie', secret: '', note: '二次备注', status: 'user_confirmed' }, { protectSecret: fakeProtect });
  assert.equal(account2.status, 'user_confirmed');
  assert.equal(account2.note, '二次备注');
  assert.deepEqual(readJson(studioFile).modelSettings, savedModels);
  assert.equal(readJson(studioFile).accounts[0].note, '二次备注');

  // (4) 清除账号：vault 条目与 accounts 被清除，modelSettings 原样保留并仍在 state 中
  const cleared = await vault.clearAccount(cfg, { platformId: 'fanqie' });
  assert.equal(cleared.hasCredential, false);
  assert.equal(cleared.status, 'unconfigured');
  {
    const disk = readJson(studioFile);
    assert.deepEqual(disk.modelSettings, savedModels, '清除账号后 modelSettings 必须原样保留（含 updatedAt）');
    assert.deepEqual(disk.accounts, []);
    assert.deepEqual(disk.settings, { defaultUploadPlatform: 'fanqie' });
    assert.deepEqual(readJson(vaultFile).entries, {});
    const state = store.getPublicState(cfg, { vaultAvailable: true, entries: vault.readVaultSnapshot(cfg).entries });
    assert.deepEqual(state.modelSettings, savedModels);
    assert.equal(state.accounts[0].hasCredential, false);
    assert.equal(state.accounts[0].status, 'unconfigured');
    assert.equal(state.accounts[0].accountMasked, '');
    assert.deepEqual(store.readStudioData(cfg).modelSettings, savedModels);
  }

  // (5) 旧 studio-data 没有 modelSettings、只有旧账号：保存账号后补齐“预填 v0.3 默认分配”，旧账号与参考都不丢
  const rootOld = tmpRoot(t);
  const cfgOld = cfgOf(rootOld);
  const oldFile = path.join(rootOld, 'studio-data.json');
  writeJson(oldFile, {
    schemaVersion: 1, updatedAt: '2026-12-21T08:00:00.000Z', settings: { defaultUploadPlatform: 'fanqie' },
    accounts: [{ platformId: 'fanqie', accountLabel: '13800005678', accountMasked: '•••• 5678', credentialKind: 'password', status: 'user_confirmed', note: '旧文件', updatedAt: '2026-12-21T08:00:00.000Z' }],
  });
  await vault.saveAccount(cfgOld, { platformId: 'fanqie', note: '旧文件更新' }, { protectSecret: fakeProtect });
  const oldDisk = readJson(oldFile);
  assert.equal(oldDisk.accounts[0].note, '旧文件更新');
  assert.equal(oldDisk.accounts[0].accountMasked, '•••• 5678');
  assert.deepEqual(oldDisk.modelSettings, { updatedAt: '', models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(store.getPublicState(cfgOld, {}).modelReference, EXPECTED_REFERENCE);
});

test('regression：保存模型设置不触碰已有保险库（vault 与 .bak 字节不变、无解密/加密调用）', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = path.join(root, 'studio-data.json');
  const vaultFile = path.join(root, 'secrets.vault.json');
  let protectCalls = 0;
  const secondBlob = Buffer.from('FAKE-TEST-ONLY-CIPHERTEXT-SECOND-PLACEHOLDER-9876543210', 'utf8').toString('base64');
  const fakeProtect = async () => { protectCalls++; return protectCalls === 1 ? FAKE_BLOB : secondBlob; };
  await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '13800005678', secret: 'TEST-ONLY-vault-keep-1', credentialKind: 'password' }, { protectSecret: fakeProtect });
  await vault.saveAccount(cfg, { platformId: 'fanqie', secret: 'TEST-ONLY-vault-keep-2', note: '再存一次形成 vault.bak', credentialKind: 'token' }, { protectSecret: fakeProtect });
  assert.equal(protectCalls, 2);
  assert.equal(fs.existsSync(vaultFile), true);
  assert.equal(fs.existsSync(vaultFile + '.bak'), true);
  const vaultBefore = fs.readFileSync(vaultFile);
  const vaultBakBefore = fs.readFileSync(vaultFile + '.bak');
  const studioAccountsBefore = readJson(studioFile).accounts;

  const body = defaultBody();
  assign(body, 'C01', 'api-main');
  addCustom(body, 'custom-no-vault');
  assign(body, 'F01', 'custom-no-vault', 'local-strata'); // 非 E01/E02 岗位的备用也正常保存，且不触碰 vault
  const saved = store.saveModelSettings(cfg, body);

  assert.equal(protectCalls, 2);
  assert.deepEqual(fs.readFileSync(vaultFile), vaultBefore);
  assert.deepEqual(fs.readFileSync(vaultFile + '.bak'), vaultBakBefore);
  const disk = readJson(studioFile);
  assert.deepEqual(disk.modelSettings, saved);
  assert.deepEqual(disk.accounts, studioAccountsBefore);
  assert.equal(disk.accounts[0].credentialKind, 'token');
  assert.equal(disk.accounts[0].note, '再存一次形成 vault.bak');
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: vault.readVaultSnapshot(cfg).entries });
  assert.equal(state.accounts[0].hasCredential, true);
  assert.equal(state.accounts[0].status, 'pending_verification');
  assert.equal(state.accounts[0].credentialKind, 'token');
  assert.equal(state.accounts[0].accountMasked, '•••• 5678');
  assert.deepEqual(state.modelSettings, saved);
  assert.deepEqual(state.modelSettings.assignments.F01, { modelId: 'custom-no-vault', backupModelId: 'local-strata' });
});

// ================================================================ HTTP 层

function mount(root, deps = {}) {
  const routes = new Map();
  const disposers = [];
  const labels = [];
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
  apply(ctx, { dataRoot: root }, deps);
  return {
    routes,
    labels,
    dispose() {
      while (disposers.length) {
        try { disposers.pop()(); } catch { /* ignore */ }
      }
    },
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
    statusCode: 0,
    headers: {},
    body: '',
    headersSent: false,
    writableEnded: false,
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
function trustedHeaders(extra = {}) {
  return {
    host: HOST_HEADER,
    origin: 'http://' + HOST_HEADER,
    'sec-fetch-site': 'same-origin',
    'content-type': 'application/json',
    'x-novel-studio': '1',
    ...extra,
  };
}

const MODEL_ROUTE = BASE + '/model-settings/save';

test('HTTP /model-settings/save：路由/405/403/400/413/统一错误形状/无 CORS；默认预填 v0.3、任意分配+备用+空 modelId 可保存、resetDefaults 恢复预填', async (t) => {
  const root = tmpRoot(t);
  const studioFile = writeStudioWithAccount(root);
  const m = mount(root);
  t.after(() => m.dispose());
  const route = m.routes.get(MODEL_ROUTE);
  assert.ok(route, '应注册 ' + MODEL_ROUTE);
  assert.equal(route.kind, 'exact');
  assert.equal(route.auth, undefined);
  assert.equal(m.routes.has(BASE + '/model-settings/reset'), false);
  // 番茄通道 Phase 1A 追加了 'novel-studio: fanqie-channel' 生命周期 effect 与 6 条 /fanqie/* 路由；原 5 条标签顺序不变。
  assert.deepEqual(m.labels, [
    'novel-studio: fanqie-channel',
    'novel-studio: /state', 'novel-studio: /books/save', 'novel-studio: /books/archive', 'novel-studio: /books/archive/save', 'novel-studio: /accounts/save', 'novel-studio: /accounts/clear', 'novel-studio: /model-settings/save',
    'novel-studio: /fanqie/status', 'novel-studio: /fanqie/login/open', 'novel-studio: /fanqie/probe', 'novel-studio: /fanqie/login/close', 'novel-studio: /fanqie/profile/reset', 'novel-studio: /fanqie/upload',
    'novel-studio: /fanqie/publish/status', 'novel-studio: /fanqie/publish/chapter',
  ]);

  const state0 = await callRoute(m.routes.get(BASE + '/state'), { method: 'GET' });
  assert.equal(state0.status, 200);
  assert.deepEqual(state0.json.modelSettings.assignments, V03_ASSIGNMENTS); // 新安装即预填 v0.3 默认方案
  assert.equal(state0.json.modelSettings.updatedAt, '');
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(state0.json.modelSettings.assignments[rid], V03_ASSIGNMENTS[rid], rid);
  assert.deepEqual(state0.json.modelRoleCatalog, EXPECTED_CATALOG);
  assert.deepEqual(state0.json.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state0.json.modelReference, EXPECTED_REFERENCE);

  const base = defaultBody();
  assign(base, 'M01', 'local-strata');
  const before = fs.readFileSync(studioFile);

  // 方法不对 → 405 + allow POST
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
    const res = await callRoute(route, { method, headers: trustedHeaders() });
    assert.equal(res.status, 405, method);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.error.code, 'METHOD_NOT_ALLOWED');
    assert.equal(res.headers['allow'], 'POST');
    assert.equal(res.headers['cache-control'], 'no-store');
  }

  // 防伪负例 → 403，且不解析请求体、不落盘
  const h = (omit) => { const x = trustedHeaders(); for (const k of omit) delete x[k]; return x; };
  const forbiddenCases = [
    ['无任何头', {}],
    ['缺 x-novel-studio', h(['x-novel-studio'])],
    ['x-novel-studio=0', trustedHeaders({ 'x-novel-studio': '0' })],
    ['跨站 Origin', trustedHeaders({ origin: 'https://evil.example' })],
    ['不同端口 Origin', trustedHeaders({ origin: 'http://127.0.0.1:57605' })],
    ['Origin null', trustedHeaders({ origin: 'null' })],
    ['sec-fetch-site cross-site', trustedHeaders({ 'sec-fetch-site': 'cross-site' })],
    ['sec-fetch-site same-site', trustedHeaders({ 'sec-fetch-site': 'same-site' })],
    ['text/plain', trustedHeaders({ 'content-type': 'text/plain' })],
    ['表单', trustedHeaders({ 'content-type': 'application/x-www-form-urlencoded' })],
    ['multipart', trustedHeaders({ 'content-type': 'multipart/form-data; boundary=x' })],
    ['缺 content-type', h(['content-type'])],
  ];
  for (const [name, headers] of forbiddenCases) {
    const res = await callRoute(route, { method: 'POST', headers, body: base });
    assert.equal(res.status, 403, name);
    assert.deepEqual(Object.keys(res.json).sort(), ['error', 'ok'], name);
    assert.equal(res.json.error.code, 'FORBIDDEN', name);
    assert.equal(res.headers['cache-control'], 'no-store', name);
    for (const k of Object.keys(res.headers)) assert.ok(!/^access-control-/i.test(k), name + ' 不得带 CORS 头');
  }
  assert.equal((await callRoute(route, { method: 'POST', headers: { host: HOST_HEADER }, body: '{bad' })).status, 403);

  // 非法请求体
  for (const [name, body, code] of [
    ['非法 JSON', '{bad', 'INVALID_JSON'],
    ['空体', '', 'INVALID_JSON'],
    ['数组', '[1,2]', 'INVALID_BODY'],
    ['null', 'null', 'INVALID_BODY'],
    ['字符串', '"x"', 'INVALID_BODY'],
  ]) {
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body });
    assert.equal(res.status, 400, name);
    assert.equal(res.json.ok, false, name);
    assert.equal(res.json.error.code, code, name);
    assert.deepEqual(Object.keys(res.json.error).sort(), ['code', 'message'], name);
  }

  // 校验失败 → 400 统一形状，消息为中文且不含堆栈；空主用+备用 → 明确中文提示
  {
    const bad = JSON.parse(JSON.stringify(base));
    bad.assignments = {};
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: bad });
    assert.equal(res.status, 400);
    assert.deepEqual(Object.keys(res.json).sort(), ['error', 'ok']);
    assert.deepEqual(Object.keys(res.json.error).sort(), ['code', 'message']);
    assert.equal(res.json.error.code, 'VALIDATION_ERROR');
    assert.match(res.json.error.message, /缺少岗位分配/);
    assert.equal(res.json.error.stack, undefined);
    assert.ok(!res.raw.includes(root));
    for (const k of Object.keys(res.headers)) assert.ok(!/^access-control-/i.test(k));
  }
  {
    const bad = JSON.parse(JSON.stringify(base));
    bad.assignments.M01 = { modelId: '', backupModelId: 'api-main' };
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: bad });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'VALIDATION_ERROR');
    assert.match(res.json.error.message, /请先选择该岗位的主用模型/);
    assert.deepEqual(fs.readFileSync(studioFile), before);
  }
  // 409 被非空引用的自定义模型不可删除：经 HTTP 返回统一错误形状并列出岗位
  {
    const body = JSON.parse(JSON.stringify(base));
    body.models.push(customModel('custom-http-used'));
    assign(body, 'C04', 'custom-http-used');
    assign(body, 'F02', 'api-main', 'custom-http-used');
    const okSave = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body });
    assert.equal(okSave.status, 200);
    const body2 = JSON.parse(JSON.stringify(body));
    body2.models = body2.models.filter((x) => x.id !== 'custom-http-used');
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: body2 });
    assert.equal(res.status, 409);
    assert.equal(res.json.ok, false);
    assert.equal(res.json.error.code, 'MODEL_IN_USE');
    assert.match(res.json.error.message, /C04/);
    assert.match(res.json.error.message, /F02（备用）/);
    assert.match(res.json.error.message, /custom-http-used/);
    const reset = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: { resetDefaults: true } });
    assert.equal(reset.status, 200);
    assert.deepEqual(reset.json.modelSettings.models, EXPECTED_MODELS);
    assert.deepEqual(reset.json.modelSettings.assignments, V03_ASSIGNMENTS);
  }

  // 超限 → 413（声明超大 Content-Length + 实际大请求体）
  {
    const huge = JSON.stringify({ ...base, pad: 'Z'.repeat(MAX_BODY_BYTES) });
    assert.ok(huge.length > MAX_BODY_BYTES);
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: huge });
    assert.equal(res.status, 413);
    assert.equal(res.json.error.code, 'BODY_TOO_LARGE');
    assert.ok(!res.raw.includes('ZZZZ'));
    const res2 = await callRoute(route, { method: 'POST', headers: trustedHeaders({ 'content-length': String(MAX_BODY_BYTES + 1) }), body: base });
    assert.equal(res2.status, 413);
    assert.equal(res2.json.error.code, 'BODY_TOO_LARGE');
  }

  // 正向：任意岗位组合 + 自定义模型 + 非 E01/E02 备用 + 部分岗位空 modelId → 200 {ok:true, modelSettings}
  {
    const body = defaultBody();
    addCustom(body, 'custom-http');
    assign(body, 'C01', 'api-main', 'local-strata'); // 原“本地主笔”改走 API 并可具备用
    assign(body, 'C02', 'local-strata'); // 原“API 必选”改走本地也允许
    assign(body, 'M01', 'custom-http');
    assign(body, 'E01', ''); // 原备用岗位保持未分配
    assign(body, 'E06', ''); // 原 API 必选岗位保持未分配
    assign(body, 'F01', 'api-main', 'custom-http');
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body });
    assert.equal(res.status, 200, res.raw.slice(0, 300));
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    for (const k of Object.keys(res.headers)) assert.ok(!/^access-control-/i.test(k));
    assert.deepEqual(Object.keys(res.json).sort(), ['modelSettings', 'ok']);
    assert.equal(res.json.ok, true);
    assert.deepEqual(Object.keys(res.json.modelSettings).sort(), ['assignments', 'models', 'updatedAt']);
    assert.deepEqual(res.json.modelSettings.models.map((x) => x.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-http']);
    assert.deepEqual(res.json.modelSettings.assignments.C01, { modelId: 'api-main', backupModelId: 'local-strata' });
    assert.deepEqual(res.json.modelSettings.assignments.C02, { modelId: 'local-strata' });
    assert.deepEqual(res.json.modelSettings.assignments.M01, { modelId: 'custom-http' });
    assert.deepEqual(res.json.modelSettings.assignments.E01, { modelId: '' });
    assert.deepEqual(res.json.modelSettings.assignments.E06, { modelId: '' });
    assert.deepEqual(res.json.modelSettings.assignments.F01, { modelId: 'api-main', backupModelId: 'custom-http' });
    for (const rid of ['M02', 'A01', 'A02', 'A03', 'B01', 'B02', 'B03', 'B04', 'B05', 'C03', 'C04', 'D01', 'D02', 'E02', 'E03', 'E04', 'E05', 'E07', 'E08', 'F02']) {
      assert.deepEqual(res.json.modelSettings.assignments[rid], { modelId: '' }, rid);
    }
    assert.deepEqual(readJson(studioFile).modelSettings, res.json.modelSettings);
    assert.equal(readJson(studioFile).accounts[0].accountLabel, '13800005678');

    // GET /state 反映新设置且结构完整；modelDefaults 仍为全空默认；modelReference 仍为 v0.3 参考
    const st = await callRoute(m.routes.get(BASE + '/state'), { method: 'GET' });
    assert.equal(st.status, 200);
    assert.deepEqual(st.json.modelSettings, res.json.modelSettings);
    assert.deepEqual(st.json.modelRoleCatalog, EXPECTED_CATALOG);
    assert.deepEqual(st.json.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
    assert.deepEqual(st.json.modelReference, EXPECTED_REFERENCE);
    assert.equal(st.json.accounts[0].accountMasked, '•••• 5678');
    assert.equal(st.json.settings.defaultUploadPlatform, 'fanqie');
  }

  // 正向：resetDefaults:true 忽略其它字段（即使带未知键/非法 models）→ 200 内置两项 + v0.3 预填分配（非全空）+ 新 updatedAt
  {
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: { resetDefaults: true, models: 'bad', assignments: null, extra: 'ignored' } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.modelSettings.models, EXPECTED_MODELS);
    assert.deepEqual(res.json.modelSettings.assignments, V03_ASSIGNMENTS);
    assert.ok(!Number.isNaN(Date.parse(res.json.modelSettings.updatedAt)));
    assert.deepEqual(readJson(studioFile).modelSettings, res.json.modelSettings);
    assert.equal(readJson(studioFile).accounts[0].accountLabel, '13800005678');
    for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(readJson(studioFile).modelSettings.assignments[rid], V03_ASSIGNMENTS[rid], rid);
    assert.deepEqual(readJson(studioFile).modelSettings.assignments.E01, { modelId: 'local-strata', backupModelId: 'api-main' });
    assert.deepEqual(readJson(studioFile).modelSettings.assignments.E02, { modelId: 'local-strata', backupModelId: 'api-main' });
    assert.deepEqual(readJson(studioFile).modelSettings.assignments.C01, { modelId: 'local-strata' });
    assert.deepEqual(readJson(studioFile).modelSettings.assignments.C02, { modelId: 'api-main' });
    assert.deepEqual(readJson(studioFile).modelSettings.assignments.E06, { modelId: 'api-main' });
  }
});

test('HTTP 集成：POST model-settings/save → accounts/save → GET state → accounts/clear → GET state，模型分配始终保留', async (t) => {
  const root = tmpRoot(t);
  const m = mount(root, { deps: { protectSecret: async () => FAKE_BLOB, probeVaultAvailable: async () => true } });
  t.after(() => m.dispose());
  const stateRoute = m.routes.get(BASE + '/state');
  const modelRoute = m.routes.get(MODEL_ROUTE);
  const accountSave = m.routes.get(BASE + '/accounts/save');
  const accountClear = m.routes.get(BASE + '/accounts/clear');
  const studioFile = path.join(root, 'studio-data.json');
  const canary = 'TEST-ONLY-http-model-keep';

  // 1) 保存模型设置：自定义模型 + 非 E01/E02 备用 + 部分岗位未分配
  const body = defaultBody();
  body.models[0].name = 'HTTP 本地改名';
  addCustom(body, 'custom-http2', { kind: 'local' });
  assign(body, 'C04', 'custom-http2');
  assign(body, 'M02', 'local-strata', 'custom-http2');
  assign(body, 'M01', 'api-main');
  const ms = await callRoute(modelRoute, { method: 'POST', headers: trustedHeaders(), body });
  assert.equal(ms.status, 200, ms.raw.slice(0, 300));
  const savedModels = ms.json.modelSettings;
  assert.deepEqual(savedModels.assignments.C04, { modelId: 'custom-http2' });
  assert.deepEqual(savedModels.assignments.M02, { modelId: 'local-strata', backupModelId: 'custom-http2' });
  assert.deepEqual(savedModels.assignments.C01, { modelId: '' });
  assert.equal(savedModels.models[0].name, 'HTTP 本地改名');

  // 2) 保存账号（假加密器只返回合成密文）
  const acc = await callRoute(accountSave, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie', accountLabel: '13800005678', credentialKind: 'password', secret: canary, note: 'HTTP 模型保留测试' } });
  assert.equal(acc.status, 200, acc.raw.slice(0, 300));
  assert.equal(acc.json.account.hasCredential, true);
  assert.equal(acc.json.account.status, 'pending_verification');
  assert.ok(!acc.raw.includes(canary));
  assert.deepEqual(readJson(studioFile).modelSettings, savedModels, '保存账号后磁盘 modelSettings 不变');

  // 3) state 同时反映账号与模型分配（以及参考/默认）
  const st1 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st1.status, 200);
  assert.deepEqual(st1.json.modelSettings, savedModels);
  assert.equal(st1.json.accounts[0].hasCredential, true);
  assert.equal(st1.json.accounts[0].accountMasked, '•••• 5678');
  assert.equal(st1.json.vaultAvailable, true);
  assert.equal(st1.json.modelRoleCatalog.length, 26);
  assert.deepEqual(st1.json.modelReference, EXPECTED_REFERENCE);
  const vaultBefore = fs.readFileSync(path.join(root, 'secrets.vault.json'));

  // 4) 再次保存模型设置（改配置、再给 C01 分配）：accounts 保留、vault 不变
  const body2 = JSON.parse(JSON.stringify(body));
  assign(body2, 'C01', 'api-main', 'local-strata');
  assign(body2, 'M01', 'local-strata');
  body2.models[1].note = '二次保存';
  const ms2 = await callRoute(modelRoute, { method: 'POST', headers: trustedHeaders(), body: body2 });
  assert.equal(ms2.status, 200);
  const disk2 = readJson(studioFile);
  assert.deepEqual(disk2.modelSettings, ms2.json.modelSettings);
  assert.deepEqual(disk2.modelSettings.assignments.C01, { modelId: 'api-main', backupModelId: 'local-strata' });
  assert.equal(disk2.accounts.length, 1);
  assert.equal(disk2.accounts[0].note, 'HTTP 模型保留测试');
  assert.equal(disk2.accounts[0].status, 'pending_verification');
  assert.deepEqual(fs.readFileSync(path.join(root, 'secrets.vault.json')), vaultBefore, '模型设置保存不得改动 vault 密文');

  // 5) 清除账号 → modelSettings 仍在磁盘与 state
  const cleared = await callRoute(accountClear, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie' } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.account.hasCredential, false);
  const disk3 = readJson(studioFile);
  assert.deepEqual(disk3.modelSettings, ms2.json.modelSettings);
  assert.deepEqual(disk3.accounts, []);
  assert.deepEqual(disk3.settings, { defaultUploadPlatform: 'fanqie' });
  const st2 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st2.status, 200);
  assert.deepEqual(st2.json.modelSettings, ms2.json.modelSettings);
  assert.equal(st2.json.accounts[0].hasCredential, false);
  assert.equal(st2.json.accounts[0].status, 'unconfigured');
  assert.equal(st2.json.modelSettings.updatedAt, ms2.json.modelSettings.updatedAt);
  assert.deepEqual(st2.json.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(st2.json.modelReference, EXPECTED_REFERENCE);
});

// ================================================================ 并发回归（LOST UPDATE）

test('并发回归：账号保存挂起在 DPAPI await 期间，saveModelSettings 的并发修改不被旧快照覆盖（LOST UPDATE）', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const studioFile = path.join(root, 'studio-data.json');
  const vaultFile = path.join(root, 'secrets.vault.json');
  writeStudioWithAccount(root);

  // (0) 先保存一份基线模型设置（C02→local-strata，含自定义模型 custom-base；其余岗位大多未分配）
  const baseBody = defaultBody();
  baseBody.models[0].note = '基线备注';
  addCustom(baseBody, 'custom-base', { kind: 'local' });
  assign(baseBody, 'C02', 'local-strata', 'custom-base');
  const baseSaved = store.saveModelSettings(cfg, baseBody);
  assert.deepEqual(readJson(studioFile).modelSettings, baseSaved);

  // (1) 用可控闸门的假加密器挂起账号保存：进入 protect 后先不返回，模拟真实 DPAPI 的 0.4–1 秒 await 窗口
  let releaseProtect = null;
  let markEntered = null;
  const entered = new Promise((resolve) => { markEntered = resolve; });
  const gate = new Promise((resolve) => { releaseProtect = resolve; });
  let protectCalls = 0;
  const delayedProtect = async (plain) => {
    protectCalls++;
    markEntered();
    await gate;
    assert.equal(plain, 'TEST-ONLY-race-secret');
    return FAKE_BLOB;
  };

  const pendingSave = vault.saveAccount(cfg, {
    platformId: 'fanqie', accountLabel: '13900001234', credentialKind: 'password', secret: 'TEST-ONLY-race-secret', note: '并发期间的账号更新',
  }, { protectSecret: delayedProtect });

  // 等账号保存已读取旧 studio 快照并卡在 await protectSecret 上
  await entered;
  assert.equal(protectCalls, 1);
  assert.equal(fs.existsSync(vaultFile), false); // 账号保存尚未写任何文件
  assert.equal(readJson(studioFile).accounts[0].accountLabel, '13800005678'); // 仍是旧账号

  // (2) 在 await 窗口内并发保存新的模型设置（同步落盘；不经过账号队列）：
  //     任意岗位改配 + 非 E01/E02 岗位备用 + 新增自定义模型 + 清空原分配
  const concurrentBody = JSON.parse(JSON.stringify(baseBody));
  concurrentBody.models[0].name = 'await 期间保存的新本地名';
  concurrentBody.models[0].note = 'await 期间的新备注';
  addCustom(concurrentBody, 'custom-race', { kind: 'local' });
  assign(concurrentBody, 'C02', 'api-main', 'custom-race');
  assign(concurrentBody, 'M01', 'api-main', 'local-strata');
  assign(concurrentBody, 'F01', 'custom-race');
  assign(concurrentBody, 'C01', ''); // 未分配
  const concurrentSaved = store.saveModelSettings(cfg, concurrentBody);
  assert.notDeepEqual(concurrentSaved, baseSaved);
  // 并发保存已生效并落盘：磁盘上是新 modelSettings，账号还是旧的合成元数据
  assert.deepEqual(readJson(studioFile).modelSettings, concurrentSaved);
  assert.equal(readJson(studioFile).accounts[0].accountLabel, '13800005678');
  assert.equal(readJson(studioFile).accounts[0].note, '合成测试账号元数据');
  assert.equal(fs.existsSync(vaultFile), false);

  // (3) 释放 protect → 账号保存继续执行
  releaseProtect();
  const account = await pendingSave;
  assert.equal(protectCalls, 1);

  // 账号本身保存成功，语义与顺序保存一致
  assert.equal(account.platformId, 'fanqie');
  assert.equal(account.accountMasked, '•••• 1234');
  assert.equal(account.credentialKind, 'password');
  assert.equal(account.status, 'pending_verification');
  assert.equal(account.note, '并发期间的账号更新');
  assert.equal(account.hasCredential, true);
  assert.deepEqual(Object.keys(account).sort(), ['accountMasked', 'credentialKind', 'hasCredential', 'note', 'platformId', 'status', 'updatedAt'].sort());

  // (4) 磁盘：并发保存的新 modelSettings 完整保留（未被 await 前的旧快照覆盖回退）；账号更新也已落盘
  const disk = readJson(studioFile);
  assert.deepEqual(disk.modelSettings, concurrentSaved, '模型设置必须保留并发保存的新值，不得回退为旧快照');
  assert.equal(disk.modelSettings.models[0].name, 'await 期间保存的新本地名');
  assert.equal(disk.modelSettings.models[0].note, 'await 期间的新备注');
  assert.deepEqual(disk.modelSettings.models.map((m) => m.id), ['local-strata', 'api-main', 'api-flash-1017', 'custom-base', 'custom-race']);
  assert.deepEqual(disk.modelSettings.assignments.C02, { modelId: 'api-main', backupModelId: 'custom-race' });
  assert.deepEqual(disk.modelSettings.assignments.M01, { modelId: 'api-main', backupModelId: 'local-strata' });
  assert.deepEqual(disk.modelSettings.assignments.F01, { modelId: 'custom-race' });
  assert.deepEqual(disk.modelSettings.assignments.C01, { modelId: '' });
  for (const rid of EXPECTED_ROLE_IDS) {
    if (!['C02', 'M01', 'F01'].includes(rid)) assert.deepEqual(disk.modelSettings.assignments[rid], { modelId: '' }, rid);
  }
  assert.equal(disk.modelSettings.updatedAt, concurrentSaved.updatedAt);
  // 账号字段是本次更新；其它字段（settings、accountLabel 替换）正确
  assert.equal(disk.accounts.length, 1);
  assert.equal(disk.accounts[0].platformId, 'fanqie');
  assert.equal(disk.accounts[0].accountLabel, '13900001234');
  assert.equal(disk.accounts[0].accountMasked, '•••• 1234');
  assert.equal(disk.accounts[0].status, 'pending_verification');
  assert.equal(disk.accounts[0].note, '并发期间的账号更新');
  assert.equal(disk.accounts[0].updatedAt, account.updatedAt);
  assert.deepEqual(disk.settings, { defaultUploadPlatform: 'fanqie' });
  assert.equal(disk.schemaVersion, 1);
  assert.equal(disk.updatedAt, account.updatedAt);
  assert.ok(Date.parse(disk.updatedAt) >= Date.parse(disk.modelSettings.updatedAt), '账号保存的 updatedAt 不应早于 await 期间模型设置的 updatedAt');
  assert.equal(readJson(vaultFile).entries.fanqie.blob, FAKE_BLOB);
  const bak = readJson(studioFile + '.bak');
  assert.deepEqual(bak.modelSettings, concurrentSaved);
  assert.equal(bak.accounts[0].accountLabel, '13800005678');

  // (5) state 同时反映并发保存后的模型设置与本次账号更新
  const snap = vault.readVaultSnapshot(cfg);
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: snap.entries });
  assert.deepEqual(state.modelSettings, concurrentSaved);
  assert.equal(state.settings.defaultUploadPlatform, 'fanqie');
  assert.equal(state.accounts[0].hasCredential, true);
  assert.equal(state.accounts[0].status, 'pending_verification');
  assert.equal(state.accounts[0].accountMasked, '•••• 1234');
  assert.equal(state.accounts[0].note, '并发期间的账号更新');
  assert.equal(state.accounts[0].updatedAt, account.updatedAt);
  assert.deepEqual(state.modelDefaults, { models: EXPECTED_MODELS, assignments: V03_ASSIGNMENTS });
  assert.deepEqual(state.modelReference, EXPECTED_REFERENCE);

  // (6) 同一竞态窗口内若并发执行 resetDefaults，也必须保留重置后的“内置 + v0.3 预填”结果（旧快照不得回退它）
  let release2 = null;
  let markEntered2 = null;
  const entered2 = new Promise((resolve) => { markEntered2 = resolve; });
  const gate2 = new Promise((resolve) => { release2 = resolve; });
  const delayedProtect2 = async () => {
    markEntered2();
    await gate2;
    return FAKE_BLOB;
  };
  const pendingSave2 = vault.saveAccount(cfg, {
    platformId: 'fanqie', credentialKind: 'token', secret: 'TEST-ONLY-race-secret-2', note: '第二轮账号更新',
  }, { protectSecret: delayedProtect2 });
  await entered2;
  const resetDefaults = store.saveModelSettings(cfg, { resetDefaults: true });
  assert.deepEqual(resetDefaults.models, EXPECTED_MODELS);
  assert.deepEqual(resetDefaults.assignments, V03_ASSIGNMENTS);
  release2();
  const account2 = await pendingSave2;
  // 第二轮未传 accountLabel → 保留第一轮已保存的账号标识（账号语义不受影响）
  assert.equal(account2.accountMasked, '•••• 1234');
  assert.equal(account2.credentialKind, 'token');
  assert.equal(account2.status, 'pending_verification');
  assert.equal(account2.note, '第二轮账号更新');
  assert.equal(account2.hasCredential, true);
  const disk2 = readJson(studioFile);
  assert.deepEqual(disk2.modelSettings, resetDefaults, 'await 期间 resetDefaults 的结果不得被旧快照覆盖');
  assert.equal(disk2.modelSettings.updatedAt, resetDefaults.updatedAt);
  for (const rid of EXPECTED_ROLE_IDS) assert.deepEqual(disk2.modelSettings.assignments[rid], V03_ASSIGNMENTS[rid], rid);
  assert.equal(disk2.accounts.length, 1);
  assert.equal(disk2.accounts[0].accountLabel, '13900001234');
  assert.equal(disk2.accounts[0].credentialKind, 'token');
  assert.equal(disk2.accounts[0].note, '第二轮账号更新');
  assert.equal(disk2.updatedAt, account2.updatedAt);
  assert.ok(Date.parse(disk2.updatedAt) >= Date.parse(disk2.modelSettings.updatedAt));
  // 清除账号后，重置得到的预填分配仍保留；只读 v0.3 参考仍在 state 中可用
  await vault.clearAccount(cfg, { platformId: 'fanqie' });
  assert.deepEqual(readJson(studioFile).modelSettings, resetDefaults);
  assert.deepEqual(readJson(studioFile).accounts, []);
  assert.deepEqual(store.getPublicState(cfg, {}).modelReference, EXPECTED_REFERENCE);
});
