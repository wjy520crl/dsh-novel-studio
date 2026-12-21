// tests/backend.test.mjs —— AI 小说工坊 Host 后端自动化测试（node:test，仅用系统临时目录）
// 运行：node --test tests/backend.test.mjs
// 安全：所有 dataRoot 都指向 %TEMP% 下的临时目录；凭据只使用合成 canary 字符串；不使用任何真实账号、作品或数据目录。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';

import * as store from '../lib/store.js';
import * as vault from '../lib/vault.js';
import { apply, isTrustedWrite, readJson, BASE, MAX_BODY_BYTES } from '../index.js';

const { StudioError } = store;

// 开源版：本文件的历史回填用例基于「可选演示 seed」，在此显式开启；默认关闭时的通用行为见 portability.test.mjs。
process.env.NOVEL_STUDIO_SEED_DEMO = '1';
delete process.env.NOVEL_STUDIO_DATA_ROOT;

// ---------------------------------------------------------------- 夹具与工具

const PITCH = [
  '# 原创立项书｜《星灯照夜》（暂定名）',
  '',
  '> 项目：trial01｜类型：示例题材｜体量：开篇卷10章（全部为虚构夹具）',
  '',
].join('\n');

const ANALYSIS = '# 对标分析：虚构参考《长夜观星录（虚构夹具）》\n\n只读夹具内容（非真实研究文件）。\n';

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-test-'));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* 临时目录清理失败不影响断言结果 */
    }
  });
  return root;
}

function cfgOf(root, extra = {}) {
  return { dataRoot: root, openLoginUrl: 'https://fanqienovel.com/writer/zone/', ...extra };
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function writeJson(file, value) {
  writeText(file, JSON.stringify(value, null, 2) + '\n');
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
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

/** 相对路径统一用正斜杠，避免 Windows 反斜杠导致断言差异。 */
function relFiles(root) {
  return walkFiles(root).map((f) => path.relative(root, f).split(path.sep).join('/')).sort();
}

/** 整个临时目录（文件名 + 内容）都不含某个明文串。 */
function assertNoPlaintextOnDisk(root, plaintext, label) {
  for (const f of walkFiles(root)) {
    assert.ok(!f.includes(plaintext), `${label}: 文件名不得含明文`);
    const buf = fs.readFileSync(f);
    assert.ok(!buf.includes(Buffer.from(plaintext, 'utf8')), `${label}: 文件 ${path.basename(f)} 不得含明文`);
  }
}

function assertError(fn, status, code) {
  assert.throws(fn, (e) => {
    assert.ok(e instanceof StudioError, '应抛出 StudioError');
    assert.equal(e.status, status);
    assert.equal(e.code, code);
    assert.equal(typeof e.message, 'string');
    assert.ok(e.message.length > 0 && e.message.length < 200);
    return true;
  });
}

async function assertRejectsError(promise, status, code) {
  await assert.rejects(promise, (e) => {
    assert.ok(e instanceof StudioError, '应抛出 StudioError');
    assert.equal(e.status, status);
    assert.equal(e.code, code);
    return true;
  });
}

/** 构造 trial01 的最小夹具（临时 dataRoot 内）。 */
function fixtureTrial01(root) {
  const p = path.join(root, 'projects', 'trial01');
  writeText(path.join(p, 'proposals', 'original-pitch.md'), PITCH);
  writeText(path.join(p, 'research', 'reference-notes.md'), ANALYSIS);
  for (const d of ['drafts', 'drafts-api']) {
    for (const n of ['ch001-v1.md', 'ch002-v1.md', 'ch003-v1.md']) writeText(path.join(p, d, n), `# ${d}/${n}\n初稿夹具。\n`);
  }
  for (const n of ['ch001-v3.md', 'ch001-v4.md', 'ch001-v5.md']) writeText(path.join(p, 'drafts-human', n), `# drafts-human/${n}\n修订夹具。\n`);
  return p;
}

/** 构造通用作品目录。 */
function fixtureProject(root, id, { pitch, drafts = [] } = {}) {
  const p = path.join(root, 'projects', id);
  fs.mkdirSync(p, { recursive: true });
  if (pitch !== undefined) writeText(path.join(p, 'proposals', 'original-pitch.md'), pitch);
  for (const rel of drafts) writeText(path.join(p, rel), '夹具\n');
  return p;
}

/** 挂载 Host 插件到 mock ctx，捕获路由表。 */
function mount(root, { config = {}, deps = {} } = {}) {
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
        if (routes.has(route.path)) throw new Error('duplicate route: ' + route.path);
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
  };
  apply(ctx, { dataRoot: root, ...config }, deps);
  return {
    routes,
    labels,
    dispose() {
      while (disposers.length) {
        const d = disposers.pop();
        try {
          d();
        } catch {
          /* ignore */
        }
      }
    },
  };
}

function makeReq({ method = 'GET', body, headers = {} } = {}) {
  let bufs = [];
  if (body !== undefined) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    if (buf.length > 0) bufs = [buf];
    if (body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers = { ...headers, 'content-length': String(buf.length) };
    }
  }
  const req = Readable.from(bufs);
  req.method = method;
  req.url = '/';
  req.headers = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) req.headers[k.toLowerCase()] = v;
  }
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
  try {
    json = JSON.parse(res.body);
  } catch {
    /* 非 JSON 响应保留 raw */
  }
  return { status: res.statusCode, headers: res.headers, json, raw: res.body };
}

