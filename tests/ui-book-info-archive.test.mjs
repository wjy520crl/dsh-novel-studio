/* UI 回归测试：作品信息对齐番茄作家后台（目标读者 / 签约模式 / 主角 / 阅读标签 / 内容标签 / 简介 500）+ 创作档案 / 拆书档案。
 * 使用自写迷你 React 渲染器 + vm 载入真实 client.js + 假 fetch 合成夹具；不启动浏览器、不访问真实接口、不写真实数据。
 * 运行：node --test tests/ui-book-info-archive.test.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as nodeTest } from 'node:test';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FILE = path.join(__dirname, '..', 'client.js');
const SRC = fs.readFileSync(FILE, 'utf8');
const norm = (s) => String(s).replace(/\s+/g, '');

// ---------- 模型设置测试夹具（第四轮：真实 26 岗位 / 7 部门；catalog 只含 id/dept/name/duty；默认预填 v0.3 方案；无 policy） ----------
const MODEL_ROLE_FIXTURE = [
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
// v0.3 预填默认方案（服务端 modelDefaults.assignments / 新默认 modelSettings.assignments 的内容）
const V03_ASSIGNMENTS = {
  M01: { modelId: 'local-strata' }, M02: { modelId: 'api-main' },
  A01: { modelId: 'local-strata' }, A02: { modelId: 'api-main' }, A03: { modelId: 'api-main' },
  B01: { modelId: 'api-main' }, B02: { modelId: 'api-main' }, B03: { modelId: 'api-main' }, B04: { modelId: 'api-main' }, B05: { modelId: 'api-main' },
  C01: { modelId: 'local-strata' }, C02: { modelId: 'api-main' }, C03: { modelId: 'api-main' }, C04: { modelId: 'local-strata' },
  D01: { modelId: 'local-strata' }, D02: { modelId: 'local-strata' },
  E01: { modelId: 'local-strata', backupModelId: 'api-main' }, E02: { modelId: 'local-strata', backupModelId: 'api-main' },
  E03: { modelId: 'local-strata' }, E04: { modelId: 'api-main' }, E05: { modelId: 'local-strata' },
  E06: { modelId: 'api-main' }, E07: { modelId: 'api-main' }, E08: { modelId: 'api-main' },
  F01: { modelId: 'api-main' }, F02: { modelId: 'local-strata' },
};
const cloneJson = (v) => JSON.parse(JSON.stringify(v));
function emptyAssignments(roles) {
  const out = {};
  roles.forEach((r) => { out[r.id] = { modelId: '' }; });
  return out;
}
function makeModelFixture() {
  const roles = MODEL_ROLE_FIXTURE.map((r) => ({ id: r[0], dept: r[1], name: r[2], duty: r[3] }));
  const assignments = cloneJson(V03_ASSIGNMENTS);
  const models = [
    { id: 'local-strata', name: '本地 Strata · Qwen4-35B-A3B-Balanced', kind: 'local', provider: 'qwen4-35b-a3b-balanced', model: 'qwen4-35b-a3b-balanced', note: '本机显卡推理；默认方案会预填到部分岗位，可自由修改', enabled: true, builtin: true },
    { id: 'api-main', name: '主模型 API · DeepSeek-V4.1-Flash-1214', kind: 'api', provider: 'qwen', model: 'deepseek-v4.1-flash-1214', note: 'API 模型；默认方案会预填到部分岗位，可自由修改', enabled: true, builtin: true },
  ];
  return { roles, models, assignments };
}
// 旧后端兼容：modelSettings / modelDefaults 的分配均为全空（modelReference 仍有历史映射）
function makeEmptyMappingState() {
  const st = makeState();
  st.modelSettings.assignments = emptyAssignments(st.modelRoleCatalog);
  st.modelDefaults.assignments = emptyAssignments(st.modelRoleCatalog);
  return st;
}

// ---------- 番茄通道夹具（第四 tab）----------
function makeFanqieChannel(overrides) {
  const base = {
    available: true,
    state: 'unknown',
    reasonCode: '',
    checkedAt: '',
    browser: { found: true, name: 'Google Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
    profileConfigured: false,
    sessionOpen: false,
    writeCapabilities: { draft: false, publish: false },
    notice: '',
    loginUrl: 'https://fanqienovel.com/writer/zone/',
  };
  return Object.assign(base, overrides || {});
}
// ---------- 番茄 Phase 2 自动发布夹具 ----------
function makePublishJob(overrides) {
  const now = '2026-12-21T07:20:00.000Z';
  const base = {
    id: 'job-1', projectId: 'trial01', platformBookId: '7000000000000000001', number: 4, title: '第四章 测试夜航', sourceMd: 'drafts-human/final/ch004-v1.md',
    status: 'submitted_for_review', createdAt: now, updatedAt: '2026-12-21T07:21:00.000Z', chapterId: 'ch-7721-004', verifyStatus: 'pending', error: null, outDir: '',
  };
  return Object.assign(base, overrides || {});
}
function makeFanqiePublish(overrides) {
  const base = {
    boundBooks: [{ projectId: 'trial01', title: '星灯照夜', platformBookId: '7000000000000000001', platformName: '番茄小说' }],
    candidates: [
      { projectId: 'trial01', relativePath: 'drafts-human/final/ch004-v1.md', fileName: 'ch004-v1.md', chapterNumber: 4, mtime: '2026-12-21T07:00:00.000Z', size: 12480 },
      { projectId: 'trial01', relativePath: 'drafts-human/final/ch005-v2.md', fileName: 'ch005-v2.md', chapterNumber: 5, mtime: '2026-12-21T07:10:00.000Z', size: 13120 },
    ],
    activeJobId: '',
    recentJobs: [],
  };
  return Object.assign(base, overrides || {});
}
function makeState() {
  const mf = makeModelFixture();
  return {
    ok: true, schemaVersion: 1,
    modelRoleCatalog: mf.roles,
    modelSettings: { updatedAt: '', models: JSON.parse(JSON.stringify(mf.models)), assignments: JSON.parse(JSON.stringify(mf.assignments)) },
    // 第四轮：modelDefaults = 内置两模型 + v0.3 预填分配；modelReference 是只读历史参考（内容与默认相同，但前端恢复默认时只读 modelDefaults）。
    modelDefaults: { models: JSON.parse(JSON.stringify(mf.models)), assignments: JSON.parse(JSON.stringify(mf.assignments)) },
    modelReference: { note: 'v0.3 历史参考方案（仅参考，不自动生效）', assignments: JSON.parse(JSON.stringify(mf.assignments)) },
    books: [{
      schemaVersion: 1, id: 'trial01', title: '星灯照夜', penName: '', status: '试写',
      genreTags: ['古风世情', '古言探案', '1v1双强', '团宠爽文'], synopsis: '',
      progress: { writtenChapters: 3, wordCount: null, note: '已有初稿 ch001–ch003' },
      referenceBooks: [{ title: '长夜观星录（虚构夹具）', author: '示例作者', platformName: '番茄小说', url: '', sellingPoints: ['卖点一', '卖点二'], takeaways: ['要点一', '要点二'], similarity: '低/抽象层', isolationStatus: '原创隔离已声明', evidenceDate: '2026-12-20', source: 'research/reference-notes.md' }],
      uploadPlatforms: [{ platformId: 'fanqie', platformName: '番茄小说', role: 'primary', status: 'planned', bookId: '', url: '', loginRequired: true }],
      createdAt: '2026-12-21T00:00:00.000Z', updatedAt: '2026-12-21T00:00:00.000Z',
    }],
    platforms: [{ id: 'fanqie', name: '番茄小说', loginUrl: 'https://fanqienovel.com/writer/zone/', credentialKinds: ['password', 'token', 'session'] }],
    accounts: [{ platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: '', hasCredential: false }],
    fanqieChannel: makeFanqieChannel(),
    fanqiePublish: makeFanqiePublish(),
    __jobOutcomes: [],
    settings: { defaultUploadPlatform: 'fanqie' }, vaultAvailable: true, generatedAt: new Date().toISOString(),
  };
}

function boot(opts) {
  opts = opts || {};
  const stateObj = opts.state || makeState();
  let full = { label: '', secret: '' };
  const calls = [];
  let nextPost = null;
  let nextStatusReply = null;
  let nextPublishReply = null;
  let failNextGet = !!opts.failFirstGet;

  async function mockFetch(url, init) {
    init = init || {};
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, method, headers: init.headers || {}, credentials: init.credentials, body });
    const reply = (status, obj) => ({ ok: status >= 200 && status < 300, status, json: async () => JSON.parse(JSON.stringify(obj)) });
    if (method === 'GET' && url === '/novel-studio/api/state') {
      if (failNextGet) { failNextGet = false; return reply(503, { ok: false, error: { code: 'UNAVAILABLE', message: '工坊服务正在重启' } }); }
      return reply(200, stateObj);
    }
    if (method === 'POST' && url === '/novel-studio/api/books/save') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const allowed = ['penName', 'status', 'genreTags', 'synopsis', 'progress', 'referenceBooks', 'uploadPlatforms', 'schedule', 'targetReader', 'signMode', 'protagonists', 'readingTags', 'contentTags'];
      const book = stateObj.books.find((b) => b.id === body.id);
      if (!book) return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '找不到作品' } });
      for (const k of Object.keys(body.patch || {})) {
        if (!allowed.includes(k)) return reply(400, { ok: false, error: { code: 'FIELD_READONLY', message: '只读或未知字段：' + k } });
      }
      Object.assign(book, JSON.parse(JSON.stringify(body.patch)));
      book.updatedAt = new Date().toISOString();
      return reply(200, { ok: true, book: JSON.parse(JSON.stringify(book)) });
    }
    // ---------------- 作品创作档案（拆书档案）：GET 懒加载 + POST 保存（仅变化 section） ----------------
    if (method === 'GET' && url.indexOf('/novel-studio/api/books/archive?') === 0) {
      const id = decodeURIComponent((url.split('?id=')[1] || '').split('&')[0]);
      const store = stateObj.__archive || {};
      const entry = store[id];
      if (nextPost && nextPost.__archiveGet) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      if (entry && entry.error) return reply(entry.error.status || 500, { ok: false, error: entry.error.error || { code: 'ARCHIVE_UNREADABLE', message: '档案暂时无法读取，请稍后重试' } });
      if (!entry) {
        // 旧书没有 archive.json：后端从项目 Markdown 自动汇编初稿（GET 不写盘：仅缓存内存态用于后续合并，__archive 不创建）
        const auto = {
          worldview: '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目', systems: '', characters: '自动汇编的人物初稿：林夏 / 周行', outline: '', chapters: '', style: '', ledger: '', research: '自动汇编的对标研究初稿',
        };
        stateObj.__archiveAuto = stateObj.__archiveAuto || {};
        stateObj.__archiveAuto[id] = auto;
        return reply(200, { ok: true, seeded: true, archive: { schemaVersion: 1, id: id, updatedAt: '', sections: JSON.parse(JSON.stringify(auto)) } });
      }
      return reply(200, { ok: true, seeded: !!entry.seeded, archive: JSON.parse(JSON.stringify(entry.archive)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/books/archive/save') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const store = stateObj.__archive || (stateObj.__archive = {});
      if (!body || typeof body.id !== 'string' || !body.id) return reply(400, { ok: false, error: { code: 'INVALID_ARCHIVE', message: '缺少作品 id' } });
      if (!body.sections || typeof body.sections !== 'object' || Array.isArray(body.sections)) return reply(400, { ok: false, error: { code: 'INVALID_ARCHIVE', message: 'sections 必须是对象' } });
      const keys = ['worldview', 'systems', 'characters', 'outline', 'chapters', 'style', 'ledger', 'research'];
      for (const k of Object.keys(body.sections)) {
        if (!keys.includes(k)) return reply(400, { ok: false, error: { code: 'INVALID_ARCHIVE', message: '未知的分区：' + k } });
        if (typeof body.sections[k] !== 'string') return reply(400, { ok: false, error: { code: 'INVALID_ARCHIVE', message: '分区内容必须是字符串：' + k } });
      }
      const entry = store[body.id];
      const curSecs = (entry && entry.archive && entry.archive.sections) ? entry.archive.sections : ((stateObj.__archiveAuto && stateObj.__archiveAuto[body.id]) || {});
      const secs = {};
      keys.forEach((k) => { secs[k] = Object.prototype.hasOwnProperty.call(body.sections, k) ? body.sections[k] : (typeof curSecs[k] === 'string' ? curSecs[k] : ''); });
      const archive = { schemaVersion: 1, id: body.id, updatedAt: new Date().toISOString(), sections: secs };
      store[body.id] = { seeded: false, archive: JSON.parse(JSON.stringify(archive)) };
      stateObj.__lastArchiveBody = JSON.parse(JSON.stringify(body));
      return reply(200, { ok: true, archive: JSON.parse(JSON.stringify(archive)), seeded: false });
    }
    if (method === 'POST' && url === '/novel-studio/api/accounts/save') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const acc = stateObj.accounts[0];
      if (body.status === 'user_confirmed' && !acc.hasCredential) return reply(400, { ok: false, error: { code: 'NO_CREDENTIAL', message: '尚无凭据，不能标记已登录' } });
      if (typeof body.accountLabel === 'string' && body.accountLabel.length) full.label = body.accountLabel;
      if (typeof body.secret === 'string' && body.secret.length) {
        acc.hasCredential = true; full.secret = body.secret;
        acc.credentialKind = body.credentialKind || acc.credentialKind;
        acc.status = body.status || 'pending_verification';
      } else if (body.status) acc.status = body.status;
      if (body.note !== undefined) acc.note = body.note;
      if (full.label) acc.accountMasked = full.label.length <= 4 ? '••••' : '•••• ' + full.label.slice(-4);
      acc.updatedAt = new Date().toISOString();
      return reply(200, { ok: true, account: JSON.parse(JSON.stringify(acc)) });
    }
    // ---------------- 番茄通道（只读状态 + 登录窗口；上传接口仅用于断言前端从不调用） ----------------
    if (method === 'GET' && url === '/novel-studio/api/fanqie/status') {
      if (nextStatusReply) { const r = nextStatusReply; nextStatusReply = null; return reply(r.status, r.body); }
      if (stateObj.fanqieChannel && typeof stateObj.fanqieChannel === 'object') return reply(200, { ok: true, channel: JSON.parse(JSON.stringify(stateObj.fanqieChannel)) });
      return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在，请确认插件已正确安装并启用。' } });
    }
    if (method === 'POST' && url === '/novel-studio/api/fanqie/login/open') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const ch = stateObj.fanqieChannel;
      if (!body || body.acknowledge !== true) return reply(400, { ok: false, error: { code: 'ACK_REQUIRED', message: '需要先确认由你本人完成登录后才能打开专用窗口' } });
      if (body.platformId !== 'fanqie') return reply(400, { ok: false, error: { code: 'VALIDATION_ERROR', message: '仅支持番茄小说平台' } });
      if (!ch || !ch.browser || ch.browser.found !== true) {
        if (ch) ch.checkedAt = new Date().toISOString();
        return reply(409, { ok: false, error: { code: 'BROWSER_MISSING', message: '未在本机找到 Chrome，请先安装 Chrome 后再试' } });
      }
      const already = ch.sessionOpen === true;
      ch.profileConfigured = true;
      ch.sessionOpen = true;
      ch.checkedAt = new Date().toISOString();
      if (!already) ch.state = ch.state === 'logged_in' ? 'logged_in' : 'not_logged_in';
      return reply(200, { ok: true, launched: true, alreadyOpen: already, channel: JSON.parse(JSON.stringify(ch)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/fanqie/probe') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const ch = stateObj.fanqieChannel;
      if (!ch) return reply(409, { ok: false, error: { code: 'CHANNEL_UNAVAILABLE', message: '番茄通道当前不可用' } });
      const target = stateObj.__nextProbe || (ch.sessionOpen ? 'not_logged_in' : 'window_closed');
      ch.state = target;
      ch.checkedAt = new Date().toISOString();
      if (target === 'logged_in') ch.sessionOpen = true;
      return reply(200, { ok: true, channel: JSON.parse(JSON.stringify(ch)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/fanqie/login/close') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const ch = stateObj.fanqieChannel;
      if (!ch) return reply(409, { ok: false, error: { code: 'CHANNEL_UNAVAILABLE', message: '番茄通道当前不可用' } });
      ch.sessionOpen = false;
      ch.state = 'window_closed';
      ch.checkedAt = new Date().toISOString();
      return reply(200, { ok: true, channel: JSON.parse(JSON.stringify(ch)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/fanqie/profile/reset') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const ch = stateObj.fanqieChannel;
      if (!body || body.confirm !== true) return reply(400, { ok: false, error: { code: 'CONFIRM_REQUIRED', message: '清除登录状态需要二次确认' } });
      if (!ch) return reply(409, { ok: false, error: { code: 'CHANNEL_UNAVAILABLE', message: '番茄通道当前不可用' } });
      ch.sessionOpen = false;
      ch.profileConfigured = false;
      ch.state = 'unknown';
      ch.reasonCode = '';
      ch.checkedAt = new Date().toISOString();
      ch.notice = '';
      return reply(200, { ok: true, channel: JSON.parse(JSON.stringify(ch)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/fanqie/upload') {
      return reply(409, { ok: false, error: { code: 'CAPABILITY_DISABLED', message: '上传与发布能力尚未开启' } });
    }
    // ---------------- 番茄 Phase 2：自动发布新章节（提交审核） ----------------
    if (method === 'GET' && url === '/novel-studio/api/fanqie/publish/status') {
      if (nextPublishReply) { const r = nextPublishReply; nextPublishReply = null; return reply(r.status, r.body); }
      const pub = stateObj.fanqiePublish;
      if (!pub || typeof pub !== 'object') return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在，请确认插件已正确安装并启用。' } });
      if (!Array.isArray(pub.recentJobs)) pub.recentJobs = Array.isArray(pub.jobs) ? pub.jobs : [];
      const jobs = pub.recentJobs;
      const queue = Array.isArray(stateObj.__jobOutcomes) ? stateObj.__jobOutcomes : [];
      const running = jobs.find((j) => j.status === 'running');
      if (running && queue.length) {
        const outcome = queue.shift();
        const now = new Date().toISOString();
        running.updatedAt = now;
        if (typeof outcome === 'string') {
          if (outcome === 'submitted_for_review') { running.status = 'submitted_for_review'; running.chapterId = stateObj.__chapterId || 'ch-7721-004'; running.verifyStatus = 'pending'; }
          else if (outcome === 'failed') { running.status = 'failed'; running.error = { code: 'PUBLISH_FAILED', message: '平台返回异常，未能确认提交结果' }; }
          else if (outcome === 'blocked') { running.status = 'blocked'; running.error = { code: 'RISK_BLOCKED', message: '平台出现验证码或风控拦截，已停止提交' }; }
          else running.status = outcome;
        } else if (outcome && typeof outcome === 'object') {
          Object.assign(running, outcome);
        }
      }
      const stillRunning = jobs.find((j) => j.status === 'running');
      pub.activeJobId = stillRunning ? stillRunning.id : '';
      return reply(200, { ok: true, boundBooks: JSON.parse(JSON.stringify(pub.boundBooks || [])), candidates: JSON.parse(JSON.stringify(pub.candidates || [])), activeJobId: pub.activeJobId, jobs: JSON.parse(JSON.stringify(jobs)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/fanqie/publish/chapter') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      const pub = stateObj.fanqiePublish;
      if (!pub || typeof pub !== 'object') return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在，请确认插件已正确安装并启用。' } });
      const bad = (status, code, message) => reply(status, { ok: false, error: { code, message } });
      const ch = stateObj.fanqieChannel;
      if (!ch || ch.state !== 'logged_in' || ch.sessionOpen !== true) return bad(409, 'CHANNEL_NOT_READY', '请先登录番茄作家后台并保持登录窗口打开');
      const book = (pub.boundBooks || []).find((b) => b.projectId === body.projectId);
      if (!book) return bad(400, 'VALIDATION_ERROR', '未找到已绑定书目');
      if (!Number.isInteger(body.number) || body.number < 1) return bad(400, 'VALIDATION_ERROR', '章节序号需为不小于 1 的整数');
      if (typeof body.title !== 'string' || body.title.trim().length < 5 || body.title.trim().length > 30) return bad(400, 'VALIDATION_ERROR', '章节标题需为 5–30 个字');
      const cand = (pub.candidates || []).find((c) => c.projectId === body.projectId && c.relativePath === body.sourceMd);
      if (!cand) return bad(400, 'VALIDATION_ERROR', '所选定稿文件不在待发布候选中');
      if (body.aiDeclaration !== 'yes') return bad(400, 'VALIDATION_ERROR', '必须如实声明本章使用 AI 辅助创作');
      if (!body.confirm || body.confirm.checked !== true || body.confirm.bookTitle !== book.title) return bad(400, 'VALIDATION_ERROR', '需要确认发布摘要（checked:true 且 bookTitle 一致）');
      if (!Array.isArray(pub.recentJobs)) pub.recentJobs = Array.isArray(pub.jobs) ? pub.jobs : [];
      const jobs = pub.recentJobs;
      if (jobs.some((j) => j.status === 'running')) return bad(409, 'PUBLISH_BUSY', '已有发布任务正在进行中，请等待完成后再提交');
      if (jobs.some((j) => j.projectId === body.projectId && j.number === body.number && (j.status === 'submitted_for_review' || j.status === 'running'))) return bad(409, 'CHAPTER_ALREADY_SUBMITTED', '第 ' + body.number + ' 章已提交审核，请勿重复提交');
      stateObj.__jobSeq = (stateObj.__jobSeq || 0) + 1;
      const now = new Date().toISOString();
      const job = { id: 'job-' + stateObj.__jobSeq, projectId: body.projectId, platformBookId: book.platformBookId, number: body.number, title: body.title.trim(), sourceMd: body.sourceMd, status: 'running', createdAt: now, updatedAt: now };
      jobs.unshift(job);
      pub.recentJobs = jobs;
      pub.candidates = (pub.candidates || []).filter((c) => c !== cand);
      pub.activeJobId = job.id;
      stateObj.__lastPublishBody = JSON.parse(JSON.stringify(body));
      return reply(202, { ok: true, job: JSON.parse(JSON.stringify(job)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/model-settings/save') {
      if (nextPost) { const r = nextPost; nextPost = null; return reply(r.status, r.body); }
      let body;
      try { body = JSON.parse(init.body || '{}'); } catch (e) { return reply(400, { ok: false, error: { code: 'INVALID_JSON', message: '请求体不是合法 JSON' } }); }
      const bad = (status, code, message) => reply(status, { ok: false, error: { code, message } });
      for (const k of Object.keys(body)) if (!['models', 'assignments', 'resetDefaults'].includes(k)) return bad(400, 'UNKNOWN_FIELD', '不支持的顶层字段：' + k);
      const catalog = stateObj.modelRoleCatalog;
      const catIds = catalog.map((r) => r.id);
      if (body.resetDefaults === true) {
        const defModels = (stateObj.modelDefaults && stateObj.modelDefaults.models) || stateObj.modelSettings.models;
        stateObj.modelSettings = { updatedAt: new Date().toISOString(), models: JSON.parse(JSON.stringify(defModels)), assignments: emptyAssignments(catalog) };
        return reply(200, { ok: true, modelSettings: JSON.parse(JSON.stringify(stateObj.modelSettings)) });
      }
      if (!Array.isArray(body.models)) return bad(400, 'VALIDATION_ERROR', 'models 必须是数组');
      if (body.models.length < 1 || body.models.length > 12) return bad(400, 'VALIDATION_ERROR', 'models 数量必须为 1–12');
      const allowedModelKeys = ['id', 'name', 'kind', 'provider', 'model', 'note', 'enabled'];
      const byId = {};
      for (const m of body.models) {
        if (!m || typeof m !== 'object' || Array.isArray(m)) return bad(400, 'VALIDATION_ERROR', 'models 每项必须是对象');
        for (const k of Object.keys(m)) if (!allowedModelKeys.includes(k)) return bad(400, 'FIELD_READONLY', k === 'builtin' ? 'models 不允许提交 builtin 字段' : 'models 含未知字段：' + k);
        if (typeof m.id !== 'string' || !/^[a-z][a-z0-9_-]{1,47}$/.test(m.id)) return bad(400, 'VALIDATION_ERROR', '模型 ID 格式不合法：' + String(m.id));
        if (byId[m.id]) return bad(400, 'VALIDATION_ERROR', '模型 ID 重复：' + m.id);
        if (typeof m.name !== 'string' || !m.name.trim() || m.name.trim().length > 60) return bad(400, 'VALIDATION_ERROR', '模型显示名称需为 1–60 字符：' + m.id);
        if (!['local', 'api'].includes(m.kind)) return bad(400, 'VALIDATION_ERROR', 'kind 只能是 local 或 api');
        for (const f of ['provider', 'model']) {
          if (typeof m[f] !== 'string' || !/^[A-Za-z0-9._:/-]{1,120}$/.test(m[f])) return bad(400, 'VALIDATION_ERROR', '模型 ' + m.id + ' 的 ' + f + ' 只能含字母数字与 ._:/-, 长度 1–120');
        }
        if (m.note !== undefined && (typeof m.note !== 'string' || m.note.length > 300)) return bad(400, 'VALIDATION_ERROR', 'note 最多 300 字符');
        if (m.enabled !== undefined && typeof m.enabled !== 'boolean') return bad(400, 'VALIDATION_ERROR', 'enabled 必须是布尔值');
        byId[m.id] = m;
      }
      if (!byId['local-strata'] || byId['local-strata'].kind !== 'local') return bad(400, 'VALIDATION_ERROR', '内置模型 local-strata 必须保留且类型固定为 local');
      if (!byId['api-main'] || byId['api-main'].kind !== 'api') return bad(400, 'VALIDATION_ERROR', '内置模型 api-main 必须保留且类型固定为 api');
      if (!Object.values(byId).some((m) => m.enabled !== false)) return bad(400, 'VALIDATION_ERROR', '至少保留一个启用的模型');
      if (!body.assignments || typeof body.assignments !== 'object' || Array.isArray(body.assignments)) return bad(400, 'VALIDATION_ERROR', 'assignments 必须是对象');
      const aKeys = Object.keys(body.assignments);
      for (const k of aKeys) if (!catIds.includes(k)) return bad(400, 'VALIDATION_ERROR', 'assignments 含未知岗位：' + k);
      for (const id of catIds) if (!aKeys.includes(id)) return bad(400, 'VALIDATION_ERROR', 'assignments 缺少岗位：' + id);
      const refs = {};
      const canonicalAssign = {};
      const idRe = /^[a-z][a-z0-9_-]{1,47}$/;
      const addRef = (mid, rid) => { refs[mid] = refs[mid] || []; if (!refs[mid].includes(rid)) refs[mid].push(rid); };
      for (const role of catalog) {
        const a = body.assignments[role.id];
        if (!a || typeof a !== 'object' || Array.isArray(a)) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的分配必须是对象');
        for (const k of Object.keys(a)) if (!['modelId', 'backupModelId'].includes(k)) return bad(400, 'UNKNOWN_FIELD', '岗位 ' + role.id + ' 含未知字段：' + k);
        if (typeof a.modelId !== 'string') return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的 modelId 必须是字符串');
        const primary = a.modelId;
        const rawBackup = a.backupModelId;
        const hasBackup = rawBackup !== undefined && rawBackup !== null && rawBackup !== '';
        if (primary === '') {
          if (hasBackup) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 尚未选择主用模型，不能设置备用模型');
          canonicalAssign[role.id] = { modelId: '' };
          continue;
        }
        if (!idRe.test(primary)) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的 modelId 不合法（须为模型 id 或留空）');
        const pm = byId[primary];
        if (!pm) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 引用了不存在的模型：' + primary);
        if (pm.enabled === false) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的 modelId 引用的模型已停用：' + primary);
        addRef(primary, role.id);
        canonicalAssign[role.id] = { modelId: primary };
        if (hasBackup) {
          if (typeof rawBackup !== 'string' || !idRe.test(rawBackup)) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的 backupModelId 不合法（须为模型 id 或留空）');
          const bm = byId[rawBackup];
          if (!bm) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的 backupModelId 引用了不存在的模型：' + rawBackup);
          if (bm.enabled === false) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的 backupModelId 引用的模型已停用：' + rawBackup);
          if (rawBackup === primary) return bad(400, 'VALIDATION_ERROR', '岗位 ' + role.id + ' 的 backupModelId 不能与 modelId 相同');
          addRef(rawBackup, role.id);
          canonicalAssign[role.id].backupModelId = rawBackup;
        }
      }
      for (const m of body.models) {
        const used = refs[m.id] || [];
        if (used.length && m.enabled === false) return bad(409, 'MODEL_IN_USE', '模型「' + m.id + '」正被 ' + used.length + ' 个岗位引用（' + used.join('、') + '），不可停用');
      }
      for (const prev of stateObj.modelSettings.models) {
        const custom = prev.id !== 'local-strata' && prev.id !== 'api-main';
        if (custom && !byId[prev.id] && refs[prev.id] && refs[prev.id].length) return bad(409, 'MODEL_IN_USE', '自定义模型「' + prev.id + '」正被 ' + refs[prev.id].length + ' 个岗位引用，不可删除');
      }
      const ordered = [];
      for (const id of ['local-strata', 'api-main', ...body.models.map((m) => m.id).filter((id) => id !== 'local-strata' && id !== 'api-main')]) {
        const m = byId[id];
        if (!m) continue;
        ordered.push({ id: m.id, name: m.name.trim(), kind: m.kind, provider: m.provider, model: m.model, note: m.note === undefined ? '' : m.note, enabled: m.enabled !== false, builtin: id === 'local-strata' || id === 'api-main' });
      }
      stateObj.modelSettings = { updatedAt: new Date().toISOString(), models: ordered, assignments: canonicalAssign };
      return reply(200, { ok: true, modelSettings: JSON.parse(JSON.stringify(stateObj.modelSettings)) });
    }
    if (method === 'POST' && url === '/novel-studio/api/accounts/clear') {
      const acc = { platformId: 'fanqie', accountMasked: '', credentialKind: 'password', status: 'unconfigured', note: '', updatedAt: new Date().toISOString(), hasCredential: false };
      stateObj.accounts[0] = acc; full = { label: '', secret: '' };
      return reply(200, { ok: true, account: JSON.parse(JSON.stringify(acc)) });
    }
    return reply(404, { ok: false, error: { code: 'NOT_FOUND', message: 'no mock route ' + method + ' ' + url } });
  }

  // ---------- mini React ----------
  const instances = new Map();
  let renderedInsts = new Set();
  let currentInst = null;
  let hookIndex = 0;
  let rootVNode = null;
  let renderedTree = null;
  let renderScheduled = false;
  const effectErrors = [];
  const renderErrors = [];

  function createElement(type, props, ...children) {
    const p = Object.assign({}, props || {});
    const flat = [];
    const push = (c) => {
      if (c === null || c === undefined || typeof c === 'boolean') return;
      if (Array.isArray(c)) c.forEach(push); else flat.push(c);
    };
    children.forEach(push);
    if (flat.length) p.children = flat;
    const key = p.key !== undefined && p.key !== null ? String(p.key) : null;
    return { __vnode: true, type, props: p, key };
  }
  const React = {
    createElement,
    useState(init) {
      const inst = currentInst; const i = hookIndex++;
      if (!(i in inst.hooks)) inst.hooks[i] = typeof init === 'function' ? init() : init;
      const set = (v) => {
        const next = typeof v === 'function' ? v(inst.hooks[i]) : v;
        if (Object.is(next, inst.hooks[i])) return;
        inst.hooks[i] = next; scheduleRender();
      };
      return [inst.hooks[i], set];
    },
    useRef(init) {
      const inst = currentInst; const i = hookIndex++;
      if (!(i in inst.hooks)) inst.hooks[i] = { current: init };
      return inst.hooks[i];
    },
    useMemo(fn, deps) {
      const inst = currentInst; const i = hookIndex++;
      const prev = inst.hooks[i];
      if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, k) => Object.is(d, prev.deps[k]))) return prev.value;
      const value = fn();
      inst.hooks[i] = { value, deps: deps || null };
      return value;
    },
    useEffect(fn, deps) {
      const inst = currentInst; const i = hookIndex++;
      const prev = inst.hooks[i];
      let changed = !prev;
      if (prev) {
        if (deps && prev.deps) changed = !(deps.length === prev.deps.length && deps.every((d, k) => Object.is(d, prev.deps[k])));
        else changed = true;
      }
      if (changed) inst.pendingEffects.push({ i, fn });
      inst.hooks[i] = { deps: deps || null };
    },
  };

  function scheduleRender() {
    if (renderScheduled) return;
    renderScheduled = true;
    setTimeout(() => {
      renderScheduled = false;
      try { doRender(); } catch (err) { renderErrors.push(err); console.log('RENDER ERROR: ' + (err && err.stack || err)); }
    }, 0);
  }
  function renderVNode(vnode, path) {
    if (vnode === null || vnode === undefined || typeof vnode === 'boolean') return null;
    if (typeof vnode === 'string' || typeof vnode === 'number') return { text: String(vnode) };
    if (Array.isArray(vnode)) return vnode.map((v, i) => renderVNode(v, path + '/' + i)).filter(Boolean);
    if (typeof vnode.type === 'function') {
      let inst = instances.get(path);
      if (!inst || inst.type !== vnode.type) { inst = { type: vnode.type, hooks: [], pendingEffects: [] }; instances.set(path, inst); }
      inst.pendingEffects = [];
      renderedInsts.add(inst);
      const prevInst = currentInst; const prevIdx = hookIndex;
      currentInst = inst; hookIndex = 0;
      let out;
      try { out = vnode.type(vnode.props); } catch (e) { e.message = '[render ' + (vnode.type.name || 'anon') + ' @ ' + path + '] ' + e.message; throw e; }
      currentInst = prevInst; hookIndex = prevIdx;
      try {
        return renderVNode(out, path + '>');
      } catch (e2) {
        e2.message = '[' + (vnode.type.name || 'anon') + '] ' + e2.message;
        throw e2;
      }
    }
    const children = [];
    if (!vnode.props) throw new Error('BAD VNODE path=' + path + ' type=' + typeof vnode.type + ' keys=' + Object.keys(vnode).join(',') + ' json=' + JSON.stringify(vnode).slice(0, 400));
    const raw = vnode.props.children;
    const arr = Array.isArray(raw) ? raw : (raw === undefined ? [] : [raw]);
    let idx = 0;
    for (const c of arr) {
      if (c === null || c === undefined || typeof c === 'boolean') { idx++; continue; }
      const ck = c && c.__vnode && c.key !== null ? 'k' + c.key : 'i' + idx;
      try {
        children.push(renderVNode(c, path + '/' + ck));
      } catch (e3) {
        e3.message = '<' + vnode.type + (vnode.props && vnode.props.className ? '.' + String(vnode.props.className).slice(0, 60) : '') + '> ' + e3.message;
        throw e3;
      }
      idx++;
    }
    return { tag: vnode.type, props: vnode.props, children: children.filter(Boolean), path };
  }
  function doRender() {
    renderedInsts = new Set();
    renderedTree = renderVNode(rootVNode, 'root');
    const toRun = [];
    renderedInsts.forEach((inst) => { inst.pendingEffects.forEach((e) => toRun.push({ inst, e })); });
    toRun.forEach(({ inst, e }) => {
      try {
        if (inst.cleanups && typeof inst.cleanups[e.i] === 'function') {
          try { inst.cleanups[e.i](); } catch (e0) { /* ignore */ }
          delete inst.cleanups[e.i];
        }
        const c = e.fn();
        if (typeof c === 'function') (inst.cleanups = inst.cleanups || {})[e.i] = c;
      } catch (err) { effectErrors.push(err); }
    });
    renderedInsts.forEach((inst) => { inst.pendingEffects = []; });
    for (const p of Array.from(instances.keys())) {
      const inst = instances.get(p);
      if (!renderedInsts.has(inst)) {
        if (inst.cleanups) { Object.keys(inst.cleanups).forEach((k) => { try { inst.cleanups[k](); } catch (e1) { /* ignore */ } }); inst.cleanups = {}; }
        instances.delete(p);
      }
    }
  }
  const tick = (ms) => new Promise((r) => setTimeout(r, ms === undefined ? 14 : ms));
  async function flush(rounds) {
    for (let i = 0; i < (rounds || 5); i++) await tick(14);
  }

  // ---------- tree helpers ----------
  function textOf(node) {
    if (!node) return '';
    if (node.text !== undefined) return node.text;
    return node.children.map(textOf).join('');
  }
  function findAll(node, pred, out) {
    out = out || [];
    if (!node || node.text !== undefined) return out;
    if (pred(node)) out.push(node);
    node.children.forEach((c) => findAll(c, pred, out));
    return out;
  }
  const tree = () => renderedTree;
  const text = () => textOf(renderedTree);
  function button(label, scope) {
    const list = findAll(scope || renderedTree, (n) => n.tag === 'button');
    const hit = list.find((b) => norm(textOf(b)).includes(norm(label)));
    if (!hit) throw new Error('button not found: ' + label + ' | buttons=' + list.map((b) => textOf(b)).join(' || '));
    return hit;
  }
  function buttons(label, scope) { return findAll(scope || renderedTree, (n) => n.tag === 'button').filter((b) => norm(textOf(b)).includes(norm(label))); }
  function byId(id) {
    const hit = findAll(renderedTree, (n) => n.props && n.props.id === id)[0];
    if (!hit) throw new Error('element not found by id: ' + id);
    return hit;
  }
  function maybeById(id) { return findAll(renderedTree, (n) => n.props && n.props.id === id)[0] || null; }
  async function click(node) {
    if (!node) throw new Error('click on null');
    if (node.props.disabled) throw new Error('click on disabled: ' + textOf(node));
    if (node.tag === 'a') return;
    await node.props.onClick({ stopPropagation() {}, preventDefault() {}, target: { closest() { return null; } } });
    await flush();
  }
  async function act(fn) { await fn(); await flush(); }
  async function type(id, value) {
    const el = byId(id);
    await el.props.onChange({ target: { value } });
    await flush();
  }
  async function select(id, value) {
    const el = byId(id);
    await el.props.onChange({ target: { value } });
    await flush();
  }
  async function toggle(id, checked) {
    const el = byId(id);
    await el.props.onChange({ target: { checked } });
    await flush();
  }

  // ---------- load plugin ----------
  let pluginDef = null;
  const styleTags = [];
  const doc = {
    head: { appendChild(t) { styleTags.push(t); } },
    createElement(tag) { return { tag, attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; }, remove() { this.removed = true; } }; },
    getElementById() { return null; },
  };
  const win = {
    __ModuleLoader__: { load(def) { pluginDef = def; } },
    addEventListener() {}, removeEventListener() {},
    getSelection() { return { toString() { return ''; } }; },
    document: doc,
  };
  win.window = win;
  const consoleCalls = [];
  const fakeConsole = { log: (...a) => consoleCalls.push(a), warn: (...a) => consoleCalls.push(a), error: (...a) => consoleCalls.push(a), info: (...a) => consoleCalls.push(a) };
  const activeIntervals = new Set();
  const sandbox = {
    window: win, document: doc, fetch: mockFetch, console: fakeConsole, setTimeout, clearTimeout, URL, URLSearchParams, queueMicrotask,
    setInterval: (fn, ms, ...args) => { const id = setInterval(fn, ms, ...args); activeIntervals.add(id); return id; },
    clearInterval: (id) => { activeIntervals.delete(id); clearInterval(id); },
  };
  // 若测试中途抛错，也由 test runner 统一清掉本用例遗留的轮询定时器，避免 Node 进程不退出。
  globalThis.__nstClearActiveIntervals = () => { activeIntervals.forEach((id) => { try { clearInterval(id); } catch (e) {} }); activeIntervals.clear(); };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: 'client.js' });

  const plugin = pluginDef.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require: ' + name); });
  const slots = [];
  const ctxCleanups = [];
  plugin.apply({
    effect(fn) { const c = fn(); if (typeof c === 'function') ctxCleanups.push(c); },
    slots: {
      inject(name, fn) { fn(); },
      register(options, component) { slots.push({ options, component }); return () => {}; },
    },
  });
  const mainSlot = slots.find((s) => s.options.name === 'main');
  rootVNode = createElement(mainSlot.component, {});
  doRender();

  return {
    pluginDef, plugin, slots, styleTags, stateObj, calls, consoleCalls, effectErrors,
    tree, text, findAll, button, buttons, byId, maybeById, click, act, type, select, toggle, flush, tick, textOf,
    setNextPost(status, body) { nextPost = { status, body }; },
    setNextStatusReply(status, body) { nextStatusReply = { status, body }; },
    setNextPublishReply(status, body) { nextPublishReply = { status, body }; },
    failNextGet() { failNextGet = true; },
    fullAccount() { return full; },
    cleanup() {
      ctxCleanups.forEach((c) => { try { c(); } catch (e) {} });
      for (const inst of Array.from(instances.values())) {
        if (inst.cleanups) { Object.keys(inst.cleanups).forEach((k) => { try { inst.cleanups[k](); } catch (e) {} }); inst.cleanups = {}; }
      }
      instances.clear();
    },
  };
}


