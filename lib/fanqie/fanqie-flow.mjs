// lib/fanqie-flow.mjs — High-level Fanqie writer flows driven through a dedicated logged-in Chrome profile.
// Chapter path: open new chapter -> fill number/title -> Tiptap paste -> 下一步 -> typo reminder -> 全面检测
// -> 发布设置 (AI=是) -> 确认提交 -> 审核中 verification.
// Every write is explicit (`execute:true`); callers must have real human authorization. Stop conditions throw PilotStop.
// The page DOM / copy of the Fanqie writer console may change without notice; failures stop instead of retrying automatically.
import path from 'node:path';
import {
  sleep, createTab, activateTab, closeTab, connectPage, TimeoutError, CdpError,
} from './cdp.mjs';
import { compareBody, readDraftFile, statsOf, validateChapterNumber, validateChapterTitle } from './draft.mjs';

export const WRITER_BASE = 'https://fanqienovel.com/main/writer';
export const CREATE_BOOK_URL = `${WRITER_BASE}/create?enter_from=book_manage`;
export { TimeoutError, CdpError };

export class PilotStop extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'PilotStop'; this.code = code; this.details = details; }
}

const J = JSON.stringify;
const visibleDialogsExpr = `(() => {
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const seen = new Set();
  const els = [];
  for (const m of document.querySelectorAll('.arco-modal, [role="dialog"], .publish-tour-guide')) {
    if (seen.has(m)) continue; seen.add(m);
    const r = m.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) continue;
    if (m.classList.contains('publish-tour-guide')) { els.push({ cls: m.className, tour: true, title: '', text: norm(m.innerText).slice(0, 500), rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], buttons: Array.from(m.querySelectorAll('button')).map((b) => { const br = b.getBoundingClientRect(); return { text: norm(b.innerText), cls: String(b.className), disabled: !!b.disabled, cx: br.x + br.width / 2, cy: br.y + br.height / 2, inTour: true }; }) }); continue; }
    if (m.closest('.publish-tour-guide')) continue;
    els.push({
      cls: String(m.className).slice(0, 180), title: norm((m.querySelector('.arco-modal-title') || {}).innerText || ''), text: norm(m.innerText).slice(0, 4000),
      rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      buttons: Array.from(m.querySelectorAll('button')).map((b) => { const br = b.getBoundingClientRect(); return { text: norm(b.innerText), cls: String(b.className).slice(0, 160), disabled: !!b.disabled, cx: br.x + br.width / 2, cy: br.y + br.height / 2 }; }).filter((b) => b.cx > 0 || b.cy > 0),
    });
  }
  return els;
})()`;

export const visibleDialogs = (page) => page.ev(visibleDialogsExpr);
const readToasts = (page) => page.ev(`Array.from(document.querySelectorAll('.arco-message, .arco-notification')).map((x) => (x.innerText || '').replace(/\\s+/g, ' ').trim()).filter(Boolean).slice(0, 8)`);
const hasVisible = (page, selector) => page.ev(`(() => { const e = document.querySelector(${J(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`);

async function fail(page, outDir, code, message, details = {}) {
  let shotFile = null;
  if (page && outDir) { try { shotFile = (await page.shot(`blocked-${code.toLowerCase()}-${Date.now()}.png`)).file; } catch { /* ignore */ } }
  let dialogs = null; if (page) { try { dialogs = await visibleDialogs(page); } catch { /* ignore */ } }
  throw new PilotStop(code, message, { ...details, shotFile, dialogs });
}

/** Captcha / risk / review-failure signals OUTSIDE the two allowed reminder dialogs. Returns short strings only. */
async function blockerSignals(page) {
  return page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const out = [];
    for (const sel of ['iframe[src*="captcha"]', '[id*="captcha"]', '[class*="captcha"]', '[class*="geetest"]', '[class*="slide-verify"]', '[class*="verify-slider"]']) {
      for (const e of document.querySelectorAll(sel)) { const r = e.getBoundingClientRect(); if (r.width > 0 && r.height > 0) { out.push('captcha-like:' + sel); break; } }
    }
    const txt = Array.from(document.querySelectorAll('.arco-message, .arco-notification')).filter((e) => e.getBoundingClientRect().width > 0).map((e) => norm(e.innerText)).join(' ');
    if (/验证码|滑块|安全验证|操作频繁|请求过于频繁|访问频繁|账号异常|高风险|审核不通过|内容违规|涉嫌违规/.test(txt)) out.push('toast:' + txt.slice(0, 120));
    return out;
  })()`);
}
async function assertNoBlocker(page, outDir, label) {
  const sig = await blockerSignals(page);
  if (sig.length) await fail(page, outDir, 'RISK_OR_CAPTCHA', `风控/验证码/拦截信号（${label}）`, { signals: sig });
}
async function assertNoDialogs(page, outDir, label, allowedTitles = []) {
  const ds = (await visibleDialogs(page)).filter((d) => !d.tour && !allowedTitles.includes(d.title));
  if (ds.length) await fail(page, outDir, 'UNEXPECTED_DIALOG', `出现未预期弹窗（${label}）：${ds[0].title}`, { dialogs: ds });
}

async function waitAnyDialogOrStop(page, outDir, { timeoutMs = 60000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await sleep(350);
    const ds = (await visibleDialogs(page)).filter((d) => !d.tour);
    if (ds.length) return ds;
    const sig = await blockerSignals(page); if (sig.length) await fail(page, outDir, 'RISK_OR_CAPTCHA', '等待弹窗时出现风控/验证码信号', { signals: sig });
    if (Date.now() >= deadline) await fail(page, outDir, 'DIALOG_TIMEOUT', '等待下一弹窗超时', { toasts: await readToasts(page).catch(() => []) });
  }
}

// ───────────────────────────── read-only helpers ─────────────────────────────
export async function readLoginState(page) {
  return page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const body = norm(document.body ? document.body.innerText : '');
    const low = body.toLowerCase();
    const loginMarkers = ['扫码登录', '密码登录', '验证码登录', '获取验证码', '登录/注册'].filter((m) => body.includes(m));
    const cards = document.querySelectorAll('.long-article-table-item').length;
    const createEntry = !!document.querySelector('.book-manage-header-left .write-button');
    const authorMarkers = ['作品管理', '作品运营', '作家等级'].filter((m) => body.includes(m));
    return { url: location.href, loggedIn: loginMarkers.length === 0 && authorMarkers.length >= 2 && (/\\/main\\/writer(\\/|$)/.test(location.pathname)), markers: { loginMarkers, authorMarkers }, cards, createEntry };
  })()`);
}