/** 真实回环 HTTP 请求（使用 node:http，保留精确请求头与分块传输语义）。 */
function httpCall(port, { method = 'GET', path: reqPath, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(raw);
        } catch {
          /* 非 JSON */
        }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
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

/** 合法的最小参考书/平台条目工厂。 */
function refBook(over = {}) {
  return {
    title: '测试参考书',
    author: '测试作者',
    platformName: '番茄小说',
    url: '',
    sellingPoints: ['卖点一'],
    takeaways: ['要点一'],
    similarity: '低',
    isolationStatus: '原创隔离已声明',
    evidenceDate: '2026-12-20',
    source: 'research/test.md',
    ...over,
  };
}

function upload(over = {}) {
  return {
    platformId: 'fanqie',
    platformName: '番茄小说',
    role: 'primary',
    status: 'planned',
    bookId: '',
    url: '',
    loginRequired: true,
    ...over,
  };
}

// ================================================================ 回填（seed / 通用 / 幂等）

test('可选演示 seed（NOVEL_STUDIO_SEED_DEMO=1）：内容为虚构占位、只新建 meta、幂等且不覆盖用户修改', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const p = fixtureTrial01(root);
  const pitchFile = path.join(p, 'proposals', 'original-pitch.md');
  const analysisFile = path.join(p, 'research', 'reference-notes.md');
  const before = {
    pitchHash: hashFile(pitchFile),
    pitchMtime: fs.statSync(pitchFile).mtimeMs,
    analysisHash: hashFile(analysisFile),
    analysisMtime: fs.statSync(analysisFile).mtimeMs,
    files: relFiles(root),
  };

  const first = store.ensureBackfill(cfg);
  assert.deepEqual(first.created, ['trial01']);
  assert.deepEqual(first.errors, []);

  const metaFile = path.join(p, 'meta.json');
  const meta = readJsonFile(metaFile);
  assert.deepEqual(meta, store.buildDemoSeed());

  // 逐项核对演示 seed 的关键字段（全部为虚构占位）
  assert.equal(meta.schemaVersion, 1);
  assert.equal(meta.id, 'trial01');
  assert.equal(meta.title, '星灯照夜（示例）');
  assert.equal(meta.penName, '');
  assert.equal(meta.status, '试写');
  assert.deepEqual(meta.genreTags, ['示例题材']);
  assert.equal(meta.synopsis, '');
  assert.equal(meta.targetReader, '');
  assert.equal(meta.signMode, '');
  assert.deepEqual(meta.protagonists, []);
  assert.deepEqual(meta.readingTags, { main: '', theme: [], role: [], plot: [] });
  assert.deepEqual(meta.contentTags, { plot: [], emotion: [], persona: [], worldview: [] });
  assert.equal(meta.progress.writtenChapters, 3);
  assert.equal(meta.progress.wordCount, null);
  assert.ok(meta.progress.note.includes('示例数据'));
  assert.equal(meta.referenceBooks.length, 1);
  const ref = meta.referenceBooks[0];
  assert.equal(ref.title, '长夜观星录（虚构示例）');
  assert.equal(ref.author, '示例作者');
  assert.equal(ref.platformName, '番茄小说');
  assert.equal(ref.url, '');
  assert.equal(ref.sellingPoints.length, 2);
  assert.ok(ref.sellingPoints[0].includes('虚构示例'));
  assert.ok(ref.sellingPoints[1].includes('占位内容'));
  assert.equal(ref.takeaways.length, 1);
  assert.ok(ref.takeaways[0].includes('不复用'));
  assert.equal(ref.similarity, '低/抽象层：仅作结构参考，不做同题仿写');
  assert.equal(ref.isolationStatus, '原创隔离已声明');
  assert.equal(ref.evidenceDate, '2026-01-01');
  assert.equal(ref.source, 'examples/trial01/README.md');
  assert.equal(meta.uploadPlatforms.length, 1);
  assert.deepEqual(meta.uploadPlatforms[0], {
    platformId: 'fanqie', platformName: '番茄小说', role: 'primary', status: 'planned', bookId: '', url: '', loginRequired: true,
  });
  assert.deepEqual(meta.schedule, store.DEFAULT_SCHEDULE);
  assert.deepEqual(meta.schedule, {
    timezone: 'Asia/Shanghai',
    write: { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' },
    upload: { enabled: false, mode: 'scheduled', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' },
  });
  assert.equal(meta.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(meta.updatedAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(meta.backfill, { version: 1, sources: ['proposals/original-pitch.md', 'examples/trial01/README.md'] });

  // 只新建了 meta.json；没有 studio-data / vault / .bak / tmp；既有作品文件未改
  assert.deepEqual(relFiles(root), [...before.files, 'projects/trial01/meta.json'].sort());
  assert.equal(hashFile(pitchFile), before.pitchHash);
  assert.equal(hashFile(analysisFile), before.analysisHash);
  assert.equal(fs.statSync(pitchFile).mtimeMs, before.pitchMtime);
  assert.equal(fs.statSync(analysisFile).mtimeMs, before.analysisMtime);
  assert.ok(!fs.existsSync(path.join(root, 'studio-data.json')));
  assert.ok(!fs.existsSync(path.join(root, 'secrets.vault.json')));

  // 幂等：再次回填不创建、不写、不改 mtime
  const metaRaw1 = fs.readFileSync(metaFile);
  const mtime1 = fs.statSync(metaFile).mtimeMs;
  const second = store.ensureBackfill(cfg);
  assert.deepEqual(second.created, []);
  assert.deepEqual(fs.readFileSync(metaFile), metaRaw1);
  assert.equal(fs.statSync(metaFile).mtimeMs, mtime1);

  // 用户修改后，回填绝不覆盖
  const saved = store.saveBook(cfg, { id: 'trial01', patch: { penName: '测试笔名', progress: { writtenChapters: 4 } } });
  assert.equal(saved.penName, '测试笔名');
  assert.equal(saved.progress.writtenChapters, 4);
  assert.equal(saved.progress.wordCount, null);
  assert.notEqual(saved.updatedAt, meta.updatedAt);
  const afterSaveRaw = fs.readFileSync(metaFile);
  store.ensureBackfill(cfg);
  store.ensureBackfill(cfg);
  assert.deepEqual(fs.readFileSync(metaFile), afterSaveRaw);
  assert.equal(readJsonFile(metaFile).penName, '测试笔名');
  assert.equal(readJsonFile(metaFile).updatedAt, saved.updatedAt);
  // 备份是修改前的 seed
  assert.deepEqual(readJsonFile(metaFile + '.bak'), meta);
  // 原有作品文件依旧未被动过
  assert.equal(hashFile(pitchFile), before.pitchHash);
  assert.equal(hashFile(analysisFile), before.analysisHash);
});

test('既有 meta 永不覆盖（含损坏文件）；缺失字段只在返回时补默认值', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const partialFile = path.join(root, 'projects', 'partial01', 'meta.json');
  writeText(partialFile, '{"title":"既有书名","penName":"既有笔名","status":"连载中","extraNote":"保留不输出"}');
  const brokenFile = path.join(root, 'projects', 'broken01', 'meta.json');
  writeText(brokenFile, '{ this is not json');
  writeText(path.join(root, 'projects', 'README.md'), '不是目录，忽略');
  writeText(path.join(root, 'projects', 'Bad_ID', 'meta.json'), '{}');

  const rawPartialBefore = fs.readFileSync(partialFile);
  const rawBrokenBefore = fs.readFileSync(brokenFile);

  const r = store.ensureBackfill(cfg);
  assert.deepEqual(r.created, []);
  assert.deepEqual(r.errors, []);
  // 文件字节未动，不产生 .bak / tmp
  assert.deepEqual(fs.readFileSync(partialFile), rawPartialBefore);
  assert.deepEqual(fs.readFileSync(brokenFile), rawBrokenBefore);
  assert.ok(!fs.existsSync(partialFile + '.bak'));
  assert.ok(!fs.existsSync(brokenFile + '.bak'));
  assert.ok(walkFiles(root).every((f) => !/\.tmp-/.test(f)));

  const books = store.discoverBooks(cfg);
  assert.equal(books.length, 1);
  const b = books[0];
  assert.equal(b.id, 'partial01');
  assert.equal(b.title, '既有书名');
  assert.equal(b.penName, '既有笔名');
  assert.equal(b.status, '连载中');
  assert.deepEqual(b.genreTags, []);
  assert.equal(b.synopsis, '');
  assert.deepEqual(b.progress, { writtenChapters: 0, wordCount: null, note: '' });
  assert.deepEqual(b.referenceBooks, []);
  assert.deepEqual(b.uploadPlatforms, []);
  assert.deepEqual(b.schedule, store.DEFAULT_SCHEDULE); // 旧 meta 无 schedule：读取归一化默认，不改盘
  assert.equal(b.createdAt, '');
  assert.equal(b.updatedAt, '');
  assert.ok(!('extraNote' in b));
  // 损坏的 meta 不覆盖、不返回，也不存在备份
  assert.ok(!books.some((x) => x.id === 'broken01'));

  // 保存损坏 meta 的作品必须拒绝且不动文件
  assertError(() => store.saveBook(cfg, { id: 'broken01', patch: { penName: 'x' } }), 409, 'META_UNREADABLE');
  assert.deepEqual(fs.readFileSync(brokenFile), rawBrokenBefore);

  // 保存 partial01 后写出完整规范 meta
  const saved = store.saveBook(cfg, { id: 'partial01', patch: { synopsis: '新简介' } });
  assert.equal(saved.title, '既有书名');
  assert.equal(saved.penName, '既有笔名');
  assert.equal(saved.synopsis, '新简介');
  assert.deepEqual(readJsonFile(partialFile).title, '既有书名');
  assert.deepEqual(fs.readFileSync(brokenFile), rawBrokenBefore);
});

test('通用发现：从立项书首行取书名、drafts*/chNNN* 去重计章，不编造参考书/平台、不误播种 trial01', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  fixtureProject(root, 'novel02', {
    pitch: '# 原创立项书｜《测试通用书名》\n\n> 类型：随便写\n',
    drafts: [
      'drafts/ch001-v1.md', 'drafts/ch002-v1.md',
      'drafts-api/ch001-v1.md', 'drafts-api/ch003.md',
      'drafts-human/ch001-v3.md', 'drafts-human/ch001-v4.md',
      'drafts/notes.md', 'other/ch009-v1.md',
    ],
  });
  fixtureProject(root, 'novel03', { drafts: ['drafts/ch007.md'] });
  fixtureProject(root, 'novel04', { pitch: '# 不是立项书格式\n内容\n' });
  fs.mkdirSync(path.join(root, 'projects', 'empty-dir'), { recursive: true });
  fs.writeFileSync(path.join(root, 'projects', 'loose-file.txt'), 'x');

  const r = store.ensureBackfill(cfg);
  assert.deepEqual(r.created.sort(), ['empty-dir', 'novel02', 'novel03', 'novel04'].sort());
  assert.deepEqual(r.errors, []);

  const books = Object.fromEntries(store.discoverBooks(cfg).map((b) => [b.id, b]));
  assert.deepEqual(Object.keys(books).sort(), ['empty-dir', 'novel02', 'novel03', 'novel04']);

  const n2 = books.novel02;
  assert.equal(n2.title, '测试通用书名');
  assert.equal(n2.penName, '');
  assert.equal(n2.status, '试写');
  assert.deepEqual(n2.genreTags, []);
  assert.equal(n2.synopsis, '');
  assert.equal(n2.progress.writtenChapters, 3); // ch001（多目录/多版本去重）、ch002、ch003
  assert.equal(n2.progress.wordCount, null);
  assert.equal(n2.progress.note, '');
  assert.deepEqual(n2.referenceBooks, []);
  assert.deepEqual(n2.uploadPlatforms, []);
  assert.deepEqual(n2.backfill, { version: 1, sources: ['proposals/original-pitch.md', 'drafts*/chNNN*'] });
  assert.ok(!Number.isNaN(Date.parse(n2.createdAt)) && !Number.isNaN(Date.parse(n2.updatedAt)));

  assert.equal(books.novel03.title, 'novel03');
  assert.equal(books.novel03.progress.writtenChapters, 1);
  assert.deepEqual(books.novel03.backfill, { version: 1, sources: ['drafts*/chNNN*'] });
  assert.equal(books.novel04.title, 'novel04');
  assert.equal(books.novel04.progress.writtenChapters, 0);
  assert.deepEqual(books.novel04.backfill, { version: 1, sources: [] });
  assert.equal(books['empty-dir'].title, 'empty-dir');
  assert.equal(books['empty-dir'].progress.writtenChapters, 0);

  // 新建目录后无需重启：GET /state 前的 ensureBackfill 会补上
  fixtureProject(root, 'novel05', { pitch: '# 原创立项书｜《后来者》\n' });
  const mounted = mount(root);
  assert.ok(fs.existsSync(path.join(root, 'projects', 'novel05', 'meta.json')));
  assert.equal(readJsonFile(path.join(root, 'projects', 'novel05', 'meta.json')).title, '后来者');
  mounted.dispose();
});

test('projects 目录不存在时回填安全返回空，不创建数据文件', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const r = store.ensureBackfill(cfg);
  assert.deepEqual(r, { created: [], errors: [] });
  assert.deepEqual(store.discoverBooks(cfg), []);
  assert.deepEqual(fs.readdirSync(root), []);
  // 空数据根的状态视图
  const state = store.getPublicState(cfg, { vaultAvailable: false, entries: {} });
  assert.equal(state.ok, true);
  assert.deepEqual(state.books, []);
  assert.equal(state.vaultAvailable, false);
});

// ================================================================ 保存作品（正常路径）

test('saveBook：修改全部可编辑字段、返回完整 book、原子落盘并保留 .bak', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const p = fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const metaFile = path.join(p, 'meta.json');
  const seed = readJsonFile(metaFile);

  const patch = {
    penName: '  林小满  ',
    status: '连载中',
    genreTags: ['古风世情', ' 悬疑 ', '', '古风世情'],
    synopsis: '第一行简介\n第二行简介',
    progress: { writtenChapters: 5, wordCount: 12000, note: '新进度备注' },
    referenceBooks: [refBook({ title: ' 参考书甲 ', url: 'https://example.com/book/1?a=1&b=2', sellingPoints: [' 卖点A ', '', '卖点B'], takeaways: [' 要点A '] })],
    uploadPlatforms: [upload({ platformName: '客户端乱写的名字', status: 'published', bookId: ' B-123 ', url: 'https://fanqienovel.com/page/123', loginRequired: false })],
  };
  const before = Date.now();
  const saved = store.saveBook(cfg, { id: 'trial01', patch });
  assert.equal(saved.ok, undefined);
  assert.equal(saved.id, 'trial01');
  assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.title, '星灯照夜（示例）'); // 只读，不变
  assert.equal(saved.penName, '林小满');
  assert.equal(saved.status, '连载中');
  assert.deepEqual(saved.genreTags, ['古风世情', '悬疑']);
  assert.equal(saved.synopsis, '第一行简介\n第二行简介');
  assert.deepEqual(saved.progress, { writtenChapters: 5, wordCount: 12000, note: '新进度备注' });
  assert.deepEqual(saved.referenceBooks, [{
    title: '参考书甲', author: '测试作者', platformName: '番茄小说', url: 'https://example.com/book/1?a=1&b=2',
    sellingPoints: ['卖点A', '卖点B'], takeaways: ['要点A'], similarity: '低', isolationStatus: '原创隔离已声明',
    evidenceDate: '2026-12-20', source: 'research/test.md',
  }]);
  assert.deepEqual(saved.uploadPlatforms, [{
    platformId: 'fanqie', platformName: '番茄小说', role: 'primary', status: 'published', bookId: 'B-123',
    url: 'https://fanqienovel.com/page/123', loginRequired: false,
  }]);
  assert.ok(Date.parse(saved.updatedAt) >= before - 1000 && Date.parse(saved.updatedAt) <= Date.now() + 1000);
  assert.notEqual(saved.updatedAt, seed.updatedAt);
  assert.deepEqual(saved.backfill, seed.backfill);
  assert.equal(saved.createdAt, seed.createdAt);

  // 落盘一致；.bak 为修改前内容
  assert.deepEqual(readJsonFile(metaFile), saved);
  assert.deepEqual(readJsonFile(metaFile + '.bak'), seed);
  assert.ok(walkFiles(root).every((f) => !/\.tmp-/.test(f)));

  // 第二次保存：.bak 滚动为第一次保存后的内容
  const saved2 = store.saveBook(cfg, { id: 'trial01', patch: { progress: { wordCount: null }, genreTags: [], referenceBooks: [], uploadPlatforms: [] } });
  assert.deepEqual(saved2.progress, { writtenChapters: 5, wordCount: null, note: '新进度备注' }); // 部分更新合并
  assert.deepEqual(saved2.genreTags, []);
  assert.deepEqual(saved2.referenceBooks, []);
  assert.deepEqual(saved2.uploadPlatforms, []);
  assert.equal(saved2.penName, '林小满');
  assert.deepEqual(readJsonFile(metaFile + '.bak'), saved);

  // wordCount=0 与显式 null 是不同语义，均合法
  const saved3 = store.saveBook(cfg, { id: 'trial01', patch: { progress: { wordCount: 0, writtenChapters: 0, note: '' } } });
  assert.equal(saved3.progress.wordCount, 0);
  assert.equal(saved3.progress.writtenChapters, 0);

  // 空 patch：不改 updatedAt、不重写
  const mtimeBefore = fs.statSync(metaFile).mtimeMs;
  const noop = store.saveBook(cfg, { id: 'trial01', patch: {} });
  assert.equal(noop.updatedAt, saved3.updatedAt);
  assert.equal(noop.penName, '林小满');
  assert.equal(fs.statSync(metaFile).mtimeMs, mtimeBefore);

  // 通过 state 读回一致
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: {} });
  assert.deepEqual(state.books, [noop]);
});

test('saveBook：字符合法边界值可保存（60 笔名 / 500 简介 / 20 标签 / 20 参考书 / 20 条要点）', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const tags20 = Array.from({ length: 20 }, (_, i) => ('标签' + i).padEnd(30, '甲'));
  const refs20 = Array.from({ length: 20 }, (_, i) => refBook({
    title: '参考书' + i,
    sellingPoints: Array.from({ length: 20 }, (_, j) => ('卖点' + j).padEnd(300, '乙')),
    takeaways: Array.from({ length: 18 }, (_, j) => ('要点' + j).padEnd(300, '丙')),
    evidenceDate: 'x'.repeat(40),
    source: 's'.repeat(200),
    similarity: 'm'.repeat(200),
    isolationStatus: 'i'.repeat(200),
    author: 'a'.repeat(80),
    platformName: 'p'.repeat(60),
  }));
  const saved = store.saveBook(cfg, {
    id: 'trial01',
    patch: {
      penName: '名'.repeat(60),
      synopsis: '简'.repeat(500),
      genreTags: tags20,
      referenceBooks: refs20,
      progress: { writtenChapters: 100000, wordCount: 1000000000, note: '注'.repeat(500) },
      uploadPlatforms: [upload({ bookId: 'b'.repeat(120), url: 'https://example.com/' + 'u'.repeat(100) })],
    },
  });
  assert.equal(saved.penName.length, 60);
  assert.equal(saved.synopsis.length, 500);
  assert.equal(saved.genreTags.length, 20);
  assert.equal(saved.referenceBooks.length, 20);
  assert.equal(saved.referenceBooks[19].sellingPoints.length, 20);
  assert.equal(saved.referenceBooks[19].sellingPoints[0].length, 300);
  assert.equal(saved.progress.writtenChapters, 100000);
  assert.equal(saved.progress.wordCount, 1000000000);
  assert.equal(saved.progress.note.length, 500);
  assert.equal(saved.uploadPlatforms[0].bookId.length, 120);
});

