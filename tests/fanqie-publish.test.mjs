// tests/fanqie-publish.test.mjs —— 番茄自动发布（Phase 2）服务与路由测试
// 全部使用 %TEMP% 临时 dataRoot 与注入的 fake runner；绝不启动真实 Chrome、绝不向番茄提交任何内容、
// 不读取/改写真实 novel-team 数据或 profile、不读取 Cookie/真实凭据。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';

import {
  createFanqiePublisher, normalizeStoredJob, safeJobSummary,
  MAX_PUBLISH_JOBS, SUBMITTED_LIKE_STATUSES,
} from '../lib/fanqie-publish.js';
import { PilotStop } from '../lib/fanqie/fanqie-flow.mjs';
import * as store from '../lib/store.js';
import { apply, BASE, MAX_BODY_BYTES } from '../index.js';

const BOOK_ID = '7000000000000000001';
const BOOK_TITLE = '星灯照夜';
const CHAPTER_ID = '7000000000000000101';
const SENTINEL = 'SENTINEL-BODY-TEXT-MUST-NEVER-LEAK-9f3a2b';

// ---------------------------------------------------------------- 夹具

function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-studio-publish-test-'));
  t.after(() => {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* ignore */ }
  });
  return root;
}

function cfgOf(root) {
  return { dataRoot: root };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function chapterMd(number, title, extra = '') {
  return `# 第${number}章 ${title}\n\n${SENTINEL} 第${number}章正文第一段，只有测试用合成内容。\n\n第二段正文，继续合成。\n${extra}`;
}

/** 写入一个可被 discoverBooks 识别的作品（meta.json）+ 若干文件。 */
function writeProject(root, id, { bookId = BOOK_ID, title = BOOK_TITLE, fanqie = true, files = {} } = {}) {
  const meta = store.buildDemoSeed();
  meta.id = id;
  meta.title = title;
  meta.schemaVersion = 1;
  meta.createdAt = `2026-12-21T01:00:00.000Z`;
  meta.updatedAt = `2026-12-21T01:00:00.000Z`;
  meta.uploadPlatforms = fanqie ? [{ platformId: 'fanqie', platformName: '番茄小说', role: 'primary', status: 'planned', bookId, url: '', loginRequired: true }] : [];
  const dir = path.join(root, 'projects', id);
  writeJson(path.join(dir, 'meta.json'), meta);
  for (const [rel, content] of Object.entries(files)) writeText(path.join(dir, rel), content);
  return dir;
}

function baseFiles() {
  return {
    'drafts-human/ch001-v3.md': chapterMd(1, '测试章节一：初稿'),
    'drafts-human/ch001-v4.md': chapterMd(1, '测试章节一：初稿', '\n修订 v4。\n'),
    'drafts-human/ch001-v5.md': chapterMd(1, '测试章节一：初稿', '\n修订 v5。\n'),
    'drafts-human/ch002-v1.md': chapterMd(2, '测试章节二：修订'),
    'drafts-human/ch003-v1.md': chapterMd(3, '第三章测试标题'),
    'drafts-human/notes.md': '不是章节文件，只是备注。\n',
    'final/ch004.md': chapterMd(4, '终稿四测试标题'),
    'chapters/ch005.md': chapterMd(5, '目录五测试标题'),
  };
}

function validBody(over = {}) {
  return {
    projectId: 'trial01',
    number: 2,
    title: '新章测试标题',
    sourceMd: 'drafts-human/ch002-v1.md',
    aiDeclaration: 'yes',
    confirm: { checked: true, bookTitle: BOOK_TITLE },
    ...over,
  };
}

function successResult(over = {}) {
  const chapterId = over.chapterId || CHAPTER_ID;
  const clickedAt = over.clickedAt || '2026-12-21T08:00:00.000Z';
  const verifyBase = {
    chapterId,
    expectedTitle: '第2章 新章测试标题',
    targetRow: {
      title: '第2章 新章测试标题', wordCountDisplay: '-', typoCount: '0', status: '审核中', publishTime: '2026-12-21 16:00', actions: '', links: [],
    },
    listHeaders: ['章节', '字数', '错别字', '状态', '发布时间', '操作'],
    draftBox: { draftCount: 0, draftTableText: '暂无草稿', hasTargetTitle: false, url: 'https://fanqienovel.com/main/writer/chapter-manage/' + BOOK_ID },
    toastsAtVerify: [], dialogs: [],
  };
  return {
    ok: true,
    chapterId,
    outcome: {
      clickedAt, confirmText: '确认提交',
      api: { path: '/api/author/publish_article/v0/', status: 200, code: 0, message: 'success', item_id: chapterId, tips: '' },
      toasts: ['已提交，预计1小时内完成审核'], finalUrl: 'https://fanqienovel.com/main/writer/chapter-manage/' + BOOK_ID,
    },
    verify: verifyBase,
    settings: { ai: { present: true, selected: '是' }, timer: { present: false } },
    body: { pass: true, nonWsExact: true },
    ...over,
  };
}

/** 可手动控制 resolve/reject 的 runner 工厂。 */
function makeRunner() {
  const state = { calls: [], impl: null };
  const runner = (profileDir, chapter, opts) => {
    state.calls.push({ profileDir, chapter: JSON.parse(JSON.stringify(chapter)), opts: JSON.parse(JSON.stringify(opts)) });
    if (typeof state.impl === 'function') return state.impl(profileDir, chapter, opts, state.calls.length - 1);
    return Promise.resolve(successResult());
  };
  return { runner, state };
}

function fakePublisher(root, options = {}) {
  const { runner, state } = options.runnerObj || makeRunner();
  const publisher = createFanqiePublisher({
    config: { dataRoot: root, ...(options.config || {}) },
    runner: options.noRunner ? undefined : runner,
    workspaceRoot: options.workspaceRoot,
    clock: options.clock,
  });
  return { publisher, runner, state, jobsFile: path.join(root, 'channel', 'publish-jobs.json'), auditRoot: path.join(root, 'channel', 'audit') };
}

async function expectReject(promiseOrFn, status, code) {
  let caught = null;
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn);
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, '应抛出错误');
  assert.ok(caught instanceof store.StudioError, '应抛出 StudioError，实际：' + (caught && caught.stack ? caught.stack.split('\n')[0] : caught));
  assert.equal(caught.status, status, 'HTTP 状态：' + caught.message);
  if (code !== undefined) {
    const codes = Array.isArray(code) ? code : [code];
    assert.ok(codes.includes(caught.code), `错误码应为 ${codes.join('/')}，实际 ${caught.code}（${caught.message}）`);
  }
  return caught;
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

// ================================================================ 发现：boundBooks / candidates / jobs