export async function readBookCards(page) {
  return page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    return Array.from(document.querySelectorAll('.long-article-table-item')).map((c) => {
      const id = c.id.replace('long-article-table-item-', '');
      const t = c.querySelector('.info-content-title, .completion-book-item-title');
      let title = '';
      if (t) { const clone = t.cloneNode(true); clone.querySelectorAll('.essay-activity-tag, .title-tag').forEach((x) => x.remove()); title = norm(clone.textContent); }
      const detail = norm((c.querySelector('.detail, .completion-book-item-detail') || {}).innerText || '');
      const hrefs = Array.from(c.querySelectorAll('a[href]')).map((a) => a.getAttribute('href')).filter((h) => /publish|chapter-manage/.test(h));
      return { bookId: id, title, detail, variant: c.className.includes('completion-book-item') ? 'completion-book-item' : 'home-book-item', actions: Array.from(c.querySelectorAll('.right-btns button, .completion-book-item-actions button')).map((b) => norm(b.innerText)), hrefs };
    });
  })()`);
}

const readHeader = (page) => page.ev(`(() => {
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const b = document.querySelector('.auto-editor-save-btn'); const n = document.querySelector('.auto-editor-next');
  return {
    url: location.href, header: norm((document.querySelector('.publish-header') || {}).innerText || ''),
    status: norm((document.querySelector('.publish-maintain-info-status') || {}).innerText || ''),
    count: norm((document.querySelector('.publish-header-count') || {}).innerText || ''),
    title: (document.querySelector('.serial-editor-title-right input[placeholder="请输入标题"]') || {}).value ?? null,
    number: (document.querySelector('.serial-editor-title-left .left-input input') || {}).value ?? null,
    saveBtn: b ? { text: norm(b.innerText), disabled: !!b.disabled } : null, nextBtn: n ? { text: norm(n.innerText), disabled: !!n.disabled } : null,
    toasts: Array.from(document.querySelectorAll('.arco-message, .arco-notification')).map((x) => norm(x.innerText).slice(0, 160)),
  };
})()`);

// ───────────────────────────── create-book stage ─────────────────────────────
async function dismissCreateGuide(page, outDir) {
  for (let i = 0; i < 3; i++) {
    if (!(await hasVisible(page, '.arco-modal.sign-pattern-guide-modal'))) break;
    const pos = await page.ev(`(() => { const b = document.querySelector('.sign-pattern-guide-confirm-button'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: !!b.disabled, text: b.innerText.trim() }; })()`);
    if (!pos || pos.disabled || pos.text !== '知道了') await fail(page, outDir, 'GUIDE_UNKNOWN', '签约模式说明引导结构异常');
    await page.clickAt(pos.x, pos.y); await sleep(900);
  }
  if (await hasVisible(page, '.arco-modal.sign-pattern-guide-modal')) await fail(page, outDir, 'GUIDE_STUCK', '引导弹窗未能关闭（可见性按 rect>0 判断）');
  await assertNoDialogs(page, outDir, '创建页加载后');
}

async function clickCreateRadio(page, outDir, groupSel, labelText) {
  const pos = await page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const lab = Array.from(document.querySelectorAll(${J(groupSel)} + ' label.arco-radio')).find((l) => norm(l.innerText) === ${J(labelText)});
    if (!lab) return null; const r = lab.getBoundingClientRect(); const inp = lab.querySelector('input[type=radio]');
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, value: inp ? inp.value : null, disabled: !!(inp && inp.disabled) };
  })()`);
  if (!pos) await fail(page, outDir, 'OPTION_NOT_AVAILABLE', `当前页面无选项：${labelText}`, { groupSel });
  if (pos.disabled) await fail(page, outDir, 'OPTION_DISABLED', `选项被禁用：${labelText}`);
  await page.clickAt(pos.x, pos.y); await sleep(450);
  return page.ev(`(() => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim(); const lab = Array.from(document.querySelectorAll(${J(groupSel)} + ' label.arco-radio')).find((l) => norm(l.innerText) === ${J(labelText)}); const inp = lab && lab.querySelector('input[type=radio]'); return inp ? inp.checked : false; })()`);
}

async function clickCategoryItem(page, outDir, group, name) {
  const pos = await page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const m = Array.from(document.querySelectorAll('.arco-modal.category-modal')).find((x) => x.getBoundingClientRect().width > 0);
    if (!m) return { err: 'no category modal' };
    const sec = Array.from(m.querySelectorAll('.category-choose-section')).find((s) => norm((s.querySelector('.category-choose-section-title') || {}).innerText || '') === ${J(group)});
    if (!sec) return { err: 'no section ' + ${J(group)} };
    const it = Array.from(sec.querySelectorAll('.category-choose-item')).find((x) => norm((x.querySelector('.category-choose-item-title') || {}).innerText || '') === ${J(name)});
    if (!it) return { err: 'no item ' + ${J(group)} + '/' + ${J(name)} };
    it.scrollIntoView({ block: 'center', inline: 'center' });
    const r = it.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, hitSelf: !!(hit && (it === hit || it.contains(hit))) };
  })()`);
  if (pos.err) await fail(page, outDir, 'TAG_NOT_FOUND', `标签候选不存在：${group}/${name}`, pos);
  if (!pos.hitSelf) await fail(page, outDir, 'TAG_NOT_CLICKABLE', `标签被遮挡：${group}/${name}`);
  await page.clickAt(pos.x, pos.y); await sleep(480);
  const after = await page.ev(`(() => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim(); const m = Array.from(document.querySelectorAll('.arco-modal.category-modal')).find((x) => x.getBoundingClientRect().width > 0); return { selected: m ? Array.from(m.querySelectorAll('.category-choose-selected-item')).map((x) => norm(x.innerText)) : [], toasts: Array.from(document.querySelectorAll('.arco-message, .arco-notification')).map((x) => norm(x.innerText).slice(0, 140)) }; })()`);
  if (!after.selected.includes(name)) await fail(page, outDir, 'TAG_NOT_SELECTED', `标签点击后未选中：${group}/${name}`, after);
  if (after.toasts.length) await fail(page, outDir, 'TAG_WARNING', `选择标签时出现提示：${after.toasts.join(' / ')}`, after);
}

async function pickCategoryTags(page, outDir, { controlId, modalTitle, tags }) {
  if (!tags.length) return [];
  const trigger = await page.rectOf(`#${controlId} .select-view`, 0);
  if (!trigger) await fail(page, outDir, 'TAG_ENTRY_MISSING', `找不到标签入口 #${controlId}`);
  await page.clickAt(trigger.x, trigger.y); await sleep(900);
  const open = await page.ev(`(() => { const m = Array.from(document.querySelectorAll('.arco-modal.category-modal')).find((x) => x.getBoundingClientRect().width > 0); return m ? (m.querySelector('.arco-modal-title') || {}).innerText.trim() : null; })()`);
  if (open !== modalTitle) await fail(page, outDir, 'TAG_MODAL_MISMATCH', `标签弹窗标题应为 ${modalTitle}，实际 ${open}`);
  for (const t of tags) await clickCategoryItem(page, outDir, t.group, t.name);
  const before = await page.ev(`(() => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim(); const m = Array.from(document.querySelectorAll('.arco-modal.category-modal')).find((x) => x.getBoundingClientRect().width > 0); return { selected: Array.from(m.querySelectorAll('.category-choose-selected-item')).map((x) => norm(x.innerText)) }; })()`);
  const want = tags.map((t) => t.name).sort(); const got = [...before.selected].sort();
  if (J(want) !== J(got)) await fail(page, outDir, 'TAG_SET_MISMATCH', `${modalTitle} 选中集合不符`, { want, got });
  const confirmPos = await page.ev(`(() => { const m = Array.from(document.querySelectorAll('.arco-modal.category-modal')).find((x) => x.getBoundingClientRect().width > 0); const b = Array.from(m.querySelectorAll('.arco-modal-footer button')).find((x) => x.innerText.trim() === '确认'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: !!b.disabled }; })()`);
  if (!confirmPos || confirmPos.disabled) await fail(page, outDir, 'TAG_CONFIRM_DISABLED', `${modalTitle} 确认按钮不可用`);
  await page.clickAt(confirmPos.x, confirmPos.y); await sleep(900);
  if (await hasVisible(page, '.arco-modal.category-modal')) await fail(page, outDir, 'TAG_MODAL_STUCK', `${modalTitle} 确认后弹窗未关闭`);
  return page.ev(`Array.from(document.querySelectorAll('#${controlId} .create-category-item')).map((x) => (x.innerText || '').replace(/\\s+/g, ' ').trim())`);
}