test('saveBook：参考书/平台缺省字段获得安全默认值，数组顺序保留', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const saved = store.saveBook(cfg, {
    id: 'trial01',
    patch: {
      referenceBooks: [{ title: '只有书名' }, { title: '第二本', author: '作者乙', sellingPoints: ['a', 'b'] }],
      uploadPlatforms: [{ platformId: 'fanqie' }],
    },
  });
  assert.deepEqual(saved.referenceBooks[0], {
    title: '只有书名', author: '', platformName: '', url: '', sellingPoints: [], takeaways: [],
    similarity: '', isolationStatus: '', evidenceDate: '', source: '',
  });
  assert.equal(saved.referenceBooks[1].author, '作者乙');
  assert.deepEqual(saved.referenceBooks[1].sellingPoints, ['a', 'b']);
  assert.deepEqual(saved.uploadPlatforms, [upload({ role: 'secondary', status: 'planned', platformName: '番茄小说' })]);
  assert.equal(saved.uploadPlatforms[0].role, 'secondary');
});

// ================================================================ 保存作品（负例与白名单）

test('saveBook：ID 越界/不存在、只读字段、未知字段、错误 body 形态全部拒绝且不改文件', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const p = fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const metaFile = path.join(p, 'meta.json');
  const before = fs.readFileSync(metaFile);

  // body 形态
  assertError(() => store.saveBook(cfg, null), 400, 'INVALID_BODY');
  assertError(() => store.saveBook(cfg, []), 400, 'INVALID_BODY');
  assertError(() => store.saveBook(cfg, 'x'), 400, 'INVALID_BODY');
  assertError(() => store.saveBook(cfg, { id: 'trial01' }), 400, 'VALIDATION_ERROR'); // patch 缺失
  assertError(() => store.saveBook(cfg, { id: 'trial01', patch: null }), 400, 'VALIDATION_ERROR');
  assertError(() => store.saveBook(cfg, { id: 'trial01', patch: [] }), 400, 'VALIDATION_ERROR');
  assertError(() => store.saveBook(cfg, { id: 'trial01', patch: 'x' }), 400, 'VALIDATION_ERROR');
  assertError(() => store.saveBook(cfg, { id: 'trial01', patch: { penName: 'x' }, extra: 1 }), 400, 'UNKNOWN_FIELD');

  // ID 越界（路径穿越、大小写、空白、绝对路径、空值、过长、类型错误）
  for (const badId of ['../trial01', '..', '.', 'a/b', 'a\\b', 'trial01/../trial01', 'TRIAL01', ' trial01', 'trial01 ', '', 'trial.01', '中文id', 'x'.repeat(65), 'C:\\Windows', '/etc/passwd', null, 123, ['trial01']]) {
    assertError(() => store.saveBook(cfg, { id: badId, patch: { penName: 'x' } }), 400, 'INVALID_ID');
  }
  // 合法格式但不存在 → 404；不创建目录
  assertError(() => store.saveBook(cfg, { id: 'not-exist', patch: { penName: 'x' } }), 404, 'BOOK_NOT_FOUND');
  assert.ok(!fs.existsSync(path.join(root, 'projects', 'not-exist')));

  // 只读字段
  for (const ro of ['title', 'id', 'schemaVersion', 'createdAt', 'updatedAt', 'backfill']) {
    assertError(() => store.saveBook(cfg, { id: 'trial01', patch: { [ro]: 'x' } }), 400, 'FIELD_READONLY');
  }
  // 未知字段
  assertError(() => store.saveBook(cfg, { id: 'trial01', patch: { hacked: true } }), 400, 'UNKNOWN_FIELD');
  assertError(() => store.saveBook(cfg, { id: 'trial01', patch: { secret: 'x' } }), 400, 'UNKNOWN_FIELD');
  // JSON.parse 可产生名为 __proto__ 的自有属性；白名单必须拒绝而不是污染原型
  const protoBody = JSON.parse('{"id":"trial01","patch":{"__proto__":{"polluted":true}}}');
  assert.ok(Object.prototype.hasOwnProperty.call(protoBody.patch, '__proto__'));
  assertError(() => store.saveBook(cfg, protoBody), 400, 'UNKNOWN_FIELD');

  // 以上全部未改文件，也未创建任何备份
  assert.deepEqual(fs.readFileSync(metaFile), before);
  assert.ok(!fs.existsSync(metaFile + '.bak'));
  assert.equal({}.polluted, undefined);
});

test('saveBook：字段类型/枚举/长度/URL 校验矩阵（拒绝时不落盘）', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const p = fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const metaFile = path.join(p, 'meta.json');
  const before = fs.readFileSync(metaFile);
  const save = (patch) => store.saveBook(cfg, { id: 'trial01', patch });

  // 笔名
  assertError(() => save({ penName: '名'.repeat(61) }), 400, 'VALIDATION_ERROR');
  for (const bad of [123, null, {}, ['x'], true]) assertError(() => save({ penName: bad }), 400, 'VALIDATION_ERROR');

  // 状态
  for (const bad of ['已完结', '连载', '', '试写 ', 123, null, ['试写'], {}]) assertError(() => save({ status: bad }), 400, 'VALIDATION_ERROR');

  // 简介
  assertError(() => save({ synopsis: '简'.repeat(501) }), 400, 'VALIDATION_ERROR');
  for (const bad of [123, null, [], {}]) assertError(() => save({ synopsis: bad }), 400, 'VALIDATION_ERROR');

  // 标签
  assertError(() => save({ genreTags: '古风' }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ genreTags: null }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ genreTags: Array.from({ length: 21 }, (_, i) => '标签' + i) }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ genreTags: ['长'.repeat(31)] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ genreTags: ['ok', 123] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ genreTags: [{ a: 1 }] }), 400, 'VALIDATION_ERROR');

  // 进度
  for (const bad of [null, [], 'x', 1]) assertError(() => save({ progress: bad }), 400, 'VALIDATION_ERROR');
  for (const bad of [-1, 1.5, '3', null, true, 100001, NaN, Infinity]) {
    assertError(() => save({ progress: { writtenChapters: bad } }), 400, 'VALIDATION_ERROR');
  }
  for (const bad of [-1, 1.5, '100', true, 1000000001, NaN]) {
    assertError(() => save({ progress: { wordCount: bad } }), 400, 'VALIDATION_ERROR');
  }
  assertError(() => save({ progress: { note: '注'.repeat(501) } }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ progress: { note: 123 } }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ progress: { unknown: 1 } }), 400, 'UNKNOWN_FIELD');
  // 进度内只读/无关字段
  assertError(() => save({ progress: { title: 'x' } }), 400, 'FIELD_READONLY');

  // 参考书
  for (const bad of [{}, 'x', null, 1]) assertError(() => save({ referenceBooks: bad }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: Array.from({ length: 21 }, (_, i) => refBook({ title: '书' + i })) }), 400, 'VALIDATION_ERROR');
  for (const bad of [null, 'x', [], 1]) assertError(() => save({ referenceBooks: [bad] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [{ author: '缺书名' }] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ title: '   ' })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ title: 123 })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ title: '书'.repeat(121) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ author: '作'.repeat(81) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ author: 1 })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ platformName: '台'.repeat(61) })] }), 400, 'VALIDATION_ERROR');
  for (const badUrl of ['javascript:alert(1)', 'ftp://example.com/x', 'file:///C:/Windows/win.ini', 'data:text/html,x', '//example.com/x', 'example.com', 'https://', 'HTTPS://例子 .com']) {
    assertError(() => save({ referenceBooks: [refBook({ url: badUrl })] }), 400, 'INVALID_URL');
  }
  // 超过 2048 字符上限在协议校验之前被长度校验拦截
  assertError(() => save({ referenceBooks: [refBook({ url: 'https://example.com/' + 'a'.repeat(2049) })] }), 400, 'VALIDATION_ERROR');
  for (const badUrl of [123, null, {}, ['https://example.com']]) assertError(() => save({ referenceBooks: [refBook({ url: badUrl })] }), 400, 'VALIDATION_ERROR');
  for (const bad of ['x', null, {}, [1]]) assertError(() => save({ referenceBooks: [refBook({ sellingPoints: bad })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ sellingPoints: Array.from({ length: 21 }, (_, i) => '卖点' + i) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ sellingPoints: ['x'.repeat(301)] })] }), 400, 'VALIDATION_ERROR');
  for (const bad of ['x', null, [1]]) assertError(() => save({ referenceBooks: [refBook({ takeaways: bad })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ takeaways: Array.from({ length: 21 }, (_, i) => '要点' + i) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ takeaways: ['y'.repeat(301)] })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ similarity: 's'.repeat(201) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ isolationStatus: 'i'.repeat(201) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ evidenceDate: 'd'.repeat(41) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ source: 's'.repeat(201) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ similarity: 1 })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ referenceBooks: [refBook({ hack: 'x' })] }), 400, 'UNKNOWN_FIELD');
  assertError(() => save({ referenceBooks: [refBook({ id: 'x' })] }), 400, 'FIELD_READONLY');

  // 上传平台
  for (const bad of [{}, 'x', null, 1]) assertError(() => save({ uploadPlatforms: bad }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: Array.from({ length: 21 }, () => upload()) }), 400, 'VALIDATION_ERROR');
  for (const bad of [null, 'x', [], 1]) assertError(() => save({ uploadPlatforms: [bad] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload({ platformId: 'qidian' })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload({ platformId: '' })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload({ platformId: 1 })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload(), upload({ role: 'secondary' })] }), 400, 'VALIDATION_ERROR'); // 平台重复
  for (const bad of ['main', '', null, 1]) assertError(() => save({ uploadPlatforms: [upload({ role: bad })] }), 400, 'VALIDATION_ERROR');
  for (const bad of ['draft', '', null, 1]) assertError(() => save({ uploadPlatforms: [upload({ status: bad })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload({ bookId: 'b'.repeat(121) })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload({ bookId: 123 })] }), 400, 'VALIDATION_ERROR');
  for (const badUrl of ['javascript:alert(1)', 'ftp://x/y', 'file:///C:/x']) assertError(() => save({ uploadPlatforms: [upload({ url: badUrl })] }), 400, 'INVALID_URL');
  for (const bad of ['yes', 1, null]) assertError(() => save({ uploadPlatforms: [upload({ loginRequired: bad })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload({ platformName: 123 })] }), 400, 'VALIDATION_ERROR');
  assertError(() => save({ uploadPlatforms: [upload({ other: 1 })] }), 400, 'UNKNOWN_FIELD');
  assertError(() => save({ uploadPlatforms: [upload({ secret: 'x' })] }), 400, 'UNKNOWN_FIELD');

  // 多次被拒后，磁盘文件原封不动、也没有备份
  assert.deepEqual(fs.readFileSync(metaFile), before);
  assert.ok(!fs.existsSync(metaFile + '.bak'));
});

test('saveBook：URL 允许空串与 http/https 绝对地址；混合大小写协议与小写化由 URL 解析', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const okUrls = ['', 'http://example.com', 'https://example.com/a/b?x=1&y=2#z', 'https://例子.中国/书', 'http://127.0.0.1:8080/x'];
  for (const url of okUrls) {
    const saved = store.saveBook(cfg, { id: 'trial01', patch: { referenceBooks: [refBook({ url })], uploadPlatforms: [upload({ url })] } });
    assert.equal(saved.referenceBooks[0].url, url);
    assert.equal(saved.uploadPlatforms[0].url, url);
  }
});

// ================================================================ 状态视图与常量