test('getStatus：boundBooks（仅 fanqie 且 bookId 非空）、candidates（drafts-human/chNNN-v*.md + final/chapters，排除已提交章号）、jobs recent first ≤20；纯只读', (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', { files: baseFiles() });
  writeProject(root, 'unbound01', { fanqie: false, title: '未绑定书', files: { 'drafts-human/ch001-v1.md': chapterMd(1, '未绑定书第一章') } });
  writeProject(root, 'emptybook01', { bookId: '   ', title: '空书号书', files: {} });
  writeProject(root, 'otherbook', { bookId: '7000000000000000002', title: '另一本绑定书', files: { 'drafts-human/ch002-v1.md': chapterMd(2, '另一本第二章') } });
  // 已提交记录（历史任务记录风格）：trial01 第 1 章已提交审核；同项目/同哈希的其它记录不应影响不同章号候选
  const jobsFile = path.join(root, 'channel', 'publish-jobs.json');
  const seedJobs = [
    { id: 'seed_trial01_ch1', projectId: 'trial01', platformBookId: BOOK_ID, number: 1, title: '测试章节一：初稿', sourceMd: 'drafts-human/ch001-v5.md', status: 'submitted_for_review', createdAt: '2026-12-21T07:00:00.000Z', updatedAt: '2026-12-21T07:31:00.000Z', chapterId: '7000000000000000102', submittedAt: '2026-12-21T07:30:00.000Z', verifyStatus: 'reviewing', verifyStatusText: '审核中', outDir: 'novel-team/channel/audit/seed_trial01_ch1' },
    { id: 'seed_otherbook_ch2', projectId: 'otherbook', platformBookId: '7000000000000000002', number: 2, title: '另一本第二章', sourceMd: 'drafts-human/ch002-v1.md', status: 'submitted_unverified', createdAt: '2026-12-21T07:05:00.000Z', updatedAt: '2026-12-21T07:05:00.000Z' },
  ];
  writeJson(jobsFile, { schemaVersion: 1, updatedAt: '2026-12-21T07:31:00.000Z', jobs: seedJobs });
  const rawBefore = fs.readFileSync(jobsFile);

  const { publisher, state } = fakePublisher(root);
  const status = publisher.getStatus();
  assert.equal(state.calls.length, 0, 'getStatus 不得调用 runner');
  assert.deepEqual(fs.readFileSync(jobsFile), rawBefore, 'getStatus 不得改写任务文件');

  // boundBooks：仅 trial01 与 otherbook；未绑定/空书号不算；番茄名称固定
  assert.deepEqual(status.boundBooks.map((b) => b.projectId).sort(), ['otherbook', 'trial01']);
  const tb = status.boundBooks.find((b) => b.projectId === 'trial01');
  assert.deepEqual(tb, { projectId: 'trial01', title: BOOK_TITLE, platformBookId: BOOK_ID, platformName: '番茄小说' });
  const ob = status.boundBooks.find((b) => b.projectId === 'otherbook');
  assert.deepEqual(ob, { projectId: 'otherbook', title: '另一本绑定书', platformBookId: '7000000000000000002', platformName: '番茄小说' });

  // candidates：trial01 的 ch001-v3/v4/v5 已提交章号 1 → 排除；ch002-v1、ch003-v1、final/ch004.md、chapters/ch005.md 列出；notes.md 不算
  const rels = status.candidates.map((c) => `${c.projectId}:${c.relativePath}`);
  assert.ok(!rels.some((r) => r.startsWith('trial01:drafts-human/ch001-')), '已提交章号 1 的草稿不得成为候选');
  assert.ok(rels.includes('trial01:drafts-human/ch002-v1.md'));
  assert.ok(rels.includes('trial01:drafts-human/ch003-v1.md'));
  assert.ok(rels.includes('trial01:final/ch004.md'));
  assert.ok(rels.includes('trial01:chapters/ch005.md'));
  assert.ok(!rels.some((r) => r.includes('notes.md')));
  // unbound01 的草稿仍可被发现（候选不要求已绑定；前端可结合 boundBooks 过滤）；emptybook01 无文件
  assert.ok(rels.includes('unbound01:drafts-human/ch001-v1.md'));
  // otherbook ch2 已提交 → 排除
  assert.ok(!rels.includes('otherbook:drafts-human/ch002-v1.md'));
  // emptybook01、otherbook 的已提交项目也不能凭空产生文件
  assert.ok(!rels.some((r) => r.startsWith('emptybook01:')));

  const c2 = status.candidates.find((c) => c.projectId === 'trial01' && c.relativePath === 'drafts-human/ch002-v1.md');
  assert.deepEqual(Object.keys(c2).sort(), ['chapterNumber', 'fileName', 'mtime', 'mtimeMs', 'projectId', 'relativePath', 'size'].sort());
  assert.equal(c2.fileName, 'ch002-v1.md');
  assert.equal(c2.chapterNumber, 2);
  assert.ok(!Number.isNaN(Date.parse(c2.mtime)));
  assert.ok(c2.size > 0);
  assert.equal(status.candidates.find((c) => c.relativePath === 'drafts-human/ch003-v1.md').chapterNumber, 3);
  assert.equal(status.candidates.find((c) => c.relativePath === 'final/ch004.md').chapterNumber, 4);
  assert.equal(status.candidates.find((c) => c.relativePath === 'chapters/ch005.md').chapterNumber, 5);

  // jobs recent first，≤20，安全摘要字段；无 activeJobId
  assert.equal(status.jobs.length, 2);
  assert.equal(status.jobs[0].id, 'seed_otherbook_ch2');
  assert.equal(status.jobs[1].id, 'seed_trial01_ch1');
  assert.equal('activeJobId' in status, false);
  assert.deepEqual(Object.keys(status.jobs[1]).sort(), ['chapterId', 'createdAt', 'id', 'number', 'outDir', 'platformBookId', 'projectId', 'sourceMd', 'status', 'submittedAt', 'title', 'updatedAt', 'verifyStatus', 'verifyStatusText'].sort());
  // 空数据根：status 纯只读，不创建 channel/目录或 publish-jobs.json
  const rootEmpty = tmpRoot(t);
  const empty = fakePublisher(rootEmpty).publisher.getStatus();
  assert.deepEqual(empty, { boundBooks: [], candidates: [], jobs: [] });
  assert.equal(fs.existsSync(path.join(rootEmpty, 'channel')), false, '只读 getStatus 不得创建 channel 目录');
});

// ================================================================ 成功发布链路 + 防重 + 持久化