// ============================ 用例辅助 ============================

const eq = (a, b, msg) => { const sa = JSON.stringify(a); const sb = JSON.stringify(b); if (sa !== sb) throw new Error((msg || 'not equal') + '\n   got: ' + sa + '\n   exp: ' + sb); };
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const alertsText = (b) => b.findAll(b.tree(), (n) => n.props && n.props.role === 'alert').map((n) => b.textOf(n)).join(' | ');
const openDetail = async (b) => { await b.click(b.button('查看详情')); await b.flush(); };
const getGroup = (b, id) => b.findAll(b.tree(), (n) => n.tag === 'div' && String(n.props.className || '').includes('nst-taggroup') && n.props['data-group'] === id)[0];
const tagsOf = (b, id) => b.findAll(getGroup(b, id), (n) => n.tag === 'span' && String(n.props.className || '').includes('nst-tag-chip')).map((n) => norm(b.textOf(n)).replace(/^#/, '').replace(/\uFFFC/g, ''));
const addTag = async (b, id, tag) => { await b.type(id + '-input', tag); await b.flush(); await b.click(b.byId(id + '-add')); await b.flush(); };
const removeTag = async (b, id, tag) => { const g = getGroup(b, id); const btn = b.findAll(g, (n) => n.tag === 'button' && n.props['aria-label'] === '移除标签 ' + tag)[0]; await b.click(btn); await b.flush(); };
const postsTo = (b, path) => b.calls.filter((c) => c.method === 'POST' && c.url === path);
const getsTo = (b, prefix) => b.calls.filter((c) => c.method === 'GET' && c.url.indexOf(prefix) === 0);
const enterArchive = async (b) => { await b.click(b.byId('nst-detail-subtab-archive')); await b.flush(); };
const findAlert = (b, text) => b.findAll(b.tree(), (n) => n.props && n.props.role === 'alert' && norm(b.textOf(n)).includes(norm(text))).length > 0;

// ============================ 用例 ============================

// ======================= 作品信息 · 平台对齐字段 =======================
nodeTest('P1 平台对齐区默认显示（旧书无新字段）：目标读者未设置 / 签约模式未设置 / 主角为空 / 标签为空 / 简介 0/500；旧题材标签输入不再出现；不请求档案接口', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  const t = norm(b.text());
  for (const s of ['平台对齐信息', '按番茄作家后台字段归类；标签可自定义，具体以平台审核为准', '目标读者', '签约模式', '主角1', '主角2', '阅读标签', '主分类', '主题', '角色', '情节', '内容标签', '情感', '人设', '世界观', '作品简介', '当前字数 / 上限']) {
    assert(t.includes(norm(s)), 'platform info missing: ' + s);
  }
  eq(b.maybeById('trial01-tags'), null, 'old genreTags input removed from UI');
  eq(norm(b.textOf(b.byId('trial01-targetReader-none'))), norm('未设置'));
  eq(b.byId('trial01-targetReader-none').props['aria-checked'], 'true');
  eq(b.byId('trial01-targetReader-male').props['aria-checked'], 'false');
  eq(b.byId('trial01-targetReader-female').props['aria-checked'], 'false');
  eq(b.byId('trial01-targetReader-male').props.role, 'radio');
  eq(b.byId('trial01-signMode').props.value, '', 'signMode default empty');
  eq(b.findAll(b.byId('trial01-signMode'), (n) => n.tag === 'option').map((o) => o.props.value), ['', '连载', '半连载', '完本']);
  eq(b.byId('trial01-protag-1').props.value, ''); eq(b.byId('trial01-protag-2').props.value, '');
  eq(b.byId('trial01-protag-1').props.maxLength, 5); eq(b.byId('trial01-protag-2').props.maxLength, 5);
  eq(b.byId('trial01-rt-main').props.value, '');
  for (const [id, max] of [['trial01-rt-theme', 2], ['trial01-rt-role', 2], ['trial01-rt-plot', 2], ['trial01-ct-plot', 4], ['trial01-ct-emotion', 2], ['trial01-ct-persona', 4], ['trial01-ct-worldview', 1]]) {
    eq(tagsOf(b, id), [], id + ' empty by default');
    eq(norm(b.textOf(b.byId(id + '-count'))), norm('0 / ' + max), id + ' count 0 / max');
  }
  eq(b.byId('trial01-synopsis').props.value, '');
  eq(b.byId('trial01-synopsis').props.maxLength, 500);
  eq(norm(b.textOf(b.byId('trial01-synopsis-count'))), norm('0 / 500'));
  assert(!norm(b.text()).includes('有未保存的更改'), 'default view not dirty');
  eq(b.button('保存修改').props.disabled, true);
  eq(alertsText(b), '', 'no inline errors by default');
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 0, 'archive GET not called on default info view');
  // 二级切换存在且默认作品信息
  eq(b.byId('nst-detail-subtab-info').props['aria-selected'], 'true');
  eq(b.byId('nst-detail-subtab-archive').props['aria-selected'], 'false');
  eq(b.byId('nst-detail-subtab-archive').props.role, 'tab');
  eq(b.maybeById('nst-archive-editor'), null, 'archive editor not rendered in info view');
  b.cleanup();
});