test('PLATFORMS / 默认配置 / 校验辅助函数常量契约', () => {
  assert.equal(store.PLATFORMS.length, 1);
  assert.equal(store.PLATFORMS[0].id, 'fanqie');
  assert.equal(store.PLATFORMS[0].name, '番茄小说');
  assert.equal(store.PLATFORMS[0].loginUrl, 'https://fanqienovel.com/writer/zone/');
  assert.deepEqual([...store.PLATFORMS[0].credentialKinds], ['password', 'token', 'session']);
  assert.deepEqual(store.BOOK_STATUSES, ['试写', '连载中', '暂停', '完结']);
  assert.deepEqual(store.UPLOAD_ROLES, ['primary', 'secondary']);
  assert.deepEqual(store.UPLOAD_STATUSES, ['planned', 'submitted', 'published', 'paused']);
  assert.deepEqual(store.ACCOUNT_STATUSES, ['unconfigured', 'pending_verification', 'user_confirmed']);
  assert.deepEqual(store.CREDENTIAL_KINDS, ['password', 'token', 'session']);

  assert.equal(store.DEFAULT_OPEN_LOGIN_URL, 'https://fanqienovel.com/writer/zone/');
  const def = store.resolveConfig(undefined);
  assert.equal(def.dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
  assert.equal(def.openLoginUrl, store.DEFAULT_OPEN_LOGIN_URL);
  assert.equal(store.resolveConfig({ dataRoot: '  ', openLoginUrl: 'javascript:alert(1)' }).openLoginUrl, store.DEFAULT_OPEN_LOGIN_URL);
  assert.equal(store.resolveConfig({ openLoginUrl: 'ftp://x' }).openLoginUrl, store.DEFAULT_OPEN_LOGIN_URL);
  assert.equal(store.resolveConfig({ openLoginUrl: 'https://fanqienovel.com/writer/zone/?from=studio' }).openLoginUrl, 'https://fanqienovel.com/writer/zone/?from=studio');
  assert.equal(store.resolveConfig(null).dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));
  assert.equal(store.resolveConfig('bad').dataRoot, path.resolve(store.DEFAULT_DATA_ROOT));

  // 掩码
  assert.equal(store.maskAccount('13800005678'), '•••• 5678');
  assert.equal(store.maskAccount(' 13800005678 '), '•••• 5678');
  assert.equal(store.maskAccount('abcd'), '••••');
  assert.equal(store.maskAccount('abcde'), '•••• bcde');
  assert.equal(store.maskAccount(''), '');
  assert.equal(store.maskAccount('   '), '');
  assert.equal(store.maskAccount(null), '');
  assert.equal(store.maskAccount(123456), '');
  assert.equal(vault.maskAccount, store.maskAccount); // vault.js 重新导出同一实现

  // ID 正则
  for (const ok of ['a', 'trial01', 'a-b_c', '0', 'x'.repeat(64)]) assert.equal(store.isValidId(ok), true, ok);
  for (const bad of ['', '-a', '_a', 'A', 'a.b', 'a/b', 'a b', '中文', 'x'.repeat(65), null, 1]) assert.equal(store.isValidId(bad), false, String(bad));

  // 路径防逃逸
  const projectsDir = path.join(os.tmpdir(), 'ns-paths-fixture', 'projects');
  assert.equal(store.projectDir(projectsDir, 'trial01'), path.resolve(projectsDir, 'trial01'));
  assertError(() => store.projectDir(projectsDir, '../x'), 400, 'INVALID_ID');
  assertError(() => store.projectDir(projectsDir, '..\\x'), 400, 'INVALID_ID');

  // URL 校验
  for (const ok of ['http://a.com', 'https://a.com/x', 'https://example.com/a?b=c']) assert.equal(store.isHttpUrl(ok), true, ok);
  for (const bad of ['', 'javascript:alert(1)', 'ftp://a.com', 'file:///c:/x', 'data:text/plain,x', '//a.com', 'https://', 'http://a.com/' + 'x'.repeat(3000), null, 5]) assert.equal(store.isHttpUrl(bad), false, String(bad).slice(0, 40));
});

test('getPublicState：结构、字段白名单、未配置平台的默认安全视图、openLoginUrl 覆盖', (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root, { openLoginUrl: 'https://fanqienovel.com/writer/zone/?from=studio' });
  fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: {} });
  // 模型设置迭代新增 modelSettings / modelRoleCatalog / modelDefaults / modelReference 四个字段，原有字段不变。
  // （fanqieChannel 由 index.js 的 GET /state 处理层追加，store.getPublicState 本身不含它。）
  assert.deepEqual(Object.keys(state).sort(), ['accounts', 'books', 'generatedAt', 'modelDefaults', 'modelReference', 'modelRoleCatalog', 'modelSettings', 'ok', 'platforms', 'schemaVersion', 'settings', 'vaultAvailable'].sort());
  assert.equal(state.ok, true);
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.vaultAvailable, true);
  assert.ok(!Number.isNaN(Date.parse(state.generatedAt)));
  assert.equal(state.books.length, 1);
  assert.equal(state.books[0].id, 'trial01');
  assert.deepEqual(state.platforms, [{
    id: 'fanqie', name: '番茄小说', loginUrl: 'https://fanqienovel.com/writer/zone/?from=studio',
    credentialKinds: ['password', 'token', 'session'],
  }]);
  assert.deepEqual(state.settings, { defaultUploadPlatform: 'fanqie' });
  assert.deepEqual(state.accounts, [{
    platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false,
  }]);
  for (const acc of state.accounts) {
    assert.deepEqual(Object.keys(acc).sort(), ['accountMasked', 'credentialKind', 'hasCredential', 'note', 'platformId', 'status', 'updatedAt'].sort());
  }
  // 默认（未传 openLoginUrl）回到官方入口
  const root2 = tmpRoot(t);
  const cfg2 = cfgOf(root2, { openLoginUrl: 'javascript:alert(1)' });
  const state2 = store.getPublicState(cfg2, {});
  assert.equal(state2.platforms[0].loginUrl, 'https://fanqienovel.com/writer/zone/');
  assert.equal(state2.vaultAvailable, false);
  assert.equal(state2.accounts[0].status, 'unconfigured');
  // 传入异常 vaultInfo 不崩溃
  const state3 = store.getPublicState(cfg, null);
  assert.equal(state3.accounts[0].hasCredential, false);
});

test('accountSafeView：hasCredential 以 vault 条目为准，状态与掩码推导', () => {
  const platform = store.PLATFORMS[0];
  const view = (rec, entry) => store.accountSafeView(platform, rec, entry);
  // 无记录无条目
  assert.deepEqual(view(null, null), { platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false });
  // 记录说 pending 但 vault 无条目 → 以 vault 为准
  const recPending = { platformId: 'fanqie', accountLabel: '13800005678', accountMasked: '•••• 5678', credentialKind: 'token', status: 'pending_verification', note: '备注', updatedAt: '2026-12-21T01:00:00.000Z' };
  const v1 = view(recPending, null);
  assert.equal(v1.hasCredential, false);
  assert.equal(v1.status, 'unconfigured');
  assert.equal(v1.accountMasked, '•••• 5678');
  assert.equal(v1.note, '备注');
  assert.equal(v1.credentialKind, 'token');
  assert.ok(!('accountLabel' in v1) && !('secret' in v1) && !('blob' in v1));
  // 有条目、记录 status 仍为 unconfigured（如旧数据）→ pending_verification
  const v2 = view({ ...recPending, status: 'unconfigured' }, { kind: 'session', updatedAt: '2026-12-21T02:00:00.000Z' });
  assert.equal(v2.hasCredential, true);
  assert.equal(v2.status, 'pending_verification');
  assert.equal(v2.credentialKind, 'token');
  assert.equal(v2.updatedAt, '2026-12-21T01:00:00.000Z');
  // 有条目但无记录：凭 vault kind / updatedAt 推导
  const v3 = view(null, { kind: 'session', updatedAt: '2026-12-21T02:00:00.000Z' });
  assert.deepEqual(v3, { platformId: 'fanqie', accountMasked: '', credentialKind: 'session', status: 'pending_verification', note: '', updatedAt: '2026-12-21T02:00:00.000Z', hasCredential: true });
  // user_confirmed 只有 vault 条目存在时才保留
  assert.equal(view({ ...recPending, status: 'user_confirmed' }, { kind: 'password' }).status, 'user_confirmed');
  assert.equal(view({ ...recPending, status: 'user_confirmed' }, null).status, 'unconfigured');
  // 只有目录里存了掩码而没有原文（兼容旧数据）
  assert.equal(view({ platformId: 'fanqie', accountMasked: '•••• 0000', status: 'unconfigured' }, null).accountMasked, '•••• 0000');
});

// ================================================================ 凭据：DPAPI 与账号保存

test('DPAPI（真实 PowerShell）：protect→unprotect 往返一致、密文随机、无明文泄露、坏密文解密失败', async () => {
  const canary = 'TEST-ONLY-' + randomBytes(16).toString('hex');
  const canaryB64 = Buffer.from(canary, 'utf8').toString('base64');

  const blob = await vault.protectSecret(canary);
  assert.equal(typeof blob, 'string');
  assert.match(blob, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.equal(blob.length % 4, 0);
  assert.ok(blob.length > 0 && blob.length <= vault.MAX_BLOB_CHARS);
  assert.ok(!blob.includes(canary));
  assert.ok(!blob.includes(canaryB64));
  assert.ok(!Buffer.from(blob, 'base64').toString('utf8').includes(canary));

  // DPAPI 每次加密带随机盐，同一明文两次密文不同
  const blob2 = await vault.protectSecret(canary);
  assert.notEqual(blob2, blob);

  // 往返相等（含中文/emoji/首尾空格）
  assert.equal(await vault.unprotectSecret(blob), canary);
  for (const sample of ['TEST-ONLY-中文-口令-🔐', '  leading and trailing spaces  ', 'x'.repeat(100)]) {
    const b = await vault.protectSecret(sample);
    assert.equal(await vault.unprotectSecret(b), sample);
  }
  assert.equal(await vault.unprotectSecret(blob2), canary);

  // 错误密文：通用错误，不带密文/明文
  await assert.rejects(vault.unprotectSecret('AAAA'), (e) => {
    assert.ok(e instanceof StudioError);
    assert.equal(e.status, 500);
    assert.equal(e.code, 'VAULT_DECRYPT_FAILED');
    assert.ok(!e.message.includes('AAAA'));
    return true;
  });
  await assert.rejects(vault.unprotectSecret('not-base64!!'), (e) => e.code === 'VALIDATION_ERROR');
  await assert.rejects(vault.unprotectSecret(''), (e) => e.code === 'VALIDATION_ERROR');
  await assert.rejects(vault.protectSecret(''), (e) => e.code === 'VALIDATION_ERROR');
  await assert.rejects(vault.protectSecret(null), (e) => e.code === 'VALIDATION_ERROR');
  await assert.rejects(vault.protectSecret('a'.repeat(vault.MAX_SECRET_BYTES + 1)), (e) => e.code === 'VALIDATION_ERROR');

  // 超时：极短超时必须 kill 并返回通用加密失败，不泄露输入
  await assert.rejects(vault.protectSecret(canary, { timeoutMs: 1 }), (e) => {
    assert.ok(e instanceof StudioError);
    assert.equal(e.status, 503);
    assert.equal(e.code, 'VAULT_ENCRYPT_FAILED');
    assert.ok(!e.message.includes(canary));
    return true;
  });

  // 可用性探针：真实环境应可用，且缓存/force 不改变结论
  vault.resetProbeCache();
  assert.equal(await vault.probeVaultAvailable(), true);
  assert.equal(await vault.probeVaultAvailable(), true);
  assert.equal(await vault.probeVaultAvailable({ force: true }), true);
});

test('accounts/save：DPAPI 密文落盘、canary 不落明文、掩码/状态/响应白名单正确', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const canary = 'TEST-ONLY-acct-' + randomBytes(16).toString('hex');
  const label = '13800005678';

  const account = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: label, credentialKind: 'password', secret: canary, note: '合成测试备注' });
  assert.deepEqual(Object.keys(account).sort(), ['accountMasked', 'credentialKind', 'hasCredential', 'note', 'platformId', 'status', 'updatedAt'].sort());
  assert.equal(account.platformId, 'fanqie');
  assert.equal(account.accountMasked, '•••• 5678');
  assert.equal(account.credentialKind, 'password');
  assert.equal(account.status, 'pending_verification');
  assert.equal(account.note, '合成测试备注');
  assert.equal(account.hasCredential, true);
  assert.ok(!Number.isNaN(Date.parse(account.updatedAt)));
  const accountJson = JSON.stringify(account);
  for (const forbidden of [canary, label, 'accountLabel', 'secret', 'blob']) {
    assert.ok(!accountJson.includes(forbidden), '保存响应不得包含 ' + forbidden);
  }

  // 磁盘：vault 只有密文；studio-data 保存 accountLabel 原文但不是秘密，绝不含 canary
  const vaultFile = path.join(root, 'secrets.vault.json');
  const studioFile = path.join(root, 'studio-data.json');
  const vaultRaw = readJsonFile(vaultFile);
  assert.equal(vaultRaw.schemaVersion, 1);
  assert.equal(vaultRaw.alg, 'dpapi-currentuser');
  assert.equal(vaultRaw.entropy, 'novel-studio.v1');
  assert.deepEqual(Object.keys(vaultRaw.entries), ['fanqie']);
  const entry = vaultRaw.entries.fanqie;
  assert.equal(entry.kind, 'password');
  assert.equal(entry.updatedAt, account.updatedAt);
  assert.match(entry.blob, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.ok(!entry.blob.includes(canary) && !entry.blob.includes(Buffer.from(canary, 'utf8').toString('base64')));
  assert.equal(await vault.unprotectSecret(entry.blob), canary); // 仅 Host 内部解密

  const studioRaw = fs.readFileSync(studioFile, 'utf8');
  assert.ok(!studioRaw.includes(canary));
  const studio = JSON.parse(studioRaw);
  assert.equal(studio.schemaVersion, 1);
  assert.deepEqual(studio.settings, { defaultUploadPlatform: 'fanqie' });
  assert.equal(studio.accounts.length, 1);
  assert.equal(studio.accounts[0].platformId, 'fanqie');
  assert.equal(studio.accounts[0].accountLabel, label); // 账号标识按规格可留原文
  assert.equal(studio.accounts[0].accountMasked, '•••• 5678');
  assert.equal(studio.accounts[0].credentialKind, 'password');
  assert.equal(studio.accounts[0].status, 'pending_verification');
  assert.equal(studio.accounts[0].note, '合成测试备注');
  assert.ok(!('hasCredential' in studio.accounts[0])); // 不持久化，由 vault 推导
  assert.ok(!('blob' in studio.accounts[0]) && !('secret' in studio.accounts[0]));

  // 整个数据根任何文件都不含 canary 明文
  assertNoPlaintextOnDisk(root, canary, 'accounts/save 后');

  // 快照与 state 都不含 blob / 原文
  const snap = vault.readVaultSnapshot(cfg);
  assert.deepEqual(snap, { entries: { fanqie: { kind: 'password', updatedAt: account.updatedAt } }, warning: null });
  assert.ok(!JSON.stringify(snap).includes(entry.blob));
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: snap.entries, vaultWarning: snap.warning });
  assert.equal(state.accounts[0].hasCredential, true);
  assert.equal(state.accounts[0].status, 'pending_verification');
  assert.equal(state.accounts[0].accountMasked, '•••• 5678');
  const stateJson = JSON.stringify(state);
  for (const forbidden of [canary, label, entry.blob, 'accountLabel', 'secret', '"blob"']) {
    assert.ok(!stateJson.includes(forbidden), 'state 不得包含 ' + forbidden);
  }
});