test('startJob 成功链路：先持久化 running → 仅调用一次 fake runner → submitted_for_review，映射 verify「审核中」/chapterId/outDir；重复同章/同源哈希拒绝并带已有任务；重启仍可读', async (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', { files: baseFiles() });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { runner, state } = makeRunner();
  const result = successResult();
  state.impl = async () => { await gate; return result; };
  const { publisher, jobsFile } = fakePublisher(root, { runnerObj: { runner, state } });
  const workspaceRoot = path.dirname(root);

  // 启动：带 platformBookId 匹配值、标题首尾空白（trim 后保存）
  const body = validBody({ title: '  新章测试标题  ', platformBookId: BOOK_ID });
  const job = publisher.startJob(body);
  assert.equal(job.status, 'running');
  assert.match(job.id, /^fj_/);
  assert.equal(job.projectId, 'trial01');
  assert.equal(job.platformBookId, BOOK_ID);
  assert.equal(job.number, 2);
  assert.equal(job.title, '新章测试标题');
  assert.equal(job.sourceMd, 'drafts-human/ch002-v1.md');
  assert.ok(!Number.isNaN(Date.parse(job.createdAt)));
  assert.equal(job.updatedAt, job.createdAt);
  assert.ok(job.outDir && !path.isAbsolute(job.outDir), 'outDir 应为相对审计目录');
  assert.equal(job.outDir, path.relative(workspaceRoot, path.join(root, 'channel', 'audit', job.id)).split(path.sep).join('/'));
  assert.equal('chapterId' in job, false);
  assert.equal('error' in job, false);

  // 提交前已同步持久化 running（先落盘再调 runner）
  const diskRunning = readJson(jobsFile);
  assert.equal(diskRunning.schemaVersion, 1);
  assert.equal(diskRunning.jobs.length, 1);
  assert.equal(diskRunning.jobs[0].id, job.id);
  assert.equal(diskRunning.jobs[0].status, 'running');
  assert.equal(diskRunning.jobs[0].sourceSha256, sha256(chapterMd(2, '测试章节二：修订')));
  assert.equal(diskRunning.jobs[0].title, '新章测试标题');
  // 正文 sentinel 绝不进入任务文件
  assert.ok(!fs.readFileSync(jobsFile, 'utf8').includes(SENTINEL));

  await sleep(5);
  assert.equal(state.calls.length, 1, 'runner 应被调用一次');
  const call = state.calls[0];
  assert.equal(call.profileDir, path.join(root, 'channel', 'fanqie', 'profile'));
  assert.deepEqual(call.chapter, {
    bookId: BOOK_ID, number: 2, title: '新章测试标题',
    sourceMd: path.join(root, 'projects', 'trial01', 'drafts-human', 'ch002-v1.md'),
    aiDeclaration: 'yes',
  });
  assert.ok(!('draftId' in call.chapter), '新章节不得传 draftId');
  assert.ok(!('alreadySubmittedOn' in call.chapter));
  assert.equal(call.opts.execute, true);
  assert.equal(call.opts.workspaceRoot, workspaceRoot);
  assert.equal(call.opts.outDir, path.join(root, 'channel', 'audit', job.id));
  assert.equal(call.opts.keepOpen, false);
  assert.ok(JSON.stringify(call).indexOf(SENTINEL) === -1, '传给 runner 的参数不得含章节正文（由 runner 自己按绝对路径读取）');

  // running 期间：getStatus activeJobId、jobs[0].running；startJob 再提交任何合法章节 → 409 PUBLISH_BUSY
  const stRun = publisher.getStatus();
  assert.equal(stRun.activeJobId, job.id);
  assert.equal(stRun.jobs[0].status, 'running');
  const errBusy = await expectReject(() => publisher.startJob(validBody({ number: 3, title: '另一章测试标题', sourceMd: 'drafts-human/ch003-v1.md' })), 409, 'PUBLISH_BUSY');
  assert.match(errBusy.message, /正在进行|排队/);
  await sleep(5);
  assert.equal(state.calls.length, 1, '忙时不得调用第二次 runner');
  assert.equal(readJson(jobsFile).jobs.length, 1);

  // 释放 runner → 成功收尾
  release();
  await publisher.waitIdle();
  const done = publisher.getJob(job.id);
  assert.equal(done.status, 'submitted_for_review');
  assert.equal(done.chapterId, CHAPTER_ID);
  assert.equal(done.verifyStatus, '审核中'); // 保留 verify 回读到的实际状态文本
  assert.equal(done.verifyState, 'reviewing'); // 稳定映射枚举
  assert.equal(done.verifyStatusText, '审核中');
  assert.equal(done.submittedAt, '2026-12-21T08:00:00.000Z');
  assert.equal(done.outDir, job.outDir);
  assert.ok(done.warnings === undefined || done.warnings.length === 0, '无告警时摘要可省略 warnings（result.warnings 恒为 []）');
  assert.equal('error' in done, false);
  assert.deepEqual(done.result, {
    chapterId: CHAPTER_ID, submittedAt: '2026-12-21T08:00:00.000Z', verifyStatus: '审核中', verifyState: 'reviewing', verifyStatusText: '审核中',
    outDir: job.outDir, warnings: [], verify: { status: '审核中', state: 'reviewing', text: '审核中' },
  });
  assert.ok(!JSON.stringify(done).includes('已发布') && !JSON.stringify(done).includes('已公开'), '审核中不得写成已发布/已公开');
  assert.ok(!JSON.stringify(done).includes(SENTINEL));
  assert.equal(state.calls.length, 1, '成功路径只调用一次 runner');
  // 落盘 & .bak 是提交前 running 版本；无 tmp 残留
  const diskDone = readJson(jobsFile);
  assert.equal(diskDone.jobs[0].status, 'submitted_for_review');
  assert.equal(diskDone.jobs[0].chapterId, CHAPTER_ID);
  assert.equal(diskDone.jobs[0].verifyStatus, '审核中');
  assert.equal(diskDone.jobs[0].verifyState, 'reviewing');
  assert.equal(diskDone.jobs[0].sourceSha256, sha256(chapterMd(2, '测试章节二：修订')));
  assert.ok(fs.existsSync(jobsFile + '.bak'));
  assert.equal(readJson(jobsFile + '.bak').jobs[0].status, 'running');
  assert.ok(!fs.readFileSync(jobsFile, 'utf8').includes(SENTINEL));
  assert.ok(walkFiles(path.join(root, 'channel')).every((f) => !/\.tmp-/.test(f)));
  // runner 仍只调用一次；等待片刻确认无自动重试
  await sleep(30);
  assert.equal(state.calls.length, 1);
  // status：activeJobId 消失；jobs[0] 已完成；已提交章号 2 的候选被过滤，其它候选仍在
  const stDone = publisher.getStatus();
  assert.equal('activeJobId' in stDone, false);
  assert.equal(stDone.jobs[0].id, job.id);
  assert.equal(stDone.jobs[0].status, 'submitted_for_review');
  const relsAfter = stDone.candidates.map((c) => c.relativePath);
  assert.ok(!relsAfter.includes('drafts-human/ch002-v1.md'), '已提交章号 2 的候选应被排除');
  assert.ok(relsAfter.includes('drafts-human/ch003-v1.md'));
  assert.ok(relsAfter.includes('final/ch004.md'));

  // 防重 1：同平台书 + 同章号（无论标题/来源文件）→ 409 CHAPTER_ALREADY_SUBMITTED，带已有 job 摘要
  const dup1 = await expectReject(() => publisher.startJob(validBody()), 409, 'CHAPTER_ALREADY_SUBMITTED');
  assert.equal(dup1.existingJob.id, job.id);
  assert.equal(dup1.existingJob.status, 'submitted_for_review');
  assert.equal(dup1.existingJob.verifyStatus, '审核中');
  assert.equal(dup1.existingJob.verifyState, 'reviewing');
  assert.ok(!JSON.stringify(dup1.existingJob).includes(SENTINEL));
  assert.match(dup1.message, new RegExp(job.id));
  const dup2 = await expectReject(() => publisher.startJob(validBody({ title: '换了标题也拒绝', sourceMd: 'drafts-human/ch003-v1.md' })), 409, 'CHAPTER_ALREADY_SUBMITTED');
  assert.equal(dup2.existingJob.id, job.id);
  // 防重 2：同项目 + 同 sourceMd 哈希（换章号也用同一份定稿）→ 拒绝
  const dupHash1 = await expectReject(() => publisher.startJob(validBody({ number: 9, title: '换章号同源文件', sourceMd: 'drafts-human/ch002-v1.md' })), 409, 'CHAPTER_ALREADY_SUBMITTED');
  assert.equal(dupHash1.existingJob.id, job.id);
  assert.match(dupHash1.message, /哈希一致/);
  // 把同一内容复制到另一个文件名（同项目、不同章号、不同路径，哈希相同）→ 仍拒绝
  writeText(path.join(root, 'projects', 'trial01', 'drafts-human', 'ch010-v1.md'), chapterMd(2, '测试章节二：修订'));
  const dupHash2 = await expectReject(() => publisher.startJob(validBody({ number: 10, title: '复制内容同哈希', sourceMd: 'drafts-human/ch010-v1.md' })), 409, 'CHAPTER_ALREADY_SUBMITTED');
  assert.equal(dupHash2.existingJob.id, job.id);
  // 以上拒绝均不得调用 runner 或新增任务
  await sleep(10);
  assert.equal(state.calls.length, 1);
  assert.equal(readJson(jobsFile).jobs.length, 1);

  // “重启”：同一 dataRoot 新建 publisher 实例，任务可读、防重仍生效
  const { publisher: p2, state: state2 } = fakePublisher(root);
  const st2 = p2.getStatus();
  assert.equal(st2.jobs.length, 1);
  assert.equal(st2.jobs[0].id, job.id);
  assert.equal(st2.jobs[0].status, 'submitted_for_review');
  assert.deepEqual(p2.getJob(job.id), done);
  assert.equal(p2.listJobs()[0].id, job.id);
  assert.equal(p2.getJob('no-such-job'), null);
  assert.equal('sourceSha256' in st2.jobs[0], false, '公开摘要不暴露内部哈希字段');
  const dupAfterRestart = await expectReject(() => p2.startJob(validBody()), 409, 'CHAPTER_ALREADY_SUBMITTED');
  assert.equal(dupAfterRestart.existingJob.id, job.id);
  assert.equal(state2.calls.length, 0);

  // 同书不同章（第 3 章，新文件）允许 → 走完成功（fake 立即 resolve）
  const job3 = p2.startJob(validBody({ number: 3, title: '第三章测试标题', sourceMd: 'drafts-human/ch003-v1.md' }));
  assert.equal(job3.status, 'running');
  await p2.waitIdle();
  const done3 = p2.getJob(job3.id);
  assert.equal(done3.status, 'submitted_for_review');
  assert.equal(done3.number, 3);
  assert.equal(p2.getStatus().jobs.length, 2);
  assert.equal(p2.getStatus().jobs[0].id, job3.id, 'recent first');
});

