// lib/draft.mjs — Pure functions for cleaning a finalized Markdown chapter and proving round-trip integrity.
// Covered by the automated tests against synthetic Markdown fixtures.
import fs from 'node:fs';
import crypto from 'node:crypto';

export const sha256Hex = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Strip optional BOM, one leading `# title` line, leading/trailing blank lines; split on blank lines.
 * Body text inside paragraphs is NEVER rewritten. Returns paragraphs joined by "\n\n".
 */
export function prepareDraft(markdown, { stripFirstHeading = true } = {}) {
  let raw = String(markdown).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = raw.split('\n');
  let titleLine = '';
  if (stripFirstHeading && /^#\s+/.test(lines[0] || '')) { titleLine = lines.shift().trim(); }
  const rest = lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
  const paragraphs = rest.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return { titleLine, paragraphs, body: paragraphs.join('\n\n') };
}

export function statsOf(text) {
  const s = String(text).replace(/\r\n?/g, '\n');
  return {
    rawChars: s.length,
    nonWs: s.replace(/\s/g, '').length,
    han: (s.match(/[\u4e00-\u9fff]/g) || []).length,
    paragraphs: s.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean).length,
    newlines: (s.match(/\n/g) || []).length,
    nonWsSha256: sha256Hex(s.replace(/\s/g, '')),
    textSha256: sha256Hex(s),
  };
}

export function readDraftFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const prepared = prepareDraft(raw);
  return { filePath, sourceSha256: sha256Hex(raw), ...prepared, stats: statsOf(prepared.body), firstPara: prepared.paragraphs[0] || '', lastPara: prepared.paragraphs[prepared.paragraphs.length - 1] || '' };
}

/** Chapter title rule observed on the editor (5–30 on platform counter; plain title excludes “第N章”). */
export function validateChapterTitle(title) {
  const t = String(title || '');
  const len = [...t].length;
  if (!t.trim()) return { ok: false, reason: '标题为空' };
  if (/[\r\n]/.test(t)) return { ok: false, reason: '标题不能含换行' };
  if (len < 5) return { ok: false, reason: '标题至少输入5个字' };
  if (len > 30) return { ok: false, reason: '标题不能超过30个字' };
  return { ok: true, len };
}

export function validateChapterNumber(number) {
  const s = String(number ?? '');
  return { ok: /^[1-9]\d{0,3}$/.test(s), value: s, hint: '序号输入框为纯数字（本次实测填 1 显示“第1章”）' };
}

/** Compare editor innerText with the prepared source body. Extra trailing blank lines are tolerated. */
export function compareBody(actualInnerText, expectedBody) {
  const got = String(actualInnerText || '').replace(/\r\n?/g, '\n');
  const exp = String(expectedBody || '').replace(/\r\n?/g, '\n');
  const gotNonWs = got.replace(/\s/g, ''); const expNonWs = exp.replace(/\s/g, '');
  const gotHan = (got.match(/[\u4e00-\u9fff]/g) || []).join('');
  const expHan = (exp.match(/[\u4e00-\u9fff]/g) || []).join('');
  const gotParas = got.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  const expParas = exp.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  let firstDiff = null;
  const n = Math.min(gotNonWs.length, expNonWs.length);
  for (let i = 0; i < n; i++) if (gotNonWs[i] !== expNonWs[i]) { firstDiff = { index: i, got: gotNonWs.slice(Math.max(0, i - 12), i + 12), expected: expNonWs.slice(Math.max(0, i - 12), i + 12) }; break; }
  if (!firstDiff && gotNonWs.length !== expNonWs.length) firstDiff = { index: n, gotLen: gotNonWs.length, expectedLen: expNonWs.length };
  const comparison = {
    rawCharsGot: got.length, rawCharsExpected: exp.length,
    nonWsGot: gotNonWs.length, nonWsExpected: expNonWs.length,
    hanGot: gotHan.length, hanExpected: expHan.length,
    paragraphsGot: gotParas.length, paragraphsExpected: expParas.length,
    nonWsSha256Got: sha256Hex(gotNonWs), nonWsSha256Expected: sha256Hex(expNonWs),
    nonWsExact: gotNonWs === expNonWs, hanExact: gotHan === expHan, paragraphsExact: gotParas.length === expParas.length,
    firstParaExact: (gotParas[0] || '') === (expParas[0] || ''), lastParaExact: (gotParas[gotParas.length - 1] || '') === (expParas[expParas.length - 1] || ''),
    head: got.slice(0, 50), tail: got.slice(-50), firstDiff,
  };
  comparison.pass = comparison.nonWsExact && comparison.hanExact && comparison.paragraphsExact && comparison.firstParaExact && comparison.lastParaExact;
  return comparison;
}

export function assertChapterInput(input) {
  const errors = [];
  if (!/^\d{10,25}$/.test(String(input.bookId || ''))) errors.push('bookId 必须是纯数字书号');
  if (input.draftId != null && !/^\d{10,25}$/.test(String(input.draftId))) errors.push('draftId 若提供必须是纯数字草稿/章节 id');
  if (!validateChapterNumber(input.number).ok) errors.push('number 必须是正整数（本次实测 1）');
  const tv = validateChapterTitle(input.title); if (!tv.ok) errors.push(`title 无效：${tv.reason}`);
  if (!input.sourceMd) errors.push('缺少 sourceMd（定稿 Markdown 路径）');
  if (input.aiDeclaration !== 'yes') errors.push('aiDeclaration 必须为 "yes"（AI 辅助作品须如实声明，不得选否）');
  return { ok: errors.length === 0, errors };
}