async function readCreateForm(page) {
  return page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const f = document.querySelector('form.form'); if (!f) return null;
    const val = (sel) => { const e = f.querySelector(sel); return e ? e.value : null; };
    const chips = (id) => Array.from(f.querySelectorAll('#' + id + ' .create-category-item')).map((x) => norm(x.innerText));
    const selectedActs = Array.from(document.querySelectorAll('.create-activity .essay-activity-item')).filter((x) => x.querySelector('.essay-activity-item-radio-icon-selected'));
    return {
      url: location.href, name: val('#name input'), heroes: Array.from(f.querySelectorAll('#roleList input')).map((i) => i.value), intro: val('#descRow textarea'),
      radios: { signPattern: Array.from(f.querySelectorAll('input[name="signPattern"]')).map((r) => ({ value: r.value, checked: r.checked })), pindao: Array.from(f.querySelectorAll('input[name="pindao"]')).map((r) => ({ value: r.value, checked: r.checked })) },
      readingSelected: chips('selectRow'), contentSelected: chips('activitySelectRow'),
      activity: { count: document.querySelectorAll('.create-activity .essay-activity-item').length, selected: selectedActs.length },
      agreementBlocks: document.querySelectorAll('.half-serial-agreement').length,
      warnings: Array.from(f.querySelectorAll('.cate-warn-label,.target-warn-label,.name-warn-label,.textarea-warn-label,.form-role-wran')).map((x) => norm(x.innerText)),
      toasts: Array.from(document.querySelectorAll('.arco-message, .arco-notification')).map((x) => norm(x.innerText).slice(0, 160)),
      activityItems: Array.from(document.querySelectorAll('.create-activity .essay-activity-item')).map((x) => ({ id: x.id, selected: !!x.querySelector('.essay-activity-item-radio-icon-selected') })),
    };
  })()`);
}

async function typeControlledField(page, outDir, selector, nth, text, label) {
  const r = await page.rectOf(selector, nth);
  if (!r) await fail(page, outDir, 'FIELD_MISSING', `找不到字段 ${label} (${selector})`);
  await page.clickAt(r.x, r.y); await sleep(220);
  const focused = await page.ev(`(() => { const e = document.activeElement; const t = document.querySelectorAll(${J(selector)})[${Number(nth)}]; return e === t; })()`);
  if (!focused) await fail(page, outDir, 'FIELD_NOT_FOCUSED', `字段未获得焦点：${label}`);
  const existing = await page.ev(`document.querySelectorAll(${J(selector)})[${Number(nth)}].value || ''`);
  if (existing) { await page.pressKey('a', { code: 'KeyA', keyCode: 65, modifiers: 2 }); await sleep(100); } // replace path: real run started from empty fields
  await page.insertText(String(text)); await sleep(320);
  const got = await page.ev(`document.querySelectorAll(${J(selector)})[${Number(nth)}].value`);
  if (got !== String(text)) await fail(page, outDir, 'FIELD_VALUE_MISMATCH', `字段回读不一致：${label}`, { expectedLen: String(text).length, gotLen: (got || '').length });
  return got;
}

async function submitCreateBook(page, meta, outDir) {
  if (outDir) await page.shot('pilot-create-filled.png', { x: 622, y: 120, width: 926, height: 880 }).catch(() => null);
  const pre = await readCreateForm(page);
  const wantSign = meta.signPatternValue ?? '2'; const wantReader = meta.readerValue ?? '0';
  const ok = pre && pre.name === meta.bookName && pre.heroes[0] === meta.heroes[0] && pre.heroes[1] === meta.heroes[1] && pre.intro === meta.intro
    && pre.radios.signPattern.some((r) => r.value === wantSign && r.checked) && pre.radios.pindao.some((r) => r.value === wantReader && r.checked)
    && pre.readingSelected.length === meta.readingTags.length && pre.contentSelected.length === (meta.contentTags || []).length
    && pre.activity.selected === 0 && pre.agreementBlocks === 0 && pre.warnings.length === 0 && pre.toasts.length === 0;
  if (!ok) await fail(page, outDir, 'CREATE_PRECHECK_FAILED', '提交前字段/标签/征文/协议回读校验不通过', { pre: { ...pre, intro: `len=${(pre && pre.intro || '').length}` } });
  if ((await visibleDialogs(page)).length) await fail(page, outDir, 'DIALOG_BEFORE_CREATE', '点击立即创建前出现弹窗');
  const btn = await page.ev(`(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => !x.closest('.arco-modal') && (x.innerText || '').trim() === '立即创建' && x.getBoundingClientRect().width > 0); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: !!b.disabled, hitSelf: !!(hit && (hit === b || b.contains(hit))) }; })()`);
  if (!btn || btn.disabled || !btn.hitSelf) await fail(page, outDir, 'CREATE_BUTTON_UNAVAILABLE', '「立即创建」不可点击');
  await page.clickAt(btn.x, btn.y); // exactly once
  const rec = await page.waitForRequest({ method: 'POST', pathIncludes: '/api/author/book/create/v0/', timeoutMs: 25000 });
  const json = await page.responseJson(rec);
  if (rec.status !== 200 || json.code !== 0 || !json.data || !json.data.book_id) await fail(page, outDir, 'CREATE_FAILED', `创建接口失败/未知：HTTP ${rec.status} code ${json.code} ${json.message || ''}`, { response: json });
  const bookId = String(json.data.book_id);
  await page.waitFor(`location.href.includes(${J('/book-info/' + bookId)})`, { timeoutMs: 15000, label: 'create redirect to book-info' }).catch(async () => fail(page, outDir, 'CREATE_REDIRECT_TIMEOUT', '创建接口成功但未跳转新书信息页', { bookId }));
  return { bookId, createApi: { status: rec.status, code: json.code, message: json.message, book_id: bookId }, pre };
}

/** Stage (b): create one official book. `meta` fields: bookName, signModeLabel, readerLabel, readingTags[{group,name}], contentTags, heroes[2], intro. */
export async function runCreateBook(profileDir, meta, { execute = false, outDir = null, keepOpen = false } = {}) {
  if (!execute) return { dryRun: true, wouldOpen: CREATE_BOOK_URL, bookName: meta.bookName, fields: Object.keys(meta) };
  let tabId = null, page = null, success = false;
  try {
    tabId = await createTab(profileDir, CREATE_BOOK_URL, { background: false });
    await sleep(1500); await activateTab(profileDir, tabId); await sleep(500); // background tabs do not process input
    page = await connectPage(tabId, { profileDir, outDir });
    await page.send('Page.enable'); await page.enableNetwork();
    await page.waitForVisible('form.form', { timeoutMs: 30000 });
    await dismissCreateGuide(page, outDir);
    await assertNoBlocker(page, outDir, '创建页');
    // 1) sign mode: choose ONLY the explicitly requested label; never silently fall back to 完本模式.
    const signLabel = meta.signModeLabel || '半连载模式';
    const signChecked = await clickCreateRadio(page, outDir, '#signPattern', signLabel);
    if (!signChecked) await fail(page, outDir, 'SIGN_MODE_NOT_CHECKED', `签约模式未选中：${signLabel}`);
    if (signLabel === '半连载模式') {
      if (await hasVisible(page, '.half-serial-agreement') || (await page.ev(`document.querySelectorAll('.half-serial-agreement').length`)) > 0) await fail(page, outDir, 'AGREEMENT_REQUIRED', '出现半连载协议勾选，按授权停止，不代勾');
      const half = await page.ev(`(() => { const e = document.querySelector('#selectRow'); const hint = e && e.querySelector('.half-serial-category-hint'); return { isHalf: !!(e && e.className.includes('half-serial-category')), hint: hint ? hint.innerText.trim() : '', star: !!(e && e.querySelector('.arco-form-item-symbol')) }; })()`);
      if (!half.isHalf) await fail(page, outDir, 'HALF_SERIAL_STATE_MISSING', '选择半连载后未出现半连载标签状态');
    }
    // 2) target reader
    const readerLabel = meta.readerLabel || '女频';
    const readerChecked = await clickCreateRadio(page, outDir, '#radio', readerLabel);
    if (!readerChecked) await fail(page, outDir, 'READER_NOT_CHECKED', `目标读者未选中：${readerLabel}`);
    await sleep(1500); // categories/labels GET (female: gender=0) is triggered by choosing reader
    await assertNoDialogs(page, outDir, '选择频道后');
    // 3) reading tags + 4) content tags
    const reading = await pickCategoryTags(page, outDir, { controlId: 'selectRow', modalTitle: '阅读标签', tags: meta.readingTags || [] });
    const content = await pickCategoryTags(page, outDir, { controlId: 'activitySelectRow', modalTitle: '内容标签', tags: meta.contentTags || [] });
    // 5) activity: must remain none. If platform pre-selected something, try to toggle each off once; else stop.
    let acts = (await readCreateForm(page)).activity;
    if (acts.selected > 0) {
      for (let i = 0; i < acts.selected; i++) {
        const pos = await page.ev(`(() => { const it = Array.from(document.querySelectorAll('.create-activity .essay-activity-item')).find((x) => x.querySelector('.essay-activity-item-radio-icon-selected')); if (!it) return null; it.scrollIntoView({ block: 'center' }); const r = it.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        if (pos) { await page.clickAt(pos.x, pos.y); await sleep(500); } // generalized branch: default-selected activity was NOT hit in the real run
      }
      acts = (await readCreateForm(page)).activity;
      if (acts.selected > 0) await fail(page, outDir, 'ACTIVITY_CANNOT_CLEAR', '征文活动被默认勾选且无法取消，按授权停止');
    }
    // 6) text fields (React controlled; real click focus + Input.insertText)
    await typeControlledField(page, outDir, '#name input', 0, meta.bookName, '书本名称');
    await typeControlledField(page, outDir, '#roleList input', 0, meta.heroes[0], '主角名1');
    await typeControlledField(page, outDir, '#roleList input', 1, meta.heroes[1], '主角名2');
    await typeControlledField(page, outDir, '#descRow textarea', 0, meta.intro, '作品简介');
    const h = await page.rectOf('.create-back-wrap', 0); if (h) { await page.clickAt(h.x, h.y); await sleep(700); } // blur to trigger field validation
    await assertNoDialogs(page, outDir, '填写元数据后');
    const pre = await readCreateForm(page);
    if (pre.warnings.length || pre.toasts.length) await fail(page, outDir, 'CREATE_VALIDATION_WARNING', '字段校验出现告警', { warnings: pre.warnings, toasts: pre.toasts });
    const result = await submitCreateBook(page, meta, outDir);
    success = true;
    return { ok: true, tabId, ...result };
  } catch (e) {
    if (page && outDir && !(e instanceof PilotStop)) await page.shot(`blocked-create-error-${Date.now()}.png`).catch(() => null);
    throw e;
  } finally {
    if (page) page.close();
    if (tabId && success && !keepOpen) await closeTab(profileDir, tabId);
  }
}