test('成功结果映射：verify 实际状态为「已发布」才映射 published；其它文本为 other/unknown；AI 字段缺失/草稿残留给出 warnings；不丢信息也不夸大', async (t) => {
  const cases = [
    ['已发布', 'published'],
    ['已公开', 'published'],
    ['审核中', 'reviewing'],
    ['待审核', 'reviewing'],
    ['审核不通过', 'rejected'],
    ['草稿', 'draft'],
    ['已提交', 'submitted'],
    ['奇怪状态', 'other'],
    ['', 'unknown'],
  ];
  for (const [textValue, expected] of cases) {
    const root = tmpRoot(t);
    writeProject(root, 'trial01', { files: baseFiles() });
    const { runner, state } = makeRunner();
    state.impl = async () => {
      const r = successResult();
      r.verify.targetRow.status = textValue;
      return r;
    };
    const { publisher } = fakePublisher(root, { runnerObj: { runner, state } });
    const job = publisher.startJob(validBody());
    await publisher.waitIdle();
    const done = publisher.getJob(job.id);
    assert.equal(done.status, 'submitted_for_review', textValue);
    assert.equal(done.verifyState, expected, '状态文本 ' + JSON.stringify(textValue));
    assert.equal(done.verifyStatus, textValue || expected, 'verifyStatus 应保留实际文本或回退枚举');
    assert.equal(done.result.verify.state, expected);
    assert.equal(done.result.verify.status, textValue || expected);
    if (textValue) assert.equal(done.verifyStatusText, textValue);
    if (expected !== 'published') {
      assert.ok(!JSON.stringify(done).includes('已发布') && !JSON.stringify(done).includes('已公开'), '非已发布文本不得出现已发布/已公开');
    }
  }
  // AI 字段未渲染 + 草稿箱仍见标题 → warnings；runner 自带 warnings 也被保留
  {
    const root = tmpRoot(t);
    writeProject(root, 'trial01', { files: baseFiles() });
    const { runner, state } = makeRunner();
    state.impl = async () => {
      const r = successResult({ warnings: ['RUNNER_NOTE: 耗时偏长请留意'] });
      r.settings.ai = { present: false, selected: 'absent' };
      r.verify.draftBox.hasTargetTitle = true;
      return r;
    };
    const { publisher } = fakePublisher(root, { runnerObj: { runner, state } });
    const job = publisher.startJob(validBody());
    await publisher.waitIdle();
    const done = publisher.getJob(job.id);
    assert.equal(done.status, 'submitted_for_review');
    assert.equal(done.warnings.length, 3);
    assert.ok(done.warnings.some((w) => w.includes('AI_FIELD_ABSENT')));
    assert.ok(done.warnings.some((w) => w.includes('DRAFT_BOX_STILL_CONTAINS_TITLE')));
    assert.ok(done.warnings.includes('RUNNER_NOTE: 耗时偏长请留意'));
    assert.deepEqual(done.result.warnings, done.warnings);
  }
  // runner 返回 {ok:false} 而不抛错 → failed，错误码/消息按结果保存
  {
    const root = tmpRoot(t);
    writeProject(root, 'trial01', { files: baseFiles() });
    const { runner, state } = makeRunner();
    state.impl = async () => ({ ok: false, code: 'PUBLISH_RESULT_UNKNOWN', message: '提交后未捕获到发布接口响应，结果未知', stage: 'submit' });
    const { publisher } = fakePublisher(root, { runnerObj: { runner, state } });
    const job = publisher.startJob(validBody());
    await publisher.waitIdle();
    const done = publisher.getJob(job.id);
    assert.equal(done.status, 'failed');
    assert.equal(done.error.code, 'PUBLISH_RESULT_UNKNOWN');
    assert.equal(done.error.message, '提交后未捕获到发布接口响应，结果未知');
    assert.equal(done.error.stage, 'submit');
    assert.equal(state.calls.length, 1);
  }
});

// ================================================================ 失败 / blocked / 不自动重试 / 默认 runner 前置检查