nodeTest('P2 平台字段交互：目标读者分段 / 签约模式 / 主角 / 标签增删与上限 / 重复与超长提示 / 简介计数；修改即 dirty', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  // 目标读者分段
  await b.click(b.byId('trial01-targetReader-female'));
  eq(b.byId('trial01-targetReader-female').props['aria-checked'], 'true');
  eq(b.byId('trial01-targetReader-none').props['aria-checked'], 'false');
  assert(norm(b.text()).includes('有未保存的更改'), 'targetReader change marks dirty');
  eq(b.button('保存修改').props.disabled, false, 'save button enabled');
  await b.click(b.byId('trial01-targetReader-none'));
  eq(b.byId('trial01-targetReader-none').props['aria-checked'], 'true', 'can switch back to 未设置');
  await b.click(b.byId('trial01-targetReader-female'));
  // 签约模式
  await b.select('trial01-signMode', '半连载');
  eq(b.byId('trial01-signMode').props.value, '半连载');
  // 主角
  await b.type('trial01-protag-1', '林夏'); await b.type('trial01-protag-2', '周行');
  eq(b.byId('trial01-protag-1').props.value, '林夏'); eq(b.byId('trial01-protag-2').props.value, '周行');
  // 主分类
  await b.type('trial01-rt-main', '古风世情');
  eq(b.byId('trial01-rt-main').props.value, '古风世情');
  // 阅读标签 · 主题：加到上限 2/2，输入框与添加按钮禁用
  await addTag(b, 'trial01-rt-theme', '古言探案');
  await addTag(b, 'trial01-rt-theme', '1v1双强');
  eq(tagsOf(b, 'trial01-rt-theme').map((x) => x.replace(/[^一-龥A-Za-z0-9]/g, '')), ['古言探案', '1v1双强'], 'theme tags added in order');
  eq(norm(b.textOf(b.byId('trial01-rt-theme-count'))), norm('2 / 2'));
  eq(b.byId('trial01-rt-theme-input').props.disabled, true, 'theme input disabled at limit');
  eq(b.byId('trial01-rt-theme-add').props.disabled, true, 'theme add disabled at limit');
  eq(getGroup(b, 'trial01-rt-theme').props['data-full'], '1');
  // 移除一个 → 计数 1/2 且可输入
  await removeTag(b, 'trial01-rt-theme', '古言探案');
  eq(norm(b.textOf(b.byId('trial01-rt-theme-count'))), norm('1 / 2'));
  eq(b.byId('trial01-rt-theme-input').props.disabled, false, 'input enabled after removal');
  // 重复标签被拦截并提示，计数不变
  await b.type('trial01-rt-theme-input', '1v1双强'); await b.flush();
  await b.click(b.byId('trial01-rt-theme-add')); await b.flush();
  assert(norm(b.textOf(getGroup(b, 'trial01-rt-theme'))).includes(norm('标签「1v1双强」已存在，无需重复添加。')), 'duplicate tag hint shown');
  eq(norm(b.textOf(b.byId('trial01-rt-theme-count'))), norm('1 / 2'), 'duplicate not added');
  // 超长（>30 字）被拦截并提示
  const longTag = '一'.repeat(31);
  await b.type('trial01-rt-theme-input', longTag); await b.flush();
  await b.click(b.byId('trial01-rt-theme-add')); await b.flush();
  assert(norm(b.textOf(getGroup(b, 'trial01-rt-theme'))).includes(norm('单个标签最多 30 个字符，请精简后再添加。')), 'too-long tag hint shown');
  eq(norm(b.textOf(b.byId('trial01-rt-theme-count'))), norm('1 / 2'), 'too-long tag not added');
  // 移除最后的上限校验之外，继续添加正常标签
  await addTag(b, 'trial01-rt-theme', '宅斗');
  eq(norm(b.textOf(b.byId('trial01-rt-theme-count'))), norm('2 / 2'));
  // 阅读角色 / 情节
  await addTag(b, 'trial01-rt-role', '团宠'); await addTag(b, 'trial01-rt-role', '双强');
  await addTag(b, 'trial01-rt-plot', '星灯探案');
  eq(norm(b.textOf(b.byId('trial01-rt-role-count'))), norm('2 / 2'));
  eq(b.byId('trial01-rt-role-input').props.disabled, true);
  // 内容标签：情节 ≤4
  for (const tg of ['星灯探案', '反转', '打脸', '复仇']) await addTag(b, 'trial01-ct-plot', tg);
  eq(norm(b.textOf(b.byId('trial01-ct-plot-count'))), norm('4 / 4'));
  eq(b.byId('trial01-ct-plot-input').props.disabled, true, 'content plot input disabled at 4');
  eq(b.byId('trial01-ct-plot-add').props.disabled, true);
  // 情感 ≤2
  await addTag(b, 'trial01-ct-emotion', '暗恋成真'); await addTag(b, 'trial01-ct-emotion', '虐恋');
  eq(norm(b.textOf(b.byId('trial01-ct-emotion-count'))), norm('2 / 2'));
  eq(b.byId('trial01-ct-emotion-input').props.disabled, true);
  // 人设 ≤4（只加 2 个，保持未满）
  await addTag(b, 'trial01-ct-persona', '女强'); await addTag(b, 'trial01-ct-persona', '冷面判官');
  eq(norm(b.textOf(b.byId('trial01-ct-persona-count'))), norm('2 / 4'));
  eq(b.byId('trial01-ct-persona-input').props.disabled, false);
  // 世界观 ≤1
  await addTag(b, 'trial01-ct-worldview', '古代架空');
  eq(norm(b.textOf(b.byId('trial01-ct-worldview-count'))), norm('1 / 1'));
  eq(b.byId('trial01-ct-worldview-input').props.disabled, true);
  // 简介实时计数
  await b.type('trial01-synopsis', '她点灯，他也点灯，点着点着就照出了旧年航路。');
  eq(norm(b.textOf(b.byId('trial01-synopsis-count'))), norm('22 / 500'));
  eq(b.byId('trial01-synopsis-count').props['data-over'], undefined);
  // 添加标签过程中输入的未提交文字不会把草稿弄脏？此时已 dirty；临时输入一个字也不影响 compile；仅检查无 POST
  eq(b.calls.filter((c) => c.method === 'POST').length, 0, 'editing platform fields sends no POST');
  eq(alertsText(b), '', 'no inline errors for valid edits');
  b.cleanup();
});

