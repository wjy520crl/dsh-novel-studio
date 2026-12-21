// lib/cdp.mjs — Zero-dependency CDP primitives for the dedicated logged-in Fanqie Chrome profile.
// Targets Node >= 22 on Windows. Reads ONLY DevToolsActivePort + /json/list.
// NEVER reads cookies, localStorage, tokens or password stores; never stores request headers/postData.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DEFAULT_DATA_ROOT = path.resolve(
  (process.env.NOVEL_STUDIO_DATA_ROOT || '').trim() || path.join(os.homedir(), '.dsh', 'dsh-novel-studio'),
);
/** 专用 Chrome profile 的默认可移植位置：<dataRoot>/channel/fanqie/profile；可用 FANQIE_PROFILE_DIR 覆盖。 */
export const DEFAULT_PROFILE_DIR =
  process.env.FANQIE_PROFILE_DIR ||
  path.join(DEFAULT_DATA_ROOT, 'channel', 'fanqie', 'profile');

export class TimeoutError extends Error {
  constructor(message) { super(message); this.name = 'TimeoutError'; }
}
export class CdpError extends Error {
  constructor(message) { super(message); this.name = 'CdpError'; }
}

/** Read the CDP port (line 1) and browser WS path (line 2) that Chrome wrote itself. Read-only. */
export function readDevToolsPort(profileDir = DEFAULT_PROFILE_DIR) {
  const lines = fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/).map((s) => s.trim());
  const port = Number.parseInt(lines[0] || '', 10);
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) throw new CdpError('Invalid DevToolsActivePort port');
  return { port, browserWsPath: lines[1] || '' };
}

export async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new CdpError(`GET /json/list failed: HTTP ${res.status}`);
  return res.json();
}