// ───────────────────────────── editor + publish stage ─────────────────────────────
export function resolveChapterInput(chapter, workspaceRoot) {
  const src = chapter.sourceMd ? readDraftFile(resolveFromRoot(workspaceRoot, chapter.sourceMd)) : null;
  return { src, stats: src ? src.stats : null };
}
function resolveFromRoot(root, p) { return path.isAbsolute(p) ? p : path.resolve(root, p); }

async function dismissEditorGuides(page, outDir) {
  const log = [];
  for (let i = 0; i < 8; i++) {
    const t = await page.ev(`(() => { const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim(); const t = document.querySelector('.publish-tour-guide'); if (!t) return null; const r = t.getBoundingClientRect(); const b = t.querySelector('button.guide-card-footer-btn'); if (!(r.width > 0 && r.height > 0) || !b) return null; const br = b.getBoundingClientRect(); return { text: norm(t.innerText).slice(0, 160), btnText: norm(b.innerText), x: br.x + br.width / 2, y: br.y + br.height / 2, cls: String(b.className) }; })()`);
    if (!t) break;
    if (t.btnText !== '下一步' && t.btnText !== '完成' && t.btnText !== '知道了') await fail(page, outDir, 'GUIDE_UNKNOWN_BUTTON', `新手引导按钮异常：${t.btnText}`);
    log.push({ step: t.text, clicked: t.btnText }); await page.clickAt(t.x, t.y); await sleep(750);
  }
  // non-blocking “作者有话说” floating tip; best-effort close, never a blocker.
  const asg = await page.ev(`(() => { const e = document.querySelector('.author-speak-guide-close'); if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
  if (asg) { await page.clickAt(asg.x, asg.y).catch(() => null); await sleep(300); log.push({ authorSpeakTipClosed: await page.ev(`!(() => { const e = document.querySelector('.author-speak-guide'); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`) }); }
  return log;
}

async function readEditor(page) {
  return page.ev(`(() => {
    const ed = document.querySelector('.editor .ProseMirror'); if (!ed) return null;
    const clone = ed.cloneNode(true); clone.querySelectorAll('syl-inline, .ProseMirror-widget, .ProseMirror-separator, .ProseMirror-trailingBreak, img, br').forEach((n) => n.remove());
    const real = (clone.textContent || '').replace(/\\u200b/g, '').trim();
    return { innerText: ed.innerText, textContent: ed.textContent, empty: real.length === 0, paragraphs: ed.querySelectorAll(':scope > p').length };
  })()`);
}

async function pastBody(page) {
  return page.ev(`(() => { const ed = document.querySelector('.editor .ProseMirror'); if (!ed) return { err: 'no editor' }; const text = window.__FANQIE_PASTE_TEXT__; if (typeof text !== 'string') return { err: 'missing paste text' }; const dt = new DataTransfer(); dt.setData('text/plain', text); const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }); const ret = ed.dispatchEvent(ev); return { dispatchRet: ret, dtTextLen: dt.getData('text/plain').length }; })()`);
}

async function waitAutosave(page, outDir, { timeoutMs = 25000 } = {}) {
  const t0 = Date.now(); const deadline = t0 + timeoutMs; let sawSaving = false; let last = null;
  await sleep(700);
  for (;;) {
    last = await readHeader(page);
    if (/保存失败|自动保存失败/.test(last.header + last.status)) await fail(page, outDir, 'AUTOSAVE_FAILED', '编辑器自动保存失败', { header: last.header, toasts: last.toasts });
    const saving = /保存中/.test(last.status + last.header);
    if (saving) sawSaving = true;
    // If we observed 保存中, wait for it to settle. If autosave completed before our first poll, allow a 6s grace window.
    if (!saving && /已保存/.test(last.header) && last.saveBtn && !last.saveBtn.disabled && last.count && (sawSaving || Date.now() - t0 >= 6000)) return last;
    if (Date.now() >= deadline) await fail(page, outDir, 'AUTOSAVE_TIMEOUT', '等待编辑器自动保存超时', { last });
    await sleep(450);
  }
}

async function handlePublishSettings(page, chapter, outDir) {
  const read = () => page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const m = Array.from(document.querySelectorAll('.arco-modal.publish-confirm-container-new')).find((x) => x.getBoundingClientRect().width > 0);
    if (!m) return null; const r = m.getBoundingClientRect();
    return {
      cls: String(m.className).slice(0, 170), title: norm((m.querySelector('.arco-modal-title') || {}).innerText || ''), text: norm(m.innerText), rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      radios: Array.from(m.querySelectorAll('input[type=radio]')).map((i) => { const lab = i.closest('label'); const lr = lab.getBoundingClientRect(); return { value: i.value, checked: i.checked, disabled: i.disabled, labelText: norm(lab.innerText), labelCls: String(lab.className), cx: lr.x + lr.width / 2, cy: lr.y + lr.height / 2 }; }),
      switches: Array.from(m.querySelectorAll('.arco-switch, [role="switch"], button[class*="switch"]')).map((sw) => { const sr = sw.getBoundingClientRect(); return { tag: sw.tagName, cls: String(sw.className).slice(0, 160), role: sw.getAttribute('role'), ariaChecked: sw.getAttribute('aria-checked'), on: sw.classList.contains('arco-switch-checked') || sw.getAttribute('aria-checked') === 'true' || sw.checked === true, cx: sr.x + sr.width / 2, cy: sr.y + sr.height / 2 }; }),
      inputs: Array.from(m.querySelectorAll('input:not([type=radio]):not([type=checkbox]), textarea')).map((i) => ({ tag: i.tagName, type: i.type, placeholder: i.placeholder || '', valueLen: (i.value || '').length, disabled: !!i.disabled })),
      checkboxes: Array.from(m.querySelectorAll('input[type=checkbox]')).map((i) => ({ checked: i.checked, disabled: i.disabled, labelText: norm((i.closest('label') || i.parentElement || {}).innerText || '').slice(0, 100) })),
      links: Array.from(m.querySelectorAll('a[href]')).map((a) => ({ text: norm(a.innerText).slice(0, 80), href: a.getAttribute('href').slice(0, 160) })),
      buttons: Array.from(m.querySelectorAll('button')).map((b) => { const br = b.getBoundingClientRect(); return { text: norm(b.innerText), cls: String(b.className).slice(0, 160), disabled: !!b.disabled, cx: br.x + br.width / 2, cy: br.y + br.height / 2, w: br.width, h: br.height }; }),
    };
  })()`);
  let d = await read();
  if (!d || d.title !== '发布设置') await fail(page, outDir, 'SETTINGS_MODAL_MISSING', '未找到标题为「发布设置」的弹窗', { dialog: d });
  if (!d.text.includes(`第${chapter.number}章`) || !d.text.includes(chapter.title)) await fail(page, outDir, 'SETTINGS_CHAPTER_MISMATCH', '发布设置中的章节序号/标题与预期不符', { text: d.text });
  if (d.checkboxes.length > 0) await fail(page, outDir, 'AGREEMENT_OR_CHECKBOX', '发布设置出现勾选框（疑似协议/确认项），按授权停止，不代勾', { dialog: d });
  if (d.links.some((l) => /协议|授权|同意|版权|隐私/.test(l.text))) await fail(page, outDir, 'LEGAL_LINK_REQUIRED', '发布设置出现协议/授权链接，按授权停止', { links: d.links });
  // AI declaration: if the field exists, 是 must be genuinely selected. Never click 否.
  let ai = { present: false, selected: 'absent' };
  const yes = d.radios.find((r) => r.labelText === '是'); const no = d.radios.find((r) => r.labelText === '否');
  if (d.radios.length) {
    if (!yes || !no || d.radios.length !== 2) await fail(page, outDir, 'AI_OPTIONS_UNKNOWN', 'AI 单选结构异常', { radios: d.radios });
    if (chapter.aiDeclaration !== 'yes') throw new Error('aiDeclaration must be yes for this AI-assisted pilot');
    if (no.checked) await fail(page, outDir, 'AI_WRONG_DEFAULT', '发布设置默认选中了「否」，停止，不擅自改动', { radios: d.radios });
    if (!yes.checked) { await page.clickAt(yes.cx, yes.cy); await sleep(600); d = await read(); }
    const y2 = d.radios.find((r) => r.value === yes.value); const n2 = d.radios.find((r) => r.value === no.value);
    if (!y2 || !y2.checked || !String(y2.labelCls).includes('arco-radio-checked') || (n2 && n2.checked)) await fail(page, outDir, 'AI_NOT_CONFIRMED', 'AI 单选「是」回读未通过', { radios: d.radios });
    ai = { present: true, selected: '是', value: y2.value, checked: true, negativeChecked: !!(n2 && n2.checked) };
  } else if (chapter.aiDeclaration === 'yes') { ai = { present: false, selected: 'absent', note: '本次流程该版本弹窗未渲染 AI 字段；如平台要求必须如实声明，应停止并人工核对。' }; }
  // Timer: this pilot run had NO timer controls. Generalized branch (untested live): require every switch off; turn one off if needed.
  let timer = { present: d.switches.length > 0, off: true, switches: d.switches.length };
  if (d.switches.length) {
    if (d.switches.length > 1) await fail(page, outDir, 'TIMER_AMBIGUOUS', '出现多个开关，无法确定定时发布开关', { switches: d.switches });
    if (d.switches[0].on) { await page.clickAt(d.switches[0].cx, d.switches[0].cy); await sleep(500); d = await read(); timer = { present: true, off: !(d.switches[0] && d.switches[0].on), switches: d.switches.length, turnedOff: true }; }
    if (!timer.off) await fail(page, outDir, 'TIMER_NOT_OFF', '定时发布开关无法关闭，停止');
  }
  d = await read();
  const confirm = d.buttons.find((b) => /^(确认提交|确认发布|确认修改|确认提交审核)$/.test(b.text) && !b.disabled && /arco-btn-primary/.test(b.cls));
  if (!confirm) await fail(page, outDir, 'CONFIRM_BUTTON_NOT_FOUND', '发布设置确认按钮不存在/不可用', { buttons: d.buttons });
  if (outDir) await page.shot('pilot-publish-settings-ready.png', { x: Math.max(0, d.rect[0] - 8), y: Math.max(0, d.rect[1] - 8), width: d.rect[2] + 16, height: d.rect[3] + 16 }).catch(() => null);
  return { report: { fields: d.text, extraInputs: d.inputs, links: d.links, buttons: d.buttons.map((b) => ({ text: b.text, disabled: b.disabled })) }, ai, timer, confirmText: confirm.text, confirmButton: { cx: confirm.cx, cy: confirm.cy } };
}