nodeTest('P3 平台字段保存：仅变化键进入 patch；readingTags / contentTags 完整对象（trim 去重）；落库后回显、干净；只改一项时 patch 仅含该项', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  await b.click(b.byId('trial01-targetReader-female'));
  await b.select('trial01-signMode', '连载');
  await b.type('trial01-protag-1', ' 林夏 '); // trim 后 2 字
  await b.type('trial01-protag-2', '周行');
  await b.type('trial01-rt-main', ' 古风世情 ');
  await addTag(b, 'trial01-rt-theme', '古言探案');
  await addTag(b, 'trial01-rt-theme', '1v1双强');
  await addTag(b, 'trial01-rt-role', '团宠');
  await addTag(b, 'trial01-rt-plot', '星灯探案');
  await addTag(b, 'trial01-ct-plot', '星灯探案'); await addTag(b, 'trial01-ct-plot', '反转'); await addTag(b, 'trial01-ct-plot', '打脸'); await addTag(b, 'trial01-ct-plot', '复仇');
  await addTag(b, 'trial01-ct-emotion', '暗恋成真'); await addTag(b, 'trial01-ct-emotion', '虐恋');
  await addTag(b, 'trial01-ct-persona', '女强'); await addTag(b, 'trial01-ct-persona', '冷面判官');
  await addTag(b, 'trial01-ct-worldview', '古代架空');
  await b.type('trial01-synopsis', '  她点灯，他也点灯，点着点着就照出了旧年航路。  ');
  await b.flush();
  assert(norm(b.text()).includes('有未保存的更改'), 'dirty before save');
  await b.click(b.button('保存修改')); await b.flush();
  const posts = postsTo(b, '/novel-studio/api/books/save');
  eq(posts.length, 1, 'one save POST');
  const patch = posts[0].body.patch;
  eq(Object.keys(patch).sort(), ['contentTags', 'protagonists', 'readingTags', 'signMode', 'synopsis', 'targetReader'], 'only changed platform keys in patch (no genreTags/schedule/title)');
  eq(patch.targetReader, '女频');
  eq(patch.signMode, '连载');
  eq(patch.protagonists, ['林夏', '周行'], 'protagonists trimmed, non-empty only');
  eq(patch.readingTags, { main: '古风世情', theme: ['古言探案', '1v1双强'], role: ['团宠'], plot: ['星灯探案'] }, 'readingTags full object trimmed');
  eq(patch.contentTags, { plot: ['星灯探案', '反转', '打脸', '复仇'], emotion: ['暗恋成真', '虐恋'], persona: ['女强', '冷面判官'], worldview: ['古代架空'] }, 'contentTags full object');
  eq(patch.synopsis, '她点灯，他也点灯，点着点着就照出了旧年航路。', 'synopsis trimmed as before');
  eq(posts[0].body.id, 'trial01');
  eq(posts[0].headers, { 'content-type': 'application/json', 'x-novel-studio': '1' });
  // 落库后回显
  const bk = b.stateObj.books[0];
  eq(bk.targetReader, '女频'); eq(bk.signMode, '连载'); eq(bk.protagonists, ['林夏', '周行']);
  eq(bk.readingTags.theme, ['古言探案', '1v1双强']); eq(bk.contentTags.plot.length, 4); eq(bk.genreTags, ['古风世情', '古言探案', '1v1双强', '团宠爽文'], 'old genreTags untouched');
  assert(!norm(b.text()).includes('有未保存的更改'), 'clean after save');
  eq(b.button('保存修改').props.disabled, true);
  eq(b.byId('trial01-targetReader-female').props['aria-checked'], 'true');
  eq(b.byId('trial01-signMode').props.value, '连载');
  eq(b.byId('trial01-protag-1').props.value, '林夏');
  eq(tagsOf(b, 'trial01-ct-plot').length, 4);
  eq(alertsText(b), '', 'no error after save');
  // 返回书架再进详情：持久化回显
  await b.click(b.button('返回书架'));
  await openDetail(b);
  eq(b.byId('trial01-targetReader-female').props['aria-checked'], 'true');
  eq(b.byId('trial01-signMode').props.value, '连载');
  eq(b.byId('trial01-protag-2').props.value, '周行');
  eq(norm(b.textOf(b.byId('trial01-rt-theme-count'))), norm('2 / 2'));
  assert(!norm(b.text()).includes('有未保存的更改'), 'reopened saved fields not dirty');
  // 只改一项时 patch 仅含该项
  await b.type('trial01-ct-persona-input', ''); // noop
  await removeTag(b, 'trial01-ct-persona', '女强');
  await b.click(b.button('保存修改')); await b.flush();
  const p2 = postsTo(b, '/novel-studio/api/books/save').slice(-1)[0];
  eq(Object.keys(p2.body.patch), ['contentTags'], 'second save patch only contentTags');
  eq(p2.body.patch.contentTags, { plot: ['星灯探案', '反转', '打脸', '复仇'], emotion: ['暗恋成真', '虐恋'], persona: ['冷面判官'], worldview: ['古代架空'] });
  b.cleanup();
});