test('失败与 blocked：普通异常→failed；PilotStop→blocked（保留错误码，不存 details 敏感内容）；绝不自动重试，失败后允许人工重提', async (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', { files: baseFiles() });
  const { runner, state } = makeRunner();
  let mode = 'throw';
  state.impl = async () => {
    if (mode === 'throw') throw new Error('模拟网络崩溃，发布中断');
    if (mode === 'code') { const e = new Error('页面不可用'); e.code = 'CDP_ERROR'; throw e; }
    if (mode === 'pilot') throw new PilotStop('RISK_OR_CAPTCHA', '风控/验证码/拦截信号（发布）', { shotFile: 'C:/secret/shots/blocked.png', dialogs: [{ text: 'SENSITIVE-DIALOG-DETAIL' }], stage: 'publish' });
    return successResult();
  };
  const { publisher, jobsFile } = fakePublisher(root, { runnerObj: { runner, state } });

  // 1) 普通异常 → failed
  const j1 = publisher.startJob(validBody());
  await publisher.waitIdle();
  let d1 = publisher.getJob(j1.id);
  assert.equal(d1.status, 'failed');
  assert.equal(d1.error.code, 'PUBLISH_FAILED');
  assert.match(d1.error.message, /模拟网络崩溃/);
  assert.equal('result' in d1, false);
  assert.equal(state.calls.length, 1);
  await sleep(30);
  assert.equal(state.calls.length, 1, 'failed 后绝不自动重试');
  assert.equal(readJson(jobsFile).jobs[0].status, 'failed');
  assert.equal(publisher.getStatus().activeJobId, undefined);

  // 2) 带 code 的异常 → failed 并保留大写错误码；同一章可人工重提（failed 不属于已提交类）
  mode = 'code';
  const j2 = publisher.startJob(validBody());
  await publisher.waitIdle();
  const d2 = publisher.getJob(j2.id);
  assert.equal(d2.status, 'failed');
  assert.equal(d2.error.code, 'CDP_ERROR');
  assert.equal(d2.error.message, '页面不可用');
  assert.equal(state.calls.length, 2);

  // 3) PilotStop → blocked；details 中的截图路径/弹窗文案不写入任务记录
  mode = 'pilot';
  const j3 = publisher.startJob(validBody());
  await publisher.waitIdle();
  const d3 = publisher.getJob(j3.id);
  assert.equal(d3.status, 'blocked');
  assert.equal(d3.error.code, 'RISK_OR_CAPTCHA');
  assert.equal(d3.error.message, '风控/验证码/拦截信号（发布）');
  assert.equal(d3.error.stage, 'publish');
  assert.ok(!JSON.stringify(d3).includes('C:/secret/shots'), 'PilotStop.details.shotFile 不得写入任务记录');
  assert.ok(!JSON.stringify(d3).includes('SENSITIVE-DIALOG-DETAIL'), 'PilotStop.details 中的页面弹窗内容不得写入任务记录');
  assert.ok(!fs.readFileSync(jobsFile, 'utf8').includes('SENSITIVE-DIALOG-DETAIL'));
  assert.equal(state.calls.length, 3);
  await sleep(30);
  assert.equal(state.calls.length, 3, 'blocked 后绝不自动重试');
  assert.ok(!JSON.stringify(publisher.getStatus()).includes('SENSITIVE-DIALOG-DETAIL'));

  // 4) blocked 之后由用户再次显式发起（同章）允许：成功后进入 submitted_for_review
  mode = 'success';
  const j4 = publisher.startJob(validBody());
  await publisher.waitIdle();
  const d4 = publisher.getJob(j4.id);
  assert.equal(d4.status, 'submitted_for_review');
  assert.equal(state.calls.length, 4);
  assert.equal(publisher.getStatus().jobs.length, 4);
  // 成功后再次提交 → 409
  await expectReject(() => publisher.startJob(validBody()), 409, 'CHAPTER_ALREADY_SUBMITTED');
  assert.equal(state.calls.length, 4);
  // 4 条记录均为安全摘要；没有正文 sentinel
  const raw = fs.readFileSync(jobsFile, 'utf8');
  assert.ok(!raw.includes(SENTINEL));
  for (const j of publisher.getStatus().jobs) {
    assert.ok(['failed', 'blocked', 'submitted_for_review'].includes(j.status));
  }
});

test('默认真实 runner 的前置检查：无专用 Chrome DevToolsActivePort → blocked/CHANNEL_NOT_OPEN，不启动浏览器、不调用真实发布流程', async (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', { files: baseFiles() });
  // 不注入 runner → 使用默认 runPublishChapter；但没有 channel/fanqie/profile/DevToolsActivePort，必须在调用前被拦截
  const { publisher, jobsFile } = fakePublisher(root, { noRunner: true });
  const job = publisher.startJob(validBody());
  assert.equal(job.status, 'running');
  await publisher.waitIdle();
  const done = publisher.getJob(job.id);
  assert.equal(done.status, 'blocked');
  assert.equal(done.error.code, 'CHANNEL_NOT_OPEN');
  assert.equal(done.error.stage, 'precheck');
  assert.match(done.error.message, /登录窗口/);
  // 没有创建任何 DevToolsActivePort/profile；没有真实 runner 产出文件；任务已落盘
  assert.equal(fs.existsSync(path.join(root, 'channel', 'fanqie', 'profile')), false);
  assert.equal(fs.existsSync(jobsFile), true);
  assert.equal(readJson(jobsFile).jobs[0].error.code, 'CHANNEL_NOT_OPEN');
});

// ================================================================ 输入校验矩阵