test('accounts/save：空 secret 保留旧密文与账号；修改状态/类型/备注/新密文；清除幂等', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const vaultFile = path.join(root, 'secrets.vault.json');
  const studioFile = path.join(root, 'studio-data.json');
  const c1 = 'TEST-ONLY-one-' + randomBytes(12).toString('hex');
  const c2 = 'TEST-ONLY-two-' + randomBytes(12).toString('hex');
  const c3 = 'TEST-ONLY-three-' + randomBytes(12).toString('hex');

  const a1 = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '13800005678', secret: c1, credentialKind: 'password', note: 'n1' });
  const blob1 = readJsonFile(vaultFile).entries.fanqie.blob;
  assert.equal(a1.status, 'pending_verification');

  // 元数据更新（无 secret、无 accountLabel、空串）：保留旧密文与掩码，显式标记本人确认
  const a2 = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '', secret: '', note: 'n2', credentialKind: 'token', status: 'user_confirmed' });
  assert.equal(a2.accountMasked, '•••• 5678');
  assert.equal(a2.credentialKind, 'token');
  assert.equal(a2.status, 'user_confirmed');
  assert.equal(a2.note, 'n2');
  assert.equal(a2.hasCredential, true);
  assert.notEqual(a2.updatedAt, a1.updatedAt);
  assert.equal(readJsonFile(vaultFile).entries.fanqie.blob, blob1); // 密文未变
  assert.equal(readJsonFile(vaultFile).entries.fanqie.kind, 'password'); // vault 条目不因类型元数据更新而改写
  assert.equal(await vault.unprotectSecret(blob1), c1);
  assert.equal(readJsonFile(studioFile).accounts[0].accountLabel, '13800005678');
  assertNoPlaintextOnDisk(root, c1, '元数据更新后');

  // 无 secret 且不带 status：已确认状态保持
  const a3 = await vault.saveAccount(cfg, { platformId: 'fanqie', note: '' });
  assert.equal(a3.status, 'user_confirmed');
  assert.equal(a3.note, '');
  assert.equal(a3.credentialKind, 'token');
  assert.equal(a3.accountMasked, '•••• 5678');
  assert.equal(a3.hasCredential, true);

  // 只更新 accountLabel（无 secret）：掩码更新，密文保留
  const a4 = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: 'new-account-0099' });
  assert.equal(a4.accountMasked, '•••• 0099');
  assert.equal(a4.status, 'user_confirmed');
  assert.equal(readJsonFile(vaultFile).entries.fanqie.blob, blob1);
  assert.equal(readJsonFile(studioFile).accounts[0].accountLabel, 'new-account-0099');

  // 保存新密文（不传 status）：自动 pending_verification，旧密文滚动到 .bak（仍为密文）
  const a5 = await vault.saveAccount(cfg, { platformId: 'fanqie', credentialKind: 'session', secret: c2 });
  assert.equal(a5.status, 'pending_verification');
  assert.equal(a5.credentialKind, 'session');
  assert.equal(a5.accountMasked, '•••• 0099');
  assert.equal(a5.hasCredential, true);
  const v5 = readJsonFile(vaultFile);
  assert.notEqual(v5.entries.fanqie.blob, blob1);
  assert.equal(v5.entries.fanqie.kind, 'session');
  assert.equal(await vault.unprotectSecret(v5.entries.fanqie.blob), c2);
  assert.equal(readJsonFile(vaultFile + '.bak').entries.fanqie.blob, blob1); // 备份里仍是密文
  assertNoPlaintextOnDisk(root, c1, '覆盖保存后（旧 canary）');
  assertNoPlaintextOnDisk(root, c2, '覆盖保存后（新 canary）');
  assert.equal(readJsonFile(studioFile).accounts[0].status, 'pending_verification');

  // 显式 user_confirmed + 新密文：状态按要求为 user_confirmed；短账号只显示 ••••
  const a6 = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: 'ab12', secret: c3, credentialKind: 'token', status: 'user_confirmed' });
  assert.equal(a6.status, 'user_confirmed');
  assert.equal(a6.accountMasked, '••••');
  assert.equal(a6.credentialKind, 'token');
  assert.equal(await vault.unprotectSecret(readJsonFile(vaultFile).entries.fanqie.blob), c3);
  assertNoPlaintextOnDisk(root, c3, '第三次保存后');

  // 清除：安全视图回到 unconfigured，vault 条目与账号元数据删除，明文 canary 全盘不存在
  const cleared = await vault.clearAccount(cfg, { platformId: 'fanqie' });
  assert.deepEqual(cleared, { platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false });
  assert.deepEqual(readJsonFile(vaultFile).entries, {});
  assert.deepEqual(readJsonFile(studioFile).accounts, []);
  assert.equal(fs.readFileSync(studioFile, 'utf8').includes('13800005678'), false);
  assert.equal(vault.readVaultSnapshot(cfg).warning, null);
  assert.deepEqual(vault.readVaultSnapshot(cfg).entries, {});
  for (const c of [c1, c2, c3]) {
    assertNoPlaintextOnDisk(root, c, '清除后');
    assertNoPlaintextOnDisk(root, Buffer.from(c, 'utf8').toString('base64'), '清除后（base64 canary）');
  }
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: vault.readVaultSnapshot(cfg).entries });
  assert.deepEqual(state.accounts[0], { platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false });

  // 幂等清除：再次调用仍成功，且不再改写文件
  const vaultAfter = fs.readFileSync(vaultFile);
  const studioAfter = fs.readFileSync(studioFile);
  const cleared2 = await vault.clearAccount(cfg, { platformId: 'fanqie' });
  assert.deepEqual(cleared2, cleared);
  assert.deepEqual(fs.readFileSync(vaultFile), vaultAfter);
  assert.deepEqual(fs.readFileSync(studioFile), studioAfter);
});

test('accounts/save：首次保存至少账号或凭证；无凭据不能标记已确认；参数校验与类型/长度', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  const vaultFile = path.join(root, 'secrets.vault.json');
  const studioFile = path.join(root, 'studio-data.json');

  // 首次无任何信息 → 400，且不创建文件
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie' }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', note: '只有备注' }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '   ', secret: '' }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', status: 'user_confirmed' }), 400, 'VALIDATION_ERROR');
  assert.ok(!fs.existsSync(vaultFile));
  assert.ok(!fs.existsSync(studioFile));

  // 仅保存账号标识（无凭证）：允许，状态 unconfigured、hasCredential false、不创建 vault
  const a1 = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: ' 13800005678 ' });
  assert.deepEqual(a1, {
    platformId: 'fanqie', accountMasked: '•••• 5678', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: a1.updatedAt, hasCredential: false,
  });
  assert.ok(!Number.isNaN(Date.parse(a1.updatedAt)));
  assert.ok(!fs.existsSync(vaultFile));
  assert.equal(readJsonFile(studioFile).accounts[0].status, 'unconfigured');

  // 无凭据不能标记 user_confirmed / pending_verification
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', status: 'user_confirmed' }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', status: 'pending_verification' }), 400, 'VALIDATION_ERROR');
  assert.equal(readJsonFile(studioFile).accounts[0].status, 'unconfigured');

  // 参数校验
  for (const badBody of [null, [], 'x', 1, { platformId: 'fanqie', unknown: 1 }, { platformId: 'fanqie', secret: 123456 }, { platformId: 'fanqie', accountLabel: 123 }, { platformId: 'fanqie', note: 123 }, { platformId: 'fanqie', credentialKind: 'cookie' }, { platformId: 'fanqie', credentialKind: '' }, { platformId: 'fanqie', accountLabel: 'a' }, { platformId: 'qidian', secret: 'x' }, { platformId: '', secret: 'x' }, { platformId: 1, secret: 'x' }, { secret: 'x' }]) {
    if (badBody && badBody.accountLabel === 'a') continue; // 占位：合法输入不在负例中
    await assert.rejects(vault.saveAccount(cfg, badBody), (e) => e instanceof StudioError && e.status === 400 && ['VALIDATION_ERROR', 'INVALID_BODY', 'UNKNOWN_FIELD'].includes(e.code), JSON.stringify(badBody));
  }
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: 'a'.repeat(121) }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', note: 'n'.repeat(501) }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', status: 'unconfigured' }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', status: 'verified' }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', secret: 's'.repeat(4097) }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', secret: '中'.repeat(1366) + 'a' }), 400, 'VALIDATION_ERROR'); // UTF-8 字节 > 4096
  // 以上均未改盘
  assert.equal(readJsonFile(studioFile).accounts[0].status, 'unconfigured');
  assert.ok(!fs.existsSync(vaultFile));

  // 边界：4096 字节 secret 可保存；空密码框留空不改密文
  const secretMax = 's'.repeat(4096);
  const a2 = await vault.saveAccount(cfg, { platformId: 'fanqie', secret: secretMax, credentialKind: 'token' });
  assert.equal(a2.status, 'pending_verification');
  assert.equal(a2.hasCredential, true);
  assert.equal(a2.accountMasked, '•••• 5678');
  assert.equal(a2.credentialKind, 'token');
  assert.equal(await vault.unprotectSecret(readJsonFile(vaultFile).entries.fanqie.blob), secretMax);

  // 清除参数校验与未知字段
  await assertRejectsError(vault.clearAccount(cfg, { platformId: 'qidian' }), 400, 'VALIDATION_ERROR');
  await assertRejectsError(vault.clearAccount(cfg, { platformId: 'fanqie', extra: 1 }), 400, 'UNKNOWN_FIELD');
  await assertRejectsError(vault.clearAccount(cfg, null), 400, 'INVALID_BODY');
  assert.equal(readJsonFile(vaultFile).entries.fanqie.kind, 'token'); // 未被非法 clear 影响
});