nodeTest('P4 平台字段校验：主角超 5 字 / 两主角相同 / 简介超 500 / 标签超限或超 30 字均行内报错并阻止保存；修正后可保存', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  // 主角相同 → 行内错误 + 阻止保存
  await b.type('trial01-protag-1', '林夏'); await b.type('trial01-protag-2', '林夏'); await b.flush();
  let t = norm(alertsText(b));
  assert(t.includes(norm('两位主要角色名称不能相同，请填写不同角色或留空其中一位。')), 'duplicate protagonists error shown: ' + t.slice(0, 160));
  await b.click(b.button('保存修改')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/save').length, 0, 'duplicate protagonists blocks save');
  // 主角超 5 字（程序化绕过 maxLength；真实输入被 maxLength 限制）
  await b.type('trial01-protag-2', '六个字的主人公');
  t = norm(alertsText(b));
  assert(t.includes(norm('主角2最多 5 个字（当前 7 个）。')), 'protagonist length error shown: ' + t.slice(0, 200));
  await b.click(b.button('保存修改')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/save').length, 0, 'too-long protagonist blocks save');
  // 修正主角 → 错误消失
  await b.type('trial01-protag-1', '林夏'); await b.type('trial01-protag-2', '周行'); await b.flush();
  t = norm(alertsText(b));
  assert(!t.includes(norm('两位主要角色名称不能相同')) && !t.includes(norm('最多 5 个字')), 'protagonist errors cleared');
  // 简介 501 字（程序化绕过 maxLength）→ 行内错误 + 计数 501/500 + 阻止保存
  const over = '字'.repeat(501);
  await b.type('trial01-synopsis', over); await b.flush();
  t = norm(alertsText(b));
  assert(t.includes(norm('「作品简介」最多 500 个字符（当前 501 个），请精简后再保存。')), 'synopsis limit error shown: ' + t.slice(0, 160));
  eq(norm(b.textOf(b.byId('trial01-synopsis-count'))), norm('501 / 500'));
  eq(b.byId('trial01-synopsis-count').props['data-over'], '1');
  await b.click(b.button('保存修改')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/save').length, 0, 'synopsis > 500 blocks save');
  // 500 字整 → 允许
  await b.type('trial01-synopsis', '字'.repeat(500)); await b.flush();
  assert(!norm(alertsText(b)).includes(norm('最多 500 个字符')), '500 chars accepted');
  eq(norm(b.textOf(b.byId('trial01-synopsis-count'))), norm('500 / 500'));
  eq(b.byId('trial01-synopsis-count').props['data-over'], undefined);
  await b.click(b.button('保存修改')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/save').length, 1, 'save succeeds after fixes');
  eq(postsTo(b, '/novel-studio/api/books/save')[0].body.patch.protagonists, ['林夏', '周行']);
  b.cleanup();

  // 外部异常数据：标签超限 / 超 30 字 / 主分类超 30 字 / 主角超 5 字 → 行内错误，尝试保存被拦截并列出 issues
  const st = makeState();
  st.books[0].targetReader = '女频';
  st.books[0].protagonists = ['林夏', '周行'];
  st.books[0].readingTags = { main: '一'.repeat(31), theme: ['甲', '乙', '一'.repeat(31)], role: [], plot: [] };
  st.books[0].contentTags = { plot: ['一'.repeat(31)], emotion: [], persona: [], worldview: ['古', '今'] };
  st.books[0].protagonists = ['六个字的主人公'];
  const c = boot({ state: st }); await c.flush();
  await openDetail(c);
  await c.type('trial01-pen', '校验汇总');
  await c.click(c.button('保存修改')); await c.flush();
  eq(postsTo(c, '/novel-studio/api/books/save').length, 0, 'external invalid platform fields block save');
  const ct = norm(c.text());
  assert(ct.includes(norm('还有 6 处内容需要先完善，暂时不能保存')), '6 platform issues listed in summary');
  for (const s of ['「阅读标签 · 主分类」最多 30 个字符（当前 31 个）。', '「阅读标签 · 主题」最多 2 项（当前 3 项），请先移除多余的标签。', '「阅读标签 · 主题」的标签最多 30 个字符，请精简：', '「内容标签 · 情节」的标签最多 30 个字符，请精简：', '「内容标签 · 世界观」最多 1 项（当前 2 项），请先移除多余的标签。', '主角1最多 5 个字（当前 7 个）。']) {
    assert(ct.includes(norm(s)), 'external invalid inline error missing: ' + s + ' || got: ' + ct.slice(0, 260));
  }
  // 外部重复标签在草稿中归一去重显示（不崩、不重复计数）
  const st2 = makeState();
  st2.books[0].readingTags = { main: '古风世情', theme: [' 古言探案 ', '古言探案', '', '1v1双强'], role: [], plot: [] };
  const d = boot({ state: st2 }); await d.flush();
  await openDetail(d);
  eq(tagsOf(d, 'trial01-rt-theme').length, 2, 'duplicate/blank/trimmed tags normalized on load');
  eq(norm(d.textOf(d.byId('trial01-rt-theme-count'))), norm('2 / 2'));
  assert(!norm(d.text()).includes('有未保存的更改'), 'normalized raw state not dirty on load');
  // 改笔名使其可保存，但 labels 已满（2/2）且内容有效 → 保存 payload 标签为 trim 去重后的两项；readingTags/contentTags 完整对象随 patch
  await d.type('trial01-pen', '平台字段测试');
  await d.click(d.button('保存修改')); await d.flush();
  const post = postsTo(d, '/novel-studio/api/books/save').slice(-1)[0];
  assert(!!post, 'save after normalization');
  eq(Object.keys(post.body.patch).sort(), ['penName'], 'normalized raw state differs from view only by penName; readingTags not redundantly sent');
  eq(d.stateObj.books[0].penName, '平台字段测试');
  // 手动改动阅读标签（去掉一个再加一个）→ 保存时 readingTags 以 trim 去重后的完整对象发送
  await removeTag(d, 'trial01-rt-theme', '古言探案');
  await addTag(d, 'trial01-rt-theme', ' 宅斗 ');
  await d.click(d.button('保存修改')); await d.flush();
  const post2 = postsTo(d, '/novel-studio/api/books/save').slice(-1)[0];
  eq(Object.keys(post2.body.patch), ['readingTags'], 'second save sends only readingTags');
  eq(post2.body.patch.readingTags, { main: '古风世情', theme: ['1v1双强', '宅斗'], role: [], plot: [] }, 'readingTags full object with trimmed deduped tags');
  b.cleanup(); c.cleanup(); d.cleanup();
});

nodeTest('P5 平台字段的还原 / 脏守卫 / 放弃：还原恢复保存值（标签与简介计数一并回滚）；切 tab 与返回书架守卫；放弃后重进恢复已保存值', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  await b.click(b.byId('trial01-targetReader-male'));
  await b.select('trial01-signMode', '完本');
  await b.type('trial01-protag-1', '林夏');
  await b.type('trial01-rt-main', '古风世情');
  await addTag(b, 'trial01-rt-theme', '古言探案');
  await addTag(b, 'trial01-ct-plot', '反转');
  await b.type('trial01-synopsis', '一段简介');
  assert(norm(b.text()).includes('有未保存的更改'), 'dirty');
  await b.click(b.button('还原')); await b.flush();
  eq(b.byId('trial01-targetReader-none').props['aria-checked'], 'true', 'targetReader reset');
  eq(b.byId('trial01-targetReader-male').props['aria-checked'], 'false');
  eq(b.byId('trial01-signMode').props.value, '', 'signMode reset');
  eq(b.byId('trial01-protag-1').props.value, '', 'protag reset');
  eq(b.byId('trial01-rt-main').props.value, '', 'main tag reset');
  eq(tagsOf(b, 'trial01-rt-theme'), [], 'theme chips reset');
  eq(tagsOf(b, 'trial01-ct-plot'), [], 'content chips reset');
  eq(norm(b.textOf(b.byId('trial01-rt-theme-count'))), norm('0 / 2'));
  eq(b.byId('trial01-synopsis').props.value, '', 'synopsis reset');
  eq(norm(b.textOf(b.byId('trial01-synopsis-count'))), norm('0 / 500'));
  assert(!norm(b.text()).includes('有未保存的更改'), 'clean after reset');
  eq(postsTo(b, '/novel-studio/api/books/save').length, 0, 'reset sends no POST');
  // 修改后切换顶部 tab → 守卫
  await b.click(b.byId('trial01-targetReader-female'));
  await addTag(b, 'trial01-ct-emotion', '虐恋');
  await b.type('trial01-synopsis', '守卫测试简介');
  await b.click(b.byId('nst-tab-models'));
  assert(norm(b.text()).includes(norm('切换到「模型设置」前，请先保存或放弃当前作品的修改。')), 'tab guard for platform dirty');
  await b.click(b.button('继续编辑'));
  eq(b.byId('trial01-targetReader-female').props['aria-checked'], 'true', 'kept after 继续编辑');
  eq(b.byId('trial01-synopsis').props.value, '守卫测试简介');
  // 返回书架 → 守卫 → 放弃并离开 → 数据未保存；重进恢复默认（旧字段为空）
  await b.click(b.button('返回书架'));
  assert(norm(b.text()).includes(norm('返回书架前，请先保存或放弃当前作品的修改。')), 'back guard');
  await b.click(b.button('放弃更改并离开')); await b.flush();
  eq(b.stateObj.books[0].targetReader, undefined, 'discarded platform edits not saved');
  await openDetail(b);
  eq(b.byId('trial01-targetReader-none').props['aria-checked'], 'true');
  eq(b.byId('trial01-synopsis').props.value, '');
  eq(tagsOf(b, 'trial01-ct-emotion'), []);
  assert(!norm(b.text()).includes('有未保存的更改'), 'reopened clean');
  b.cleanup();
});

nodeTest('P6 平台字段保存失败（INVALID_PLATFORM_FIELDS）：role=alert 显示后端 message、输入与标签保留、dirty 保留、可重试成功', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  await b.click(b.byId('trial01-targetReader-male'));
  await b.type('trial01-protag-1', '林夏');
  await addTag(b, 'trial01-rt-theme', '古言探案');
  await b.type('trial01-synopsis', '一个会被后端拒绝的简介');
  b.setNextPost(400, { ok: false, error: { code: 'INVALID_PLATFORM_FIELDS', message: '平台字段不合法：请检查阅读标签与简介' } });
  await b.click(b.button('保存修改')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/save').length, 1, 'one failed save attempt');
  const at = norm(alertsText(b));
  assert(at.includes(norm('保存没有成功')) && at.includes(norm('平台字段不合法：请检查阅读标签与简介')), 'backend platform error shown in role=alert: ' + at.slice(0, 200));
  eq(b.stateObj.books[0].targetReader, undefined, 'server not updated on failure');
  eq(b.byId('trial01-targetReader-male').props['aria-checked'], 'true', 'targetReader retained');
  eq(b.byId('trial01-protag-1').props.value, '林夏', 'protagonist retained');
  eq(tagsOf(b, 'trial01-rt-theme').length, 1, 'tag chips retained');
  eq(b.byId('trial01-synopsis').props.value, '一个会被后端拒绝的简介', 'synopsis retained');
  assert(norm(b.text()).includes('有未保存的更改'), 'still dirty after failure');
  eq(b.button('保存修改').props.disabled, false, 'save re-enabled');
  await b.click(b.button('保存修改')); await b.flush();
  eq(b.stateObj.books[0].targetReader, '男频');
  assert(!norm(b.text()).includes('有未保存的更改'), 'clean after successful retry');
  assert(!norm(alertsText(b)).includes(norm('平台字段不合法')), 'error cleared after success');
  b.cleanup();
});

// ======================= 创作档案 / 拆书档案 =======================
nodeTest('A1 默认信息视图不请求档案接口；切到「创作档案」首次懒加载 GET archive?id=trial01 一次，显示 seeded 提示与 8 个分区；切换分区不请求、不丢编辑、不触发守卫', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 0, 'no archive GET in default info view');
  const heads = norm(b.text());
  assert(heads.includes('作品信息') && heads.includes('创作档案'), 'subtabs present');
  await enterArchive(b);
  const g = getsTo(b, '/novel-studio/api/books/archive');
  eq(g.length, 1, 'archive GET called once on first enter');
  eq(g[0].url, '/novel-studio/api/books/archive?id=trial01');
  eq(g[0].credentials, 'same-origin');
  const t = norm(b.text());
  for (const s of ['创作档案', '已从项目里的世界观/人物/大纲/文风/对标研究文件自动汇编初稿，编辑保存后写入档案', '全部 8 个分区 · 共', '世界观', '世界规则、地理势力、历史、禁忌', '规则 / 力量·数值体系', '人物与关系', '大纲', '章节拆书卡 / 细纲卡', '文风与写作圣经', '伏笔 / 事实 / 连续性账本', '拆书与对标研究']) {
    assert(t.includes(norm(s)), 'archive view missing: ' + s);
  }
  // 顶部全局导航保留
  assert(t.includes(norm('返回书架')) && t.includes(norm('星灯照夜')), 'global header retained in archive view');
  eq(b.byId('nst-detail-subtab-archive').props['aria-selected'], 'true');
  eq(b.byId('nst-detail-subtab-info').props['aria-selected'], 'false');
  // 8 个导航项按顺序
  const navBtns = b.findAll(b.byId('nst-archive-view'), (n) => n.tag === 'button' && n.props.role === 'tab' && String(n.props.id || '').indexOf('nst-archive-tab-') === 0);
  eq(navBtns.map((x) => x.props.id), ['nst-archive-tab-worldview', 'nst-archive-tab-systems', 'nst-archive-tab-characters', 'nst-archive-tab-outline', 'nst-archive-tab-chapters', 'nst-archive-tab-style', 'nst-archive-tab-ledger', 'nst-archive-tab-research']);
  eq(navBtns.map((x) => x.props['aria-selected']), ['true', 'false', 'false', 'false', 'false', 'false', 'false', 'false']);
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目', 'worldview seeded draft shown');
  eq(norm(b.textOf(b.byId('nst-archive-count'))).includes(norm('字')), true);
  eq(b.byId('nst-archive-save').props.disabled, true, 'save disabled when clean');
  eq(b.byId('nst-archive-save').props.type, 'button');
  // 切到人物与关系：显示 seeded 初稿，不新增请求
  await b.click(b.byId('nst-archive-tab-characters')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的人物初稿：林夏 / 周行');
  assert(norm(b.byId('nst-archive-view').props.children[0] ? b.textOf(b.byId('nst-archive-view')) : b.text()).includes(norm('角色功能、欲望、弧光、关系网')), 'characters desc shown');
  eq(b.byId('nst-archive-tab-characters').props['aria-selected'], 'true');
  eq(b.byId('nst-archive-tab-worldview').props['aria-selected'], 'false');
  assert(norm(b.text()).includes(norm('人物与关系')) && norm(b.text()).includes(norm('角色功能、欲望、弧光、关系网')), 'section title/desc updated');
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 1, 'switching sections does not refetch');
  eq(b.calls.filter((c) => c.method === 'POST').length, 0, 'no POST on load/switch');
  // 编辑世界观与人物，来回切换保留各自草稿
  await b.click(b.byId('nst-archive-tab-worldview')); await b.flush();
  await b.type('nst-archive-editor', '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目\n- 新增：江南水患');
  await b.click(b.byId('nst-archive-tab-characters')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的人物初稿：林夏 / 周行', 'characters seeded draft intact');
  await b.click(b.byId('nst-archive-tab-systems')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '', 'empty section shows empty editor');
  assert(norm(b.byId('nst-archive-editor').props.placeholder).includes(norm('等级如何划分')), 'placeholder per section');
  await b.type('nst-archive-editor', '体系：九品点灯人，晋升看点亮数');
  await b.click(b.byId('nst-archive-tab-worldview')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目\n- 新增：江南水患', 'worldview draft kept after switching');
  await b.click(b.byId('nst-archive-tab-systems')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '体系：九品点灯人，晋升看点亮数', 'systems draft kept after switching');
  // 切换 section 不弹守卫
  assert(!norm(b.text()).includes(norm('继续编辑')), 'no guard when switching sections');
  // XSS 文本安全：输入含 HTML 的内容只作为 textarea 文本，不生成元素
  await b.type('nst-archive-editor', '<img src=x onerror=alert(1)> 正文');
  eq(b.byId('nst-archive-editor').props.value, '<img src=x onerror=alert(1)> 正文');
  eq(b.findAll(b.tree(), (n) => n.tag === 'img').length, 0, 'no HTML element injected from archive text');
  await b.type('nst-archive-editor', '体系：九品点灯人，晋升看点亮数');
  b.cleanup();
});

nodeTest('A2 档案保存：POST 仅含变化 section；成功用返回 archive 更新、清除 dirty 与 seeded 提示、显示已保存；失败保留草稿与错误可重试', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  await enterArchive(b);
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 1);
  // 编辑 3 个 section（worldview 修改、systems 新增、style 新增），其余不动
  await b.type('nst-archive-editor', '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目\n- 补：夜禁制度');
  await b.click(b.byId('nst-archive-tab-systems')); await b.flush();
  await b.type('nst-archive-editor', '体系：九品点灯人。');
  await b.click(b.byId('nst-archive-tab-style')); await b.flush();
  await b.type('nst-archive-editor', '文风：冷峻克制，白描为主。');
  await b.flush();
  assert(norm(b.text()).includes(norm('档案有未保存的更改')), 'archive dirty status shown');
  eq(b.byId('nst-archive-save').props.disabled, false, 'save archive enabled');
  // 保存失败：保留草稿 + role=alert + 可重试
  b.setNextPost(500, { ok: false, error: { code: 'ARCHIVE_UNREADABLE', message: '档案写入失败，请稍后重试' } });
  await b.click(b.byId('nst-archive-save')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/archive/save').length, 1, 'one archive save attempt');
  let at = norm(alertsText(b));
  assert(at.includes(norm('档案保存没有成功')) && at.includes(norm('档案写入失败，请稍后重试')) && at.includes(norm('已编辑的内容都还在')), 'archive save error shown: ' + at.slice(0, 200));
  eq(b.byId('nst-archive-editor').props.value, '文风：冷峻克制，白描为主。', 'draft retained after failure');
  eq(b.byId('nst-archive-save').props.disabled, false, 'save re-enabled after failure');
  assert(norm(b.text()).includes(norm('档案有未保存的更改')), 'still dirty after failure');
  assert(!b.stateObj.__archive || !b.stateObj.__archive.trial01, 'nothing written on failure');
  // 重试成功
  await b.click(b.byId('nst-archive-save')); await b.flush();
  const posts = postsTo(b, '/novel-studio/api/books/archive/save');
  eq(posts.length, 2, 'second manual attempt');
  const body = posts[1].body;
  eq(Object.keys(body).sort(), ['id', 'sections']);
  eq(body.id, 'trial01');
  eq(body.sections, {
    worldview: '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目\n- 补：夜禁制度',
    systems: '体系：九品点灯人。',
    style: '文风：冷峻克制，白描为主。',
  }, 'only changed sections submitted');
  eq(posts[1].headers, { 'content-type': 'application/json', 'x-novel-studio': '1' });
  eq(posts[1].credentials, 'same-origin');
  // 落库与 UI 状态
  eq(b.stateObj.__archive.trial01.seeded, false);
  eq(b.stateObj.__archive.trial01.archive.sections.systems, '体系：九品点灯人。');
  eq(b.stateObj.__archive.trial01.archive.sections.characters, '自动汇编的人物初稿：林夏 / 周行', 'unchanged seeded section preserved server-side');
  assert(!norm(b.text()).includes(norm('档案有未保存的更改')), 'dirty cleared after save');
  assert(norm(b.text()).includes(norm('档案已保存 · ')), 'saved status shown');
  eq(b.byId('nst-archive-save').props.disabled, true, 'save disabled after clean');
  eq(b.byId('nst-archive-editor').props.value, '文风：冷峻克制，白描为主。', 'editor keeps content');
  assert(!norm(b.text()).includes(norm('已从项目里的世界观/人物/大纲/文风/对标研究文件自动汇编初稿')), 'seeded notice cleared after save');
  assert(!norm(alertsText(b)).includes(norm('档案保存没有成功')), 'error cleared after success');
  // 切到人物：仍是自动初稿（未提交的键由 mock 保留原值）
  await b.click(b.byId('nst-archive-tab-characters'));
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的人物初稿：林夏 / 周行');
  // 未改动切回作品信息：无守卫
  await b.click(b.byId('nst-detail-subtab-info')); await b.flush();
  eq(b.byId('nst-detail-subtab-info').props['aria-selected'], 'true');
  assert(!norm(b.text()).includes(norm('创作档案还有未保存的修改')), 'no guard when archive clean');
  // 返回档案：数据仍在（不再 GET），内容保留
  await enterArchive(b);
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 1, 'archive still mounted; no second GET');
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的人物初稿：林夏 / 周行');
  b.cleanup();
});

