// =====================================================================
// UI 回归测试：平台账号一体化「番茄小说账号工作台」（AccountHub）
// 预期行为：
//   唯一纹章抬头 + 唯一页级 h2「平台账号」+ 双状态栏（专用通道 / 登录备忘）+ 关系句；
//   二级标签默认「番茄通道」；两个内嵌视图始终同时挂载、仅 hidden 切换；
//   业务红线（只读 GET / ack 勾选 / 发布双确认 / 轮询 / 诚实文案）零回退。
//
// 运行方式（零第三方依赖，Node >= 22）：
//   node --test tests/ui-accounts-fanqie.test.mjs
//
// 做法：vm 载入真实 client.js + 自写迷你 React 渲染器 + 假 fetch（合成夹具）。
// 不启动浏览器、不访问真实 /novel-studio 接口、不写任何真实数据；
// 所有网络调用都走本文件注入的假 fetch，调用记录全部可断言。
// =====================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(__dirname, '..');
const CLIENT_PATH = path.join(PLUGIN_DIR, 'client.js');
const API = '/novel-studio/api';

// ---------------------------------------------------------------------
// 迷你 React（与第七轮独立验证 harness 同设计：实例按路径复用、
// hooks 按槽位、effect 延迟执行、卸载清理；已在多轮 98/99、50/50 中实证）
// ---------------------------------------------------------------------
function createMini() {
  const cur = { inst: null };
  const depsEqual = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  };
  const React = {
    createElement(type, props, ...children) {
      const p = props ? { ...props } : {};
      if (children.length === 1) p.children = children[0];
      else if (children.length > 1) p.children = children;
      return { type, props: p };
    },
    useState(init) {
      const inst = cur.inst;
      const i = inst.idx++;
      if (!(i in inst.hooks)) inst.hooks[i] = { state: typeof init === 'function' ? init() : init };
      const hk = inst.hooks[i];
      return [hk.state, (v) => {
        const nv = typeof v === 'function' ? v(hk.state) : v;
        if (!Object.is(nv, hk.state)) { hk.state = nv; schedule(); }
      }];
    },
    useRef(init) {
      const inst = cur.inst;
      const i = inst.idx++;
      if (!(i in inst.hooks)) inst.hooks[i] = { current: init };
      return inst.hooks[i];
    },
    useMemo(fn, deps) {
      const inst = cur.inst;
      const i = inst.idx++;
      const prev = inst.hooks[i];
      if (!prev || !depsEqual(prev.deps, deps)) inst.hooks[i] = { deps, value: fn() };
      return inst.hooks[i].value;
    },
    useEffect(fn, deps) {
      const inst = cur.inst;
      const i = inst.idx++;
      const prev = inst.hooks[i];
      if (!prev) {
        inst.hooks[i] = { deps, create: fn, cleanup: null, pending: true };
        inst.pending.push(i);
      } else if (!depsEqual(prev.deps, deps)) {
        prev.deps = deps; // 真实 React 语义：依赖变更后记录新依赖，下次渲染才能正确比对
        prev.create = fn;
        prev.pending = true;
        inst.pending.push(i);
      }
    },
  };

  const instances = new Map();
  let rootTree = null;
  let rootVNode = null;
  let dirty = false;
  let flushing = false;
  let doc = null; // 由 harness 注入：用于 id 注册表与 focus 追踪

  function schedule() {
    dirty = true;
    if (!flushing) { flushing = true; queueMicrotask(flush); }
  }
  function cleanupInst(inst) {
    for (const hk of inst.hooks) {
      if (hk && typeof hk.cleanup === 'function') {
        try { hk.cleanup(); } catch { /* ignore */ }
        hk.cleanup = null;
      }
    }
  }
  function walk(v, p, visited) {
    if (v === null || v === undefined || v === false || v === true) return null;
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    if (Array.isArray(v)) {
      const out = [];
      v.forEach((c, i) => {
        const key = c && c.props && c.props.key !== undefined ? 'k' + c.props.key : 'i' + i;
        const r = walk(c, p + '/' + key, visited);
        if (r !== null) out.push(r);
      });
      return out;
    }
    if (typeof v.type === 'string') {
      const children = walk(v.props.children, p + '/_', visited);
      const props = { ...v.props };
      delete props.children;
      const node = {
        tag: v.type,
        props,
        children: (Array.isArray(children) ? children : (children === null ? [] : [children])).flat(Infinity),
      };
      if (props.id && doc) {
        node.focus = () => { doc.lastFocused = props.id; };
        doc.registry[props.id] = node;
      }
      return node;
    }
    if (typeof v.type === 'function') {
      let inst = instances.get(p);
      if (!inst || inst.type !== v.type) {
        if (inst) cleanupInst(inst);
        inst = { type: v.type, hooks: [], idx: 0, pending: [], path: p };
        instances.set(p, inst);
      }
      if (v.props && v.props.ref && typeof v.props.ref === 'object') {
        v.props.ref.current = { focus() { }, scrollIntoView() { } };
      }
      cur.inst = inst;
      inst.idx = 0;
      const out = v.type(v.props || {});
      cur.inst = null;
      visited.add(inst);
      const children = walk(out, p + '/_', visited);
      return {
        tag: v.type.name || 'Component',
        props: { },
        children: (Array.isArray(children) ? children : (children === null ? [] : [children])).flat(Infinity),
        _inst: inst,
      };
    }
    throw new Error('bad vnode type: ' + String(v && v.type));
  }
  function runEffects() {
    for (const inst of instances.values()) {
      if (!inst.pending.length) continue;
      const q = inst.pending.splice(0, inst.pending.length);
      for (const i of q) {
        const hk = inst.hooks[i];
        if (!hk || !hk.pending) continue;
        hk.pending = false;
        if (typeof hk.cleanup === 'function') {
          try { hk.cleanup(); } catch { /* ignore */ }
          hk.cleanup = null;
        }
        cur.inst = inst;
        try {
          const c = hk.create();
          hk.cleanup = typeof c === 'function' ? c : null;
        } finally { cur.inst = null; }
      }
    }
  }
  function flush() {
    let guard = 0;
    while (dirty && guard++ < 60) {
      dirty = false;
      const visited = new Set();
      rootTree = walk(rootVNode, 'root', visited);
      for (const [p, inst] of [...instances.entries()]) {
        if (!visited.has(inst)) { cleanupInst(inst); instances.delete(p); }
      }
      runEffects();
    }
    flushing = false;
  }
  return {
    React,
    mount(vnode) { rootVNode = vnode; dirty = true; flush(); },
    unmount() {
      for (const inst of instances.values()) cleanupInst(inst);
      instances.clear();
      rootTree = null;
      rootVNode = null;
    },
    schedule,
    get tree() { return rootTree; },
    setDoc(d) { doc = d; },
  };
}

// ---------------------------------------------------------------------
// 合成夹具（全部虚构数据；不含任何真实凭据 / 真实书目）
// ---------------------------------------------------------------------
const BOOK_TITLE = '星灯照夜';
const BOOK_ID = '7700123456789012345';

function modelFeatureFixture() {
  const models = [
    { id: 'local-strata', name: '本地 Strata', kind: 'local', provider: 'qwen4-35b-a3b-balanced', model: 'qwen4-35b-a3b-balanced', note: '', enabled: true, builtin: true },
    { id: 'api-main', name: '主模型 API', kind: 'api', provider: 'qwen', model: 'deepseek-v4.1-flash-1214', note: '', enabled: true, builtin: true },
    { id: 'api-flash-1017', name: 'DeepSeek-V4.1-Flash-1017', kind: 'api', provider: 'qwen', model: 'deepseek-v4.1-flash-1017', note: 'API 备选 · 与主模型同源 provider qwen', enabled: true, builtin: true },
  ];
  const assignments = {
    C01: { modelId: 'local-strata', backupModelId: '' },
    C02: { modelId: 'api-main', backupModelId: '' },
  };
  return {
    modelSettings: { updatedAt: '2026-12-20T08:00:00.000Z', models, assignments },
    modelRoleCatalog: [
      { id: 'C01', dept: '内容组', name: '主笔', duty: '撰写正文' },
      { id: 'C02', dept: '内容组', name: '润色师', duty: '润色文字' },
    ],
    modelDefaults: { updatedAt: '2026-12-01T00:00:00.000Z', models, assignments },
  };
}

function baseState(over) {
  return Object.assign({
    books: [{
      id: 'trial01',
      title: BOOK_TITLE,
      penName: '夜巡',
      status: '试写',
      genreTags: ['悬疑'],
      synopsis: '一段用于测试的虚构故事简介，与任何真实作品无关。（合成夹具）',
      progress: { writtenChapters: 3, wordCount: null, note: '' },
      referenceBooks: [],
      uploadPlatforms: [{ platformId: 'fanqie', platformName: '番茄小说', role: 'primary', status: 'planned', bookId: '', url: '', loginRequired: true }],
    }],
    platforms: [{ id: 'fanqie', name: '番茄小说', loginUrl: 'https://fanqienovel.com/writer/zone/', credentialKinds: ['password', 'token', 'session'] }],
    accounts: [],
    vaultAvailable: true,
  }, modelFeatureFixture(), over || { });
}

function credAccount(over) {
  return Object.assign({
    platformId: 'fanqie',
    accountMasked: '•••• 1234',
    credentialKind: 'password',
    status: 'pending_verification',
    note: '',
    updatedAt: '2026-12-20T09:00:00.000Z',
    hasCredential: true,
  }, over || { });
}

function chan(over) {
  return Object.assign({
    available: true,
    state: 'unknown',
    reasonCode: '',
    checkedAt: '',
    browser: { found: true, name: 'Google Chrome', path: 'C:\\FakeProfile\\chrome.exe' },
    profileConfigured: false,
    sessionOpen: false,
    writeCapabilities: { draft: false, publish: false },
    notice: '',
    loginUrl: 'https://fanqienovel.com/main/writer/?enter_from=author_zone',
  }, over || { });
}

function pub(over) {
  return Object.assign({
    boundBooks: [{ projectId: 'trial01', title: BOOK_TITLE, platformBookId: BOOK_ID, platformName: '番茄小说' }],
    candidates: [{
      projectId: 'trial01',
      relativePath: 'drafts-human/ch004-v1.md',
      fileName: 'ch004-v1.md',
      chapterNumber: 4,
      mtime: '2026-12-20T10:00:00.000Z',
      size: 2048,
    }],
    activeJobId: '',
    jobs: [],
  }, over || { });
}