test('输入校验矩阵：未绑定/不存在项目、platformBookId 不匹配、序号/标题/AI/confirm 非法、sourceMd 越界/非 md/不存在/目录/符号链接/空稿 全部 400/404 且不落任务、不调 runner', async (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', {
    files: {
      ...baseFiles(),
      'drafts-human/empty.md': '   \n\n',
      'drafts-human/dir.md/inside.txt': '目录占位，不是文件',
    },
  });
  writeProject(root, 'unbound01', { fanqie: false, title: '未绑定书' });
  writeProject(root, 'emptybook01', { bookId: '', title: '空书号书' });
  // 项目外的定稿文件（用于 ../ 与绝对路径逃逸测试）
  const outsideFile = path.join(root, 'outside.md');
  writeText(outsideFile, chapterMd(2, '项目外章节标题'));
  const { runner, state } = makeRunner();
  const { publisher, jobsFile } = fakePublisher(root, { runnerObj: { runner, state } });
  const jobsFilteredBefore = fs.existsSync(jobsFile) ? fs.readFileSync(jobsFile) : null;

  const reject = async (name, over, status, code) => {
    const err = await expectReject(() => publisher.startJob(validBody(over)), status, code);
    assert.equal(state.calls.length, 0, name + '：校验失败不得调用 runner');
    assert.equal(fs.existsSync(jobsFile) ? fs.readFileSync(jobsFile) : null, jobsFilteredBefore, name + '：校验失败不得写任务文件');
    return err;
  };

  // body 形态
  for (const bad of [null, [], 'x', 123, true]) {
    await expectReject(() => publisher.startJob(bad), 400, 'INVALID_BODY');
  }

  // projectId
  for (const bad of [undefined, null, '', '   ', 123, '../trial01', 'trial01/../trial01', 'TRIAL01', 'trial.01', 'a b']) {
    if (bad === undefined) { await reject('缺 projectId', { projectId: undefined }, 400, 'INVALID_PROJECT_ID'); }
    else await reject('projectId=' + JSON.stringify(bad), { projectId: bad }, 400, 'INVALID_PROJECT_ID');
  }
  await reject('不存在的项目', { projectId: 'nope99' }, 404, 'PROJECT_NOT_FOUND');
  await reject('未绑定平台的项目', { projectId: 'unbound01' }, 400, 'PLATFORM_NOT_BOUND');
  await reject('书号为空的绑定', { projectId: 'emptybook01' }, 400, 'PLATFORM_NOT_BOUND');

  // platformBookId（可选，但传了必须与绑定一致）
  await reject('platformBookId 不一致', { platformBookId: '7000000000000000002' }, 400, 'PLATFORM_BOOK_MISMATCH');
  await reject('platformBookId 类型错误/空', { platformBookId: null }, 400, 'PLATFORM_BOOK_MISMATCH');

  // number
  for (const bad of [undefined, null, 0, -1, 1.5, 10000, 'abc', '', [], {}, true]) {
    if (bad === undefined) { await reject('缺 number', { number: undefined }, 400, 'INVALID_CHAPTER_NUMBER'); }
    else await reject('number=' + JSON.stringify(bad), { number: bad }, 400, 'INVALID_CHAPTER_NUMBER');
  }

  // title（trim 后 5–30 个字符；禁止换行/控制字符/非法类型）
  for (const bad of [undefined, null, 123, ['x'], '', '   ', '四字标题', '  四字标题  ', '字'.repeat(31), '标题\n换行标题', '标题\r换行', '标题\t制表', '标题\u0000空', '标题\u007f删']) {
    if (bad === undefined) { await reject('缺 title', { title: undefined }, 400, 'INVALID_TITLE'); }
    else await reject('title=' + JSON.stringify(String(bad)).slice(0, 30), { title: bad }, 400, 'INVALID_TITLE');
  }

  // aiDeclaration 必须严格 === 'yes'
  for (const bad of [undefined, null, 'no', 'No', 'YES', true, 1, '']) {
    if (bad === undefined) { await reject('缺 aiDeclaration', { aiDeclaration: undefined }, 400, 'AI_DECLARATION_REQUIRED'); }
    else await reject('aiDeclaration=' + JSON.stringify(bad), { aiDeclaration: bad }, 400, 'AI_DECLARATION_REQUIRED');
  }

  // confirm
  for (const bad of [undefined, null, [], {}, { checked: false, bookTitle: BOOK_TITLE }, { checked: 'true', bookTitle: BOOK_TITLE }, { checked: 1, bookTitle: BOOK_TITLE }, { bookTitle: BOOK_TITLE }]) {
    if (bad === undefined) { await reject('缺 confirm', { confirm: undefined }, 400, 'CONFIRM_REQUIRED'); }
    else await reject('confirm=' + JSON.stringify(bad), { confirm: bad }, 400, 'CONFIRM_REQUIRED');
  }
  for (const bad of [{ checked: true, bookTitle: '错书名' }, { checked: true, bookTitle: BOOK_TITLE + ' ' }, { checked: true }, { checked: true, bookTitle: 123 }]) {
    await reject('confirm 书名不一致/缺失=' + JSON.stringify(bad), { confirm: bad }, 400, 'CONFIRM_MISMATCH');
  }

  // sourceMd：越界、.. 段、非 md、不存在、目录、空文件、类型错误
  const badSources = [
    ['缺 sourceMd', undefined, 'INVALID_SOURCE_PATH'],
    ['空 sourceMd', '', 'INVALID_SOURCE_PATH'],
    ['非字符串', 123, 'INVALID_SOURCE_PATH'],
    ['.. 逃逸', '../outside.md', 'INVALID_SOURCE_PATH'],
    ['中间 .. 逃逸', 'drafts-human/../../outside.md', 'INVALID_SOURCE_PATH'],
    ['含 .. 段（即便仍在目录内）', 'drafts-human/../drafts-human/ch002-v1.md', 'INVALID_SOURCE_PATH'],
    ['绝对路径在项目外', outsideFile, 'INVALID_SOURCE_PATH'],
    ['Windows 盘符绝对路径在项目外', 'C:\\Windows\\win.ini', 'INVALID_SOURCE_PATH'],
    ['非 .md 扩展名', 'drafts-human/ch002-v1.txt', 'INVALID_SOURCE_PATH'],
    ['目录占位 .md', 'drafts-human/dir.md', 'INVALID_SOURCE_PATH'],
    ['不存在的文件', 'drafts-human/ch099-v1.md', 'SOURCE_NOT_FOUND'],
    ['路径含 NUL', 'drafts-human/ch002-v1.md\u0000.txt', 'INVALID_SOURCE_PATH'],
  ];
  for (const [name, sourceMd, code] of badSources) {
    if (sourceMd === undefined) { await reject(name, { sourceMd: undefined }, 400, code); }
    else await reject(name, { sourceMd }, 400, code);
  }
  await reject('空定稿文件', { sourceMd: 'drafts-human/empty.md' }, 400, 'EMPTY_SOURCE');

  // 符号链接逃逸（若当前 Windows 账户可创建 symlink；否则跳过该子用例）
  let linkCreated = false;
  try {
    fs.symlinkSync(outsideFile, path.join(root, 'projects', 'trial01', 'drafts-human', 'link-escape.md'), 'file');
    linkCreated = true;
  } catch { linkCreated = false; }
  if (linkCreated) {
    await reject('symlink 指向项目外', { sourceMd: 'drafts-human/link-escape.md' }, 400, 'INVALID_SOURCE_PATH');
  }

  // 以上所有拒绝后没有产生任何任务/审计目录/runner 调用
  assert.equal(state.calls.length, 0);
  assert.equal(fs.existsSync(jobsFile) ? fs.readFileSync(jobsFile) : null, jobsFilteredBefore);
  assert.equal(fs.existsSync(path.join(root, 'channel', 'audit')), false, '校验失败不得创建审计目录');
  assert.equal(publisher.getStatus().jobs.length, 0);

  // 合法边界（不执行真实发布，仅验证校验通过并能进入 running；fake runner 挂起后释放）
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  state.impl = async () => { await gate; return successResult(); };
  const ok = publisher.startJob(validBody({ title: '字'.repeat(5), platformBookId: BOOK_ID })); // 5 个字符边界合法
  assert.equal(ok.status, 'running');
  release();
  await publisher.waitIdle();
  assert.equal(publisher.getJob(ok.id).status, 'submitted_for_review');
  assert.equal(state.calls.length, 1);
});

// ================================================================ 任务条数 / 最近排序 / 重启 / 100 上限

test('任务持久化：jobs recent first ≤20（listJobs 全量）、重启可读、最多 100 条（先清理最旧 failed/blocked，全为已提交类则 409 JOB_LIMIT_REACHED）', async (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', { files: baseFiles() });
  const jobsFile = path.join(root, 'channel', 'publish-jobs.json');
  // 25 条历史（含不同状态，含一条带未知敏感字段的 seed 以验证白名单化）
  const seeded = [];
  for (let i = 0; i < 25; i++) {
    seeded.push({
      id: `hist_${String(i).padStart(2, '0')}`, projectId: 'trial01', platformBookId: 'seedbook', number: 100 + i, title: `历史任务 ${i}`,
      sourceMd: `drafts-human/ch${100 + i}-v1.md`, status: i === 24 ? 'running' : (i % 3 === 0 ? 'failed' : 'submitted_for_review'),
      createdAt: `2026-12-20T00:${String(i).padStart(2, '0')}:00.000Z`, updatedAt: `2026-12-20T00:${String(i).padStart(2, '0')}:30.000Z`,
      ...(i === 24 ? { body: 'SENSITIVE-BODY-IN-SEED', cookie: 'SESSDATA=SHOULD-NOT-LEAK' } : {}),
    });
  }
  writeJson(jobsFile, { schemaVersion: 1, updatedAt: '2026-12-20T01:00:00.000Z', jobs: seeded, extraTop: 'SENSITIVE-TOP' });
  const { publisher, state } = fakePublisher(root);
  const st = publisher.getStatus();
  // 最新一条是 running（hist_24）→ activeJobId 显示；jobs 只回最近 20 条 = hist_24..hist_05（recent first）
  assert.equal(st.activeJobId, 'hist_24');
  assert.equal(st.jobs.length, 20);
  assert.equal(st.jobs[0].id, 'hist_24');
  assert.equal(st.jobs[19].id, 'hist_05');
  assert.deepEqual(Object.keys(st.jobs[0]).sort(), ['createdAt', 'id', 'number', 'platformBookId', 'projectId', 'sourceMd', 'status', 'title', 'updatedAt'].sort());
  assert.ok(!JSON.stringify(st).includes('SENSITIVE-BODY-IN-SEED'));
  assert.ok(!JSON.stringify(st).includes('SHOULD-NOT-LEAK'));
  assert.ok(!JSON.stringify(st).includes('SENSITIVE-TOP'));
  assert.equal(publisher.listJobs().length, 25);
  assert.equal(publisher.listJobs()[0].id, 'hist_24');
  assert.equal(publisher.listJobs()[24].id, 'hist_00');
  // 有持久化 running 时 startJob 视为忙 → 409 PUBLISH_BUSY（即便不是本实例启动的）
  await expectReject(() => publisher.startJob(validBody()), 409, 'PUBLISH_BUSY');
  assert.equal(state.calls.length, 0);
  // 读取/查询不改写文件（白名单化只在下次写盘时生效）
  assert.equal(readJson(jobsFile).jobs.length, 25);
  assert.equal(readJson(jobsFile).extraTop, 'SENSITIVE-TOP');

  // 100 条全是 failed/blocked → 启动新任务时清理最旧可重试终态，总数保持 100
  {
    const r1 = tmpRoot(t);
    writeProject(r1, 'trial01', { files: baseFiles() });
    const f1 = path.join(r1, 'channel', 'publish-jobs.json');
    const all100 = [];
    for (let i = 0; i < 100; i++) {
      all100.push({ id: `old_${String(i).padStart(3, '0')}`, projectId: 'trial01', platformBookId: 'oldbook', number: 1000 + i, title: `旧失败 ${i}`, sourceMd: 'drafts-human/old.md', status: i % 2 === 0 ? 'failed' : 'blocked', createdAt: `2026-12-19T00:00:${String(i % 60).padStart(2, '0')}.000Z`, updatedAt: '2026-12-19T00:00:00.000Z' });
    }
    writeJson(f1, { schemaVersion: 1, updatedAt: '2026-12-19T00:00:00.000Z', jobs: all100 });
    const { publisher: p1, state: s1 } = fakePublisher(r1);
    const j = p1.startJob(validBody());
    await p1.waitIdle();
    const after = readJson(f1).jobs;
    assert.equal(after.length, MAX_PUBLISH_JOBS);
    assert.equal(after[0].id, 'old_001', '最旧一条 failed 被清理');
    assert.equal(after[after.length - 1].id, j.id);
    assert.equal(p1.getJob(j.id).status, 'submitted_for_review');
    assert.equal(s1.calls.length, 1);
    assert.ok(fs.existsSync(f1 + '.bak'));
  }
  // 100 条全是已提交类（不可清理）→ 409 JOB_LIMIT_REACHED，不写盘不调 runner
  {
    const r2 = tmpRoot(t);
    writeProject(r2, 'trial01', { files: baseFiles() });
    const f2 = path.join(r2, 'channel', 'publish-jobs.json');
    const all100 = [];
    for (let i = 0; i < 100; i++) {
      all100.push({ id: `sub_${String(i).padStart(3, '0')}`, projectId: 'seedproj', platformBookId: 'otherbook' + i, number: 500 + i, title: `已提交 ${i}`, sourceMd: 'drafts-human/sub.md', status: 'submitted_for_review', createdAt: `2026-12-19T00:00:00.000Z`, updatedAt: '2026-12-19T00:00:00.000Z' });
    }
    writeJson(f2, { schemaVersion: 1, updatedAt: '2026-12-19T00:00:00.000Z', jobs: all100 });
    const raw2 = fs.readFileSync(f2);
    const { publisher: p2, state: s2 } = fakePublisher(r2);
    const err = await expectReject(() => p2.startJob(validBody()), 409, 'JOB_LIMIT_REACHED');
    assert.match(err.message, /100/);
    assert.equal(s2.calls.length, 0);
    assert.deepEqual(fs.readFileSync(f2), raw2);
  }
});