nodeTest('A3 档案 dirty 切回「作品信息」需内联确认：继续编辑保留草稿；放弃后回作品信息且重进档案恢复已保存基线；不影响信息草稿', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  await enterArchive(b);
  await b.type('nst-archive-editor', '未保存的世界观修改');
  await b.flush();
  assert(norm(b.text()).includes(norm('有未保存的更改')), 'unsaved indicator in header');
  // 点作品信息 → 不被切走，出现 GuardBar
  await b.click(b.byId('nst-detail-subtab-info')); await b.flush();
  eq(b.byId('nst-detail-subtab-archive').props['aria-selected'], 'true', 'still on archive view under guard');
  const t = norm(b.text());
  assert(t.includes(norm('创作档案还有未保存的修改；切换回「作品信息」前，请先保存或放弃这些修改。')), 'archive->info guard text');
  eq(b.byId('nst-archive-editor').props.value, '未保存的世界观修改', 'draft kept behind guard');
  // 继续编辑 → 保留
  await b.click(b.button('继续编辑')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '未保存的世界观修改');
  assert(!norm(b.text()).includes(norm('创作档案还有未保存的修改；切换回「作品信息」前')), 'guard dismissed by 继续编辑');
  // 再次切作品信息 → 放弃更改并离开 → 回信息视图，草稿丢弃
  await b.click(b.byId('nst-detail-subtab-info')); await b.flush();
  await b.click(b.button('放弃更改并离开')); await b.flush();
  eq(b.byId('nst-detail-subtab-info').props['aria-selected'], 'true', 'now on info view');
  assert(norm(b.text()).includes(norm('更新计划')), 'info content visible after discard');
  assert(!norm(b.text()).includes('有未保存的更改'), 'clean after discarding archive');
  eq(postsTo(b, '/novel-studio/api/books/archive/save').length, 0, 'discard sends no POST');
  // 重新进入档案：显示已保存（seeded）基线，而非被放弃的草稿
  await enterArchive(b);
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目', 'discarded draft reset to saved baseline');
  assert(norm(b.text()).includes(norm('档案与已保存内容一致')), 'status clean');
  eq(b.byId('nst-archive-save').props.disabled, true);
  // 档案视图下「还原档案」按钮：编辑后还原
  await b.type('nst-archive-editor', '临时修改');
  await b.flush();
  eq(b.byId('nst-archive-reset').props.disabled, false);
  await b.click(b.byId('nst-archive-reset')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目');
  assert(!norm(b.text()).includes('档案有未保存的更改'), 'clean after archive reset');
  b.cleanup();
});