// ---------------------------------------------------------------------
// boot：vm 载入真实 client.js + 假 fetch 合成后端 + 迷你 React 挂载
// ---------------------------------------------------------------------
function boot(opts) {
  const o = opts || { };
  const calls = [];
  const srv = {
    stateFixture: o.state || baseState({ }),
    channel: o.channel || null,          // GET /fanqie/status 返回的 channel
    publish: o.publish || null,          // GET /fanqie/publish/status 的默认返回
    publishQueue: [],                    // 预定的后续 publish/status 响应（轮询转态用）
    statusError: !!o.statusError,        // 拦截 GET /fanqie/status → 500（故障隔离用）
    pubStatusError: !!o.pubStatusError,  // 拦截 GET /fanqie/publish/status → 500（故障隔离用）
    captured: null,
  };

  function reply(rec, status, data) {
    rec.status = status;
    return { ok: status >= 200 && status < 300, status, json: async () => data };
  }

  async function fakeFetch(url, init) {
    const options = init || { };
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    const rec = { method, url, body };
    calls.push(rec);
    if (url === API + '/state') return reply(rec, 200, Object.assign({ ok: true }, srv.stateFixture));
    if (url === API + '/fanqie/status') {
      if (srv.statusError) return reply(rec, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: '工坊服务暂时不可用，请稍后重试。' } });
      return reply(rec, 200, { ok: true, channel: srv.channel });
    }
    if (url === API + '/fanqie/publish/status') {
      if (srv.pubStatusError) return reply(rec, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: '工坊服务暂时不可用，请稍后重试。' } });
      const queued = srv.publishQueue.length ? srv.publishQueue.shift() : null;
      const data = queued || {
        ok: true,
        boundBooks: srv.publish ? srv.publish.boundBooks : [],
        candidates: srv.publish ? srv.publish.candidates : [],
        activeJobId: srv.publish ? srv.publish.activeJobId : '',
        jobs: srv.publish ? srv.publish.jobs : [],
      };
      return reply(rec, 200, data);
    }
    if (url === API + '/fanqie/login/open' && method === 'POST') {
      if (!body || body.platformId !== 'fanqie' || body.acknowledge !== true) {
        return reply(rec, 400, { ok: false, error: { code: 'VALIDATION_ERROR', message: '需要 acknowledge:true' } });
      }
      srv.channel = Object.assign({ }, srv.channel || chan({ }), {
        state: 'not_logged_in', sessionOpen: true, profileConfigured: true,
        checkedAt: new Date().toISOString(),
      });
      return reply(rec, 200, { ok: true, launched: true, alreadyOpen: false, channel: srv.channel });
    }
    if (url === API + '/fanqie/probe' && method === 'POST') {
      srv.channel = Object.assign({ }, srv.channel || chan({ }), {
        state: 'logged_in', sessionOpen: true, profileConfigured: true,
        reasonCode: 'AUTHOR_CONSOLE_MARKERS', checkedAt: new Date().toISOString(),
      });
      return reply(rec, 200, { ok: true, channel: srv.channel });
    }
    if (url === API + '/fanqie/publish/chapter' && method === 'POST') {
      const job = {
        id: 'job-synthetic-1',
        projectId: body.projectId,
        platformBookId: BOOK_ID,
        number: body.number,
        title: body.title,
        sourceMd: body.sourceMd,
        aiDeclaration: body.aiDeclaration,
        confirm: body.confirm,
        status: 'running',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      srv.publishActiveJob = job;
      srv.publish = {
        boundBooks: srv.publish ? srv.publish.boundBooks : [],
        candidates: [],
        activeJobId: job.id,
        jobs: [job],
      };
      return reply(rec, 202, { ok: true, job });
    }
    if (url === API + '/accounts/save' && method === 'POST') {
      const marking = !!(body && body.status === 'user_confirmed');
      const acc = {
        platformId: body.platformId,
        accountMasked: body.accountLabel ? '•••• ' + String(body.accountLabel).slice(-4) : '•••• 1234',
        credentialKind: body.credentialKind || 'password',
        status: marking ? 'user_confirmed' : 'pending_verification',
        note: body.note || '',
        updatedAt: new Date().toISOString(),
        hasCredential: true,
      };
      srv.stateFixture.accounts = [acc];
      return reply(rec, 200, { ok: true, account: acc });
    }
    if (url === API + '/accounts/clear' && method === 'POST') {
      const acc = {
        platformId: body.platformId,
        status: 'unconfigured',
        hasCredential: false,
        note: '',
        updatedAt: new Date().toISOString(),
      };
      srv.stateFixture.accounts = [acc];
      return reply(rec, 200, { ok: true, account: acc });
    }
    return reply(rec, 404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } });
  }

  const styleTags = [];
  const doc = {
    registry: { },
    lastFocused: null,
    createElement(tag) {
      return {
        tag, attrs: { }, textContent: '', removed: false,
        setAttribute(k, v) { this.attrs[k] = v; },
        remove() { this.removed = true; },
      };
    },
    head: { appendChild(el) { styleTags.push(el); } },
    getElementById(id) { return doc.registry[id] || null; },
  };
  const win = {
    __ModuleLoader__: { load(reg) { srv.captured = reg; } },
    getSelection() { return null; },
    addEventListener() { },
    removeEventListener() { },
  };
  const sandbox = {
    window: win, document: doc, console,
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    fetch: fakeFetch, URL, TextEncoder, TextDecoder,
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(CLIENT_PATH, 'utf8'), sandbox, { filename: 'client.js' });

  const mini = createMini();
  mini.setDoc(doc);
  const required = [];
  const plugin = srv.captured.factory((name) => {
    required.push(name);
    if (name === 'react') return mini.React;
    throw new Error('unexpected require: ' + name);
  });
  let slotComp = null;
  plugin.apply({
    effect(fn) { return fn(); },
    slots: {
      inject(name, fn) {
        const reg = fn();
        if (name === 'main') slotComp = reg.Comp;
        return () => { };
      },
      register(opts2, Comp) { return { opts: opts2, Comp }; },
    },
  });
  mini.mount(mini.React.createElement(slotComp, { }));
  return { mini, doc, srv, calls, required, styleTags };
}

// ---------------------------------------------------------------------
// 树查询与交互辅助
// ---------------------------------------------------------------------
function textOf(node) {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
}
function allNodes(tree) {
  const out = [];
  (function rec(n) {
    if (n === null || n === undefined || n === false || n === true) return;
    if (typeof n === 'string' || typeof n === 'number') return;
    if (Array.isArray(n)) { n.forEach(rec); return; }
    out.push(n);
    (n.children || []).forEach(rec);
  })(tree);
  return out;
}
function byId(tree, id) {
  return allNodes(tree).find((n) => n.props && n.props.id === id) || null;
}
function byClass(tree, cls) {
  return allNodes(tree).filter((n) => n.props && typeof n.props.className === 'string' && n.props.className.split(/\s+/).includes(cls));
}
function findButton(tree, label) {
  return allNodes(tree).find((n) => n.tag === 'button' && textOf(n).includes(label)) || null;
}
function click(node, what) {
  assert.ok(node, 'click target missing: ' + (what || ''));
  assert.equal(typeof node.props.onClick, 'function', 'no onClick: ' + (what || textOf(node).slice(0, 40)));
  node.props.onClick({ target: { closest: () => null }, stopPropagation() { }, preventDefault() { } });
}
function change(node, value, what) {
  assert.ok(node, 'change target missing: ' + (what || ''));
  node.props.onChange({ target: { value } });
}
function check(node, checked, what) {
  assert.ok(node, 'checkbox missing: ' + (what || ''));
  node.props.onChange({ target: { checked } });
}
function callsTo(calls, method, pathPart) {
  return calls.filter((c) => c.method === method && c.url.includes(pathPart));
}
async function settle(h, rounds, gapMs) {
  const r = rounds || 18;
  const g = gapMs || 12;
  for (let i = 0; i < r; i++) {
    await new Promise((res) => setTimeout(res, g));
    h.mini.schedule();
  }
}
async function waitFor(fn, timeoutMs, stepMs) {
  const t0 = Date.now();
  const limit = timeoutMs || 4000;
  const step = stepMs || 25;
  while (Date.now() - t0 < limit) {
    if (fn()) return true;
    await new Promise((res) => setTimeout(res, step));
  }
  return false;
}
async function bootOnAccounts(opts) {
  const h = boot(opts);
  await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
  await settle(h);
  click(byId(h.mini.tree, 'nst-tab-accounts'), 'accounts tab');
  await settle(h, 24);
  return h;
}

// ---------------------------------------------------------------------
// 第九轮专用辅助：账号工作台（AccountHub）二级标签 / panel / ARIA 扫描
// ---------------------------------------------------------------------
function hubTab(tree, view) {
  return byId(tree, 'nst-hub-tab-' + view);
}
function hubPanel(tree, view) {
  return byId(tree, 'nst-hub-panel-' + view);
}
function hubSelected(tree) {
  return byClass(tree, 'nst-hub-tab').filter((n) => n.props && n.props['aria-selected'] === 'true').map((n) => n.props.id);
}
function visibleHubPanels(tree) {
  return byClass(tree, 'nst-hub-panel').filter((n) => !n.props.hidden);
}
function pressHub(h, id, key) {
  const btn = byId(h.mini.tree, id);
  assert.ok(btn, 'hub tab 不存在：' + id);
  btn.props.onKeyDown({ key, preventDefault() { }, stopPropagation() { } });
  h.mini.schedule();
}
async function hubSwitch(h, view) {
  click(hubTab(h.mini.tree, view), 'hub → ' + view);
  await settle(h);
}
// aria-labelledby 全部必须有对应 id 元素；aria-controls 除非显式 aria-expanded=false（折叠披露），否则必须存在
function ariaSweep(tree) {
  const nodes = allNodes(tree);
  const ids = new Set(nodes.filter((n) => n.props && n.props.id).map((n) => n.props.id));
  const problems = [];
  for (const n of nodes) {
    const p = n.props || { };
    if (p['aria-labelledby'] && !ids.has(p['aria-labelledby'])) problems.push('labelledby→' + p['aria-labelledby']);
    if (p['aria-controls'] && p['aria-expanded'] !== 'false' && !ids.has(p['aria-controls'])) problems.push('controls→' + p['aria-controls']);
  }
  assert.deepEqual(problems, [], 'ARIA 引用悬空：' + problems.join(', '));
}
// 收集全树字符串 prop 值里包含 secret 的节点（验证明文凭证只存在于密码框 value）
function findSecretHits(tree, secret) {
  const hits = [];
  const visit = (v) => {
    if (!v || typeof v !== 'object' || !v.props) return;
    for (const k of Object.keys(v.props)) {
      const val = v.props[k];
      if (typeof val === 'string' && val.includes(secret)) hits.push({ id: v.props.id || '', key: k });
    }
    const kids = Array.isArray(v.children) ? v.children : (v.children !== undefined ? [v.children] : []);
    for (const c of kids) visit(c);
  };
  visit(tree);
  return hits;
}