// ================================================================ HTTP 层（mock ctx + 注入 fake runner）

function mount(ctxRoot, deps) {
  const routes = new Map();
  const labels = [];
  const disposers = [];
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
  apply(ctx, { dataRoot: ctxRoot }, deps || {});
  return {
    routes, labels,
    dispose() { while (disposers.length) { try { disposers.pop()(); } catch { /* ignore */ } } },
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
    statusCode: 0, headers: {}, body: '', headersSent: false, writableEnded: false,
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
function trusted(extra = {}) {
  return {
    host: HOST_HEADER, origin: 'http://' + HOST_HEADER, 'sec-fetch-site': 'same-origin',
    'content-type': 'application/json', 'x-novel-studio': '1', ...extra,
  };
}

async function waitJobStatus(statusRoute, id, out = (j) => j.status !== 'running', tries = 200) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    const r = await callRoute(statusRoute, { method: 'GET' });
    const j = (r.json.jobs || []).find((x) => x.id === id);
    if (j) {
      last = j;
      if (out(j)) return { job: j, status: r.json };
    }
    await sleep(10);
  }
  throw new Error('等待任务结束超时，最后状态：' + JSON.stringify(last));
}

test('HTTP：/state 的 fanqiePublish（boundBooks/candidates/recentJobs≤3/activeJobId）；GET publish/status；POST publish/chapter 202/400/403/404/405/409/413；防重返回已有 job；upload 仍固定 409 且不触发发布', async (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', { files: baseFiles() });
  const { runner, state } = makeRunner();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  state.impl = async () => { await gate; return successResult(); };
  const m = mount(root, { publisherRunner: runner });
  t.after(() => m.dispose());
  const P = (p) => BASE + p;
  const statusRoute = m.routes.get(P('/fanqie/publish/status'));
  const publishRoute = m.routes.get(P('/fanqie/publish/chapter'));
  const stateRoute = m.routes.get(P('/state'));
  const jobsFile = path.join(root, 'channel', 'publish-jobs.json');
  assert.ok(statusRoute && publishRoute);
  assert.equal(statusRoute.kind, 'exact');
  assert.equal(statusRoute.auth, undefined);
  assert.equal(publishRoute.kind, 'exact');
  assert.equal(publishRoute.auth, undefined);
  assert.equal(m.routes.size, 15); // 含创作/拆书档案 GET/POST 两条路由
  assert.equal(m.routes.has(P('/fanqie/publish/jobs/abc')), false);

  // GET /state：追加 fanqiePublish，原有 fanqieChannel/其他字段仍在，不写盘不调 runner不启动浏览器
  const s0 = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(s0.status, 200);
  assert.ok(s0.json.fanqieChannel && s0.json.fanqiePublish);
  assert.deepEqual(Object.keys(s0.json.fanqiePublish).sort(), ['boundBooks', 'candidates', 'recentJobs'].sort());
  assert.deepEqual(s0.json.fanqiePublish.recentJobs, []);
  assert.equal(s0.json.fanqiePublish.boundBooks.length, 1);
  assert.equal(s0.json.fanqiePublish.boundBooks[0].platformBookId, BOOK_ID);
  assert.ok(s0.json.fanqiePublish.candidates.some((c) => c.relativePath === 'drafts-human/ch002-v1.md'));
  assert.equal('activeJobId' in s0.json.fanqiePublish, false);
  assert.equal(state.calls.length, 0);
  assert.equal(fs.existsSync(jobsFile), false, 'GET /state 不得创建 publish-jobs.json');

  // GET /fanqie/publish/status：200 {ok:true,boundBooks,candidates,jobs}；不写盘；POST → 405 allow GET
  const st0 = await callRoute(statusRoute, { method: 'GET' });
  assert.equal(st0.status, 200);
  assert.equal(st0.json.ok, true);
  assert.deepEqual(Object.keys(st0.json).sort(), ['boundBooks', 'candidates', 'jobs', 'ok'].sort());
  assert.deepEqual(st0.json.jobs, []);
  assert.equal(st0.json.boundBooks[0].projectId, 'trial01');
  assert.equal(st0.headers['cache-control'], 'no-store');
  for (const k of Object.keys(st0.headers)) assert.ok(!/^access-control-/i.test(k), '不得带 CORS 头');
  assert.equal(fs.existsSync(jobsFile), false);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const r = await callRoute(statusRoute, { method, headers: trusted(), body: method === 'POST' || method === 'PUT' || method === 'PATCH' ? {} : undefined });
    assert.equal(r.status, 405, method);
    assert.equal(r.headers['allow'], 'GET');
  }

  // POST publish/chapter：方法/防伪/JSON/大小校验（均不调 runner、不写盘）
  assert.equal((await callRoute(publishRoute, { method: 'GET' })).status, 405);
  assert.equal((await callRoute(publishRoute, { method: 'GET' })).headers['allow'], 'POST');
  for (const headers of [{}, { host: HOST_HEADER, 'content-type': 'application/json' }, trusted({ 'x-novel-studio': '0' }), trusted({ origin: 'https://evil.example' }), trusted({ 'sec-fetch-site': 'cross-site' }), trusted({ 'content-type': 'text/plain' })]) {
    const r = await callRoute(publishRoute, { method: 'POST', headers, body: validBody() });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'FORBIDDEN');
  }
  assert.equal((await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: '{bad' })).json.error.code, 'INVALID_JSON');
  assert.equal((await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: 'null' })).json.error.code, 'INVALID_BODY');
  assert.equal((await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: '[]' })).status, 400);
  const huge = JSON.stringify(validBody({ pad: 'Z'.repeat(MAX_BODY_BYTES) }));
  assert.ok(huge.length > MAX_BODY_BYTES);
  const big = await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: huge });
  assert.equal(big.status, 413);
  assert.equal(big.json.error.code, 'BODY_TOO_LARGE');
  // 校验失败：404 项目不存在、400 越界 sourceMd / 未绑定 / confirm 错误
  const p404 = await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: validBody({ projectId: 'nope99' }) });
  assert.equal(p404.status, 404);
  assert.equal(p404.json.error.code, 'PROJECT_NOT_FOUND');
  const pEscape = await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: validBody({ sourceMd: '../../outside.md' }) });
  assert.equal(pEscape.status, 400);
  assert.equal(pEscape.json.error.code, 'INVALID_SOURCE_PATH');
  assert.ok(!pEscape.raw.includes(root) && !pEscape.raw.includes(SENTINEL));
  assert.equal((await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: validBody({ aiDeclaration: 'no' }) })).json.error.code, 'AI_DECLARATION_REQUIRED');
  assert.equal(state.calls.length, 0);
  assert.equal(fs.existsSync(jobsFile), false);

  // 合法提交 → 202 {ok:true,job running}
  const created = await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: validBody() });
  assert.equal(created.status, 202, created.raw.slice(0, 300));
  assert.equal(created.json.ok, true);
  assert.equal(created.json.job.status, 'running');
  assert.equal(created.json.job.projectId, 'trial01');
  assert.equal(created.json.job.number, 2);
  assert.equal(created.json.job.platformBookId, BOOK_ID);
  const jobId = created.json.job.id;
  assert.ok(!created.raw.includes(SENTINEL));
  assert.equal(created.headers['cache-control'], 'no-store');
  for (const k of Object.keys(created.headers)) assert.ok(!/^access-control-/i.test(k));
  await sleep(10);
  assert.equal(state.calls.length, 1);
  assert.equal(readJson(jobsFile).jobs[0].status, 'running');

  // 运行中：status 与 /state 显示 activeJobId；再提交 → 409 PUBLISH_BUSY
  const stRun = await callRoute(statusRoute, { method: 'GET' });
  assert.equal(stRun.json.activeJobId, jobId);
  assert.equal(stRun.json.jobs[0].status, 'running');
  assert.equal(stRun.json.jobs[0].id, jobId);
  const sRun = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(sRun.json.fanqiePublish.activeJobId, jobId);
  assert.equal(sRun.json.fanqiePublish.recentJobs.length, 1);
  assert.equal(sRun.json.fanqiePublish.recentJobs[0].status, 'running');
  const busy = await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: validBody({ number: 3, title: '第三章测试标题', sourceMd: 'drafts-human/ch003-v1.md' }) });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.ok, false);
  assert.equal(busy.json.error.code, 'PUBLISH_BUSY');
  await sleep(10);
  assert.equal(state.calls.length, 1);
  assert.equal(readJson(jobsFile).jobs.length, 1);

  // 释放 runner → 轮询 status 直到完成
  release();
  const final = await waitJobStatus(statusRoute, jobId);
  assert.equal(final.job.status, 'submitted_for_review');
  assert.equal(final.job.chapterId, CHAPTER_ID);
  assert.equal(final.job.verifyStatus, '审核中');
  assert.equal(final.job.verifyState, 'reviewing');
  assert.equal(final.job.verifyStatusText, '审核中');
  assert.equal(final.job.submittedAt, '2026-12-21T08:00:00.000Z');
  assert.ok(final.job.outDir.includes(`channel/audit/${jobId}`));
  assert.equal('activeJobId' in final.status, false);
  assert.equal(state.calls.length, 1);
  assert.ok(!fs.readFileSync(jobsFile, 'utf8').includes(SENTINEL));

  // /state 反映最近任务 ≤3（此处 1 条）
  const sDone = await callRoute(stateRoute, { method: 'GET' });
  assert.equal(sDone.json.fanqiePublish.recentJobs.length, 1);
  assert.equal(sDone.json.fanqiePublish.recentJobs[0].id, jobId);
  assert.equal(sDone.json.fanqiePublish.recentJobs[0].status, 'submitted_for_review');
  assert.equal('activeJobId' in sDone.json.fanqiePublish, false);
  assert.ok(!sDone.json.fanqiePublish.candidates.some((c) => c.projectId === 'trial01' && c.chapterNumber === 2));

  // 防重：重复提交同章 → 409 CHAPTER_ALREADY_SUBMITTED，并在统一错误形状外返回已有任务摘要
  const dup = await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: validBody() });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.ok, false);
  assert.equal(dup.json.error.code, 'CHAPTER_ALREADY_SUBMITTED');
  assert.match(dup.json.error.message, new RegExp(jobId));
  assert.equal(dup.json.existingJob.id, jobId);
  assert.equal(dup.json.existingJob.status, 'submitted_for_review');
  assert.equal(dup.json.job.id, jobId);
  assert.ok(!dup.raw.includes(SENTINEL));
  assert.equal(dup.headers['cache-control'], 'no-store');
  await sleep(10);
  assert.equal(state.calls.length, 1);
  assert.equal(readJson(jobsFile).jobs.length, 1);

  // 旧的 /fanqie/upload 占位仍固定 409 CAPABILITY_DISABLED，且绝不触发发布 runner 或写任务文件
  const rawJobsBefore = fs.readFileSync(jobsFile);
  const upload = await callRoute(m.routes.get(P('/fanqie/upload')), { method: 'POST', headers: trusted(), body: { anything: 1 } });
  assert.equal(upload.status, 409);
  assert.equal(upload.json.error.code, 'CAPABILITY_DISABLED');
  await sleep(10);
  assert.equal(state.calls.length, 1);
  assert.deepEqual(fs.readFileSync(jobsFile), rawJobsBefore);
});

test('HTTP 默认（未注入 publisherRunner）：合法提交只会进入 running→blocked/CHANNEL_NOT_OPEN（无专用 Chrome 时），不启动任何浏览器、不写真实数据', async (t) => {
  const root = tmpRoot(t);
  writeProject(root, 'trial01', { files: baseFiles() });
  const m = mount(root, {});
  t.after(() => m.dispose());
  const statusRoute = m.routes.get(BASE + '/fanqie/publish/status');
  const publishRoute = m.routes.get(BASE + '/fanqie/publish/chapter');
  const created = await callRoute(publishRoute, { method: 'POST', headers: trusted(), body: validBody() });
  assert.equal(created.status, 202);
  assert.equal(created.json.job.status, 'running');
  const final = await waitJobStatus(statusRoute, created.json.job.id);
  assert.equal(final.job.status, 'blocked');
  assert.equal(final.job.error.code, 'CHANNEL_NOT_OPEN');
  assert.equal(final.job.error.stage, 'precheck');
  assert.equal(fs.existsSync(path.join(root, 'channel', 'fanqie', 'profile')), false);
});