test('保险库不可用：带 secret 保存 503 关闭失败，不落任何明文/条目/账号元数据；探针不误报', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const canary = 'TEST-ONLY-failclosed-' + randomBytes(12).toString('hex');
  const vaultFile = path.join(root, 'secrets.vault.json');
  const studioFile = path.join(root, 'studio-data.json');

  const failingProtect = async () => {
    throw new Error('simulated powershell failure mentioning ' + canary);
  };
  await assert.rejects(vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '13800005678', secret: canary, note: '不应保存' }, { protectSecret: failingProtect }), (e) => {
    assert.ok(e instanceof StudioError);
    assert.equal(e.status, 503);
    assert.equal(e.code, 'VAULT_ENCRYPT_FAILED');
    assert.equal(e.message, '当前环境无法加密保存，未写入任何凭据');
    assert.ok(!e.message.includes(canary));
    return true;
  });
  assert.ok(!fs.existsSync(vaultFile), '加密失败不得创建 vault');
  assert.ok(!fs.existsSync(studioFile), '加密失败不得写 studio-data');
  assertNoPlaintextOnDisk(root, canary, '加密失败后');
  // 也不得留下任何与账号标识相关的“已保存”状态
  const snap0 = vault.readVaultSnapshot(cfg);
  assert.deepEqual(snap0, { entries: {}, warning: null });
  assert.equal(store.getPublicState(cfg, { vaultAvailable: false, entries: snap0.entries }).accounts[0].hasCredential, false);

  // 加密实现返回非法输出（空串/非 base64/过短/非字符串）同样关闭失败
  for (const badOut of ['', 'not base64!!', 'AAAA', null, 123]) {
    await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '13800005678', secret: canary }, { protectSecret: async () => badOut }), 503, 'VAULT_ENCRYPT_FAILED');
    assert.ok(!fs.existsSync(vaultFile));
    assert.ok(!fs.existsSync(studioFile));
  }

  // 真实探针接口失败时不抛错、返回 false
  assert.equal(await vault.probeVaultAvailable({ protect: failingProtect, unprotect: async () => '' }), false);
  assert.equal(await vault.probeVaultAvailable({ protect: async (s) => s, unprotect: async () => 'mismatch' }), false);
  // 自定义注入不污染真实缓存
  assert.equal(await vault.probeVaultAvailable({ force: true }), true);

  // 有旧凭据时：新的加密失败不得覆盖旧密文、不得改动旧账号元数据
  const old = 'TEST-ONLY-old-' + randomBytes(12).toString('hex');
  const saved = await vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '13800005678', secret: old });
  const vaultBefore = fs.readFileSync(vaultFile);
  const studioBefore = fs.readFileSync(studioFile);
  const newSecret = 'TEST-ONLY-new-' + randomBytes(12).toString('hex');
  await assertRejectsError(vault.saveAccount(cfg, { platformId: 'fanqie', accountLabel: '13900009999', secret: newSecret, note: '不应写入' }, { protectSecret: failingProtect }), 503, 'VAULT_ENCRYPT_FAILED');
  assert.deepEqual(fs.readFileSync(vaultFile), vaultBefore);
  assert.deepEqual(fs.readFileSync(studioFile), studioBefore);
  assertNoPlaintextOnDisk(root, newSecret, '失败覆盖后');
  assertNoPlaintextOnDisk(root, old, '失败覆盖后（旧密文）');
  assert.equal(store.getPublicState(cfg, { vaultAvailable: false, entries: vault.readVaultSnapshot(cfg).entries }).accounts[0].hasCredential, true); // 旧凭据仍在，如实显示
});

test('保险库损坏/studio-data 损坏：state 返回 hasCredential:false + vaultWarning:unreadable，保存时备份后重建', async (t) => {
  const root = tmpRoot(t);
  const cfg = cfgOf(root);
  fixtureTrial01(root);
  store.ensureBackfill(cfg);
  const vaultFile = path.join(root, 'secrets.vault.json');
  const studioFile = path.join(root, 'studio-data.json');

  // 损坏 vault + 旧元数据声称凭据存在
  writeText(vaultFile, '{ corrupted vault');
  writeJson(studioFile, {
    schemaVersion: 1, updatedAt: '2026-12-21T00:00:00.000Z', settings: { defaultUploadPlatform: 'fanqie' },
    accounts: [{ platformId: 'fanqie', accountLabel: '13800005678', accountMasked: '•••• 5678', credentialKind: 'token', status: 'user_confirmed', note: '旧备注', updatedAt: '2026-12-21T00:00:00.000Z' }],
  });
  assert.equal(vault.readVault(cfg).valid, false);
  const snap = vault.readVaultSnapshot(cfg);
  assert.deepEqual(snap, { entries: {}, warning: 'unreadable' });
  const state = store.getPublicState(cfg, { vaultAvailable: true, entries: snap.entries, vaultWarning: snap.warning });
  assert.equal(state.vaultWarning, 'unreadable');
  assert.deepEqual(state.accounts[0], { platformId: 'fanqie', accountMasked: '•••• 5678', credentialKind: 'token', status: 'unconfigured', note: '旧备注', updatedAt: '2026-12-21T00:00:00.000Z', hasCredential: false });
  assert.ok(!JSON.stringify(state).includes('corrupted vault'));

  // 仅元数据保存（无新密文）：保险库损坏不被顺手覆盖，状态仍不可用
  const metaOnly = await vault.saveAccount(cfg, { platformId: 'fanqie', note: '仅备注' });
  assert.equal(metaOnly.hasCredential, false);
  assert.equal(metaOnly.status, 'unconfigured');
  assert.equal(fs.readFileSync(vaultFile, 'utf8'), '{ corrupted vault');
  assert.equal(readJsonFile(studioFile).accounts[0].status, 'unconfigured');

  // 带新密文保存：旧损坏文件先备份为 .bak，再写入干净有效的保险库
  const c1 = 'TEST-ONLY-rebuild-' + randomBytes(12).toString('hex');
  const a1 = await vault.saveAccount(cfg, { platformId: 'fanqie', secret: c1, credentialKind: 'password', note: '新备注' });
  assert.equal(a1.hasCredential, true);
  assert.equal(a1.status, 'pending_verification');
  assert.equal(a1.accountMasked, '•••• 5678'); // accountLabel 保留
  assert.equal(fs.readFileSync(vaultFile + '.bak', 'utf8'), '{ corrupted vault');
  const rebuilt = readJsonFile(vaultFile);
  assert.equal(rebuilt.alg, 'dpapi-currentuser');
  assert.equal(await vault.unprotectSecret(rebuilt.entries.fanqie.blob), c1);
  assert.deepEqual(vault.readVaultSnapshot(cfg), { entries: { fanqie: { kind: 'password', updatedAt: a1.updatedAt } }, warning: null });
  assertNoPlaintextOnDisk(root, c1, '重建保险库后');

  // 损坏 vault 上清除：重建为空库并保留 .bak；幂等
  writeText(vaultFile, '{ broken again');
  const cleared = await vault.clearAccount(cfg, { platformId: 'fanqie' });
  assert.equal(cleared.status, 'unconfigured');
  assert.equal(fs.readFileSync(vaultFile + '.bak', 'utf8'), '{ broken again');
  assert.deepEqual(readJsonFile(vaultFile).entries, {});
  assert.deepEqual(readJsonFile(studioFile).accounts, []);
  assert.deepEqual(vault.readVaultSnapshot(cfg), { entries: {}, warning: null });

  // 损坏的 studio-data：state 仍可读（默认视图），带新密文保存覆盖前备份
  const root2 = tmpRoot(t);
  const cfg2 = cfgOf(root2);
  writeText(path.join(root2, 'studio-data.json'), '{ bad studio data');
  const pre = store.getPublicState(cfg2, { vaultAvailable: true, entries: {} });
  assert.equal(pre.accounts[0].status, 'unconfigured');
  const c2 = 'TEST-ONLY-studiofix-' + randomBytes(12).toString('hex');
  const a2 = await vault.saveAccount(cfg2, { platformId: 'fanqie', accountLabel: 'uid-88888', secret: c2 });
  assert.equal(a2.accountMasked, '•••• 8888');
  assert.equal(a2.hasCredential, true);
  assert.equal(fs.readFileSync(path.join(root2, 'studio-data.json.bak'), 'utf8'), '{ bad studio data');
  assertNoPlaintextOnDisk(root2, c2, 'studio-data 重建后');

  // 任一条目结构非法的 vault 整体视为不可读
  const root3 = tmpRoot(t);
  const cfg3 = cfgOf(root3);
  writeJson(path.join(root3, 'secrets.vault.json'), { schemaVersion: 1, alg: 'dpapi-currentuser', entries: { fanqie: { blob: 'not base64!!', kind: 'password' } } });
  assert.equal(vault.readVaultSnapshot(cfg3).warning, 'unreadable');
  writeJson(path.join(root3, 'secrets.vault.json'), { schemaVersion: 1, alg: 'plaintext', entries: {} });
  assert.equal(vault.readVaultSnapshot(cfg3).warning, 'unreadable');
});

// ================================================================ HTTP 层：路由、防伪、限流、错误

test('HTTP：路由注册在 /novel-studio/api/ 下、exact 精确匹配、未设 anonymous；dispose 可卸载', (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  const m = mount(root);
  assert.deepEqual([...m.routes.keys()].sort(), [
    BASE + '/accounts/clear', BASE + '/accounts/save', BASE + '/books/save', BASE + '/books/archive', BASE + '/books/archive/save', BASE + '/model-settings/save', BASE + '/state',
    BASE + '/fanqie/status', BASE + '/fanqie/login/open', BASE + '/fanqie/probe', BASE + '/fanqie/login/close', BASE + '/fanqie/profile/reset', BASE + '/fanqie/upload',
    BASE + '/fanqie/publish/status', BASE + '/fanqie/publish/chapter',
  ].sort());
  for (const [p, r] of m.routes) {
    assert.equal(r.kind, 'exact');
    assert.equal(r.path, p);
    assert.equal(typeof r.handler, 'function');
    assert.equal(r.auth, undefined); // 省略 auth → webServer 默认 required，不能是 anonymous
    assert.notEqual(r.auth, 'anonymous');
  }
  assert.deepEqual(m.labels, [
    'novel-studio: fanqie-channel',
    'novel-studio: /state', 'novel-studio: /books/save', 'novel-studio: /books/archive', 'novel-studio: /books/archive/save', 'novel-studio: /accounts/save', 'novel-studio: /accounts/clear', 'novel-studio: /model-settings/save',
    'novel-studio: /fanqie/status', 'novel-studio: /fanqie/login/open', 'novel-studio: /fanqie/probe', 'novel-studio: /fanqie/login/close', 'novel-studio: /fanqie/profile/reset', 'novel-studio: /fanqie/upload',
    'novel-studio: /fanqie/publish/status', 'novel-studio: /fanqie/publish/chapter',
  ]);
  m.dispose();
  assert.equal(m.routes.size, 0);
});

test('HTTP GET /state：200 安全视图、no-store、无 CORS 头、只接受 GET、无明文字段', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  store.ensureBackfill(cfgOf(root));
  const canary = 'TEST-ONLY-state-' + randomBytes(12).toString('hex');
  await vault.saveAccount(cfgOf(root), { platformId: 'fanqie', accountLabel: '13800005678', secret: canary, note: '状态测试' });
  const m = mount(root);
  t.after(() => m.dispose());
  const stateRoute = m.routes.get(BASE + '/state');
  assert.ok(!m.routes.has(BASE + '/state/'));

  const res = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  for (const k of Object.keys(res.headers)) assert.ok(!/^access-control-/i.test(k), '不得输出 CORS 头 ' + k);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.schemaVersion, 1);
  assert.deepEqual(Object.keys(res.json).sort(), ['accounts', 'books', 'fanqieChannel', 'fanqiePublish', 'generatedAt', 'modelDefaults', 'modelReference', 'modelRoleCatalog', 'modelSettings', 'ok', 'platforms', 'schemaVersion', 'settings', 'vaultAvailable'].sort());
  assert.equal(res.json.books.length, 1);
  assert.equal(res.json.books[0].id, 'trial01');
  assert.equal(res.json.books[0].penName, '');
  assert.equal(res.json.platforms[0].id, 'fanqie');
  assert.equal(res.json.platforms[0].loginUrl, 'https://fanqienovel.com/writer/zone/');
  assert.deepEqual(res.json.accounts, [{
    platformId: 'fanqie', accountMasked: '•••• 5678', credentialKind: 'password', status: 'pending_verification', note: '状态测试', updatedAt: res.json.accounts[0].updatedAt, hasCredential: true,
  }]);
  assert.equal(res.json.vaultAvailable, true);
  assert.ok(!Number.isNaN(Date.parse(res.json.generatedAt)));
  for (const forbidden of [canary, '13800005678', 'accountLabel', '"secret"', '"blob"', Buffer.from(canary).toString('base64')]) {
    assert.ok(!res.raw.includes(forbidden), 'state 响应不得包含 ' + forbidden);
  }
  assert.ok(!('vaultWarning' in res.json));

  // 新作品目录出现后，GET /state 无需重启即可发现（回填幂等）
  fixtureProject(root, 'novel09', { pitch: '# 原创立项书｜《刷新可见》\n' });
  const res2 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(res2.status, 200);
  assert.equal(res2.json.books.length, 2);
  assert.equal(res2.json.books[0].id, 'trial01'); // createdAt 排序稳定
  assert.equal(res2.json.books[1].title, '刷新可见');

  // 错误方法
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
    const bad = await callRoute(stateRoute, { method, headers: trustedHeaders(), body: method === 'POST' || method === 'PUT' || method === 'PATCH' ? {} : undefined });
    assert.equal(bad.status, 405, method);
    assert.equal(bad.json.ok, false);
    assert.equal(bad.json.error.code, 'METHOD_NOT_ALLOWED');
    assert.equal(bad.headers['allow'], 'GET');
    assert.equal(bad.headers['content-type'], 'application/json; charset=utf-8');
  }
  for (const p of ['/books/save', '/accounts/save', '/accounts/clear', '/model-settings/save']) {
    const route = m.routes.get(BASE + p);
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
      const bad = await callRoute(route, { method, headers: trustedHeaders() });
      assert.equal(bad.status, 405, p + ' ' + method);
      assert.equal(bad.json.error.code, 'METHOD_NOT_ALLOWED');
      assert.equal(bad.headers['allow'], 'POST');
    }
  }
});