// =====================================================================
// (a) 顶层页签结构：仍是 3 个，绝不恢复「番茄通道」顶层页签
// =====================================================================
test('a) tablist 精确 3 个页签，无「番茄通道」页签，顺序/文案/aria-selected/roving tabIndex 正确', async () => {
  const h = boot({ state: baseState({ }) });
  try {
    await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
    await settle(h);
    const tree = h.mini.tree;
    const tabs = allNodes(tree).filter((n) => n.tag === 'button' && n.props && n.props.role === 'tab');
    assert.equal(tabs.length, 3, 'tablist 应恰好 3 个 tab');
    assert.deepEqual(tabs.map((t) => t.props.id), ['nst-tab-books', 'nst-tab-models', 'nst-tab-accounts']);
    for (const [t, label] of [[tabs[0], '作品书架'], [tabs[1], '模型设置'], [tabs[2], '平台账号']]) {
      assert.ok(textOf(t).includes(label), 'tab 文案应包含 ' + label + '，实际：' + textOf(t));
    }
    // 全树无 nst-tab-fanqie；tablist 容器内无「番茄通道」文字
    assert.equal(allNodes(tree).filter((n) => n.props && n.props.id === 'nst-tab-fanqie').length, 0, '不应存在 nst-tab-fanqie');
    const tablist = byClass(tree, 'nst-tabs')[0];
    assert.ok(tablist, 'nst-tabs 容器存在');
    assert.ok(!textOf(tablist).includes('番茄通道'), 'tablist 中不应出现「番茄通道」');
    assert.ok(!textOf(tree).includes('番茄通道'), '书架页默认视图不含番茄通道文案');
    // 初始 books 激活：aria-selected 与 roving tabIndex
    assert.deepEqual(tabs.map((t) => t.props['aria-selected']), ['true', 'false', 'false']);
    assert.deepEqual(tabs.map((t) => t.props.tabIndex), [0, -1, -1]);
    // tabpanel aria-labelledby 跟随当前页签
    const panel = byId(tree, 'nst-tabpanel');
    assert.ok(panel);
    assert.equal(panel.props['aria-labelledby'], 'nst-tab-books');
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (b) 顶层方向键在 3 页签循环且焦点正确
// =====================================================================
test('b) 左右方向键在 3 个页签间循环，roving tabIndex 与焦点跟随', async () => {
  const h = boot({ state: baseState({ }) });
  try {
    await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
    await settle(h);
    const press = (fromId, key) => {
      const btn = byId(h.mini.tree, fromId);
      assert.ok(btn, 'tab button missing: ' + fromId);
      btn.props.onKeyDown({ key, preventDefault() { }, stopPropagation() { } });
      h.mini.schedule();
    };
    // 只统计顶层页签（nst-tab-*）：第九轮起 accounts 页签内会挂载 AccountHub，
    // 其二级标签同样是 role='tab'，不能计入顶层页签的选中态统计。
    const selected = () => allNodes(h.mini.tree)
      .filter((n) => n.tag === 'button' && n.props && n.props.role === 'tab')
      .filter((n) => n.props.id && n.props.id.startsWith('nst-tab-'))
      .filter((n) => n.props['aria-selected'] === 'true')
      .map((n) => n.props.id);

    press('nst-tab-books', 'ArrowRight');
    await settle(h);
    assert.deepEqual(selected(), ['nst-tab-models']);
    assert.equal(byId(h.mini.tree, 'nst-tab-models').props.tabIndex, 0);
    assert.equal(byId(h.mini.tree, 'nst-tab-books').props.tabIndex, -1);
    assert.equal(h.doc.lastFocused, 'nst-tab-models', '焦点应移到模型设置');

    press('nst-tab-models', 'ArrowRight');
    await settle(h);
    assert.deepEqual(selected(), ['nst-tab-accounts']);
    assert.equal(h.doc.lastFocused, 'nst-tab-accounts', '焦点应移到平台账号');

    // accounts 再向右：循环回 books（没有第 4 个页签可去）
    press('nst-tab-accounts', 'ArrowRight');
    await settle(h);
    assert.deepEqual(selected(), ['nst-tab-books']);
    assert.equal(h.doc.lastFocused, 'nst-tab-books');

    // books 向左：循环到 accounts
    press('nst-tab-books', 'ArrowLeft');
    await settle(h);
    assert.deepEqual(selected(), ['nst-tab-accounts']);
    assert.equal(h.doc.lastFocused, 'nst-tab-accounts');

    // 其它按键不切换页签
    press('nst-tab-accounts', 'Enter');
    await settle(h);
    assert.deepEqual(selected(), ['nst-tab-accounts']);
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (c) 账号工作台结构：唯一 h2/h3/纹章、r8 堆叠残留清零、双状态栏抬头、
//     默认「番茄通道」且仅一个可见 panel、ARIA 成对无悬空
// =====================================================================
test('c) 账号工作台：唯一页级 h2「平台账号」与 h3「番茄小说」、唯一纹章、双状态栏抬头、默认「番茄通道」且仅一个可见 panel', async () => {
  const h = await bootOnAccounts({
    state: baseState({
      accounts: [credAccount()],
      fanqieChannel: chan({ state: 'window_closed' }),
      fanqiePublish: pub({ candidates: [], jobs: [] }),
    }),
  });
  try {
    const tree = h.mini.tree;
    const panel = byId(tree, 'nst-tabpanel');
    assert.ok(panel, 'tabpanel 存在');
    assert.equal(panel.props['aria-labelledby'], 'nst-tab-accounts');

    // —— 标题唯一性：全树恰好一个 h2「平台账号」；不得再有第二个页级标题 ——
    const h2s = allNodes(tree).filter((n) => n.tag === 'h2');
    assert.equal(h2s.length, 1, '全树应恰好一个 h2，实际 ' + h2s.length);
    assert.equal(h2s[0].props.id, 'nst-sec-accounts');
    assert.ok(textOf(h2s[0]).includes('平台账号'));
    assert.ok(!textOf(tree).includes('番茄小说 · 作家后台通道'), '旧英雄卡大标题不得复现');
    const h3s = allNodes(tree).filter((n) => n.tag === 'h3');
    assert.equal(h3s.length, 1, 'accounts 视图应恰好一个 h3（番茄小说），实际 ' + h3s.length);
    assert.ok(textOf(h3s[0]).includes('番茄小说'));

    // —— 唯一纹章：accounts 视图内恰好一枚 .nst-plat-emblem（抬头） ——
    assert.equal(byClass(tree, 'nst-plat-emblem').length, 1, '纹章应唯一一枚');

    // —— r8 堆叠版残留全部移除 ——
    assert.equal(byClass(tree, 'nst-accounts-merge').length, 0, '不得保留 .nst-accounts-merge 合并容器');
    assert.equal(byClass(tree, 'nst-fq-hero').length, 0, '渐变英雄卡必须移除');
    assert.equal(byClass(tree, 'nst-fq-emblem').length, 0, '第二枚纹章必须移除');
    assert.equal(byClass(tree, 'nst-fq-kicker').length, 0, '眉标不得再作为徽章出现');
    assert.equal(allNodes(panel).filter((n) => n.tag === 'section' && n.props && n.props['aria-labelledby'] === 'nst-sec-fanqie').length, 0, 'nst-sec-fanqie 锚点已随页级标题移除');

    // —— 外壳与抬头 ——
    const shell = byClass(tree, 'nst-hub-shell');
    assert.equal(shell.length, 1, '应存在唯一的 .nst-hub-shell 外壳');
    const pt = textOf(shell[0]);
    for (const s of [
      'Fanqie Channel', '作家后台专用通道', '番茄小说',
      '同一个番茄账号，两种用法：专用窗口用来登录作家后台、发布新章节；加密备忘只在本机替你记住登录信息。',
      '专用通道', '登录备忘',
      '登录态只在专用 Chrome profile；插件只读检测，不读取 Cookie。',
      '仅本机加密保存；「已标记本人登录」是你自己的确认，插件未验证。',
      '两组登录态各自独立、互不相通：清除任意一边都不影响另一边；加密备忘只供你自己查阅，不会被专用窗口使用、自动填入或用于自动登录。',
    ]) {
      assert.ok(pt.includes(s), '抬头缺少：' + s);
    }
    // 双状态栏同时亮出：通道=window_closed 映射、备忘=pending_verification 短标签
    assert.ok(pt.includes('登录窗口已关闭'), '通道 Badge 应映射 FANQIE_STATE_META');
    assert.ok(pt.includes('已保存 · 待验证'), '备忘 Badge 应使用短标签映射');

    // —— 二级标签与 panel 的 ARIA 成对、id 唯一、roving tabIndex ——
    const tabs = byClass(tree, 'nst-hub-tabs');
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].props.role, 'tablist');
    assert.equal(tabs[0].props['aria-label'], '番茄账号视图');
    const tChannel = hubTab(tree, 'channel');
    const tMemo = hubTab(tree, 'memo');
    assert.ok(tChannel && tMemo, '两个二级标签都存在');
    assert.equal(tChannel.props.role, 'tab');
    assert.equal(tMemo.props.role, 'tab');
    assert.equal(tChannel.props['aria-controls'], 'nst-hub-panel-channel');
    assert.equal(tMemo.props['aria-controls'], 'nst-hub-panel-memo');
    const pChannel = hubPanel(tree, 'channel');
    const pMemo = hubPanel(tree, 'memo');
    assert.ok(pChannel && pMemo, '两个二级 panel 都存在于 DOM（始终同时挂载）');
    assert.equal(pChannel.props['aria-labelledby'], 'nst-hub-tab-channel');
    assert.equal(pMemo.props['aria-labelledby'], 'nst-hub-tab-memo');
    assert.equal(pChannel.props.role, 'tabpanel');
    assert.equal(pMemo.props.role, 'tabpanel');
    assert.equal(tChannel.props.tabIndex, 0, '默认选中的「番茄通道」 tabIndex=0');
    assert.equal(tMemo.props.tabIndex, -1);
    assert.deepEqual(hubSelected(tree), ['nst-hub-tab-channel'], '默认激活「番茄通道」');

    // —— 仅一个可见 panel：通道可见、备忘 hidden；备忘视图虽隐藏但已挂载 ——
    assert.ok(!pChannel.props.hidden, '默认「番茄通道」panel 不应 hidden');
    assert.equal(pMemo.props.hidden, true, '「登录备忘」panel 应 hidden');
    assert.equal(visibleHubPanels(tree).length, 1, '同时可见的二级 panel 应恰好 1 个');
    assert.ok(byId(tree, 'nst-acct-fanqie-note'), '备忘表单应已挂载（hidden 不卸载）');
    assert.ok(byId(tree, 'nst-fq-open'), '通道视图应已挂载');

    // —— 通道视图内容（statusband 替代英雄卡，诚实口径保留） ——
    const ct = textOf(pChannel);
    for (const s of [
      '专用通道状态', '登录窗口已关闭', '写入能力仅开放：自动发布新章节并提交审核',
      '通道操作', '所有动作都需要你手动点击：进入本页不会自动打开浏览器，也不会自动发送任何写请求。',
      '打开番茄登录窗口', '检测登录状态', '关闭登录窗口', '清除登录状态', '刷新状态',
      '新手指引', '四步完成专用登录', '上传与发布 · 自动发布新章节', '仅提交审核', '刷新发布状态',
      '登录安全说明', '不读取、不导出、不保存 Cookie',
    ]) {
      assert.ok(ct.includes(s), '通道视图缺少：' + s);
    }
    const band = byClass(tree, 'nst-fq-statusband');
    assert.equal(band.length, 1, '应存在唯一状态带');
    assert.equal(band[0].props['data-state'], 'window_closed');
    assert.equal(band[0].props['aria-labelledby'], 'nst-fq-title');
    assert.ok(byId(tree, 'nst-fq-title'), '状态带 h4 锚点存在');
    const fqSec = allNodes(tree).find((n) => n.tag === 'section' && n.props && n.props['aria-label'] === '番茄通道内容');
    assert.ok(fqSec, 'FanqiePanel 内嵌 section 应以 aria-label 标识');
    assert.ok(!fqSec.props['aria-labelledby'], '内嵌 FanqiePanel 不得引用已移除的页级锚点');

    // —— 备忘视图内容（embedded：无页级头，vault strip/表单/引导都在） ——
    const mt = textOf(pMemo);
    for (const s of ['已加密保存在本机', '保存登录信息', '标记本人已登录', '清除已保存凭据', '刷新状态', '官网登录引导', '打开番茄作家专区', '接口从不返回明文，密码框永不回填']) {
      assert.ok(mt.includes(s), '备忘视图缺少：' + s);
    }
    const memoSec = allNodes(tree).find((n) => n.tag === 'section' && n.props && n.props['aria-label'] === '登录备忘视图');
    assert.ok(memoSec, 'AccountsPanel 内嵌 section 应以 aria-label 标识');
    assert.ok(!memoSec.props['aria-labelledby'], 'embedded 备忘 section 不得引用已移除的页级锚点');

    // —— 全树 ARIA 引用扫描（accounts 视图内无悬空） ——
    ariaSweep(tree);
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (d) 二级标签切换与键盘：点击/方向键/Home/End、roving tabIndex 与焦点跟随、
//     panel 始终挂载；切离 accounts 顶层页签时工作台整体卸载、切回重挂
// =====================================================================
test('d) 二级标签：点击/方向键/Home/End 切换且 panel 始终挂载；切离 accounts 卸载、切回重挂', async () => {
  const h = await bootOnAccounts({
    state: baseState({ fanqieChannel: chan({ state: 'logged_in', sessionOpen: true, profileConfigured: true }), fanqiePublish: pub({ candidates: [], jobs: [] }) }),
  });
  try {
    // 初始：通道激活
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-channel']);
    assert.ok(!hubPanel(h.mini.tree, 'channel').props.hidden);
    assert.equal(hubPanel(h.mini.tree, 'memo').props.hidden, true);

    // 点击「登录备忘」：通道隐藏、备忘可见，两个 panel 与内部节点都仍挂载
    await hubSwitch(h, 'memo');
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo']);
    assert.ok(!hubPanel(h.mini.tree, 'memo').props.hidden, '备忘 panel 应可见');
    assert.equal(hubPanel(h.mini.tree, 'channel').props.hidden, true, '通道 panel 应 hidden');
    assert.equal(hubTab(h.mini.tree, 'memo').props.tabIndex, 0);
    assert.equal(hubTab(h.mini.tree, 'channel').props.tabIndex, -1);
    assert.ok(hubPanel(h.mini.tree, 'channel'), '通道 panel 仍挂载');
    assert.ok(byId(h.mini.tree, 'nst-fq-open'), '通道视图节点未卸载');
    assert.ok(byId(h.mini.tree, 'nst-acct-fanqie-note'), '备忘视图节点未卸载');

    // 键盘：ArrowRight 从 memo 循环回 channel，焦点跟随
    pressHub(h, 'nst-hub-tab-memo', 'ArrowRight');
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-channel']);
    assert.equal(h.doc.lastFocused, 'nst-hub-tab-channel', '焦点应随选择移动到通道标签');

    // ArrowLeft 从 channel 循环到 memo
    pressHub(h, 'nst-hub-tab-channel', 'ArrowLeft');
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo']);
    assert.equal(h.doc.lastFocused, 'nst-hub-tab-memo');

    // Home/End
    pressHub(h, 'nst-hub-tab-memo', 'Home');
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-channel']);
    pressHub(h, 'nst-hub-tab-channel', 'End');
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo']);
    assert.equal(h.doc.lastFocused, 'nst-hub-tab-memo');

    // 其它按键不切换
    pressHub(h, 'nst-hub-tab-memo', 'Enter');
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo']);
    assert.equal(visibleHubPanels(h.mini.tree).length, 1);

    // r9.1：修饰键不切二级视图（onHubKeyDown 早退，避免与浏览器/系统快捷键冲突）
    const pressMod = (id, key, mod) => {
      const btn = byId(h.mini.tree, id);
      assert.ok(btn, 'hub tab 缺失：' + id);
      btn.props.onKeyDown(Object.assign({ key, preventDefault() { }, stopPropagation() { } }, mod));
      h.mini.schedule();
    };
    pressMod('nst-hub-tab-memo', 'ArrowLeft', { altKey: true });
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo'], 'Alt+ArrowLeft 不应切换视图');
    pressMod('nst-hub-tab-memo', 'ArrowRight', { ctrlKey: true });
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo'], 'Ctrl+ArrowRight 不应切换视图');
    pressMod('nst-hub-tab-memo', 'Home', { shiftKey: true });
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo'], 'Shift+Home 不应切换视图');
    pressMod('nst-hub-tab-memo', 'End', { metaKey: true });
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-memo'], 'Meta+End 不应切换视图');
    // 无修饰键的方向键仍正常切换（守卫不误伤）
    pressMod('nst-hub-tab-memo', 'ArrowLeft', { });
    await settle(h);
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-channel'], '无修饰键 ArrowLeft 仍应切换');

    // —— 切离 accounts 顶层页签：整个工作台（含 FanqiePanel）卸载 ——
    click(byId(h.mini.tree, 'nst-tab-models'), 'models tab');
    await settle(h, 24);
    let tree = h.mini.tree;
    let pt = textOf(byId(tree, 'nst-tabpanel'));
    for (const s of ['番茄通道', '专用通道状态', '通道操作', '新手指引', '登录安全说明']) {
      assert.ok(!pt.includes(s), '模型设置页不应出现番茄通道内容：' + s);
    }
    assert.equal(byClass(tree, 'nst-hub-shell').length, 0, '模型设置页不应挂载账号工作台');
    assert.equal(byId(tree, 'nst-fq-open'), null, '模型设置页不应挂载 FanqiePanel');
    assert.equal(byClass(tree, 'nst-fq').length, 0, '模型设置页不应有 .nst-fq');

    click(byId(tree, 'nst-tab-books'), 'books tab');
    await settle(h, 24);
    tree = h.mini.tree;
    assert.equal(byClass(tree, 'nst-hub-shell').length, 0, '书架页不应挂载账号工作台');
    assert.ok(!textOf(byId(tree, 'nst-tabpanel')).includes('番茄通道'), '书架页不应出现番茄通道');

    // 切回 accounts：工作台重新挂载（与原独立页签行为等价）
    click(byId(tree, 'nst-tab-accounts'), 'accounts tab');
    await settle(h, 24);
    assert.ok(byClass(h.mini.tree, 'nst-hub-shell').length, '切回 accounts 应重新挂载账号工作台');
    assert.ok(byId(h.mini.tree, 'nst-fq-open'), '切回 accounts 应重新挂载 FanqiePanel');
    assert.deepEqual(hubSelected(h.mini.tree), ['nst-hub-tab-channel'], '重挂后默认仍为「番茄通道」');
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (e) 切二级标签不丢状态：备忘四字段逐字保留且不发保存、通道 ack 勾选与
//     发布确认面板/双勾选/标题全部保留
// =====================================================================
test('e) 切换二级标签保留状态：备忘输入逐字保留且不发保存、通道 ack 勾选与发布确认不丢', async () => {
  const iso = new Date().toISOString();
  const h = await bootOnAccounts({
    state: baseState({
      fanqieChannel: chan({ state: 'logged_in', sessionOpen: true, profileConfigured: true, checkedAt: iso }),
      fanqiePublish: pub({ }),
    }),
  });
  try {
    // —— 备忘侧：填四个字段（账号/凭证/备注/类型） ——
    await hubSwitch(h, 'memo');
    change(byId(h.mini.tree, 'nst-acct-fanqie-label'), 'author_test_001', 'account label');
    change(byId(h.mini.tree, 'nst-acct-fanqie-secret'), 'synthetic-draft-secret', 'secret');
    change(byId(h.mini.tree, 'nst-acct-fanqie-note'), '备忘草稿备注·切换后应逐字保留', 'note');
    change(byId(h.mini.tree, 'nst-acct-fanqie-kind'), 'token', 'kind');
    await settle(h);

    // 切到通道再切回备忘
    await hubSwitch(h, 'channel');
    await hubSwitch(h, 'memo');
    let tree = h.mini.tree;
    assert.equal(byId(tree, 'nst-acct-fanqie-label').props.value, 'author_test_001', '账号输入应逐字保留');
    assert.equal(byId(tree, 'nst-acct-fanqie-secret').props.value, 'synthetic-draft-secret', '凭证输入应逐字保留');
    assert.equal(byId(tree, 'nst-acct-fanqie-note').props.value, '备忘草稿备注·切换后应逐字保留', '备注应逐字保留');
    assert.equal(byId(tree, 'nst-acct-fanqie-kind').props.value, 'token', '凭证类型应保留');
    assert.equal(byId(tree, 'nst-acct-fanqie-secret').props.type, 'password', '凭证框仍为 password');
    // 切换过程绝不触发保存
    assert.equal(callsTo(h.calls, 'POST', '/accounts/save').length, 0, '切换二级标签不得触发保存 POST');
    // 明文凭证只存在于密码框 value，不出现在任何其它节点
    const hits = findSecretHits(tree, 'synthetic-draft-secret');
    assert.equal(hits.length, 1, '明文凭证命中节点数应为 1（仅密码框），实际 ' + hits.length);
    assert.equal(hits[0].id, 'nst-acct-fanqie-secret');
    assert.equal(hits[0].key, 'value');

    // —— 通道侧：ack 勾选 + 发布双勾选 + 打开确认摘要 ——
    await hubSwitch(h, 'channel');
    tree = h.mini.tree;
    click(byId(tree, 'nst-fq-open'), 'open button');
    await settle(h);
    check(byId(h.mini.tree, 'nst-fq-ack-check'), true, 'ack checkbox');
    await settle(h);
    assert.equal(byId(h.mini.tree, 'nst-fq-ack-check').props.checked, true, 'ack 应勾选');
    // 发布表单：标题 + 双勾选 + 打开确认摘要
    change(byId(h.mini.tree, 'nst-fq-pub-title'), '第五章 测试标题甲', 'publish title');
    await settle(h);
    check(byId(h.mini.tree, 'nst-fq-pub-check1'), true, 'check1');
    check(byId(h.mini.tree, 'nst-fq-pub-check2'), true, 'check2');
    await settle(h);
    click(byId(h.mini.tree, 'nst-fq-pub-submit'), 'submit');
    await settle(h);
    assert.ok(byId(h.mini.tree, 'nst-fq-pub-confirm-panel'), '发布确认摘要应打开');

    // 切到备忘再切回：确认面板、勾选、标题全部保留
    await hubSwitch(h, 'memo');
    await hubSwitch(h, 'channel');
    tree = h.mini.tree;
    assert.ok(byId(tree, 'nst-fq-pub-confirm-panel'), '切回后发布确认面板应保留');
    assert.equal(byId(tree, 'nst-fq-pub-title').props.value, '第五章 测试标题甲', '发布标题应保留');
    assert.equal(byId(tree, 'nst-fq-pub-check1').props.checked, true, '确认 1 应保留');
    assert.equal(byId(tree, 'nst-fq-pub-check2').props.checked, true, '确认 2 应保留');
    assert.equal(byId(tree, 'nst-fq-ack-check').props.checked, true, 'ack 勾选应保留');
    assert.equal(callsTo(h.calls, 'POST', '/fanqie/publish/chapter').length, 0, '切换过程不得触发发布 POST');
    assert.equal(callsTo(h.calls, 'POST', '/fanqie/login/open').length, 0, '切换过程不得触发打开窗口 POST');
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (f) 自动只读拉取计数：缺字段各 1 次；二级标签切换 6 次零新增；有字段不拉取
// =====================================================================
test('f) 请求计数：缺字段进入 accounts 只读 GET 各 1 次、二级标签切换 6 次零新增、有字段零拉取、全程 0 POST', async () => {
  // —— 场景 1：state 缺 fanqieChannel / fanqiePublish ——
  {
    const h = await bootOnAccounts({ state: baseState({ }), channel: chan({ }), publish: pub({ candidates: [], jobs: [] }) });
    try {
      await waitFor(() => callsTo(h.calls, 'GET', '/fanqie/status').length >= 1 && callsTo(h.calls, 'GET', '/fanqie/publish/status').length >= 1, 4000);
      await settle(h);
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/status').length, 1, '缺字段应自动只读 GET /fanqie/status 恰好 1 次');
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/publish/status').length, 1, '缺字段应自动只读 GET /fanqie/publish/status 恰好 1 次');
      assert.equal(h.calls.filter((c) => c.method === 'POST').length, 0, '进入页签不应触发任何 POST');
      // 自动拉取后应渲染出通道状态（statusband）
      assert.ok(textOf(h.mini.tree).includes('专用通道状态'), '自动拉取后应渲染状态带');
      const totalBefore = h.calls.length;

      // 二级标签来回切换 6 次（memo/channel 交替，每次都是真实切换）
      const seq = ['memo', 'channel', 'memo', 'channel', 'memo', 'channel'];
      for (const v of seq) await hubSwitch(h, v);
      assert.equal(h.calls.length, totalBefore, '切换二级标签 6 次不得新增任何请求');
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/status').length, 1, '切换后通道状态 GET 仍为 1 次');
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/publish/status').length, 1, '切换后发布状态 GET 仍为 1 次');
      assert.equal(callsTo(h.calls, 'POST', '/fanqie/login/open').length, 0, '全程 0 次打开窗口 POST');
      assert.equal(callsTo(h.calls, 'POST', '/fanqie/probe').length, 0, '全程 0 次探测 POST');
      assert.equal(callsTo(h.calls, 'POST', '/fanqie/login/close').length, 0, '全程 0 次关闭窗口 POST');
      assert.equal(callsTo(h.calls, 'POST', '/fanqie/profile/reset').length, 0, '全程 0 次清除 POST');
      assert.equal(callsTo(h.calls, 'POST', '/accounts/save').length, 0, '全程 0 次保存 POST');
    } finally {
      h.mini.unmount();
    }
  }
  // —— 场景 2：state 已有 fanqieChannel / fanqiePublish → 不额外拉取 ——
  {
    const h = await bootOnAccounts({
      state: baseState({
        fanqieChannel: chan({ state: 'logged_in', sessionOpen: true, profileConfigured: true }),
        fanqiePublish: pub({ }),
      }),
      channel: chan({ }),
      publish: pub({ }),
    });
    try {
      await settle(h, 24);
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/status').length, 0, '已有 fanqieChannel 时不应自动 GET /fanqie/status');
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/publish/status').length, 0, '已有 fanqiePublish 时不应自动 GET /fanqie/publish/status');
      assert.equal(h.calls.filter((c) => c.method === 'POST').length, 0, '不应触发任何 POST');
      assert.ok(textOf(h.mini.tree).includes('已进入作家后台'), '应直接渲染 state 中的 logged_in 状态');
      await hubSwitch(h, 'memo');
      await hubSwitch(h, 'channel');
      await settle(h, 12);
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/status').length, 0, '切换后仍不得拉取');
      assert.equal(callsTo(h.calls, 'GET', '/fanqie/publish/status').length, 0, '切换后仍不得拉取');
    } finally {
      h.mini.unmount();
    }
  }
});

// =====================================================================
// (g) 轮询连续性：running 任务隐藏到备忘期间仍按 ~2s 继续、不翻倍、终态后停
// =====================================================================
test('g) running 轮询在隐藏到备忘期间继续（~2s 间隔、不翻倍），终态后停止', async () => {
  const iso = new Date().toISOString();
  const runningJob = {
    id: 'job-run-1', projectId: 'trial01', platformBookId: BOOK_ID,
    number: 5, title: '第五章 测试标题甲', sourceMd: 'drafts-human/ch005-v1.md',
    aiDeclaration: 'yes', status: 'running', createdAt: iso, updatedAt: iso,
  };
  const runPub = pub({ candidates: [], activeJobId: 'job-run-1', jobs: [runningJob] });
  const h = await bootOnAccounts({
    state: baseState({
      fanqieChannel: chan({ state: 'logged_in', sessionOpen: true, profileConfigured: true, checkedAt: iso }),
      fanqiePublish: runPub,
    }),
    channel: chan({ state: 'logged_in', sessionOpen: true, profileConfigured: true, checkedAt: iso }),
    publish: runPub,
  });
  try {
    // 挂载即有 running 任务 → 轮询 effect 启动；等第一次轮询落地
    const firstPoll = await waitFor(() => callsTo(h.calls, 'GET', '/fanqie/publish/status').length >= 1, 6000);
    assert.ok(firstPoll, 'running 任务应触发首次轮询 GET');

    // 切到备忘（通道面板隐藏）：轮询必须继续，且间隔仍是 ~2s（不翻倍）
    await hubSwitch(h, 'memo');
    const n0 = callsTo(h.calls, 'GET', '/fanqie/publish/status').length;
    const t0 = Date.now();
    await new Promise((res) => setTimeout(res, 4300));
    h.mini.schedule();
    const n1 = callsTo(h.calls, 'GET', '/fanqie/publish/status').length;
    const elapsed = Date.now() - t0;
    const newPolls = n1 - n0;
    assert.ok(elapsed >= 4000, '观察窗口应不少于 4s');
    assert.ok(newPolls >= 1, '隐藏期间轮询不得停止（至少 1 次）');
    assert.ok(newPolls <= 3, '隐藏期间轮询不得翻倍（4.3s 内应 ≈2 次，上限 3）；实际 ' + newPolls + ' 次');

    // 注入终态响应：下一次轮询应转态并出现终态提示（即使面板隐藏，通知也在树里）
    const termIso = new Date().toISOString();
    h.srv.publishQueue.push({
      ok: true,
      boundBooks: runPub.boundBooks,
      candidates: [],
      activeJobId: 'job-run-1',
      jobs: [Object.assign({ }, runningJob, { status: 'submitted_for_review', createdAt: iso, updatedAt: termIso, submittedAt: termIso })],
    });
    const turned = await waitFor(() => textOf(h.mini.tree).includes('发布任务已结束'), 8000);
    assert.ok(turned, '轮询到终态后应出现终态提示');
    assert.ok(textOf(h.mini.tree).includes('已提交审核（审核中，尚未公开发布）'), '终态提示应为诚实口径');

    // 终态后轮询停止：再等 2.4s 无新增 publish/status GET
    const pollsBefore = callsTo(h.calls, 'GET', '/fanqie/publish/status').length;
    await new Promise((res) => setTimeout(res, 2400));
    h.mini.schedule();
    assert.equal(callsTo(h.calls, 'GET', '/fanqie/publish/status').length, pollsBefore, '终态后轮询应停止');
    // 全程无发布 POST（本用例只验证轮询连续性）
    assert.equal(callsTo(h.calls, 'POST', '/fanqie/publish/chapter').length, 0);
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (h) 登录确认流：未勾选绝不 POST、确认后恰好 1 次 acknowledge:true、复选框重置
// =====================================================================
test('h) 登录窗口打开必须经过页内勾选确认；未勾选绝不 POST，确认后恰好 1 次 POST 且 acknowledge:true', async () => {
  const h = await bootOnAccounts({
    state: baseState({ fanqieChannel: chan({ }) }),
    channel: chan({ }),
    publish: pub({ candidates: [], jobs: [] }),
  });
  try {
    await settle(h);
    // 打开确认面板（仅切换 UI，不发请求）
    click(byId(h.mini.tree, 'nst-fq-open'), 'open button');
    await settle(h);
    const tree = h.mini.tree;
    const ackPanel = byId(tree, 'nst-fq-ack-panel');
    assert.ok(ackPanel, '应出现页内确认面板 nst-fq-ack-panel');
    assert.ok(textOf(tree).includes('我已知晓，由我本人登录'), '确认面板应含知情文案');
    assert.equal(h.calls.filter((c) => c.method === 'POST').length, 0, '打开面板不应发 POST');

    // 未勾选时点「确认并打开」：按钮禁用 + 处理函数内二次校验，绝不 POST
    const confirmBtnUnchecked = byId(tree, 'nst-fq-open-confirm');
    assert.ok(confirmBtnUnchecked, '确认按钮存在');
    assert.equal(confirmBtnUnchecked.props.disabled, true, '未勾选时确认按钮应禁用');
    confirmBtnUnchecked.props.onClick({ });
    await settle(h);
    assert.equal(callsTo(h.calls, 'POST', '/fanqie/login/open').length, 0, '未勾选点击确认不应发 POST');

    // 勾选后确认 → 恰好 1 次 POST /fanqie/login/open，body 含 acknowledge:true
    check(byId(h.mini.tree, 'nst-fq-ack-check'), true, 'ack checkbox');
    await settle(h);
    const confirmBtn = byId(h.mini.tree, 'nst-fq-open-confirm');
    assert.equal(confirmBtn.props.disabled, false, '勾选后确认按钮应可用');
    click(confirmBtn, 'confirm open');
    await waitFor(() => callsTo(h.calls, 'POST', '/fanqie/login/open').length === 1, 3000);
    await settle(h);
    const openCalls = callsTo(h.calls, 'POST', '/fanqie/login/open');
    assert.equal(openCalls.length, 1, '应恰好 1 次 POST /fanqie/login/open');
    assert.equal(openCalls[0].body.platformId, 'fanqie');
    assert.equal(openCalls[0].body.acknowledge, true, '必须携带 acknowledge:true');
    assert.equal(h.calls.filter((c) => c.method === 'POST').length, 1, '整个流程只应有这 1 次 POST');

    // 成功后：面板关闭、提示出现、按钮文案变为「重新打开番茄登录窗口」
    const tree2 = h.mini.tree;
    assert.equal(byId(tree2, 'nst-fq-ack-panel'), null, '成功后确认面板应关闭');
    assert.ok(textOf(tree2).includes('已打开番茄登录窗口'), '应有打开成功提示');
    assert.ok(textOf(byId(tree2, 'nst-fq-open')).includes('重新打开番茄登录窗口'), '按钮文案应变为重新打开');

    // 再次打开面板时复选框重置为未勾选（不缓存同意状态）
    click(byId(tree2, 'nst-fq-open'), 'reopen');
    await settle(h);
    assert.equal(byId(h.mini.tree, 'nst-fq-ack-check').props.checked, false, '重新打开时复选框应重置');
    assert.equal(callsTo(h.calls, 'POST', '/fanqie/login/open').length, 1, '重新打开面板不应再发 POST');
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (i) 自动发布全流程：双勾选门槛、摘要确认、取消无 POST、payload 精确、轮询转态
// =====================================================================
test('i) 自动发布：未满足两勾选不可提交；确认后才 POST；payload 精确；轮询转态后停止', async () => {
  const h = await bootOnAccounts({
    state: baseState({
      fanqieChannel: chan({ state: 'logged_in', sessionOpen: true, profileConfigured: true }),
      fanqiePublish: pub({ }),
    }),
    channel: chan({ }),
    publish: pub({ }),
  });
  try {
    await settle(h, 24);
    let tree = h.mini.tree;
    // 前置：无自动拉取（字段已备）、单候选自动选中、序号预填
    assert.equal(callsTo(h.calls, 'GET', '/fanqie/publish/status').length, 0, '字段已备时不自动拉取发布状态');
    assert.equal(byId(tree, 'nst-fq-pub-file').props.value, 'drafts-human/ch004-v1.md', '单候选应自动选中');
    assert.equal(byId(tree, 'nst-fq-pub-number').props.value, '4', '序号应预填 4');

    // 标题未填 / 勾选未满 → 提交按钮禁用
    assert.equal(byId(tree, 'nst-fq-pub-submit').props.disabled, true, '无标题无勾选时提交应禁用');
    change(byId(tree, 'nst-fq-pub-title'), '第四章 测试标题乙', 'title');
    await settle(h);
    assert.equal(byId(h.mini.tree, 'nst-fq-pub-submit').props.disabled, true, '仅标题、无勾选时提交仍应禁用');
    check(byId(h.mini.tree, 'nst-fq-pub-check1'), true, 'check1');
    await settle(h);
    assert.equal(byId(h.mini.tree, 'nst-fq-pub-submit').props.disabled, true, '仅一项勾选时提交仍应禁用');
    check(byId(h.mini.tree, 'nst-fq-pub-check2'), true, 'check2');
    await settle(h);
    tree = h.mini.tree;
    assert.equal(byId(tree, 'nst-fq-pub-submit').props.disabled, false, '两勾选齐备后提交应可用');

    // 第一次点击提交：仅展开页内确认摘要，不发请求
    const beforeSummary = h.calls.length;
    click(byId(tree, 'nst-fq-pub-submit'), 'submit');
    await settle(h);
    tree = h.mini.tree;
    assert.ok(byId(tree, 'nst-fq-pub-confirm-panel'), '应展开确认摘要面板');
    assert.ok(textOf(tree).includes('提交前请核对发布摘要'), '摘要标题应出现');
    assert.ok(textOf(tree).includes('《' + BOOK_TITLE + '》'), '摘要应含绑定书目');
    assert.ok(textOf(tree).includes('第 4 章 · 《第四章 测试标题乙》'), '摘要应含章号与标题');
    assert.ok(textOf(tree).includes('是（是否使用AI：是）'), '摘要应如实声明 AI');
    assert.equal(h.calls.slice(beforeSummary).filter((c) => c.method === 'POST').length, 0, '展开摘要不应发 POST');

    // 取消 → 摘要关闭、仍无 POST
    click(byId(tree, 'nst-fq-pub-cancel'), 'cancel');
    await settle(h);
    assert.equal(byId(h.mini.tree, 'nst-fq-pub-confirm-panel'), null, '取消后摘要应关闭');
    assert.equal(callsTo(h.calls, 'POST', '/fanqie/publish/chapter').length, 0, '取消后不应发 POST');

    // 再次提交并确认 → POST /fanqie/publish/chapter（合成假网络，非真实接口）
    click(byId(h.mini.tree, 'nst-fq-pub-submit'), 'submit again');
    await settle(h);
    // 预设轮询转态响应：下一次 GET publish/status 返回 submitted_for_review、候选清空
    h.srv.publishQueue.push({
      ok: true,
      boundBooks: pub({ }).boundBooks,
      candidates: [],
      activeJobId: 'job-synthetic-1',
      jobs: [{
        id: 'job-synthetic-1', projectId: 'trial01', platformBookId: BOOK_ID,
        number: 4, title: '第四章 测试标题乙', sourceMd: 'drafts-human/ch004-v1.md',
        aiDeclaration: 'yes', status: 'submitted_for_review',
        createdAt: '2026-12-21T08:00:00.000Z', updatedAt: '2026-12-21T08:02:00.000Z',
        submittedAt: '2026-12-21T08:02:00.000Z',
        verifyState: 'reviewing', verifyStatus: '审核中',
      }],
    });
    const beforePost = h.calls.length;
    click(byId(h.mini.tree, 'nst-fq-pub-confirm'), 'confirm publish');
    await waitFor(() => callsTo(h.calls, 'POST', '/fanqie/publish/chapter').length === 1, 3000);
    await settle(h);
    const postCalls = callsTo(h.calls, 'POST', '/fanqie/publish/chapter');
    assert.equal(postCalls.length, 1, '应恰好 1 次 POST /fanqie/publish/chapter');
    assert.deepEqual(postCalls[0].body, {
      projectId: 'trial01',
      number: 4,
      title: '第四章 测试标题乙',
      sourceMd: 'drafts-human/ch004-v1.md',
      aiDeclaration: 'yes',
      confirm: { checked: true, bookTitle: BOOK_TITLE },
    }, '发布 payload 应精确匹配契约');
    assert.equal(h.calls.slice(beforePost).filter((c) => c.method === 'POST').length, 1, '确认环节只应有这 1 次 POST');

    // 乐观更新：running 任务入列、提示出现、提交按钮禁用
    tree = h.mini.tree;
    assert.ok(textOf(tree).includes('已提交发布任务：第 4 章《第四章 测试标题乙》正在发布并提交审核'), '应有提交成功提示');
    assert.ok(textOf(byId(tree, 'nst-fq-pub-submit')).includes('发布中，请稍候'), 'running 期间按钮应显示发布中');
    assert.equal(byId(tree, 'nst-fq-pub-submit').props.disabled, true, 'running 期间提交应禁用');

    // 轮询（2 秒间隔）→ submitted_for_review 终态提示
    const polled = await waitFor(() => textOf(h.mini.tree).includes('发布任务已结束'), 6000);
    assert.ok(polled, '轮询后应出现终态提示（已提交审核）');
    await settle(h);
    assert.ok(textOf(h.mini.tree).includes('已提交审核'), '终态应显示已提交审核');
    assert.ok(!textOf(h.mini.tree).includes('已发布或已公开上架') || textOf(h.mini.tree).includes('不代表已发布或已公开'), '诚实口径保留');

    // 终态后轮询停止：再等 2.4s 无新增 publish/status GET
    const pollsBefore = callsTo(h.calls, 'GET', '/fanqie/publish/status').length;
    assert.ok(pollsBefore >= 1, 'running 期间应发生过轮询 GET');
    await new Promise((res) => setTimeout(res, 2400));
    h.mini.schedule();
    assert.equal(callsTo(h.calls, 'GET', '/fanqie/publish/status').length, pollsBefore, '终态后轮询应停止');
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (j) 备忘视图业务流：保存 / 标记 / 清除不回归；抬头双状态徽章同步；
//     保存刷新后通道视图仍完整
// =====================================================================
test('j) 备忘卡保存/标记/清除不回归，抬头双状态徽章同步，保存刷新后通道视图仍完整', async () => {
  const h = await bootOnAccounts({ state: baseState({ }), channel: chan({ }), publish: pub({ candidates: [], jobs: [] }) });
  try {
    await settle(h);
    await hubSwitch(h, 'memo');
    let tree = h.mini.tree;
    // 初始未配置：备忘视图 vault strip + 抬头备忘徽章
    assert.ok(textOf(tree).includes('尚未保存登录信息'), '初始应显示未保存');
    assert.ok(textOf(byClass(tree, 'nst-hub-rail')[0]).includes('未配置'), '初始抬头备忘徽章应为未配置');

    // —— 保存 ——
    change(byId(tree, 'nst-acct-fanqie-label'), 'author_13800001234', 'account label');
    change(byId(tree, 'nst-acct-fanqie-secret'), 'synthetic-fake-secret', 'secret');
    await settle(h);
    click(findButton(h.mini.tree, '保存登录信息'), 'save'); // 必须取最新树：change 后节点已重建，旧节点的闭包捕获的是空输入
    await waitFor(() => callsTo(h.calls, 'POST', '/accounts/save').length === 1, 3000);
    await settle(h, 24);
    const saveCall = callsTo(h.calls, 'POST', '/accounts/save')[0];
    assert.equal(saveCall.body.platformId, 'fanqie');
    assert.equal(saveCall.body.accountLabel, 'author_13800001234');
    assert.equal(saveCall.body.credentialKind, 'password');
    assert.equal(saveCall.body.secret, 'synthetic-fake-secret');
    tree = h.mini.tree;
    // 抬头备忘徽章同步为「已保存 · 待验证」（短标签映射；embedded 卡已去自身徽章）
    assert.ok(textOf(byClass(tree, 'nst-hub-rail')[0]).includes('已保存 · 待验证'), '保存后抬头备忘徽章应为待验证');
    assert.ok(textOf(tree).includes('登录信息已加密保存'), '保存后应有提示');
    assert.ok(textOf(tree).includes('•••• 1234'), '应显示掩码账号');
    assert.ok(!textOf(tree).includes('synthetic-fake-secret'), '明文凭证绝不回显');

    // —— 保存后切回通道：通道视图仍完整（状态带/诚实条/操作区都在） ——
    await hubSwitch(h, 'channel');
    tree = h.mini.tree;
    const ct = textOf(hubPanel(tree, 'channel'));
    assert.ok(ct.includes('专用通道状态'), '通道视图仍应有状态带');
    assert.ok(ct.includes('写入能力仅开放：自动发布新章节并提交审核'), '通道诚实条应保留');
    assert.ok(byId(tree, 'nst-fq-open'), '通道操作按钮应保留');
    // 抬头两组状态仍同时可见（保存刷新未破坏）
    assert.ok(textOf(byClass(tree, 'nst-hub-rail')[0]).includes('已保存 · 待验证'), '刷新后抬头徽章应保留');

    // —— 标记本人已登录 ——
    await hubSwitch(h, 'memo');
    click(findButton(h.mini.tree, '标记本人已登录'), 'mark');
    await waitFor(() => callsTo(h.calls, 'POST', '/accounts/save').length === 2, 3000);
    await settle(h, 24);
    const markCall = callsTo(h.calls, 'POST', '/accounts/save')[1];
    assert.equal(markCall.body.platformId, 'fanqie');
    assert.equal(markCall.body.status, 'user_confirmed');
    tree = h.mini.tree;
    assert.ok(textOf(byClass(tree, 'nst-hub-rail')[0]).includes('已标记本人登录'), '标记后抬头徽章应为用户确认');
    assert.ok(textOf(tree).includes('已标记本人登录'), '标记后按钮文案应变');

    // —— 清除（二次确认） ——
    click(findButton(h.mini.tree, '清除已保存凭据'), 'clear ask');
    await settle(h);
    assert.ok(textOf(h.mini.tree).includes('确认清除该平台的已保存凭据'), '应出现清除确认框');
    assert.equal(callsTo(h.calls, 'POST', '/accounts/clear').length, 0, '点清除按钮本身不应发 POST');
    const confirmClear = findButton(h.mini.tree, '确认清除');
    assert.ok(confirmClear, '确认清除按钮应存在');
    click(confirmClear, 'confirm clear');
    await waitFor(() => callsTo(h.calls, 'POST', '/accounts/clear').length === 1, 3000);
    await settle(h, 24);
    assert.deepEqual(callsTo(h.calls, 'POST', '/accounts/clear')[0].body, { platformId: 'fanqie' });
    tree = h.mini.tree;
    assert.ok(textOf(tree).includes('尚未保存登录信息'), '清除后应回到未保存');
    assert.ok(textOf(byClass(tree, 'nst-hub-rail')[0]).includes('未配置'), '清除后抬头徽章应为未配置');
  } finally {
    h.mini.unmount();
  }
});

// =====================================================================
// (k) 故障隔离：通道 500 抬头安全 + 备忘仍可保存；发布 500 仅发布卡报错；空目录回退
// =====================================================================
test('k) 故障隔离：通道 500 → 抬头 neutral + 备忘可保存；发布 500 → 仅发布卡报错；平台目录为空 → 通道仍可用', async () => {
  // —— 场景 A：GET /fanqie/status 500 ——
  {
    const h = await bootOnAccounts({ state: baseState({ }), statusError: true });
    try {
      await waitFor(() => textOf(h.mini.tree).includes('无法读取番茄通道状态'), 4000);
      await settle(h, 24);
      const tree = h.mini.tree;
      // 抬头「专用通道」徽章安全回退：neutral「尚未读取」，不转圈、不报错抢占
      const rail = byClass(tree, 'nst-hub-rail')[0];
      assert.ok(rail, '抬头状态栏应存在');
      assert.ok(textOf(rail).includes('尚未读取'), '通道未读取时抬头徽章应为「尚未读取」');
      assert.ok(!textOf(rail).includes('检测异常'), '500 不应把检测异常塞进抬头');
      // 通道视图显示错误 + 重试（诚实降级）
      assert.ok(textOf(hubPanel(tree, 'channel')).includes('无法读取番茄通道状态'));
      assert.ok(findButton(tree, '重试'), '应有重试按钮');
      // 备忘视图仍可正常保存
      await hubSwitch(h, 'memo');
      change(byId(h.mini.tree, 'nst-acct-fanqie-label'), 'author_fallback', 'label');
      change(byId(h.mini.tree, 'nst-acct-fanqie-secret'), 'synthetic-fallback-secret', 'secret');
      await settle(h);
      click(findButton(h.mini.tree, '保存登录信息'), 'save under channel 500');
      await waitFor(() => callsTo(h.calls, 'POST', '/accounts/save').length === 1, 3000);
      await settle(h, 24);
      assert.equal(callsTo(h.calls, 'POST', '/accounts/save')[0].body.platformId, 'fanqie', '通道 500 不影响备忘保存');
      assert.ok(textOf(byClass(h.mini.tree, 'nst-hub-rail')[0]).includes('已保存 · 待验证'), '保存后抬头备忘徽章应更新');
    } finally {
      h.mini.unmount();
    }
  }
  // —— 场景 B：GET /fanqie/publish/status 500 → 仅发布卡报错，登录操作不受影响 ——
  {
    const h = await bootOnAccounts({
      state: baseState({ fanqieChannel: chan({ state: 'logged_in', sessionOpen: true, profileConfigured: true }) }),
      pubStatusError: true,
    });
    try {
      await waitFor(() => textOf(h.mini.tree).includes('无法读取发布信息'), 4000);
      await settle(h, 24);
      const tree = h.mini.tree;
      const ct = textOf(hubPanel(tree, 'channel'));
      assert.ok(ct.includes('无法读取发布信息'), '发布卡应报错');
      assert.ok(ct.includes('工坊服务暂时不可用'), '应给出诚实错误文案');
      // 通道登录操作不受影响：状态带、打开按钮、诚实条都在
      assert.ok(byId(tree, 'nst-fq-open'), '打开通道窗口按钮应仍可用');
      assert.ok(ct.includes('已进入作家后台'), '通道状态带应正常显示');
      assert.ok(ct.includes('写入能力仅开放：自动发布新章节并提交审核'), '诚实条应保留');
      // 备忘视图不受影响
      await hubSwitch(h, 'memo');
      assert.ok(byId(h.mini.tree, 'nst-acct-fanqie-secret'), '备忘表单应正常');
      assert.equal(callsTo(h.calls, 'POST', '/fanqie/login/open').length, 0, '故障场景不得误发打开窗口 POST');
    } finally {
      h.mini.unmount();
    }
  }
  // —— 场景 C：平台目录为空 → 备忘空占位 + 抬头回退「未配置」，通道视图仍可用 ——
  {
    const h = await bootOnAccounts({
      state: baseState({ platforms: [], accounts: [] }),
      channel: chan({ state: 'window_closed' }),
      publish: pub({ candidates: [], jobs: [] }),
    });
    try {
      await settle(h, 24);
      await hubSwitch(h, 'memo');
      assert.ok(textOf(h.mini.tree).includes('平台目录为空'), '备忘视图应显示空目录占位');
      assert.ok(textOf(byClass(h.mini.tree, 'nst-hub-rail')[0]).includes('未配置'), '目录为空时抬头备忘徽章应回退未配置');
      await hubSwitch(h, 'channel');
      const ct = textOf(hubPanel(h.mini.tree, 'channel'));
      assert.ok(ct.includes('专用通道状态'), '目录为空时通道视图仍可用');
      assert.ok(byId(h.mini.tree, 'nst-fq-open'), '通道操作应保留');
      assert.ok(ct.includes('写入能力仅开放：自动发布新章节并提交审核'), '诚实口径保留');
    } finally {
      h.mini.unmount();
    }
  }
});

// =====================================================================
// (l) 页签状态点：凭据 / 番茄后台 / 番茄窗口三种来源语义准确，不互相误报
// =====================================================================
test('l) accounts 页签状态点：凭据 / 番茄后台 / 番茄窗口三种来源的 aria-label 准确且不串报', async () => {
  const dotsOf = (h) => {
    const tab = byId(h.mini.tree, 'nst-tab-accounts');
    assert.ok(tab, 'accounts tab 存在');
    return (tab.children || []).filter((c) => c && typeof c === 'object' && c.props && c.props.className === 'nst-tab-dot');
  };
  const labelsOf = (h) => dotsOf(h).map((d) => d.props['aria-label']);

  // 场景 A：仅有保存的登录凭据 → 只有凭据点，不得误报番茄登录态
  {
    const h = boot({ state: baseState({ accounts: [credAccount()] }) });
    try {
      await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
      await settle(h);
      assert.deepEqual(labelsOf(h), ['已有保存的登录信息'], '仅凭据时应只有凭据点');
      assert.equal(dotsOf(h)[0].props['data-tone'], undefined, '凭据点为默认绿色调');
    } finally { h.mini.unmount(); }
  }
  // 场景 B：仅番茄已登录（logged_in）→ 绿点「已进入番茄作家后台」，不得误报凭据
  {
    const h = boot({ state: baseState({ fanqieChannel: chan({ state: 'logged_in', sessionOpen: true }) }) });
    try {
      await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
      await settle(h);
      assert.deepEqual(labelsOf(h), ['已进入番茄作家后台'], '仅番茄登录时应只有后台点');
    } finally { h.mini.unmount(); }
  }
  // 场景 C：仅登录窗口已打开（sessionOpen 且未登录）→ 琥珀点「番茄登录窗口已打开」
  {
    const h = boot({ state: baseState({ fanqieChannel: chan({ state: 'not_logged_in', sessionOpen: true }) }) });
    try {
      await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
      await settle(h);
      const dots = dotsOf(h);
      assert.deepEqual(dots.map((d) => d.props['aria-label']), ['番茄登录窗口已打开']);
      assert.equal(dots[0].props['data-tone'], 'amber', '窗口打开应为琥珀点');
    } finally { h.mini.unmount(); }
  }
  // 场景 D：凭据 + 番茄已登录 → 两个点、各自语义清晰
  {
    const h = boot({ state: baseState({ accounts: [credAccount()], fanqieChannel: chan({ state: 'logged_in', sessionOpen: true }) }) });
    try {
      await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
      await settle(h);
      assert.deepEqual(labelsOf(h), ['已有保存的登录信息', '已进入番茄作家后台'], '两种来源应各自成点');
    } finally { h.mini.unmount(); }
  }
  // 场景 E：accounts 激活时不显示冗余点（与现状一致）
  {
    const h = await bootOnAccounts({ state: baseState({ accounts: [credAccount()], fanqieChannel: chan({ state: 'logged_in', sessionOpen: true }) }) });
    try {
      await settle(h);
      assert.equal(dotsOf(h).length, 0, '激活 accounts 时不应显示状态点');
    } finally { h.mini.unmount(); }
  }
  // 场景 F：两者皆无 → 无点
  {
    const h = boot({ state: baseState({ }) });
    try {
      await waitFor(() => textOf(h.mini.tree).includes(BOOK_TITLE), 4000);
      await settle(h);
      assert.deepEqual(labelsOf(h), [], '无凭据无番茄状态时不应有点');
    } finally { h.mini.unmount(); }
  }
});

// =====================================================================
// (m) client.js 静态扫描：语法 / CSS 配平 / 危险模式 / 外链 / require / 新结构断言
// =====================================================================
test('m) client.js 静态扫描：语法 / CSS 配平 / 危险模式 / 外链 / require 全部合规，账号工作台新结构在位', () => {
  const src = fs.readFileSync(CLIENT_PATH, 'utf8');

  // 1. node --check
  const r = spawnSync(process.execPath, ['--check', CLIENT_PATH], { encoding: 'utf8' });
  assert.equal(r.status, 0, 'node --check 应通过：' + (r.stderr || ''));

  // 2. CSS 配平与新增规则（通过真实 apply 捕获 style 标签）
  const h = boot({ state: baseState({ }) });
  try {
    const css = h.styleTags.map((t) => t.textContent).join('\n');
    assert.ok(css.length > 1000, '应捕获到内联 CSS');
    const open = (css.match(/{/g) || []).length;
    const close = (css.match(/}/g) || []).length;
    assert.equal(open, close, 'CSS 花括号应配平（{=' + open + ' }=' + close + '）');
    assert.ok((css.match(/\.nst-[a-zA-Z0-9_-]+/g) || []).length > 300, '.nst- class 数量应正常');
    assert.ok(css.includes('.nst-tab-dot + .nst-tab-dot'), '应包含双状态点间距样式');
    // 第九轮：r8 堆叠合并容器样式必须清除；账号工作台新样式必须在位
    assert.ok(!css.includes('.nst-accounts-merge'), 'CSS 不得保留 .nst-accounts-merge');
    assert.ok(!src.includes("className: 'nst-accounts-merge'"), 'DOM 不得保留 .nst-accounts-merge');
    assert.ok(!src.includes('nst-fq-hero'), '渐变英雄卡类名必须清除');
    assert.ok(!src.includes('nst-fq-emblem'), '第二枚纹章类名必须清除');
    assert.ok(!src.includes('nst-sec-fanqie'), 'nst-sec-fanqie 锚点必须清除');
    assert.ok(css.includes('.nst-hub-shell'), '缺少 .nst-hub-shell 外壳样式');
    assert.ok(css.includes('.nst-hub-tabs'), '缺少 .nst-hub-tabs 二级标签样式');
    assert.ok(css.includes('.nst-fq-statusband'), '缺少 .nst-fq-statusband 状态带样式');
    assert.match(css, /\.nst-hub-panel\[hidden\]\s*\{[^}]*display:\s*none\s*!important/, '缺少 hidden panel 的 display:none!important 规则');
    // r9.1：内嵌降级选择器必须限定 .nst-account-card-embedded（防止误伤非番茄卡）；:empty 折叠规则在位
    assert.match(css, /\.nst-hub-panel \.nst-account-card\.nst-account-card-embedded\s*\{/, '卡降级规则应限定 .nst-account-card-embedded');
    assert.match(css, /\.nst-hub-panel \.nst-account-card\.nst-account-card-embedded \.nst-account-body\s*\{/, 'body 降级规则应限定 embedded');
    assert.match(css, /\.nst-hub-panel \.nst-account-card\.nst-account-card-embedded \.nst-account-warn\s*\{/, 'warn 降级规则应限定 embedded');
    assert.ok(!/\.nst-hub-panel \.nst-account-card\s*\{/.test(css), '不应保留无限定的 .nst-hub-panel .nst-account-card 降级规则（r9.1 P2）');
    assert.ok(!/\.nst-hub-panel \.nst-account-body\s*\{/.test(css), '不应保留无限定的 .nst-hub-panel .nst-account-body 降级规则（r9.1 P2）');
    assert.ok(!/\.nst-hub-panel \.nst-account-warn\s*\{/.test(css), '不应保留无限定的 .nst-hub-panel .nst-account-warn 降级规则（r9.1 P2）');
    assert.match(css, /\.nst-fq-notice-slot:empty\s*\{[^}]*display:\s*none/, '缺少 notice-slot :empty 折叠规则（r9.1 P3）');
    assert.ok(src.includes('function AccountHub'), 'AccountHub 组件必须存在');
    assert.ok(!/@font-face/.test(css), '不应有 @font-face');
    assert.ok(!/url\(/.test(css), 'CSS 不应引用外部 url()');
  } finally {
    h.mini.unmount();
  }

  // 3. 危险 DOM API / 存储 / 日志（针对真实用法，注释中的说明不算）
  assert.ok(!/dangerouslySetInnerHTML/.test(src), '不应有 dangerouslySetInnerHTML');
  assert.ok(!/\.innerHTML\s*=/.test(src), '不应写 innerHTML');
  assert.ok(!/\beval\s*\(/.test(src), '不应有 eval(');
  assert.ok(!/new\s+Function\s*\(/.test(src), '不应有 new Function');
  assert.ok(!/localStorage\.(setItem|getItem|removeItem|clear)\s*\(/.test(src), '不应实际使用 localStorage');
  assert.ok(!/sessionStorage\.\w+\s*\(/.test(src), '不应实际使用 sessionStorage');
  assert.ok(!/document\.cookie/.test(src), '不应读取 cookie');
  assert.ok(!/window\.(confirm|alert|prompt)\s*\(/.test(src), '不应使用 window.confirm/alert/prompt');
  assert.ok(!/console\.\w+\s*\(/.test(src), '不应使用 console');
  assert.ok(!/XMLHttpRequest|sendBeacon|new\s+WebSocket/.test(src), '不应有 XHR/beacon/WebSocket');
  assert.ok(!/<img/.test(src), '不应有 img 外链图片');

  // 4. require 仅 react；无 import/export 语句
  const reqs = src.match(/require\([^)]*\)/g) || [];
  for (const rq of reqs) {
    assert.ok(/^require\(\s*'react'\s*\)$/.test(rq), '只允许 require(\'react\')，发现：' + rq);
  }
  assert.ok(!/^\s*import\s+[^(']/m.test(src), '不应有 import 语句');
  assert.ok(!/^\s*export\s/m.test(src), '不应有 export 语句');

  // 5. 外链：仅允许产品官网 fanqienovel.com（无新增 CDN / 字体 / 第三方）
  const urls = src.match(/https?:\/\/[^\s'"`)\\]+/g) || [];
  for (const u of urls) {
    if (u.includes('…')) continue; // 输入框 placeholder 占位文本（https://…），不是真实链接
    assert.ok(u.startsWith('https://fanqienovel.com'), '发现非官网外链：' + u);
  }

  // 6. 写接口调用点白名单（/fanqie/upload 永不出现为调用点）
  assert.ok(!/(getJson|postJson|fetch)\(\s*'\/fanqie\/upload'/.test(src), '不应调用 /fanqie/upload');
  const apiCalls = [...new Set((src.match(/(?:getJson|postJson)\(\s*'\/[^']+'/g) || []).map((s) => s.replace(/^(getJson|postJson)\(\s*'/, '').replace(/'$/, '')))];
  const allowed = new Set([
    '/state', '/books/save', '/books/archive?id=', '/books/archive/save', '/accounts/save', '/accounts/clear',
    '/model-settings/save', '/fanqie/status', '/fanqie/login/open',
    '/fanqie/probe', '/fanqie/login/close', '/fanqie/profile/reset',
    '/fanqie/publish/status', '/fanqie/publish/chapter',
  ]);
  for (const p of apiCalls) {
    assert.ok(allowed.has(p), '发现白名单外的接口调用：' + p);
  }
});

// =====================================================================
// (n) 多平台夹具：非番茄卡保留自身头部/纹章/外框（无 embedded 类）；
//     番茄卡为唯一 embedded；抬头纹章与卡片纹章并存不冲突
// =====================================================================
test('n) 多平台夹具：非番茄卡保留自身头部与外框，番茄卡为唯一 embedded', async () => {
  const platforms2 = [
    { id: 'fanqie', name: '番茄小说', loginUrl: 'https://fanqienovel.com/writer/zone/', credentialKinds: ['password', 'token', 'session'] },
    { id: 'qidian', name: '起点', loginUrl: 'https://qidian.example.com/', credentialKinds: ['password'] },
  ];
  const h = await bootOnAccounts({
    state: baseState({ platforms: platforms2, accounts: [credAccount()] }),
    channel: chan({ state: 'window_closed' }),
    publish: pub({ candidates: [], jobs: [] }),
  });
  try {
    await hubSwitch(h, 'memo');
    const tree = h.mini.tree;
    const cards = byClass(tree, 'nst-account-card');
    assert.equal(cards.length, 2, '备忘视图应渲染两张平台卡');
    const embedded = byClass(tree, 'nst-account-card-embedded');
    assert.equal(embedded.length, 1, 'embedded 卡应恰好一张（番茄）');
    // 番茄 embedded 卡：无页级头部、aria-label 生效
    const fanqieCard = embedded[0];
    assert.equal(fanqieCard.props['aria-label'], '番茄小说 登录备忘');
    assert.equal(allNodes(fanqieCard).filter((x) => x.props && typeof x.props.className === 'string' && x.props.className.split(/\s+/).includes('nst-account-head')).length, 0, 'embedded 番茄卡不应有页级头部');
    // 非番茄卡（起点）：保留自身头部/纹章/aria-labelledby，且无 embedded 类
    const qidianCard = cards.find((c) => !String(c.props.className || '').split(/\s+/).includes('nst-account-card-embedded'));
    assert.ok(qidianCard, '起点卡应存在');
    assert.equal(qidianCard.props['aria-labelledby'], 'nst-acct-qidian-title');
    const qHead = allNodes(qidianCard).filter((x) => x.props && typeof x.props.className === 'string' && x.props.className.split(/\s+/).includes('nst-account-head'));
    assert.equal(qHead.length, 1, '非番茄卡应保留自身头部');
    const qEmblem = allNodes(qidianCard).filter((x) => x.props && x.props['data-platform'] === 'qidian' && typeof x.props.className === 'string' && x.props.className.split(/\s+/).includes('nst-plat-emblem'));
    assert.equal(qEmblem.length, 1, '非番茄卡应保留自身纹章');
    assert.ok(textOf(qidianCard).includes('起点'), '非番茄卡应显示自身平台名');
    assert.ok(byId(tree, 'nst-acct-qidian-title'), '非番茄卡 h3 锚点应存在（aria-labelledby 可解析）');
    // 全树纹章：抬头番茄纹章 + 起点卡纹章 = 2（单平台时 c 已断言唯一）
    assert.equal(byClass(tree, 'nst-plat-emblem').length, 2, '全树应恰有两枚纹章：抬头番茄 + 起点卡');
    // 通道视图在多平台下不受影响
    await hubSwitch(h, 'channel');
    assert.ok(textOf(h.mini.tree).includes('专用通道状态'), '多平台下通道视图应正常');
    assert.ok(byId(h.mini.tree, 'nst-fq-open'), '多平台下通道操作应保留');
  } finally {
    h.mini.unmount();
  }
});