nodeTest('A4 档案 dirty 切顶层 tab / 返回书架：顶部守卫显示创作档案专属文案；继续编辑保留；放弃后卸载，重进重新 GET（未写盘）', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  await enterArchive(b);
  await b.type('nst-archive-editor', '尚未保存的档案草稿');
  await b.flush();
  await b.click(b.byId('nst-tab-models')); await b.flush();
  let t = norm(b.text());
  assert(t.includes(norm('切换到「模型设置」前，请先保存或放弃当前的创作档案修改。')), 'top tab guard text for archive dirty: ' + t.slice(-200));
  eq(b.byId('nst-archive-editor').props.value, '尚未保存的档案草稿', 'still on archive behind guard');
  await b.click(b.button('继续编辑')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '尚未保存的档案草稿', 'kept after 继续编辑');
  // 切平台账号 → 同样拦截
  await b.click(b.byId('nst-tab-accounts')); await b.flush();
  assert(norm(b.text()).includes(norm('切换到「平台账号」前，请先保存或放弃当前的创作档案修改。')), 'accounts tab guard text');
  await b.click(b.button('继续编辑')); await b.flush();
  // 返回书架 → 守卫 → 取消 → 继续编辑；再返回 → 放弃并离开
  await b.click(b.button('返回书架')); await b.flush();
  t = norm(b.text());
  assert(t.includes(norm('返回书架前，请先保存或放弃当前的创作档案修改。')), 'back guard text for archive dirty: ' + t.slice(-160));
  await b.click(b.button('继续编辑')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '尚未保存的档案草稿');
  await b.click(b.button('返回书架')); await b.flush();
  await b.click(b.button('放弃更改并离开')); await b.flush();
  assert(norm(b.text()).includes(norm('作品书架')) && norm(b.text()).includes(norm('查看详情')), 'back on shelf after discard');
  eq(postsTo(b, '/novel-studio/api/books/archive/save').length, 0, 'discard never saves archive');
  assert(!b.stateObj.__archive || !b.stateObj.__archive.trial01, 'server archive store untouched (no archive.json written)');
  // 重进详情：默认信息视图，archive 不请求直到再次切过去
  await openDetail(b);
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 1, 'no new GET until archive opened again');
  await enterArchive(b);
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 2, 'archive re-fetches after remount');
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目', 'discarded draft not persisted');
  b.cleanup();
});