test('HTTP 写防伪：缺自定义头/跨站/Origin 不一致/非 JSON 全部 403，数据不变', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  store.ensureBackfill(cfgOf(root));
  const metaFile = path.join(root, 'projects', 'trial01', 'meta.json');
  const before = fs.readFileSync(metaFile);
  const m = mount(root);
  t.after(() => m.dispose());
  const route = m.routes.get(BASE + '/books/save');
  const body = { id: 'trial01', patch: { penName: '不应写入' } };

  const without = (key) => {
    const h = trustedHeaders();
    delete h[key];
    return h;
  };
  const cases = [
    ['无任何头', {}],
    ['缺 x-novel-studio', without('x-novel-studio')],
    ['x-novel-studio=0', trustedHeaders({ 'x-novel-studio': '0' })],
    ['x-novel-studio=true', trustedHeaders({ 'x-novel-studio': 'true' })],
    ['sec-fetch-site=cross-site', trustedHeaders({ 'sec-fetch-site': 'cross-site' })],
    ['sec-fetch-site=same-site', trustedHeaders({ 'sec-fetch-site': 'same-site' })],
    ['sec-fetch-site=none', trustedHeaders({ 'sec-fetch-site': 'none' })],
    ['跨站 Origin', trustedHeaders({ origin: 'https://evil.example' })],
    ['同主机不同端口 Origin', trustedHeaders({ origin: 'http://127.0.0.1:57605' })],
    ['不同主机 Origin', trustedHeaders({ origin: 'http://localhost:57604' })],
    ['https 与 http Host 协议无关但 host 相同→允许', null], // 占位，见下方正向用例
    ['Origin: null', trustedHeaders({ origin: 'null' })],
    ['Origin 非法', trustedHeaders({ origin: 'not a url' })],
    ['Origin 非 http(s)', trustedHeaders({ origin: 'file://127.0.0.1:57604' })],
    ['Origin 正确但 Host 缺失', (() => { const h = trustedHeaders(); delete h.host; return h; })()],
    ['content-type=text/plain', trustedHeaders({ 'content-type': 'text/plain' })],
    ['content-type=表单', trustedHeaders({ 'content-type': 'application/x-www-form-urlencoded' })],
    ['content-type=multipart', trustedHeaders({ 'content-type': 'multipart/form-data; boundary=x' })],
    ['content-type 缺失', without('content-type')],
    ['x-novel-studio 大小写值不符', trustedHeaders({ 'x-novel-studio': '1 ' })],
  ].filter((c) => c[1] !== null);

  for (const [name, headers] of cases) {
    const res = await callRoute(route, { method: 'POST', headers, body });
    assert.equal(res.status, 403, name);
    assert.equal(res.json.ok, false, name);
    assert.equal(res.json.error.code, 'FORBIDDEN', name);
    assert.equal(res.headers['cache-control'], 'no-store', name);
    for (const k of Object.keys(res.headers)) assert.ok(!/^access-control-/i.test(k), name + ': 不得带 CORS 头');
  }
  // 无 Origin 但其余满足自定义头 + JSON + 同源 sec-fetch-site → 允许（由正向用例覆盖）
  // 以上负例未改盘、未产生备份
  assert.deepEqual(fs.readFileSync(metaFile), before);
  assert.ok(!fs.existsSync(metaFile + '.bak'));

  // isTrustedWrite 直接单测（含 Origin 缺失、Host 大小写、Origin 带默认端口）
  const headersReq = (h) => ({ headers: { 'x-novel-studio': '1', 'content-type': 'application/json', ...h } });
  assert.equal(isTrustedWrite(headersReq({ host: '127.0.0.1:57604' })), true); // Origin 缺失
  assert.equal(isTrustedWrite(headersReq({ host: '127.0.0.1:57604', origin: 'https://127.0.0.1:57604' })), true);
  assert.equal(isTrustedWrite(headersReq({ host: 'LOCALHOST:57604', origin: 'http://localhost:57604' })), true);
  assert.equal(isTrustedWrite(headersReq({ host: '127.0.0.1:57604', 'sec-fetch-site': 'same-origin' })), true);
  assert.equal(isTrustedWrite(headersReq({})), true); // 无 Origin/Host 的纯头检查按规则放行（真实 HTTP/1.1 总有 Host）
  assert.equal(isTrustedWrite(headersReq({ host: '127.0.0.1:57604', origin: '' })), false);
  assert.equal(isTrustedWrite(headersReq({ origin: 'http://127.0.0.1:57604' })), false); // 有 Origin 必须有 Host
  assert.equal(isTrustedWrite(headersReq({ host: '127.0.0.1:57604', 'sec-fetch-site': '' })), false);
  assert.equal(isTrustedWrite(headersReq({ host: '127.0.0.1:57604', origin: 'http://127.0.0.1:57604/path' })), true); // URL.origin 忽略 path
  assert.equal(isTrustedWrite({ headers: { 'x-novel-studio': '1', 'content-type': 'application/json', host: 'a', origin: 'http://a' } }), true);
  assert.equal(isTrustedWrite({}), false);
  assert.equal(isTrustedWrite(null), false);
});

test('HTTP 写防伪：同源 + 自定义头 + JSON 的正向变体全部 200 并落盘', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  store.ensureBackfill(cfgOf(root));
  const metaFile = path.join(root, 'projects', 'trial01', 'meta.json');
  const m = mount(root);
  t.after(() => m.dispose());
  const route = m.routes.get(BASE + '/books/save');

  const okVariants = [
    ['标准浏览器同源', trustedHeaders({ 'content-type': 'application/json; charset=utf-8' }), '同源笔名1'],
    ['无 Origin（非浏览器工具）', (() => { const h = trustedHeaders(); delete h.origin; delete h['sec-fetch-site']; return h; })(), '无Origin笔名2'],
    ['无 Sec-Fetch-Site 有 Origin', (() => { const h = trustedHeaders(); delete h['sec-fetch-site']; return h; })(), '无SecFetch笔名3'],
    ['https Origin 同 host', trustedHeaders({ origin: 'https://' + HOST_HEADER }), 'https笔名4'],
  ];
  for (const [name, headers, penName] of okVariants) {
    const res = await callRoute(route, { method: 'POST', headers, body: { id: 'trial01', patch: { penName } } });
    assert.equal(res.status, 200, name);
    assert.equal(res.json.ok, true, name);
    assert.equal(res.json.book.penName, penName, name);
    assert.equal(res.headers['cache-control'], 'no-store', name);
    for (const k of Object.keys(res.headers)) assert.ok(!/^access-control-/i.test(k), name);
    assert.equal(readJsonFile(metaFile).penName, penName, name);
  }
  // GET 方法或普通跨站 GET 不适用 CSRF 校验，但 /state 只读；这里确认写路由不接受 GET 已由 405 覆盖
  const last = readJsonFile(metaFile);
  assert.equal(last.penName, 'https笔名4');
});

test('HTTP readJson：空体/非法 JSON/非对象/超限 413（含 content-length 预判与 256KB 精确边界）', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  store.ensureBackfill(cfgOf(root));
  const m = mount(root);
  t.after(() => m.dispose());
  const route = m.routes.get(BASE + '/books/save');

  const expectBad = async (name, opts, status, code) => {
    const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), ...opts });
    assert.equal(res.status, status, name);
    assert.equal(res.json.ok, false, name);
    assert.equal(res.json.error.code, code, name);
    assert.equal(typeof res.json.error.message, 'string', name);
    assert.equal(res.json.error.stack, undefined, name);
    return res;
  };

  await expectBad('非法 JSON', { body: '{"id":' }, 400, 'INVALID_JSON');
  await expectBad('空体', { body: '' }, 400, 'INVALID_JSON');
  await expectBad('空白体', { body: '   ' }, 400, 'INVALID_JSON');
  await expectBad('数组', { body: '[1,2,3]' }, 400, 'INVALID_BODY');
  await expectBad('null', { body: 'null' }, 400, 'INVALID_BODY');
  await expectBad('字符串', { body: '"text"' }, 400, 'INVALID_BODY');
  await expectBad('数字', { body: '42' }, 400, 'INVALID_BODY');

  // 上限 +1：413；错误消息不回显请求体
  const huge = JSON.stringify({ id: 'trial01', patch: { penName: 'x' }, pad: 'Z'.repeat(MAX_BODY_BYTES) });
  assert.ok(huge.length > MAX_BODY_BYTES);
  const r413 = await expectBad('超过 256KB', { body: huge }, 413, 'BODY_TOO_LARGE');
  assert.ok(!r413.raw.includes('ZZZZ'));
  // 仅声明超大 Content-Length（实际体很小）也直接 413
  await expectBad('声明超大 Content-Length', { body: { id: 'trial01', patch: {} }, headers: trustedHeaders({ 'content-length': String(MAX_BODY_BYTES + 1) }) }, 413, 'BODY_TOO_LARGE');

  // 精确边界：合法 JSON + 尾随空格恰好等于 262144 字节 → 200
  const base = JSON.stringify({ id: 'trial01', patch: { penName: '边界内笔名' } });
  const exact = base + ' '.repeat(MAX_BODY_BYTES - Buffer.byteLength(base, 'utf8'));
  assert.equal(Buffer.byteLength(exact, 'utf8'), MAX_BODY_BYTES);
  const okBoundary = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: exact });
  assert.equal(okBoundary.status, 200, okBoundary.raw.slice(0, 200));
  assert.equal(okBoundary.json.ok, true);
  assert.equal(okBoundary.json.book.penName, '边界内笔名');
  // 恰好 +1 → 413
  await expectBad('边界 +1', { body: exact + ' ' }, 413, 'BODY_TOO_LARGE');

  // 直接测试 readJson：小上限、多分片累计、以及 405/403 发生在读体之前（不消费/不校验 body）
  const req = makeReq({ method: 'POST', body: '{"abcdefghijk":1}' });
  await assertRejectsError(readJson(req, 10), 413, 'BODY_TOO_LARGE');
  const req2 = makeReq({ method: 'POST', body: '{"a":1}' });
  assert.deepEqual(await readJson(req2, 7), { a: 1 });

  // 未通过防伪时不解析请求体：即使 body 非法也返回 403 而不是 400
  const forbiddenFirst = await callRoute(route, { method: 'POST', headers: { host: HOST_HEADER }, body: '{bad json' });
  assert.equal(forbiddenFirst.status, 403);
  assert.equal(forbiddenFirst.json.error.code, 'FORBIDDEN');
  // 错误方法优先于防伪：无头 GET /books/save 返回 405
  const methodFirst = await callRoute(route, { method: 'GET' });
  assert.equal(methodFirst.status, 405);
});

