// tests/portability.test.mjs —— 开源发行版可移植性/隐私默认值回归测试（node:test）
// 运行：node --test tests/portability.test.mjs
// 只读检查默认路径与配置解析；所有回填写入均在系统临时目录内，不触碰真实用户数据根。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as store from '../lib/store.js';
import { getArchive, saveArchive, ARCHIVE_SECTIONS } from '../lib/archive.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DATA_ROOT_ENV = 'NOVEL_STUDIO_DATA_ROOT';
const SEED_ENV = 'NOVEL_STUDIO_SEED_DEMO';

function withEnv(t, name, value) {
  const had = Object.prototype.hasOwnProperty.call(process.env, name);
  const prev = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (had) process.env[name] = prev;
    else delete process.env[name];
  });
}

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-portable-'));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* 清理失败不影响断言 */
    }
  });
  return root;
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function runCdpProbe(envOverrides) {
  const env = { ...process.env };
  delete env[DATA_ROOT_ENV];
  delete env['FANQIE_PROFILE_DIR'];
  Object.assign(env, envOverrides);
  const url = pathToFileURL(path.join(ROOT, 'lib', 'fanqie', 'cdp.mjs')).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(url)}).then((m) => process.stdout.write(JSON.stringify({ dir: m.DEFAULT_PROFILE_DIR })));`], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || 'cdp probe failed');
  return JSON.parse(r.stdout).dir;
}

// ---------------------------------------------------------------- 默认数据根可移植

test('DEFAULT_DATA_ROOT：跨用户可移植，位于当前用户主目录下的 .dsh/dsh-novel-studio', (t) => {
  withEnv(t, DATA_ROOT_ENV, undefined);
  assert.equal(store.DEFAULT_DATA_ROOT, path.join(os.homedir(), '.dsh', 'dsh-novel-studio'));
  assert.ok(path.isAbsolute(store.DEFAULT_DATA_ROOT));
  // 默认值由 os.homedir() 在运行时推导；源码中不得写死任何用户目录字面量
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'store.js'), 'utf8');
  assert.ok(!/[A-Za-z]:[\\/]Users[\\/]/i.test(source) && !/\/home\/[a-z0-9_-]+\//.test(source), 'store.js 不得写死某个用户目录');
  assert.equal(store.DEFAULTS.dataRoot, store.DEFAULT_DATA_ROOT);
  assert.equal(store.resolveConfig(undefined).dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
  assert.equal(store.resolveConfig(null).dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
  assert.equal(store.resolveConfig('bad').dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
  assert.equal(store.resolveConfig({ dataRoot: '   ' }).dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
  assert.equal(store.pathsFor({}).dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
});

test('NOVEL_STUDIO_DATA_ROOT：配置缺省时生效；显式 dataRoot 优先；空白环境变量被忽略', (t) => {
  const envRoot = path.join(os.tmpdir(), 'ns-env-root-' + process.pid);
  const cfgRoot = path.join(os.tmpdir(), 'ns-cfg-root-' + process.pid);
  withEnv(t, DATA_ROOT_ENV, envRoot);
  assert.equal(store.resolveConfig(undefined).dataRoot, path.resolve(envRoot));
  assert.equal(store.resolveConfig({ openLoginUrl: 'https://fanqienovel.com/writer/zone/' }).dataRoot, path.resolve(envRoot));
  assert.equal(store.resolveConfig({ dataRoot: '  ' }).dataRoot, path.resolve(envRoot));
  assert.equal(store.pathsFor({}).projectsDir, path.join(path.resolve(envRoot), 'projects'));
  assert.equal(store.pathsFor({ dataRoot: envRoot, openLoginUrl: store.DEFAULT_OPEN_LOGIN_URL }).projectsDir, path.join(path.resolve(envRoot), 'projects'));
  // 显式配置优先于环境变量
  assert.equal(store.resolveConfig({ dataRoot: cfgRoot }).dataRoot, path.resolve(cfgRoot));
  // 环境变量为空白时回退默认
  withEnv(t, DATA_ROOT_ENV, '   ');
  assert.equal(store.resolveConfig(undefined).dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
});

// ---------------------------------------------------------------- 默认不写入任何演示/个人作品

test('默认（未设置 NOVEL_STUDIO_SEED_DEMO）：projects/trial01 只按通用规则从既有文件回填，不写入演示内容', (t) => {
  withEnv(t, SEED_ENV, undefined);
  const root = tmpRoot(t);
  const p = path.join(root, 'projects', 'trial01');
  writeText(path.join(p, 'proposals', 'original-pitch.md'), '# 原创立项书｜《虚构测试作品》\n\n> 合成夹具\n');
  writeText(path.join(p, 'drafts', 'ch001-v1.md'), '# 第一章 夹具\n\n合成正文。\n');
  const res = store.ensureBackfill({ dataRoot: root });
  assert.deepEqual(res, { created: ['trial01'], errors: [] });
  const meta = readJson(path.join(p, 'meta.json'));
  assert.equal(meta.title, '虚构测试作品');
  assert.equal(meta.penName, '');
  assert.deepEqual(meta.genreTags, []);
  assert.deepEqual(meta.referenceBooks, []);
  assert.deepEqual(meta.uploadPlatforms, []);
  assert.deepEqual(meta.progress, { writtenChapters: 1, wordCount: null, note: '' });
  assert.deepEqual(meta.backfill, { version: 1, sources: ['proposals/original-pitch.md', 'drafts*/chNNN*'] });
  assert.deepEqual(meta.schedule, store.DEFAULT_SCHEDULE);
  assert.notDeepEqual(meta, store.buildDemoSeed());
});

test('lib/archive.js：未显式配置 dataRoot 时同样遵循 NOVEL_STUDIO_DATA_ROOT；只读 seed 不落盘，保存后才生成 archive.json', (t) => {
  const root = tmpRoot(t);
  withEnv(t, DATA_ROOT_ENV, root);
  withEnv(t, SEED_ENV, undefined);
  const dir = path.join(root, 'projects', 'demo01');
  writeText(path.join(dir, 'meta.json'), JSON.stringify({ schemaVersion: 1, id: 'demo01', title: '虚构测试作品' }));
  writeText(path.join(dir, 'bible', 'world.md'), '# 完全虚构的示例世界观\n');
  const got = getArchive(undefined, 'demo01');
  assert.equal(got.seeded, true);
  assert.equal(got.archive.id, 'demo01');
  assert.deepEqual(Object.keys(got.archive.sections), [...ARCHIVE_SECTIONS]);
  assert.equal(got.archive.sections.worldview, '# 完全虚构的示例世界观\n');
  assert.equal(fs.existsSync(path.join(dir, 'archive.json')), false, '不存在的档案只读 seed，不写盘');
  const saved = saveArchive(undefined, { id: 'demo01', sections: { systems: '示例规则体系' } });
  assert.equal(saved.seeded, false);
  assert.equal(saved.archive.sections.systems, '示例规则体系');
  assert.equal(saved.archive.sections.worldview, '# 完全虚构的示例世界观\n');
  assert.ok(fs.existsSync(path.join(dir, 'archive.json')));
  const again = getArchive(undefined, 'demo01');
  assert.equal(again.seeded, false);
  assert.equal(again.archive.sections.systems, '示例规则体系');
  assert.equal(again.archive.sections.worldview, '# 完全虚构的示例世界观\n');
});

test('演示 seed 仅在显式启用时写入 trial01；环境变量与 {seedDemo} 都生效，projects 不存在时仍不创建任何文件', (t) => {
  const root = tmpRoot(t);
  const p = path.join(root, 'projects', 'trial01');
  const other = path.join(root, 'projects', 'other01');
  writeText(path.join(p, 'proposals', 'original-pitch.md'), '# 原创立项书｜《虚构测试作品》\n');
  writeText(path.join(other, 'proposals', 'original-pitch.md'), '# 原创立项书｜《另一本虚构作品》\n');
  withEnv(t, SEED_ENV, undefined);
  // 1) 显式参数开启：trial01 写入虚构演示 seed，其它目录仍走通用发现
  const r1 = store.ensureBackfill({ dataRoot: root }, { seedDemo: true });
  assert.deepEqual(r1.created.sort(), ['other01', 'trial01']);
  assert.deepEqual(readJson(path.join(p, 'meta.json')), store.buildDemoSeed());
  assert.equal(readJson(path.join(other, 'meta.json')).title, '另一本虚构作品');
  assert.deepEqual(readJson(path.join(other, 'meta.json')).referenceBooks, []);

  // 2) 环境变量开启（全新临时根）
  withEnv(t, SEED_ENV, '1');
  const root2 = tmpRoot(t);
  const p2 = path.join(root2, 'projects', 'trial01');
  writeText(path.join(p2, 'proposals', 'original-pitch.md'), '# 原创立项书｜《虚构测试作品》\n');
  const r2 = store.ensureBackfill({ dataRoot: root2 });
  assert.deepEqual(r2.created, ['trial01']);
  assert.deepEqual(readJson(path.join(p2, 'meta.json')), store.buildDemoSeed());

  // 3) 环境变量不是 "1" 时不启用
  withEnv(t, SEED_ENV, '0');
  const root3 = tmpRoot(t);
  const p3 = path.join(root3, 'projects', 'trial01');
  writeText(path.join(p3, 'proposals', 'original-pitch.md'), '# 原创立项书｜《虚构测试作品》\n');
  store.ensureBackfill({ dataRoot: root3 });
  assert.deepEqual(readJson(path.join(p3, 'meta.json')).referenceBooks, []);

  // 4) 不存在 projects 目录：即便开启也不创建项目或数据文件
  withEnv(t, SEED_ENV, '1');
  const emptyRoot = tmpRoot(t);
  assert.deepEqual(store.ensureBackfill({ dataRoot: emptyRoot }), { created: [], errors: [] });
  assert.deepEqual(fs.readdirSync(emptyRoot), []);
});

test('演示 seed 全部是虚构占位：不含真实账号、书号、平台链接或个人路径', () => {
  const meta = store.buildDemoSeed();
  assert.equal(meta.id, 'trial01');
  assert.ok(meta.title.includes('示例'));
  assert.equal(meta.uploadPlatforms[0].bookId, '');
  assert.equal(meta.referenceBooks[0].url, '');
  const text = JSON.stringify(meta);
  assert.ok(!/[A-Za-z]:[\\/]/.test(text), '不含 Windows 绝对路径');
  assert.ok(!/\b\d{16,}\b/.test(text), '不含任何真实平台书号/长数字 ID');
  assert.ok(!/SESSDATA|cookie|token|password/i.test(text), '不含凭据字段');
  assert.ok(meta.backfill.sources.every((s) => !s.startsWith('research/')), '不引用任何私有研究资料');
});

// ---------------------------------------------------------------- 专用 Chrome profile 默认路径

test('cdp.mjs：DEFAULT_PROFILE_DIR 默认位于 <home>/.dsh/dsh-novel-studio/channel/fanqie/profile，可被环境变量覆盖', () => {
  const base = path.join(os.homedir(), '.dsh', 'dsh-novel-studio');
  const expectedDefault = path.join(base, 'channel', 'fanqie', 'profile');
  assert.equal(runCdpProbe({}), expectedDefault);
  // 与 store 的默认数据根保持一致
  assert.equal(runCdpProbe({}) === path.join(store.DEFAULT_DATA_ROOT, 'channel', 'fanqie', 'profile'), true);

  const customRoot = path.join(os.tmpdir(), 'ns-custom-data-root');
  assert.equal(runCdpProbe({ [DATA_ROOT_ENV]: customRoot }), path.join(path.resolve(customRoot), 'channel', 'fanqie', 'profile'));

  const explicit = path.join(os.tmpdir(), 'ns-explicit-profile');
  assert.equal(runCdpProbe({ FANQIE_PROFILE_DIR: explicit }), explicit);
  assert.equal(runCdpProbe({ FANQIE_PROFILE_DIR: explicit, [DATA_ROOT_ENV]: customRoot }), explicit);
});

// ---------------------------------------------------------------- 发行元数据与静态卫生

const RUNTIME_FILES = [
  'package.json', 'index.js', 'client.js', 'cordis.patch.yml', 'icon.svg',
  'locale/zh.json', 'locale/en.json',
  'lib/store.js', 'lib/archive.js', 'lib/vault.js', 'lib/fanqie-channel.js', 'lib/fanqie-publish.js',
  'lib/fanqie/cdp.mjs', 'lib/fanqie/draft.mjs', 'lib/fanqie/fanqie-flow.mjs',
];

test('发行元数据：MIT、文件列表真实存在、测试脚本存在、名称与 cordis patch 一致', () => {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.private, undefined);
  assert.ok(pkg.version && /^\d+\.\d+\.\d+/.test(pkg.version));
  assert.ok(pkg.description && !/[A-Za-z]:[\\/]/.test(pkg.description));
  assert.equal(pkg.scripts.test, 'node --test tests/*.test.mjs');
  assert.ok(pkg.engines && pkg.engines.dsh);
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0);
  for (const f of pkg.files) {
    if (!f.includes('*')) assert.ok(fs.existsSync(path.join(ROOT, f)), `files 条目不存在：${f}`);
    assert.ok(!/[A-Za-z]:[\\/]/.test(f), `files 不得含绝对路径：${f}`);
  }
  // 发行包实际运行时文件都应被 files 覆盖（tests/examples 不随 npm 包分发；package.json 由 npm 始终包含）
  for (const f of RUNTIME_FILES.filter((x) => !x.startsWith('lib/') && x !== 'package.json')) {
    assert.ok(pkg.files.some((p) => p === f || (p === 'locale/*.json' && f.startsWith('locale/'))), `files 缺少 ${f}`);
  }
  assert.ok(pkg.files.includes('lib/*.js') && pkg.files.includes('lib/fanqie/*.mjs'));
  assert.ok(pkg.files.includes('lib/archive.js'), 'files 应显式包含新增的 lib/archive.js');
  const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.ok(patch.includes(`name: ${pkg.name}`));
  assert.ok(patch.includes("openLoginUrl: 'https://fanqienovel.com/writer/zone/'"));
  assert.ok(!/dataRoot\s*:/.test(patch), '发行版 patch 不应写死 dataRoot');
  assert.ok(!/(?:^|[\s'"(])[A-Za-z]:[\\/]/.test(patch), 'patch 不得含 Windows 盘符绝对路径');
});

test('运行时源码静态卫生：无写死的个人目录、无真实凭据样式的字面量、locale 为合法 JSON', () => {
  for (const rel of RUNTIME_FILES) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), `缺少运行时文件：${rel}`);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!/[A-Za-z]:[\\/]Users[\\/]/i.test(text), `${rel} 含写死的 Windows 用户目录`);
    assert.ok(!/\/home\/[a-z0-9_-]+\//.test(text), `${rel} 含写死的 Unix 用户目录`);
    assert.ok(!/SESSDATA=[A-Za-z0-9]/.test(text), `${rel} 含真实 SESSDATA 样式字面量`);
    assert.ok(!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text), `${rel} 含私钥`);
    if (rel.endsWith('.json')) JSON.parse(text);
  }
  const storeText = fs.readFileSync(path.join(ROOT, 'lib', 'store.js'), 'utf8');
  assert.ok(storeText.includes("import os from 'node:os';") && storeText.includes("import path from 'node:path';"));
  assert.ok(storeText.includes('NOVEL_STUDIO_DATA_ROOT') || storeText.includes('NOVEL_STUDIO_SEED_DEMO'), '缺少可移植配置常量');
  // 运行时不引用仓库内不存在的内部设计/研究报告文档（package.json 的 files 合法列出公开的 docs/ARCHITECTURE.md）
  for (const rel of RUNTIME_FILES.filter((x) => x !== 'package.json')) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/docs\/[A-Za-z0-9_-]+\.(?:md|markdown)/.test(text), `${rel} 仍引用内部文档路径`);
  }
});