async function clickPublishNext(page, outDir) {
  const btn = await page.ev(`(() => { const b = document.querySelector('button.auto-editor-next'); if (!b) return null; const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: (b.innerText || '').trim(), disabled: !!b.disabled, hitSelf: !!(hit && (hit === b || b.contains(hit))) }; })()`);
  if (!btn || btn.disabled || !btn.hitSelf || btn.text !== '下一步') await fail(page, outDir, 'NEXT_BUTTON_UNAVAILABLE', '编辑器右上角「下一步」不可用/被遮挡');
  const at = new Date().toISOString(); await page.clickAt(btn.x, btn.y); return { x: btn.x, y: btn.y, at };
}

async function drivePublishDialogs(page, chapter, outDir) {
  const chain = [];
  for (let step = 0; step < 12; step++) {
    const ds = (await waitAnyDialogOrStop(page, outDir, { timeoutMs: 60000 })).filter((d) => !d.tour);
    const d = ds[0];
    if (d.cls.includes('publish-confirm-container-new') || d.title === '发布设置') {
      const settings = await handlePublishSettings(page, chapter, outDir);
      return { chain, settings };
    }
    if (d.title === '发布提示' && /错别字未修改/.test(d.text) && d.text.includes('是否确定提交')) {
      const b = d.buttons.find((x) => x.text === '提交' && !x.disabled);
      if (!b || !d.buttons.some((x) => x.text === '取消')) await fail(page, outDir, 'TYPO_DIALOG_UNKNOWN', '错别字提醒弹窗按钮异常', { dialog: d });
      chain.push({ type: 'typo_reminder', text: d.text, button: '提交' });
      await page.clickAt(b.cx, b.cy); await sleep(900); continue; // one confirm, go on
    }
    if (d.title === '请选择内容检测方式' && /全面检测/.test(d.text) && /仅基础检测/.test(d.text)) {
      const b = d.buttons.find((x) => x.text === '全面检测' && !x.disabled);
      if (!b) await fail(page, outDir, 'DETECTION_BUTTON_MISSING', '内容检测弹窗缺少「全面检测」按钮', { dialog: d });
      chain.push({ type: 'detection_method', text: d.text, button: '全面检测' });
      await page.clickAt(b.cx, b.cy); await sleep(700); continue;
    }
    await fail(page, outDir, 'UNKNOWN_DIALOG', `未知/高风险弹窗：${d.title}`, { dialog: d, chain });
  }
  await fail(page, outDir, 'DIALOG_LOOP', '弹窗处理步数超限');
}