/** Pick the dedicated Chrome tab: page + exact id or Fanqie writer URL. */
export function pickWriterTarget(targets, { id = null } = {}) {
  const pages = targets.filter((t) => t && t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string');
  const hit = id ? pages.find((t) => t.id === id) : pages.find((t) => /^https:\/\/fanqienovel\.com\/main\/writer\//.test(t.url || ''));
  if (!hit) throw new CdpError(id ? `Target not found: ${id}` : 'No Fanqie writer page target found');
  return hit;
}

async function browserRequest(profileDir, method, params, timeoutMs = 10000) {
  const { port, browserWsPath } = readDevToolsPort(profileDir);
  if (!browserWsPath) throw new CdpError('DevToolsActivePort has no browser WS path');
  const ws = new WebSocket(`ws://127.0.0.1:${port}${browserWsPath}`);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CdpError('Browser WS open timeout')), timeoutMs);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new CdpError('Browser WS open failed')); };
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new CdpError(`CDP browser timeout: ${method}`)), timeoutMs);
      ws.onmessage = (ev) => {
        let msg; try { msg = JSON.parse(String(ev.data)); } catch { return; }
        if (msg.id !== 1) return;
        clearTimeout(timer);
        if (msg.error) reject(new CdpError(`${method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        else resolve(msg.result || {});
      };
      ws.send(JSON.stringify({ id: 1, method, params: params || {} }));
    });
  } finally { try { ws.close(); } catch { /* ignore */ } }
}

/** Open ONE new tab (background). `url` is a GET navigation; restrict to Fanqie writer pages. */
export async function createTab(profileDir, url, { background = true } = {}) {
  if (!/^https:\/\/fanqienovel\.com\/main\/writer\//.test(url)) throw new CdpError('createTab only accepts Fanqie /main/writer/ URLs');
  const r = await browserRequest(profileDir, 'Target.createTarget', { url, background });
  if (!r.targetId) throw new CdpError('Target.createTarget returned no targetId');
  return r.targetId;
}

/** Bring a tab of the dedicated Chrome to the front. Background tabs do NOT process CDP mouse input. */
export async function activateTab(profileDir, targetId) {
  await browserRequest(profileDir, 'Target.activateTarget', { targetId });
}

export async function closeTab(profileDir, targetId) {
  try { return await browserRequest(profileDir, 'Target.closeTarget', { targetId }); } catch { return { success: false }; }
}

export async function waitForTarget(port, predicate, { timeoutMs = 20000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const targets = await listTargets(port);
    const hit = targets.find(predicate);
    if (hit) return hit;
    if (Date.now() >= deadline) throw new TimeoutError('waitForTarget timeout');
    await sleep(intervalMs);
  }
}

/** Connect to ONE page target. All parsing of /json/list, /json/version etc. is intentionally not done here. */
export async function connectPage(targetId, { profileDir = DEFAULT_PROFILE_DIR, timeoutMs = 20000, outDir = null } = {}) {
  const { port } = readDevToolsPort(profileDir);
  const target = pickWriterTarget(await listTargets(port), { id: targetId });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new CdpError('Page WS open timeout')), timeoutMs);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new CdpError('Page WS open failed')); };
  });

  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  const requests = new Map(); // requestId -> sanitized request record (no headers/postData)
  const requestOrder = [];
  let networkOn = false;

  const emit = (method, params) => {
    const fns = listeners.get(method);
    if (fns) for (const fn of [...fns]) { try { fn(params); } catch { /* listener errors must not kill the socket */ } }
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(String(ev.data)); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id); clearTimeout(p.timer);
      if (msg.error) p.reject(new CdpError(`${p.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
      else p.resolve(msg.result || {});
      return;
    }
    const m = msg.method; if (!m) return;
    const p = msg.params || {};
    if (m === 'Network.requestWillBeSent') {
      const url = p.request?.url || ''; let pathname = url;
      try { pathname = new URL(url).pathname; } catch { /* keep raw */ }
      if (/^\/api\/|^\/app\//.test(pathname) && /fanqienovel\.com|^https?:\/\//.test(url)) {
        const rec = { requestId: p.requestId, method: p.request.method, urlPath: pathname, hasPostData: !!p.request.postData, status: null, mime: null, done: false, failed: false, ts: Date.now() };
        requests.set(p.requestId, rec); requestOrder.push(p.requestId);
      }
    } else if (m === 'Network.responseReceived') {
      const r = requests.get(p.requestId);
      if (r) { r.status = p.response?.status ?? null; r.mime = p.response?.mimeType ?? null; }
    } else if (m === 'Network.loadingFinished') {
      const r = requests.get(p.requestId); if (r) { r.done = true; r.finishedAt = Date.now(); }
    } else if (m === 'Network.loadingFailed') {
      const r = requests.get(p.requestId); if (r) { r.done = true; r.failed = true; r.errorText = String(p.errorText || '').slice(0, 120); }
    }
    emit(m, p);
  };
  ws.onclose = () => {
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new CdpError('WebSocket closed')); }
    pending.clear();
  };

  const send = (method, params, sendTimeoutMs = timeoutMs) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new TimeoutError(`CDP timeout: ${method}`)); }, sendTimeoutMs);
    pending.set(id, { resolve, reject, timer, method });
    try { ws.send(JSON.stringify({ id, method, params: params || {} })); }
    catch (e) { clearTimeout(timer); pending.delete(id); reject(new CdpError(`WS send failed: ${method}`)); }
  });

  /** Runtime.evaluate expression in page; awaitPromise + returnByValue. No DOM dumps are persisted by this helper. */
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new CdpError(`Page JS exception: ${String(r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 500)}`);
    return r.result?.value;
  };

  const on = (method, fn) => { if (!listeners.has(method)) listeners.set(method, new Set()); listeners.get(method).add(fn); return () => listeners.get(method)?.delete(fn); };

  const enableNetwork = async () => { if (!networkOn) { await send('Network.enable'); networkOn = true; } };
  const allRequests = () => requestOrder.map((id) => requests.get(id)).filter(Boolean);
  const findRequest = (pred) => allRequests().find(pred) || null;

  /** Wait until a captured API request matching method + path substring has finished. */
  const waitForRequest = ({ method = 'POST', pathIncludes, timeoutMs: waitMs = 30000 } = {}) => new Promise((resolve, reject) => {
    const match = (r) => r && (!method || r.method === method) && r.urlPath.includes(pathIncludes);
    const existing = allRequests().find((r) => match(r) && r.done);
    if (existing) return resolve(existing);
    let finished = false;
    const cleanup = () => { clearTimeout(timer); clearInterval(poll); off1(); off2(); };
    const finish = (r) => { if (finished) return; finished = true; cleanup(); resolve(r); };
    const check = (r) => { if (match(r) && r.done) finish(r); };
    const off1 = on('Network.loadingFinished', (p) => check(requests.get(p.requestId)));
    const off2 = on('Network.loadingFailed', (p) => { const r = requests.get(p.requestId); if (match(r)) { finished = true; cleanup(); reject(new CdpError(`Request failed: ${r.urlPath} (${r.errorText || 'unknown'})`)); } });
    const poll = setInterval(() => { const r = allRequests().find((x) => match(x) && x.done); if (r) finish(r); }, 150);
    const timer = setTimeout(() => { if (finished) return; finished = true; cleanup(); reject(new TimeoutError(`No ${method} ${pathIncludes} response within ${waitMs}ms`)); }, waitMs);
  });

  const getResponseBody = async (requestId) => {
    const r = await send('Network.getResponseBody', { requestId });
    return r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body;
  };
  const responseText = (rec) => getResponseBody(rec.requestId);
  const responseJson = async (rec) => { const txt = await getResponseBody(rec.requestId); try { return JSON.parse(txt); } catch { return { _nonJson: txt.slice(0, 500) }; } };

  /** Poll a JS predicate expression until truthy. Runtime errors during navigation are retried. */
  const waitFor = async (predicateExpr, { timeoutMs: waitMs = 15000, intervalMs = 200, label = 'condition' } = {}) => {
    const deadline = Date.now() + waitMs;
    for (;;) {
      try { const v = await ev(predicateExpr); if (v) return v; } catch { /* navigation in progress */ }
      if (Date.now() >= deadline) throw new TimeoutError(`waitFor timeout: ${label}`);
      await sleep(intervalMs);
    }
  };
  const waitForVisible = (selector, { timeoutMs: waitMs = 15000 } = {}) => waitFor(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { timeoutMs: waitMs, label: `visible ${selector}` },
  );

  /** Element center after scrollIntoView({block:'center'}). For hidden 0x0 inputs use the visible label instead. */
  const rectOf = async (selector, nth = 0) => ev(`(() => {
    const e = document.querySelectorAll(${JSON.stringify(selector)})[${Number(nth)}];
    if (!e) return null;
    e.scrollIntoView({ block: 'center', inline: 'center' });
    const r = e.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], text: (e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60), disabled: !!e.disabled };
  })()`);

  const mouseMove = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const clickAt = async (x, y) => {
    await mouseMove(x, y); await sleep(90);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }); await sleep(70);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const clickSel = async (selector, nth = 0) => {
    const r = await rectOf(selector, nth);
    if (!r) throw new CdpError(`Selector not found: ${selector} [${nth}]`);
    if (r.disabled) throw new CdpError(`Element disabled: ${selector} [${nth}]`);
    await clickAt(r.x, r.y); return r;
  };
  const insertText = (text) => send('Input.insertText', { text });
  const pressKey = async (key, { code = '', keyCode = 0, modifiers = 0 } = {}) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers }); await sleep(40);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  };

  /** Screenshot into outDir (must be explicit). Local-only evidence; may show page UI. */
  const shot = async (name, clip = null) => {
    if (!outDir) throw new CdpError('shot() requires outDir');
    fs.mkdirSync(outDir, { recursive: true });
    const params = { format: 'png', captureBeyondViewport: false };
    if (clip) params.clip = { ...clip, scale: 1 };
    const r = await send('Page.captureScreenshot', params);
    const file = path.join(outDir, name);
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return { file, bytes: fs.statSync(file).size };
  };

  const close = () => { for (const [, p] of pending) { clearTimeout(p.timer); p.reject(new CdpError('Connection closed')); } pending.clear(); try { ws.close(); } catch { /* ignore */ } };

  return { targetId: target.id, send, ev, on, enableNetwork, allRequests, findRequest, waitForRequest, getResponseBody, responseText, responseJson, waitFor, waitForVisible, rectOf, mouseMove, clickAt, clickSel, insertText, pressKey, shot, close };
}