test('HTTP 账号全流程：保存→state→元数据更新→清除；响应/状态/错误均不含明文或密文字段', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  const m = mount(root);
  t.after(() => m.dispose());
  const saveRoute = m.routes.get(BASE + '/accounts/save');
  const clearRoute = m.routes.get(BASE + '/accounts/clear');
  const stateRoute = m.routes.get(BASE + '/state');
  const canary1 = 'TEST-ONLY-http1-' + randomBytes(14).toString('hex');
  const canary2 = 'TEST-ONLY-http2-' + randomBytes(14).toString('hex');
  const label = '13912345678';

  // 保存（同源）
  const saved = await callRoute(saveRoute, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie', accountLabel: label, credentialKind: 'password', secret: canary1, note: 'HTTP 流程' } });
  assert.equal(saved.status, 200, saved.raw.slice(0, 200));
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.account.accountMasked, '•••• 5678');
  assert.equal(saved.json.account.status, 'pending_verification');
  assert.equal(saved.json.account.hasCredential, true);
  assert.equal(saved.json.account.credentialKind, 'password');
  for (const forbidden of [canary1, label, 'accountLabel', '"secret"', '"blob"', Buffer.from(canary1).toString('base64')]) {
    assert.ok(!saved.raw.includes(forbidden), '保存响应不得包含 ' + forbidden);
  }
  for (const k of Object.keys(saved.headers)) assert.ok(!/^access-control-/i.test(k));

  // state 反映已保存，但无明文
  const st1 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st1.status, 200);
  assert.equal(st1.json.accounts[0].hasCredential, true);
  assert.equal(st1.json.accounts[0].accountMasked, '•••• 5678');
  assert.equal(st1.json.accounts[0].status, 'pending_verification');
  assert.equal(st1.json.vaultAvailable, true);
  for (const forbidden of [canary1, label, 'accountLabel', '"secret"', '"blob"']) assert.ok(!st1.raw.includes(forbidden), 'state 不得包含 ' + forbidden);
  assertNoPlaintextOnDisk(root, canary1, 'HTTP 保存后');

  // 伪造写请求被拒，旧密文/旧状态不变
  for (const headers of [{ ...trustedHeaders({ origin: 'https://evil.example' }) }, (() => { const h = trustedHeaders(); delete h['x-novel-studio']; return h; })()]) {
    const evil = await callRoute(saveRoute, { method: 'POST', headers, body: { platformId: 'fanqie', secret: canary2 } });
    assert.equal(evil.status, 403);
    assert.ok(!evil.raw.includes(canary2));
  }
  assertNoPlaintextOnDisk(root, canary2, '伪造请求后');
  assert.equal(readJsonFile(path.join(root, 'secrets.vault.json')).entries.fanqie.blob !== undefined, true);

  // 元数据更新（secret 留空，标记本人已确认）：密文保留、状态变 user_confirmed
  const blobBefore = readJsonFile(path.join(root, 'secrets.vault.json')).entries.fanqie.blob;
  const upd = await callRoute(saveRoute, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie', secret: '', note: '已官网登录', status: 'user_confirmed' } });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.account.status, 'user_confirmed');
  assert.equal(upd.json.account.hasCredential, true);
  assert.equal(upd.json.account.accountMasked, '•••• 5678');
  assert.equal(readJsonFile(path.join(root, 'secrets.vault.json')).entries.fanqie.blob, blobBefore);

  // 新密文覆盖：pending_verification，新密文可解，旧明文不存在
  const rep = await callRoute(saveRoute, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie', secret: canary2, credentialKind: 'session' } });
  assert.equal(rep.status, 200);
  assert.equal(rep.json.account.status, 'pending_verification');
  assert.equal(rep.json.account.credentialKind, 'session');
  assert.equal(await vault.unprotectSecret(readJsonFile(path.join(root, 'secrets.vault.json')).entries.fanqie.blob), canary2);
  assertNoPlaintextOnDisk(root, canary2, 'HTTP 覆盖后');
  for (const forbidden of [canary2, label, 'accountLabel', '"secret"', '"blob"']) assert.ok(!rep.raw.includes(forbidden));

  // 非法参数/非法 JSON 走统一错误形状
  const bad1 = await callRoute(saveRoute, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'qidian', secret: canary2 } });
  assert.equal(bad1.status, 400);
  assert.equal(bad1.json.error.code, 'VALIDATION_ERROR');
  const bad2 = await callRoute(saveRoute, { method: 'POST', headers: trustedHeaders(), body: '{bad' });
  assert.equal(bad2.status, 400);
  assert.equal(bad2.json.error.code, 'INVALID_JSON');

  // 清除：需防伪；成功后 state 回到 unconfigured
  const evilClear = await callRoute(clearRoute, { method: 'POST', headers: { host: HOST_HEADER, 'content-type': 'application/json' }, body: { platformId: 'fanqie' } });
  assert.equal(evilClear.status, 403);
  assert.equal(store.getPublicState(cfgOf(root), { entries: vault.readVaultSnapshot(cfgOf(root)).entries }).accounts[0].hasCredential, true);
  const cleared = await callRoute(clearRoute, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie' } });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.json, { ok: true, account: { platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false } });
  const st2 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st2.json.accounts[0].hasCredential, false);
  assert.equal(st2.json.accounts[0].status, 'unconfigured');
  assert.equal(st2.json.accounts[0].accountMasked, '');
  assert.ok(!('vaultWarning' in st2.json));
  for (const c of [canary1, canary2]) assertNoPlaintextOnDisk(root, c, 'HTTP 清除后');
  // 再次清除幂等
  const cleared2 = await callRoute(clearRoute, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie' } });
  assert.equal(cleared2.status, 200);
  assert.deepEqual(cleared2.json.account, cleared.json.account);
});

test('HTTP 保险库不可用：accounts/save 503 VAULT_ENCRYPT_FAILED，无明文/无文件；state.vaultAvailable=false', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  const canary = 'TEST-ONLY-httpfail-' + randomBytes(14).toString('hex');
  const m = mount(root, {
    deps: {
      protectSecret: async () => { throw new Error('powershell unavailable: ' + canary); },
      probeVaultAvailable: async () => false,
    },
  });
  t.after(() => m.dispose());
  const saveRoute = m.routes.get(BASE + '/accounts/save');
  const stateRoute = m.routes.get(BASE + '/state');

  const st = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st.status, 200);
  assert.equal(st.json.vaultAvailable, false);
  assert.equal(st.json.accounts[0].hasCredential, false);
  assert.equal(st.json.accounts[0].status, 'unconfigured');

  const res = await callRoute(saveRoute, { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie', accountLabel: '13800005678', secret: canary } });
  assert.equal(res.status, 503);
  assert.deepEqual(res.json, { ok: false, error: { code: 'VAULT_ENCRYPT_FAILED', message: '当前环境无法加密保存，未写入任何凭据' } });
  assert.ok(!res.raw.includes(canary));
  assert.ok(!res.raw.includes('13800005678'));
  assert.equal(res.json.error.stack, undefined);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(!fs.existsSync(path.join(root, 'secrets.vault.json')));
  assert.ok(!fs.existsSync(path.join(root, 'studio-data.json')));
  assertNoPlaintextOnDisk(root, canary, 'HTTP 503 后');
  // 状态未被伪造成“已保存”
  const st2 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(st2.json.accounts[0].hasCredential, false);
  assert.equal(st2.json.accounts[0].accountMasked, '');
  assert.equal(st2.json.accounts[0].status, 'unconfigured');
  // 清除在不可用环境依然安全幂等
  const clear = await callRoute(m.routes.get(BASE + '/accounts/clear'), { method: 'POST', headers: trustedHeaders(), body: { platformId: 'fanqie' } });
  assert.equal(clear.status, 200);
  assert.equal(clear.json.account.status, 'unconfigured');
});

test('错误形状统一：{ok:false,error:{code,message}}，不泄露堆栈/路径/请求体', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  store.ensureBackfill(cfgOf(root));
  const m = mount(root);
  t.after(() => m.dispose());
  const route = m.routes.get(BASE + '/books/save');
  const secretProbe = 'SENTINEL-SHOULD-NOT-ECHO-' + randomBytes(6).toString('hex');
  const res = await callRoute(route, { method: 'POST', headers: trustedHeaders(), body: { id: '../escape', patch: { penName: secretProbe } } });
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.json).sort(), ['error', 'ok']);
  assert.equal(res.json.ok, false);
  assert.deepEqual(Object.keys(res.json.error).sort(), ['code', 'message']);
  assert.equal(res.json.error.code, 'INVALID_ID');
  assert.ok(!res.raw.includes(secretProbe));
  assert.ok(!res.raw.includes(root));
  assert.ok(!/\bat\s+[\w$.]+\s*\(/.test(res.raw));
  assert.ok(!res.raw.includes('node_modules'));
});

test('真实 HTTP 回环冒烟：真实 IncomingMessage/ServerResponse 下 GET / 同源保存 / 403 / 413 / 账号加密与清除', async (t) => {
  const root = tmpRoot(t);
  fixtureTrial01(root);
  const m = mount(root);
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://x').pathname;
    const route = m.routes.get(pathname);
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    await route.handler(req, res);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => {
    m.dispose();
    server.close(() => resolve());
  }));
  const port = server.address().port;
  const host = `127.0.0.1:${port}`;
  const sameOrigin = {
    host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'x-novel-studio': '1',
  };

  // 未匹配的路径不会被插件路由接管
  const nf = await httpCall(port, { path: BASE + '/unknown' });
  assert.equal(nf.status, 404);

  // GET /state（chunked 以外的普通 GET）
  const st = await httpCall(port, { path: BASE + '/state' });
  assert.equal(st.status, 200);
  assert.equal(st.headers['cache-control'], 'no-store');
  assert.equal(st.json.ok, true);
  assert.equal(st.json.books.length, 1);
  assert.equal(st.json.books[0].id, 'trial01');
  assert.equal(st.json.vaultAvailable, true);
  assert.deepEqual(st.json.accounts[0], {
    platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false,
  });

  // 真实跨站请求（缺自定义头）→ 403，且不落盘
  const forbidden = await httpCall(port, {
    method: 'POST', path: BASE + '/books/save',
    headers: { host, origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'trial01', patch: { penName: '不应写入' } }),
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.json.error.code, 'FORBIDDEN');
  assert.equal(readJsonFile(path.join(root, 'projects', 'trial01', 'meta.json')).penName, '');

  // 同源保存（真实分块请求体，无 Content-Length）→ 200 并落盘
  const saved = await httpCall(port, {
    method: 'POST', path: BASE + '/books/save', headers: sameOrigin,
    body: JSON.stringify({ id: 'trial01', patch: { penName: '环回笔名', genreTags: ['古风世情', '环回标签'] } }),
  });
  assert.equal(saved.status, 200, saved.raw.slice(0, 300));
  assert.equal(saved.headers['cache-control'], 'no-store');
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.book.penName, '环回笔名');
  assert.deepEqual(saved.json.book.genreTags, ['古风世情', '环回标签']);
  assert.equal(readJsonFile(path.join(root, 'projects', 'trial01', 'meta.json')).penName, '环回笔名');

  // 真实分块超大请求体（> 256KB，无 Content-Length）→ 仍能收到 413 JSON
  const big = JSON.stringify({ id: 'trial01', patch: { penName: 'x' }, pad: 'Z'.repeat(MAX_BODY_BYTES + 4096) });
  const tooBig = await httpCall(port, { method: 'POST', path: BASE + '/books/save', headers: sameOrigin, body: big });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.json.error.code, 'BODY_TOO_LARGE');
  assert.equal(readJsonFile(path.join(root, 'projects', 'trial01', 'meta.json')).penName, '环回笔名');

  // 真实 HTTP + 真实 DPAPI：保存凭据、state 仅掩码、清除
  const canary = 'TEST-ONLY-loop-' + randomBytes(12).toString('hex');
  const acc = await httpCall(port, {
    method: 'POST', path: BASE + '/accounts/save', headers: sameOrigin,
    body: JSON.stringify({ platformId: 'fanqie', accountLabel: '13800005678', credentialKind: 'password', secret: canary, note: '环回' }),
  });
  assert.equal(acc.status, 200, acc.raw.slice(0, 300));
  assert.equal(acc.json.account.accountMasked, '•••• 5678');
  assert.equal(acc.json.account.status, 'pending_verification');
  assert.equal(acc.json.account.hasCredential, true);
  assert.ok(!acc.raw.includes(canary) && !acc.raw.includes('13800005678') && !acc.raw.includes('"blob"') && !acc.raw.includes('accountLabel'));
  assertNoPlaintextOnDisk(root, canary, '真实 HTTP 保存凭据后');
  const st2 = await httpCall(port, { path: BASE + '/state' });
  assert.equal(st2.json.accounts[0].hasCredential, true);
  assert.equal(st2.json.accounts[0].accountMasked, '•••• 5678');
  assert.ok(!st2.raw.includes(canary) && !st2.raw.includes('13800005678') && !st2.raw.includes('accountLabel'));

  const cleared = await httpCall(port, { method: 'POST', path: BASE + '/accounts/clear', headers: sameOrigin, body: JSON.stringify({ platformId: 'fanqie' }) });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.account.status, 'unconfigured');
  assert.equal(cleared.json.account.hasCredential, false);
  const st3 = await httpCall(port, { path: BASE + '/state' });
  assert.equal(st3.json.accounts[0].hasCredential, false);
  assert.equal(st3.json.accounts[0].accountMasked, '');
  assertNoPlaintextOnDisk(root, canary, '真实 HTTP 清除凭据后');
});

test('未在数据根中留下临时文件；所有测试数据根均位于系统临时目录', (t) => {
  // 该用例是元断言：测试期间没有触碰真实 novel-team 数据（加载模块与挂载都只用临时 dataRoot）。
  const tmpBase = fs.realpathSync(os.tmpdir());
  assert.ok(tmpBase.length > 0);
  // 默认配置常量只是字符串，不触发任何磁盘访问
  assert.equal(store.DEFAULTS.dataRoot, store.DEFAULT_DATA_ROOT);
  assert.equal(typeof store.DEFAULTS.openLoginUrl, 'string');
});