nodeTest('A5 作品信息 dirty 时切到档案：信息草稿保留且顶部仍标未保存；两套 dirty 独立（可同时存在、分别保存/放弃）；顶部守卫合并提示', async () => {
  const b = boot(); await b.flush();
  await openDetail(b);
  // 信息草稿 dirty
  await b.type('trial01-pen', '信息草稿笔名');
  await b.flush();
  assert(norm(b.text()).includes('有未保存的更改'), 'info dirty');
  // 切到档案：无需确认（保留信息草稿）
  await enterArchive(b);
  eq(b.byId('nst-detail-subtab-archive').props['aria-selected'], 'true');
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目');
  assert(norm(b.text()).includes('有未保存的更改'), 'header still flags unsaved info draft');
  assert(!norm(b.text()).includes('档案有未保存的更改'), 'archive itself clean');
  // 仅信息 dirty：切顶层 tab → 作品信息守卫
  await b.click(b.byId('nst-tab-models')); await b.flush();
  assert(norm(b.text()).includes(norm('切换到「模型设置」前，请先保存或放弃当前作品的修改。')), 'info-only guard text');
  await b.click(b.button('继续编辑')); await b.flush();
  // 切回作品信息（档案 clean → 直接）→ 信息草稿仍在
  await b.click(b.byId('nst-detail-subtab-info')); await b.flush();
  eq(b.byId('trial01-pen').props.value, '信息草稿笔名', 'info draft retained');
  // 信息保存（只含 penName）→ clean
  await b.click(b.button('保存修改')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/save').length, 1);
  eq(postsTo(b, '/novel-studio/api/books/save')[0].body.patch, { penName: '信息草稿笔名' });
  assert(!norm(b.text()).includes('有未保存的更改'), 'clean after info save');
  // 两套同时 dirty
  await b.type('trial01-pen', '第二次信息草稿');
  await enterArchive(b);
  await b.type('nst-archive-editor', '第二次档案草稿');
  await b.flush();
  await b.click(b.button('返回书架')); await b.flush();
  let t = norm(b.text());
  assert(t.includes(norm('返回书架前，请先保存或放弃当前作品的修改与创作档案的未保存内容。')), 'combined guard text: ' + t.slice(-200));
  await b.click(b.button('继续编辑')); await b.flush();
  eq(b.byId('nst-archive-editor').props.value, '第二次档案草稿');
  // 单独保存档案：档案 dirty 清除，信息草稿仍 dirty
  await b.click(b.byId('nst-archive-save')); await b.flush();
  eq(postsTo(b, '/novel-studio/api/books/archive/save').length, 1);
  assert(!norm(b.text()).includes('档案有未保存的更改'), 'archive clean after archive save');
  assert(norm(b.text()).includes('有未保存的更改'), 'info draft still dirty');
  // 切回作品信息（档案 clean → 直接），信息草稿仍在
  await b.click(b.byId('nst-detail-subtab-info')); await b.flush();
  eq(b.byId('trial01-pen').props.value, '第二次信息草稿');
  // 信息保存 → 全清
  await b.click(b.button('保存修改')); await b.flush();
  assert(!norm(b.text()).includes('有未保存的更改'), 'both clean');
  eq(postsTo(b, '/novel-studio/api/books/save').slice(-1)[0].body.patch, { penName: '第二次信息草稿' });
  b.cleanup();
});

nodeTest('A6 档案加载失败可重试；旧后端 404 时显示兼容提示；新书空档案显示空编辑框与 placeholder（无 seeded 提示、不崩）', async () => {
  // 5xx 加载失败 → 重试成功
  const st = makeState();
  st.__archive = { trial01: { error: { status: 500, error: { code: 'ARCHIVE_UNREADABLE', message: '档案损坏，无法读取' } } } };
  const b = boot({ state: st }); await b.flush();
  await openDetail(b);
  await enterArchive(b);
  let t = norm(b.text());
  assert(t.includes(norm('无法读取创作档案')) && t.includes(norm('档案损坏，无法读取')), 'load error view shown: ' + t.slice(-240));
  eq(b.byId('nst-archive-retry').props.type, 'button');
  eq(b.maybeById('nst-archive-editor'), null, 'no editor in error state');
  assert(findAlert(b, '无法读取创作档案'), 'error view uses role=alert');
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 1);
  // 修复后重试
  delete st.__archive.trial01;
  await b.click(b.byId('nst-archive-retry')); await b.flush();
  eq(getsTo(b, '/novel-studio/api/books/archive').length, 2, 'retry GET again');
  eq(b.byId('nst-archive-editor').props.value, '自动汇编的世界观初稿：\n- 示例王朝 · 星灯格目');
  t = norm(b.text());
  assert(t.includes(norm('已从项目里的世界观/人物/大纲/文风/对标研究文件自动汇编初稿')) && !t.includes(norm('无法读取创作档案')), 'recovered after retry');
  b.cleanup();

  // 旧后端 404 → 兼容提示 + 重试；信息视图仍可用
  const st2 = makeState();
  st2.__archive = { trial01: { error: { status: 404, error: { code: 'NOT_FOUND', message: '接口不存在，请确认插件已正确安装并启用。' } } } };
  const c = boot({ state: st2 }); await c.flush();
  await openDetail(c);
  await enterArchive(c);
  const ct = norm(c.text());
  assert(ct.includes(norm('无法读取创作档案')) && ct.includes(norm('接口不存在，请确认插件已正确安装并启用。')) && ct.includes(norm('当前工坊服务可能尚未提供创作档案接口（旧版后端），请升级插件后重试。')), '404 legacy hint shown: ' + ct.slice(-260));
  eq(c.maybeById('nst-archive-editor'), null);
  // 切回作品信息（档案无脏）→ 正常显示
  await c.click(c.byId('nst-detail-subtab-info')); await c.flush();
  assert(norm(c.text()).includes(norm('更新计划')) && norm(c.text()).includes(norm('平台对齐信息')), 'info view still works when archive unsupported');
  c.cleanup();

  // 新书空档案（seeded:false，全部 section 为空）
  const st3 = makeState();
  const empty = {}; ['worldview', 'systems', 'characters', 'outline', 'chapters', 'style', 'ledger', 'research'].forEach((k) => { empty[k] = ''; });
  st3.__archive = { trial01: { seeded: false, archive: { schemaVersion: 1, id: 'trial01', updatedAt: '2026-12-21T10:00:00.000Z', sections: empty } } };
  const d = boot({ state: st3 }); await d.flush();
  await openDetail(d);
  await enterArchive(d);
  eq(d.byId('nst-archive-editor').props.value, '', 'empty archive shows empty editor');
  assert(norm(d.byId('nst-archive-editor').props.placeholder).includes(norm('写下这个世界的基本规则、地理与势力格局、关键历史与禁忌')), 'placeholder shown for empty book');
  assert(!norm(d.text()).includes(norm('已从项目里的世界观/人物/大纲/文风/对标研究文件自动汇编初稿')), 'no seeded notice for empty archive');
  assert(!norm(d.text()).includes('档案有未保存的更改'), 'empty archive clean');
  eq(norm(d.text()).includes(norm('全部 8 个分区 · 共 0 字')), true, 'total chars 0');
  // 空书逐 section 都为空，占位文案可切换；输入后才可保存
  await d.click(d.byId('nst-archive-tab-research')); await d.flush();
  assert(norm(d.byId('nst-archive-editor').props.placeholder).includes(norm('母本题材引擎、节奏、卖点，以及不可迁移的原创红线')), 'research placeholder');
  eq(d.byId('nst-archive-save').props.disabled, true);
  await d.type('nst-archive-editor', '# 对标研究\n- 母本：《长夜观星录（虚构夹具）》');
  await d.flush();
  eq(d.byId('nst-archive-save').props.disabled, false);
  await d.click(d.byId('nst-archive-save')); await d.flush();
  eq(postsTo(d, '/novel-studio/api/books/archive/save')[0].body, { id: 'trial01', sections: { research: '# 对标研究\n- 母本：《长夜观星录（虚构夹具）》' } }, 'only research submitted for empty book');
  eq(d.stateObj.__archive.trial01.archive.sections.research, '# 对标研究\n- 母本：《长夜观星录（虚构夹具）》');
  assert(!norm(d.text()).includes('档案有未保存的更改'), 'clean after saving empty-book archive');
  d.cleanup();
});