async function confirmAndAwait(page, settings, { outDir, bookId, chapterId }) {
  // Re-read the live confirm button immediately before clicking; click exactly once.
  const b = await page.ev(`(() => { const m = Array.from(document.querySelectorAll('.arco-modal.publish-confirm-container-new')).find((x) => x.getBoundingClientRect().width > 0); if (!m) return null; const b = Array.from(m.querySelectorAll('button')).find((x) => (x.innerText || '').trim() === ${J(settings.confirmText)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: !!b.disabled, text: b.innerText.trim() }; })()`);
  if (!b || b.disabled) await fail(page, outDir, 'CONFIRM_UNAVAILABLE', '确认提交按钮不可用');
  const clickedAt = new Date().toISOString();
  await page.clickAt(b.x, b.y); // exactly once, no retry
  const toasts = []; const deadline = Date.now() + 60000; let rec = null; let postDialog = null;
  while (Date.now() < deadline) {
    await sleep(260);
    try {
      const ts = await readToasts(page); for (const t of ts) if (!toasts.includes(t)) toasts.push(t);
      const ds = (await visibleDialogs(page)).filter((d) => !d.tour);
      if (ds.length && !ds[0].cls.includes('publish-confirm-container-new')) { postDialog = ds; break; }
      if (toasts.some((t) => /失败|错误|异常|频繁|违规|验证码|安全验证/.test(t))) await fail(page, outDir, 'PUBLISH_TOAST_ERROR', '提交后出现失败/风控提示', { toasts });
      if (!rec) { const r = page.findRequest((x) => x.method === 'POST' && x.urlPath.includes('/api/author/publish_article/') && x.done); if (r) rec = r; }
      const href = await page.ev('location.href');
      if (rec && (/\/chapter-manage\//.test(href) || toasts.some((t) => /已提交|提交成功|发布成功/.test(t)))) { await sleep(700); const ts = await readToasts(page); for (const t of ts) if (!toasts.includes(t)) toasts.push(t); break; }
    } catch { /* SPA navigation may destroy the execution context briefly */ }
  }
  if (postDialog) await fail(page, outDir, 'POST_CONFIRM_DIALOG', `确认提交后出现后续弹窗，需人工判断：${postDialog[0].title}`, { dialogs: postDialog, toasts });
  if (!rec) await fail(page, outDir, 'PUBLISH_RESULT_UNKNOWN', '提交后未捕获到发布接口响应，结果未知，禁止重试；请只读刷新核对', { toasts });
  let json = null; try { json = await page.responseJson(rec); } catch { json = null; }
  if (rec.status !== 200 || !json || json.code !== 0) await fail(page, outDir, 'PUBLISH_FAILED', `发布接口失败：HTTP ${rec.status} code ${json && json.code} ${json && json.message}`, { response: json, toasts });
  const itemId = String(json.data && json.data.item_id || '');
  if (itemId !== String(chapterId)) await fail(page, outDir, 'ITEM_ID_MISMATCH', '发布返回 item_id 与草稿 chapterId 不一致', { expected: chapterId, actual: itemId, response: json });
  return { ok: true, clickedAt, confirmText: settings.confirmText, api: { path: rec.urlPath, status: rec.status, code: json.code, message: json.message, item_id: itemId, tips: json.data && json.data.tips || '' }, toasts, finalUrl: await page.ev('location.href') };
}

/** Read-only verification on chapter-manage: list row + draft box state (clicking only the tab headers). */
export async function verifyPublishedChapter(page, { bookId, chapterId, expectedTitle, outDir = null }) {
  const readPage = () => page.ev(`(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const wrap = document.querySelector('.content-card-wrap.path-prefix-chapter-manage');
    const table = document.querySelector('.chapter-table table');
    const headers = table ? Array.from(table.querySelectorAll('thead th')).map((th) => norm(th.innerText)) : [];
    const rows = table ? Array.from(table.querySelectorAll('tbody tr')).map((tr) => ({ cells: Array.from(tr.querySelectorAll('td')).map((td) => norm(td.innerText)), links: Array.from(tr.querySelectorAll('a[href]')).map((a) => a.getAttribute('href')) })) : [];
    const draftWrap = document.querySelector('.draft-table');
    const txt = norm(wrap ? wrap.innerText : '');
    const m = txt.match(/共\\s*(\\d+)\\s*篇草稿/);
    return { url: location.href, activeTab: norm((document.querySelector('.chapter-manage-tabs .arco-tabs-header-title-active, .arco-tabs-header-title-active') || {}).innerText || ''), wrapText: txt.slice(0, 1200), headers, rows, draftCount: m ? Number(m[1]) : null, draftText: norm(draftWrap ? draftWrap.innerText : '').slice(0, 500), toasts: Array.from(document.querySelectorAll('.arco-message, .arco-notification')).map((x) => norm(x.innerText).slice(0, 180)), dialogs: Array.from(document.querySelectorAll('.arco-modal')).filter((m2) => m2.getBoundingClientRect().width > 0).map((m2) => norm(m2.innerText).slice(0, 180)) };
  })()`);
  let list = null; const deadline = Date.now() + 30000;
  for (;;) {
    try { list = await readPage(); } catch { list = null; }
    if (list && /\/chapter-manage\//.test(list.url) && list.url.includes(bookId) && list.rows.some((r) => r.cells[0] && r.cells[0].includes(expectedTitle))) break;
    if (Date.now() >= deadline) await fail(page, outDir, 'CHAPTER_ROW_NOT_FOUND', '提交后章节管理未找到本章行', { last: list, expectedTitle });
    await sleep(400);
  }
  if (outDir) await page.shot('pilot-chapter-manage-after-submit.png', { x: 590, y: 100, width: 990, height: 620 }).catch(() => null);
  const row = list.rows.find((r) => r.cells[0] && r.cells[0].includes(expectedTitle));
  const targetRow = { title: row.cells[0], wordCountDisplay: row.cells[1], typoCount: row.cells[2], status: row.cells[3], publishTime: row.cells[4], actions: row.cells[5] || '', links: row.links };
  let draftBox = null;
  const tab = await page.ev(`(() => { const t = Array.from(document.querySelectorAll('.chapter-manage-tabs .arco-tabs-header-title')).find((x) => (x.innerText || '').trim() === '草稿箱'); if (!t) return null; t.scrollIntoView({ block: 'center' }); const r = t.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (tab) {
    await page.clickAt(tab.x, tab.y); await sleep(1600); const d = await readPage();
    draftBox = { draftCount: d.draftCount, draftTableText: d.draftText, hasTargetTitle: d.draftText.includes(expectedTitle), url: d.url };
    if (outDir) await page.shot('pilot-draftbox-after-submit.png', { x: 590, y: 100, width: 990, height: 620 }).catch(() => null);
    const back = await page.ev(`(() => { const t = Array.from(document.querySelectorAll('.chapter-manage-tabs .arco-tabs-header-title')).find((x) => (x.innerText || '').trim() === '章节管理'); if (!t) return null; const r = t.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (back) { await page.clickAt(back.x, back.y); await sleep(1200); }
  }
  return { chapterId, expectedTitle, targetRow, listHeaders: list.headers, draftBox, toastsAtVerify: list.toasts, dialogs: list.dialogs };
}

/**
 * Stage (c)(d)(e): fill an existing/new draft and submit it for review.
 * `chapter`: { bookId, draftId?, number, title, sourceMd(abs|workspace-relative), aiDeclaration:"yes" }.
 * Refuses any input carrying `alreadySubmittedOn` (guards one-off submission batches from being replayed).
 */
export async function runPublishChapter(profileDir, chapter, { execute = false, workspaceRoot = process.cwd(), outDir = null, keepOpen = false } = {}) {
  if (chapter.alreadySubmittedOn) throw new PilotStop('ALREADY_SUBMITTED_GUARD', '该示例批次已提交审核，禁止重跑；后续章节请新建 chapter JSON（无 draftId 表示新章）');
  const asset = resolveChapterInput(chapter, workspaceRoot);
  if (!asset.src) throw new Error('sourceMd is required');
  const num = validateChapterNumber(chapter.number); const tv = validateChapterTitle(chapter.title);
  if (!num.ok || !tv.ok || chapter.aiDeclaration !== 'yes') throw new Error('Invalid chapter input: ' + [!num.ok && num.hint, !tv.ok && tv.reason, chapter.aiDeclaration !== 'yes' && 'aiDeclaration must be yes'].filter(Boolean).join('; '));
  if (!execute) return { dryRun: true, bookId: chapter.bookId, draftId: chapter.draftId || null, number: num.value, title: chapter.title, sourceStats: asset.stats, firstPara: asset.src.firstPara, lastPara: asset.src.lastPara };
  const base = `${WRITER_BASE}/${chapter.bookId}/publish/`;
  const url = chapter.draftId ? `${base}${chapter.draftId}?enter_from=newchapter_1` : `${base}?enter_from=newchapter_1`;
  let tabId = null, page = null, success = false;
  try {
    tabId = await createTab(profileDir, url, { background: false });
    await sleep(2000); await activateTab(profileDir, tabId); await sleep(700);
    page = await connectPage(tabId, { profileDir, outDir });
    await page.send('Page.enable'); await page.enableNetwork();
    await page.waitForVisible('.publish-header', { timeoutMs: 40000 }); await page.waitForVisible('.editor .ProseMirror', { timeoutMs: 20000 }); await sleep(900);
    const editorUrl = await page.ev('location.href'); const m = editorUrl.match(/\/publish\/(\d+)\b/);
    if (!m) await fail(page, outDir, 'EDITOR_URL_UNEXPECTED', '未进入草稿编辑器 URL', { editorUrl });
    const chapterId = m[1];
    if (chapter.draftId && chapterId !== String(chapter.draftId)) await fail(page, outDir, 'CHAPTER_ID_MISMATCH', '打开的草稿 id 与预期不一致（可能已提交/转出）', { expected: chapter.draftId, actual: chapterId, editorUrl });
    const guides = await dismissEditorGuides(page, outDir);
    await assertNoDialogs(page, outDir, '进入编辑器后');
    await assertNoBlocker(page, outDir, '进入编辑器后');
    let didEdit = false;
    let ed = await readEditor(page); let preCmp = compareBody(ed.innerText, asset.src.body);
    if (!(ed.empty || preCmp.pass)) await fail(page, outDir, 'BODY_MISMATCH_BEFORE_EDIT', '编辑器现有正文与定稿不一致，停止，不覆盖', { comparison: preCmp, editorUrl });
    // chapter number (e.g. 1) lives in the left inline input; title separately in the right input.
    const st0 = await readHeader(page);
    if (st0.number !== String(chapter.number)) {
      if (st0.number) await fail(page, outDir, 'NUMBER_ALREADY_SET', '编辑器已有不同的章节序号，停止', { existing: st0.number, wanted: String(chapter.number) });
      await typeControlledField(page, outDir, '.serial-editor-title-left .left-input input', 0, String(chapter.number), '章节序号');
      const st1 = await readHeader(page); if (st1.number !== String(chapter.number)) await fail(page, outDir, 'NUMBER_READBACK_FAILED', '序号回读失败', st1);
      didEdit = true;
    }
    if (st0.title !== chapter.title) {
      if (st0.title) await fail(page, outDir, 'TITLE_ALREADY_SET', '编辑器已有不同标题，停止', { existing: st0.title, wanted: chapter.title });
      await typeControlledField(page, outDir, '.serial-editor-title-right input[placeholder="请输入标题"]', 0, chapter.title, '章节标题');
      const st1 = await readHeader(page); if (st1.title !== chapter.title) await fail(page, outDir, 'TITLE_READBACK_FAILED', '标题回读失败', st1);
      didEdit = true;
    }
    // body: if not already exact, only paste into an EMPTY editor (placeholder-only).
    if (!preCmp.pass) {
      if (!ed.empty) await fail(page, outDir, 'EDITOR_NOT_EMPTY', '编辑器非空且与定稿不一致，停止，不追加粘贴', { comparison: preCmp });
      const r = await page.rectOf('.editor .ProseMirror', 0);
      await page.clickAt(r.rect[0] + 160, r.rect[1] + 90); await sleep(350);
      const focused = await page.ev(`(() => { const e = document.activeElement; return !!(e && e.classList && e.classList.contains('ProseMirror') && e.getAttribute('contenteditable') === 'true'); })()`);
      if (!focused) await fail(page, outDir, 'EDITOR_NOT_FOCUSED', '正文编辑器未获得焦点');
      await page.ev(`window.__FANQIE_PASTE_TEXT__ = ${J(asset.src.body)}; true`);
      const pr = await pastBody(page); await page.ev('delete window.__FANQIE_PASTE_TEXT__; true');
      if (pr.err) await fail(page, outDir, 'PASTE_FAILED', '合成粘贴未执行', pr);
      await sleep(1500); didEdit = true;
    }
    if (didEdit) await waitAutosave(page, outDir, { timeoutMs: 30000 }); else await sleep(400);
    ed = await readEditor(page); const cmp = compareBody(ed.innerText, asset.src.body);
    if (!cmp.pass) await fail(page, outDir, 'BODY_MISMATCH_AFTER_PASTE', '正文回读与定稿不一致，禁止继续/保存残缺稿', { comparison: cmp });
    const stReady = await readHeader(page);
    if (stReady.number !== String(chapter.number) || stReady.title !== chapter.title) await fail(page, outDir, 'FIELDS_CHANGED_BEFORE_PUBLISH', '发布前标题/序号回读不一致', stReady);
    if (outDir) await page.shot('pilot-editor-ready.png', { x: 0, y: 0, width: 1920, height: 320 }).catch(() => null);
    const nextPos = await clickPublishNext(page, outDir);
    const { chain, settings } = await drivePublishDialogs(page, chapter, outDir);
    const outcome = await confirmAndAwait(page, settings, { outDir, bookId: chapter.bookId, chapterId });
    const verify = await verifyPublishedChapter(page, { bookId: chapter.bookId, chapterId, expectedTitle: `第${chapter.number}章 ${chapter.title}`, outDir });
    success = true;
    return { ok: true, tabId, bookId: chapter.bookId, draftId: chapter.draftId || null, chapterId, editorUrl, guides, nextClick: nextPos, body: cmp, chain, settings: { ai: settings.ai, timer: settings.timer, confirmText: settings.confirmText, fields: settings.report.fields, extraInputs: settings.report.extraInputs }, outcome, verify };
  } catch (e) {
    if (page && outDir && !(e instanceof PilotStop)) await page.shot(`blocked-publish-error-${Date.now()}.png`).catch(() => null);
    throw e;
  } finally { if (page) page.close(); if (tabId && success && !keepOpen) await closeTab(profileDir, tabId); }
}

/** Optional draft-only stage (proven in the earlier run): click 存草稿 once; never click 下一步. */
export async function saveDraftOnly(page, { outDir = null } = {}) {
  const b = await page.ev(`(() => { const b = document.querySelector('.auto-editor-save-btn'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: !!b.disabled, text: (b.innerText || '').trim() }; })()`);
  if (!b || b.disabled || b.text !== '存草稿') await fail(page, outDir, 'SAVE_DRAFT_UNAVAILABLE', '「存草稿」不可用');
  await page.clickAt(b.x, b.y); // once
  const deadline = Date.now() + 20000;
  for (;;) {
    await sleep(350); const h = await readHeader(page);
    if (/保存失败|出错|失败/.test(h.toasts.join(' '))) await fail(page, outDir, 'SAVE_DRAFT_FAILED', '存草稿失败', h);
    if (h.toasts.some((t) => /保存成功/.test(t))) return { ok: true, clickedAt: new Date().toISOString(), header: h.header, toasts: h.toasts };
    if (Date.now() >= deadline) await fail(page, outDir, 'SAVE_DRAFT_TIMEOUT', '存草稿结果超时', h);
  }
}

export { readCreateForm, readHeader, typeControlledField, handlePublishSettings, confirmAndAwait, verifyPublishedChapter as verifyChapterPage };
