/**
 * AI 小说工坊 · Browser 端（纯手写、零构建）
 *
 * - 通过 window.__ModuleLoader__.load 注册，id 必须等于 package name（@dsh-local/novel-studio）。
 * - 只 require('react')，不依赖 ReactDOM、第三方图标、字体或网络资源。
 * - 左栏入口：sidebar.panellist（id=novel-studio）；主内容页：main（key=novel-studio）。
 * - 全部数据经同源相对接口 /novel-studio/api/* 读写；凭据明文只存在于密码输入框的组件内存中，
 *   不写日志、不进 URL、不进 localStorage，保存成功后立即清空。
 *
 * 安全提醒：本文件不包含任何真实凭据；请勿在此写入账号、口令或令牌。
 */
window.__ModuleLoader__.load({
  id: '@dsh-local/novel-studio',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useMemo, useRef } = React;

    // =====================================================================
    // 1. 常量与纯函数
    // =====================================================================
    const API = '/novel-studio/api';
    const PANEL_ID = 'novel-studio';

    const STATUSES = ['试写', '连载中', '暂停', '完结'];
    const STATUS_OPTIONS = STATUSES.map((s) => ({ value: s, label: s }));
    const UPLOAD_STATUS_KEYS = ['planned', 'submitted', 'published', 'paused'];
    const UPLOAD_OPTIONS = [
      { value: 'planned', label: '计划发布' },
      { value: 'submitted', label: '已提交审核' },
      { value: 'published', label: '已发布' },
      { value: 'paused', label: '暂停' },
    ];
    const ROLE_OPTIONS = [
      { value: 'primary', label: '主平台' },
      { value: 'secondary', label: '次平台' },
    ];
    const CRED_KINDS = ['password', 'token', 'session'];
    const CRED_LABEL = { password: '登录密码', token: '访问令牌', session: '会话凭证' };
    const UPLOAD_STATUS = {
      planned: { label: '计划发布', tone: 'amber' },
      submitted: { label: '已提交审核', tone: 'teal' },
      published: { label: '已发布', tone: 'ok' },
      paused: { label: '暂停', tone: 'neutral' },
    };
    const ROLE_META = {
      primary: { label: '主平台', tone: 'brand' },
      secondary: { label: '次平台', tone: 'neutral' },
    };
    const BOOK_STATUS = {
      '试写': { label: '试写', tone: 'amber' },
      '连载中': { label: '连载中', tone: 'brand' },
      '暂停': { label: '暂停', tone: 'neutral' },
      '完结': { label: '完结', tone: 'ok' },
    };
    const ACCOUNT_STATUS = {
      unconfigured: {
        label: '未配置',
        tone: 'neutral',
        icon: null,
        desc: '尚未保存登录信息。可以先在本机加密保存账号与凭证，再前往官网完成登录。',
      },
      pending_verification: {
        label: '配置已保存 · 待验证',
        tone: 'amber',
        icon: 'clock',
        desc: '登录信息已加密保存，但尚未确认官网登录状态。插件不会自动登录或验证，请前往官网完成登录。',
      },
      user_confirmed: {
        label: '已登录（本人确认，插件未验证）',
        tone: 'ok',
        icon: 'shield',
        desc: '你已手动标记本人在官网登录。插件未验证实际登录状态，也不会自动登录或提交表单。',
      },
    };
    const PATCH_KEYS = ['penName', 'status', 'genreTags', 'synopsis', 'targetReader', 'signMode', 'protagonists', 'readingTags', 'contentTags', 'progress', 'referenceBooks', 'uploadPlatforms', 'schedule'];
    // 作品信息对齐番茄作家后台（Phase 新契约）：目标读者 / 签约模式 / 主要角色 / 阅读标签 / 内容标签 / 简介 500 字上限。
    const PLATFORM_READERS = ['男频', '女频'];
    const PLATFORM_SIGNS = ['连载', '半连载', '完本'];
    const PLATFORM_PROTAG_MAX = 2;
    const PLATFORM_PROTAG_LEN = 5;
    const PLATFORM_TAG_LEN = 30;
    const SYNOPSIS_MAX = 500;
    const READING_TAG_LIMITS = { theme: 2, role: 2, plot: 2 };
    const CONTENT_TAG_LIMITS = { plot: 4, emotion: 2, persona: 4, worldview: 1 };
    const READING_TAG_KEYS = ['theme', 'role', 'plot'];
    const CONTENT_TAG_KEYS = ['plot', 'emotion', 'persona', 'worldview'];
    const READING_TAG_LABELS = { main: '主分类', theme: '主题', role: '角色', plot: '情节' };
    const CONTENT_TAG_LABELS = { plot: '情节', emotion: '情感', persona: '人设', worldview: '世界观' };
    const PLATFORM_FIELD_HINT = '按番茄作家后台字段归类；标签可自定义，具体以平台审核为准';
    // 创作档案 / 拆书档案：固定 8 个 section（顺序、key、标题、说明以契约为准）。
    const ARCHIVE_KEYS = ['worldview', 'systems', 'characters', 'outline', 'chapters', 'style', 'ledger', 'research'];
    const ARCHIVE_SECTIONS = [
      { key: 'worldview', title: '世界观', desc: '世界规则、地理势力、历史、禁忌', icon: 'grid', placeholder: '写下这个世界的基本规则、地理与势力格局、关键历史与禁忌…' },
      { key: 'systems', title: '规则 / 力量·数值体系', desc: '等级、晋升、资源、经济', icon: 'cpu', placeholder: '等级如何划分、晋升需要什么、资源与代价、经济或数值体系…' },
      { key: 'characters', title: '人物与关系', desc: '角色功能、欲望、弧光、关系网', icon: 'pen', placeholder: '主要角色的功能、欲望、弧光，以及他们之间的关系网…' },
      { key: 'outline', title: '大纲', desc: '全书主线、分卷、章纲、关键节点', icon: 'bookOpen', placeholder: '全书主线、分卷安排、章纲与关键节点…' },
      { key: 'chapters', title: '章节拆书卡 / 细纲卡', desc: '逐章事件、冲突、爽点、钩子、伏笔', icon: 'book', placeholder: '逐章拆书卡 / 细纲卡：事件、冲突、爽点、钩子、伏笔…' },
      { key: 'style', title: '文风与写作圣经', desc: '叙事视角、语言风格、节奏与禁忌', icon: 'quote', placeholder: '叙事视角、文风关键词、句式节奏、写作禁忌与范例…' },
      { key: 'ledger', title: '伏笔 / 事实 / 连续性账本', desc: '伏笔埋设与回收、既定事实、连续性检查', icon: 'shield', placeholder: '伏笔埋设与回收、既定事实、连续性检查项…' },
      { key: 'research', title: '拆书与对标研究', desc: '母本题材引擎、节奏、卖点、不可迁移红线', icon: 'sparkle', placeholder: '母本题材引擎、节奏、卖点，以及不可迁移的原创红线…' },
    ];
    const NO_PLATFORMS = [];

    // 模型设置（第三 tab）常量
    // 内置模型：运行时以模型对象自身的 builtin 字段为准；BUILTIN_KIND 只是缺少 builtin 字段的旧数据 / 旧夹具的已知身份回退表。
    // 后端继续往模型池新增内置模型时前端无需改动（内置保留、类型固定、不可移除、可被选为岗位主用 / 备用）。
    const BUILTIN_MODEL_IDS = ['local-strata', 'api-main'];
    const BUILTIN_KIND = { 'local-strata': 'local', 'api-main': 'api', 'api-flash-1017': 'api' };
    const MODEL_KIND_OPTIONS = [
      { value: 'local', label: '本地（local）' },
      { value: 'api', label: 'API（api）' },
    ];
    const TAB_ORDER = ['books', 'models', 'accounts'];
    const TAB_LABEL = { books: '作品书架', models: '模型设置', accounts: '平台账号' };
    const MODELS_SUBTITLE = '已为你预填一套默认方案（v0.3 参考），全部岗位都可以自由修改或清空；保存后以你的设置为准。';
    // 番茄通道（第八轮起位于「平台账号」页签内，不再是顶层页签）：只读检测 + 专用登录窗口；前端不调用任何上传/发布接口。
    const FANQIE_STATES = ['unknown', 'not_logged_in', 'logged_in', 'window_closed', 'browser_missing', 'profile_busy', 'error'];
    const FANQIE_STATE_META = {
      unknown: { label: '尚未检测', tone: 'neutral', icon: 'info', desc: '还没有检测登录状态。准备好后点击「检测登录状态」。' },
      not_logged_in: { label: '未登录', tone: 'amber', icon: 'clock', desc: '请在弹出的登录窗口完成登录' },
      logged_in: { label: '已进入作家后台', tone: 'ok', icon: 'shield', desc: '插件只读探针确认；未验证发布能力' },
      window_closed: { label: '登录窗口已关闭', tone: 'neutral', icon: 'info', desc: '需要时请重新打开专用登录窗口并完成登录。' },
      browser_missing: { label: '未找到 Chrome', tone: 'danger', icon: 'alert', desc: '未在本机找到可用的 Chrome，请安装后再试。' },
      profile_busy: { label: '专用窗口被占用', tone: 'amber', icon: 'clock', desc: '专用 Chrome 窗口正在被使用，请稍后重试或直接在该窗口中操作。' },
      error: { label: '检测异常', tone: 'danger', icon: 'alert', desc: '检测登录状态时出现问题，可稍后重试或查看错误信息。' },
    };
    const FANQIE_ACK_TEXT = '将在独立的 Chrome 窗口打开番茄作家后台登录页；请由你本人完成登录（扫码/短信/密码）。插件只打开窗口并只读检测是否进入后台，不会读取或导出 Cookie，不会代填账号密码，不会上传或发布内容。';
    const FANQIE_ACK_LABEL = '我已知晓，由我本人登录';
    const FANQIE_RESET_TEXT = '将关闭本插件打开的窗口并删除专用 Chrome profile 中的登录态，不影响其他 Chrome/Edge；下次需重新登录。';
    const FANQIE_UPLOAD_NOTE = '写入通道尚未开启：需你本人登录并指定一本真实测试书，实测验证保存草稿 / 回填 / AI 声明 / 回执核对后，才会逐步开通。插件不会绕过验证码或风控，也不会冒用你的账号自动发布。';
    // 番茄 Phase 2：仅“自动发布新章节并提交审核”。轮询间隔 2 秒，最长约 5 分钟；不自动重试失败任务，不调用 /fanqie/upload。
    const PUBLISH_POLL_MS = 2000;
    const PUBLISH_POLL_MAX_MS = 5 * 60 * 1000;
    const PUBLISH_CONFIRM_1 = '我已确认所选文件是该章最终定稿，提交后将进入平台审核，不可在插件内直接撤回。';
    const PUBLISH_CONFIRM_2 = '我确认本章使用了 AI 辅助创作，平台发布设置中将如实声明『是否使用AI：是』，不会隐瞒。';
    const PUBLISH_JOB_STATUS = {
      queued: { label: '排队中…', tone: 'amber', icon: 'clock' },
      running: { label: '发布中…', tone: 'amber', icon: 'clock' },
      submitted_for_review: { label: '已提交审核', tone: 'ok', icon: 'checkCircle' },
      failed: { label: '发布未完成', tone: 'danger', icon: 'alert' },
      blocked: { label: '已拦截', tone: 'danger', icon: 'shield' },
    };
    const FANQIE_PUBLISH_HONEST_TITLE = '写入能力仅开放：自动发布新章节并提交审核';
    const FANQIE_PUBLISH_HONEST_TEXT = '当前只支持把你在本机选定的新定稿章节，通过专用登录窗口提交到已绑定的番茄书目并送入平台审核；不会代写新书，不会自动点击发布已有草稿，也不会绕过验证码或风控。提交成功仅代表「已提交审核」，不代表已发布或已公开。';

    function str(v) {
      return v === null || v === undefined ? '' : String(v);
    }
    function asArray(v) {
      return Array.isArray(v) ? v : [];
    }
    function cx() {
      let out = '';
      for (let i = 0; i < arguments.length; i++) {
        const a = arguments[i];
        if (a) out += (out ? ' ' : '') + a;
      }
      return out;
    }
    function pad2(n) {
      return n < 10 ? '0' + n : '' + n;
    }
    function safeId(v) {
      return str(v).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || 'item';
    }
    function formatClock(d) {
      const x = d instanceof Date ? d : new Date();
      if (isNaN(x.getTime())) return '--:--';
      return pad2(x.getHours()) + ':' + pad2(x.getMinutes());
    }
    function formatDateTime(value) {
      if (!value) return '';
      const d = value instanceof Date ? value : new Date(value);
      if (isNaN(d.getTime())) return '';
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
    function formatInt(n) {
      const num = Number(n);
      if (!isFinite(num)) return '';
      try {
        return num.toLocaleString('zh-CN');
      } catch (e) {
        return String(num);
      }
    }
    function parseTags(text) {
      const parts = str(text).split(/[,，、;；\n\r]+/);
      const out = [];
      const seen = {};
      for (let i = 0; i < parts.length; i++) {
        const t = parts[i].trim().replace(/^#+/, '').trim();
        if (!t) continue;
        if (Object.prototype.hasOwnProperty.call(seen, t)) continue;
        seen[t] = true;
        out.push(t);
      }
      return out;
    }
    function parseLines(text) {
      return str(text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
    function isHttpUrl(value) {
      const s = str(value).trim();
      if (!/^https?:\/\//i.test(s)) return false;
      try {
        const u = new URL(s);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch (e) {
        return false;
      }
    }
    function urlWarning(value) {
      const s = str(value).trim();
      if (!s || isHttpUrl(s)) return '';
      return '链接需以 http:// 或 https:// 开头（保存时由服务端最终校验）。';
    }
    function utf8ByteLength(text) {
      const s = str(text);
      try {
        return new TextEncoder().encode(s).length;
      } catch (e) {
        let n = 0;
        for (let i = 0; i < s.length; i++) {
          const c = s.charCodeAt(i);
          if (c < 0x80) n += 1;
          else if (c < 0x800) n += 2;
          else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; }
          else n += 3;
        }
        return n;
      }
    }
    function maskLocally(label) {
      const s = str(label);
      if (!s) return '';
      return s.length <= 4 ? '••••' : '•••• ' + s.slice(-4);
    }
    function friendlyError(err) {
      const m = err && typeof err.message === 'string' ? err.message.trim() : '';
      return m || '操作没有成功，请稍后重试。';
    }
    function statusMessage(status) {
      switch (status) {
        case 400: return '请求内容有误，请检查填写的内容后重试。';
        case 401: return '登录状态已失效，请刷新页面后重新进入工坊。';
        case 403: return '请求被拒绝：写操作需要从工坊页面发起同源请求。';
        case 404: return '接口不存在，请确认插件已正确安装并启用。';
        case 405: return '请求方式不受支持，请刷新页面后重试。';
        case 409: return '数据已在别处更新，请刷新后重试。';
        case 413: return '内容过长，超出了单次保存的限制。';
        case 429: return '操作过于频繁，请稍候片刻再试。';
        default:
          if (status >= 500) return '工坊服务暂时不可用，请稍后重试。';
          return '请求没有成功（HTTP ' + status + '），请稍后重试。';
      }
    }

    async function parseResponse(resp) {
      let data = null;
      try {
        data = await resp.json();
      } catch (e) {
        data = null;
      }
      if (!resp.ok || !data || data.ok === false) {
        const serverMsg = data && data.error && typeof data.error.message === 'string' ? data.error.message.trim() : '';
        const apiErr = new Error(serverMsg || statusMessage(resp.status));
        apiErr.status = resp.status;
        if (data && data.error && typeof data.error.code === 'string') apiErr.code = data.error.code;
        throw apiErr;
      }
      return data;
    }

    async function fetchState() {
      let resp;
      try {
        resp = await fetch(API + '/state', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          cache: 'no-store',
        });
      } catch (e) {
        throw new Error('无法连接到工坊服务，请确认 DSH 正在运行后重试。');
      }
      return parseResponse(resp);
    }

    // 只读 GET（用于 /fanqie/status 等只读状态接口）；写操作一律走 postJson（带 x-novel-studio 与 JSON 头）。
    async function getJson(path) {
      let resp;
      try {
        resp = await fetch(API + path, {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
          cache: 'no-store',
        });
      } catch (e) {
        throw new Error('无法连接到工坊服务，请确认 DSH 正在运行后重试。');
      }
      return parseResponse(resp);
    }

    async function postJson(path, body) {
      let resp;
      try {
        resp = await fetch(API + path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-novel-studio': '1' },
          body: JSON.stringify(body || {}),
        });
      } catch (e) {
        throw new Error('无法连接到工坊服务，请检查 DSH 状态后重试；已填写的内容都还在。');
      }
      return parseResponse(resp);
    }

    function normalizeState(raw) {
      const d = raw && typeof raw === 'object' ? raw : {};
      const books = asArray(d.books).filter((b) => b && typeof b === 'object' && typeof b.id === 'string');
      const platforms = asArray(d.platforms)
        .filter((p) => p && typeof p === 'object' && typeof p.id === 'string')
        .map((p) => {
          const kinds = asArray(p.credentialKinds).filter((k) => typeof k === 'string' && CRED_KINDS.indexOf(k) >= 0);
          return {
            id: p.id,
            name: str(p.name) || p.id,
            loginUrl: typeof p.loginUrl === 'string' ? p.loginUrl : '',
            credentialKinds: kinds.length ? kinds : CRED_KINDS.slice(),
          };
        });
      const accounts = asArray(d.accounts).filter((a) => a && typeof a === 'object' && typeof a.platformId === 'string');
      return Object.assign({}, d, {
        books: books,
        platforms: platforms,
        accounts: accounts,
        settings: d.settings && typeof d.settings === 'object' ? d.settings : {},
        vaultAvailable: d.vaultAvailable !== false,
      });
    }

    function normalizeAccount(acc, platformId) {
      const a = acc && typeof acc === 'object' ? acc : {};
      return {
        platformId: str(a.platformId) || platformId,
        accountMasked: str(a.accountMasked),
        credentialKind: CRED_KINDS.indexOf(a.credentialKind) >= 0 ? a.credentialKind : 'password',
        status: ACCOUNT_STATUS[a.status] ? a.status : 'unconfigured',
        note: str(a.note),
        updatedAt: str(a.updatedAt),
        hasCredential: !!a.hasCredential,
      };
    }

    function resolvePlatformName(item, platforms) {
      const list = platforms || [];
      for (let i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === item.platformId && list[i].name) return list[i].name;
      }
      return str(item.platformName) || str(item.platformId);
    }

    // ---------------------------------------------------------------------
    // 平台对齐字段辅助：字符数（按 Unicode 码点，中文 1 字 = 1）、标签 trim / 去重保序、宽容规范化。
    // ---------------------------------------------------------------------
    function charLen(value) {
      return Array.from(String(value === null || value === undefined ? '' : value)).length;
    }

    function cleanTextTags(list) {
      const seen = {};
      const out = [];
      asArray(list).forEach((v) => {
        const t = str(v).trim();
        if (!t || seen[t]) return;
        seen[t] = true;
        out.push(t);
      });
      return out;
    }

    function normalizeProtagonists(list) {
      const arr = asArray(list).map((v) => str(v).trim()).filter(Boolean);
      return [arr[0] || '', arr[1] || ''];
    }

    function normalizeTagBucket(raw, keys) {
      const r = raw && typeof raw === 'object' ? raw : {};
      const out = {};
      keys.forEach((k) => { out[k] = cleanTextTags(r[k]); });
      return out;
    }

    // 归档只接受 8 个固定 section 的字符串内容；未知字段忽略、非字符串内容安全转空。
    function archiveSectionsFrom(raw) {
      const r = raw && typeof raw === 'object' ? raw : {};
      const out = {};
      ARCHIVE_KEYS.forEach((k) => { out[k] = (typeof r[k] === 'string') ? r[k] : ''; });
      return out;
    }

    function sameArchiveSections(a, b) {
      if (!a || !b) return false;
      for (let i = 0; i < ARCHIVE_KEYS.length; i++) {
        const k = ARCHIVE_KEYS[i];
        if (str(a[k]) !== str(b[k])) return false;
      }
      return true;
    }

    // ---------------------------------------------------------------------
    // 更新计划（meta.schedule）：仅保存排期设置，前端不做任何定时执行 / 自动写章 / 自动上传。
    // 契约：{ timezone:'Asia/Shanghai', write:{enabled,days:[1..7],time:'HH:MM'}, upload:{enabled,mode:'scheduled'|'after_write',days:[1..7],time:'HH:MM'} }
    // ---------------------------------------------------------------------
    const SCHEDULE_TIMEZONE = 'Asia/Shanghai';
    const SCHEDULE_DEFAULT_WRITE = { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' };
    const SCHEDULE_DEFAULT_UPLOAD = { enabled: false, mode: 'scheduled', days: [1, 2, 3, 4, 5, 6, 7], time: '21:00' };
    const SCHEDULE_WEEK = [1, 2, 3, 4, 5, 6, 7];
    const SCHEDULE_DAY_LABEL = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
    const SCHEDULE_DAY_CHAR = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '日' };
    const SCHEDULE_PRESETS = [
      { key: 'every', label: '每天' },
      { key: 'workdays', label: '工作日' },
      { key: 'weekend', label: '周末' },
    ];
    const SCHEDULE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

    function schedulePresetDays(kind) {
      if (kind === 'every') return [1, 2, 3, 4, 5, 6, 7];
      if (kind === 'workdays') return [1, 2, 3, 4, 5];
      return [6, 7];
    }

    // 归一化星期：仅保留 1..7 的整数、去重、升序；raw.days 不是数组（字段缺失 / 旧数据）时回退 fallback。
    function cleanScheduleDays(days, fallback) {
      if (!Array.isArray(days)) return fallback.slice();
      const seen = {};
      const out = [];
      days.forEach((v) => {
        const n = Number(v);
        if (isFinite(n) && Math.floor(n) === n && n >= 1 && n <= 7 && !seen[n]) { seen[n] = true; out.push(n); }
      });
      out.sort((a, b) => a - b);
      return out;
    }

    // 深拷贝 + 宽容读取（旧 state 无 schedule → 默认值；timezone 固定 Asia/Shanghai；非法 mode → scheduled；空 time 保留以便前端行内校验）。
    function normalizeSchedule(raw) {
      const r = raw && typeof raw === 'object' ? raw : {};
      const w = r.write && typeof r.write === 'object' ? r.write : {};
      const u = r.upload && typeof r.upload === 'object' ? r.upload : {};
      return {
        timezone: SCHEDULE_TIMEZONE,
        write: {
          enabled: w.enabled === true,
          days: cleanScheduleDays(w.days, SCHEDULE_DEFAULT_WRITE.days),
          time: typeof w.time === 'string' ? w.time.trim() : SCHEDULE_DEFAULT_WRITE.time,
        },
        upload: {
          enabled: u.enabled === true,
          mode: u.mode === 'after_write' ? 'after_write' : 'scheduled',
          days: cleanScheduleDays(u.days, SCHEDULE_DEFAULT_UPLOAD.days),
          time: typeof u.time === 'string' ? u.time.trim() : SCHEDULE_DEFAULT_UPLOAD.time,
        },
      };
    }

    function scheduleDaysPhrase(days) {
      const d = cleanScheduleDays(days, []);
      if (d.length === 7) return '每天';
      if (d.length === 5 && d.join(',') === '1,2,3,4,5') return '工作日';
      if (d.length === 2 && d.join(',') === '6,7') return '周末';
      if (!d.length) return '';
      return '每周' + d.map((n) => SCHEDULE_DAY_CHAR[n]).join('、');
    }

    function scheduleWriteSummary(schedule) {
      const s = normalizeSchedule(schedule);
      const w = s.write;
      if (!w.enabled) return '写作计划未启用';
      return (scheduleDaysPhrase(w.days) || '未选择星期') + ' ' + (w.time || '--:--') + ' 写新章';
    }

    function scheduleUploadSummary(schedule) {
      const s = normalizeSchedule(schedule);
      const u = s.upload;
      if (!u.enabled) return '上传计划未启用';
      if (u.mode === 'after_write') return '新章定稿后上传';
      return (scheduleDaysPhrase(u.days) || '未选择星期') + ' ' + (u.time || '--:--') + ' 上传';
    }

    // 书架卡片紧凑摘要：返回 { write: '每日 09:00' | '未启用' ..., upload: '每日 21:00' | '新章定稿后' | '未启用' ... }
    function scheduleShelfBadges(schedule) {
      const s = normalizeSchedule(schedule);
      const w = s.write, u = s.upload;
      return {
        write: w.enabled ? ((scheduleDaysPhrase(w.days) || '未选择星期') + ' ' + (w.time || '--:--')) : '未启用',
        upload: u.enabled ? (u.mode === 'after_write' ? '新章定稿后' : ((scheduleDaysPhrase(u.days) || '未选择星期') + ' ' + (u.time || '--:--'))) : '未启用',
        writeOn: w.enabled,
        uploadOn: u.enabled,
      };
    }

    function bookToDraft(book) {
      const b = book && typeof book === 'object' ? book : {};
      const p = b.progress && typeof b.progress === 'object' ? b.progress : {};
      const chRaw = p.writtenChapters;
      const chapters = (chRaw === null || chRaw === undefined || chRaw === '' || isNaN(Number(chRaw))) ? '0' : String(chRaw);
      const wc = (p.wordCount === null || p.wordCount === undefined || p.wordCount === '') ? '' : String(p.wordCount);
      return {
        penName: str(b.penName),
        status: STATUSES.indexOf(b.status) >= 0 ? b.status : '试写',
        // 旧 genreTags 仍随草稿原样保留（编译后值不变 → 不进入 patch），但不再作为主要编辑项展示。
        tagsText: asArray(b.genreTags).map(str).join('、'),
        synopsis: str(b.synopsis),
        targetReader: PLATFORM_READERS.indexOf(str(b.targetReader)) >= 0 ? str(b.targetReader) : '',
        signMode: PLATFORM_SIGNS.indexOf(str(b.signMode)) >= 0 ? str(b.signMode) : '',
        protagonists: normalizeProtagonists(b.protagonists),
        readingTags: Object.assign({ main: str(b.readingTags && b.readingTags.main).trim() }, normalizeTagBucket(b.readingTags, READING_TAG_KEYS)),
        contentTags: normalizeTagBucket(b.contentTags, CONTENT_TAG_KEYS),
        chapters: chapters,
        wordCount: wc,
        progressNote: str(p.note),
        referenceBooks: asArray(b.referenceBooks).map((r) => ({
          title: str(r && r.title),
          author: str(r && r.author),
          platformName: str(r && r.platformName),
          url: str(r && r.url),
          sellingPoints: asArray(r && r.sellingPoints).map(str).join('\n'),
          takeaways: asArray(r && r.takeaways).map(str).join('\n'),
          similarity: str(r && r.similarity),
          isolationStatus: str(r && r.isolationStatus),
          evidenceDate: str(r && r.evidenceDate),
          source: str(r && r.source),
        })),
        uploadPlatforms: asArray(b.uploadPlatforms).map((u) => ({
          platformId: str(u && u.platformId),
          platformName: str(u && u.platformName),
          role: (u && u.role) === 'secondary' ? 'secondary' : 'primary',
          status: UPLOAD_STATUS_KEYS.indexOf(u && u.status) >= 0 ? u.status : 'planned',
          bookId: str(u && u.bookId),
          url: str(u && u.url),
          loginRequired: !(u && u.loginRequired === false),
        })),
        schedule: normalizeSchedule(b.schedule),
      };
    }

    function emptyRef() {
      return {
        title: '', author: '', platformName: '', url: '', sellingPoints: '', takeaways: '',
        similarity: '', isolationStatus: '', evidenceDate: '', source: '',
      };
    }

    function compileDraft(draft, platforms) {
      const issues = [];
      const d = draft || {};
      const chText = str(d.chapters).trim();
      let chapters = 0;
      if (!/^\d+$/.test(chText)) {
        issues.push({ key: 'chapters', message: '「已写章数」请填写不小于 0 的整数。' });
      } else {
        chapters = parseInt(chText, 10);
        if (chapters > 100000) issues.push({ key: 'chapters', message: '「已写章数」看起来太大了，请检查是否多输入了数字。' });
      }
      const wcText = str(d.wordCount).trim();
      let wordCount = null;
      if (wcText !== '') {
        if (!/^\d+$/.test(wcText)) {
          issues.push({ key: 'wordCount', message: '「字数」请填写不小于 0 的整数，或留空表示未统计。' });
        } else {
          wordCount = parseInt(wcText, 10);
          if (wordCount > 100000000) issues.push({ key: 'wordCount', message: '「字数」看起来太大了，请检查是否多输入了数字。' });
        }
      }
      const tags = parseTags(d.tagsText);
      if (tags.length > 20) issues.push({ key: 'tags', message: '题材标签最多 20 个，请精简后再保存。' });
      else if (tags.some((t) => t.length > 30)) issues.push({ key: 'tags', message: '单个题材标签最多 30 个字符，请精简后再保存。' });

      const refs = asArray(d.referenceBooks).map((r) => ({
        title: str(r.title).trim(),
        author: str(r.author).trim(),
        platformName: str(r.platformName).trim(),
        url: str(r.url).trim(),
        sellingPoints: parseLines(r.sellingPoints),
        takeaways: parseLines(r.takeaways),
        similarity: str(r.similarity).trim(),
        isolationStatus: str(r.isolationStatus).trim(),
        evidenceDate: str(r.evidenceDate).trim(),
        source: str(r.source).trim(),
      }));
      refs.forEach((r, i) => {
        if (!r.title) issues.push({ key: 'ref-' + i + '-title', message: '参考母本第 ' + (i + 1) + ' 部还没有填写书名。' });
        if (r.sellingPoints.length > 20) {
          issues.push({ key: 'ref-' + i + '-selling', message: '参考母本第 ' + (i + 1) + ' 部的卖点最多 20 条，请合并精简。' });
        } else if (r.sellingPoints.some((s) => s.length > 300)) {
          issues.push({ key: 'ref-' + i + '-selling', message: '参考母本第 ' + (i + 1) + ' 部有单条卖点超过 300 字，请拆分或精简。' });
        }
        if (r.takeaways.length > 20) {
          issues.push({ key: 'ref-' + i + '-takeaways', message: '参考母本第 ' + (i + 1) + ' 部的学习要点最多 20 条，请合并精简。' });
        } else if (r.takeaways.some((s) => s.length > 300)) {
          issues.push({ key: 'ref-' + i + '-takeaways', message: '参考母本第 ' + (i + 1) + ' 部有单条学习要点超过 300 字，请拆分或精简。' });
        }
        if (r.similarity.length > 200 || r.isolationStatus.length > 200 || r.source.length > 200) {
          issues.push({ key: 'ref-' + i + '-short', message: '参考母本第 ' + (i + 1) + ' 部：相似度说明、隔离状态与来源各最多 200 字。' });
        }
        if (r.evidenceDate.length > 40) {
          issues.push({ key: 'ref-' + i + '-date', message: '参考母本第 ' + (i + 1) + ' 部的证据日期过长（最多 40 字符）。' });
        }
      });
      if (refs.length > 20) issues.push({ key: 'refs', message: '参考母本最多登记 20 部。' });

      const ups = asArray(d.uploadPlatforms).map((u) => ({
        platformId: str(u.platformId),
        platformName: resolvePlatformName({ platformId: u.platformId, platformName: u.platformName }, platforms),
        role: u.role === 'secondary' ? 'secondary' : 'primary',
        status: UPLOAD_STATUS_KEYS.indexOf(u.status) >= 0 ? u.status : 'planned',
        bookId: str(u.bookId).trim(),
        url: str(u.url).trim(),
        loginRequired: !!u.loginRequired,
      }));
      const seenUp = {};
      ups.forEach((u, i) => {
        if (!u.platformId) {
          issues.push({ key: 'up-' + i, message: '上传平台第 ' + (i + 1) + ' 项还没有选择平台。' });
          return;
        }
        if (seenUp[u.platformId]) {
          issues.push({ key: 'up-' + i, message: '「' + (u.platformName || u.platformId) + '」已经登记过。每个平台只能保留一条发布计划，请改为其他平台或移除重复项。' });
        }
        seenUp[u.platformId] = true;
      });
      if (ups.length > 20) issues.push({ key: 'ups', message: '上传平台最多添加 20 项。' });

      // 更新计划（仅排期）：timezone 固定 Asia/Shanghai；days 升序去重；time 必填且必须为 HH:MM(24h)；
      // enabled=true 且 days 为空（或 scheduled 模式下 days 为空）阻止保存。disabled 时也要求 time 合法、days 至少 1 天（UI 恒保留 ≥1 天）。
      const sch = normalizeSchedule(d.schedule);
      const wTime = str(sch.write.time).trim();
      const wDaysRaw = cleanScheduleDays(sch.write.days, []);
      const wEnabled = sch.write.enabled === true;
      if (!wTime) issues.push({ key: 'schedule-write-time', message: '请填写「新章写作」的时间（HH:MM，24 小时制，例如 09:00）。' });
      else if (!SCHEDULE_TIME_RE.test(wTime)) issues.push({ key: 'schedule-write-time', message: '「新章写作」时间格式不正确，请使用 HH:MM（24 小时制，例如 09:00）。' });
      if (!wDaysRaw.length) issues.push({ key: 'schedule-write-days', message: '「新章写作」至少需要选择 1 天（周一到周日）' + (wEnabled ? '；启用写作计划时不能一天都不选。' : '。') });
      const uMode = sch.upload.mode === 'after_write' ? 'after_write' : 'scheduled';
      const uTime = str(sch.upload.time).trim();
      const uDaysRaw = cleanScheduleDays(sch.upload.days, []);
      const uEnabled = sch.upload.enabled === true;
      if (!uTime) issues.push({ key: 'schedule-upload-time', message: '请填写「上传发布」的时间（HH:MM，24 小时制，例如 21:00）。' });
      else if (!SCHEDULE_TIME_RE.test(uTime)) issues.push({ key: 'schedule-upload-time', message: '「上传发布」时间格式不正确，请使用 HH:MM（24 小时制，例如 21:00）。' });
      if (uMode === 'scheduled' && !uDaysRaw.length) issues.push({ key: 'schedule-upload-days', message: '「上传发布」至少需要选择 1 天（周一到周日）' + (uEnabled ? '；启用上传计划时不能一天都不选。' : '。') });
      const schedule = {
        timezone: SCHEDULE_TIMEZONE,
        write: {
          enabled: wEnabled,
          days: wDaysRaw.length ? wDaysRaw : SCHEDULE_DEFAULT_WRITE.days.slice(),
          time: wTime,
        },
        upload: {
          enabled: uEnabled,
          mode: uMode,
          days: uDaysRaw.length ? uDaysRaw : SCHEDULE_DEFAULT_UPLOAD.days.slice(),
          time: uTime,
        },
      };

      // 作品信息对齐番茄作家后台：目标读者 / 签约模式 / 主要角色 / 阅读标签 / 内容标签 / 简介 500 字。
      const targetReaderVal = PLATFORM_READERS.indexOf(str(d.targetReader)) >= 0 ? str(d.targetReader) : '';
      const signModeVal = PLATFORM_SIGNS.indexOf(str(d.signMode)) >= 0 ? str(d.signMode) : '';
      const protagSlots = asArray(d.protagonists).map((v) => str(v).trim()).slice(0, PLATFORM_PROTAG_MAX);
      const protagonists = [];
      for (let pi = 0; pi < PLATFORM_PROTAG_MAX; pi++) {
        const pv = protagSlots[pi] || '';
        if (!pv) continue;
        const plen = charLen(pv);
        if (plen > PLATFORM_PROTAG_LEN) issues.push({ key: 'protagonist-' + (pi + 1), message: '主角' + (pi + 1) + '最多 5 个字（当前 ' + plen + ' 个）。' });
        protagonists.push(pv);
      }
      if (protagonists.length === 2 && protagonists[0] === protagonists[1]) {
        issues.push({ key: 'protagonists', message: '两位主要角色名称不能相同，请填写不同角色或留空其中一位。' });
      }
      const rIn = d.readingTags && typeof d.readingTags === 'object' ? d.readingTags : {};
      const readingMain = str(rIn.main).trim();
      const readingMainLen = charLen(readingMain);
      if (readingMainLen > PLATFORM_TAG_LEN) issues.push({ key: 'readingTags-main', message: '「阅读标签 · 主分类」最多 30 个字符（当前 ' + readingMainLen + ' 个）。' });
      const readingTagsVal = { main: readingMain, theme: [], role: [], plot: [] };
      READING_TAG_KEYS.forEach((g) => {
        const list = cleanTextTags(rIn[g]);
        const max = READING_TAG_LIMITS[g];
        if (list.length > max) issues.push({ key: 'readingTags-' + g, message: '「阅读标签 · ' + READING_TAG_LABELS[g] + '」最多 ' + max + ' 项（当前 ' + list.length + ' 项），请先移除多余的标签。' });
        const tooLong = list.filter((t) => charLen(t) > PLATFORM_TAG_LEN);
        if (tooLong.length) issues.push({ key: 'readingTags-' + g, message: '「阅读标签 · ' + READING_TAG_LABELS[g] + '」的标签最多 30 个字符，请精简：' + tooLong.map((t) => '「' + (charLen(t) > 14 ? Array.from(t).slice(0, 14).join('') + '…' : t) + '」').join('、') + '。' });
        readingTagsVal[g] = list;
      });
      const cIn = d.contentTags && typeof d.contentTags === 'object' ? d.contentTags : {};
      const contentTagsVal = { plot: [], emotion: [], persona: [], worldview: [] };
      CONTENT_TAG_KEYS.forEach((g) => {
        const list = cleanTextTags(cIn[g]);
        const max = CONTENT_TAG_LIMITS[g];
        if (list.length > max) issues.push({ key: 'contentTags-' + g, message: '「内容标签 · ' + CONTENT_TAG_LABELS[g] + '」最多 ' + max + ' 项（当前 ' + list.length + ' 项），请先移除多余的标签。' });
        const tooLong = list.filter((t) => charLen(t) > PLATFORM_TAG_LEN);
        if (tooLong.length) issues.push({ key: 'contentTags-' + g, message: '「内容标签 · ' + CONTENT_TAG_LABELS[g] + '」的标签最多 30 个字符，请精简：' + tooLong.map((t) => '「' + (charLen(t) > 14 ? Array.from(t).slice(0, 14).join('') + '…' : t) + '」').join('、') + '。' });
        contentTagsVal[g] = list;
      });
      const synopsisRaw = str(d.synopsis);
      const synopsisLen = charLen(synopsisRaw);
      if (synopsisLen > SYNOPSIS_MAX) issues.push({ key: 'synopsis', message: '「作品简介」最多 500 个字符（当前 ' + synopsisLen + ' 个），请精简后再保存。' });

      const values = {
        penName: str(d.penName).trim(),
        status: STATUSES.indexOf(d.status) >= 0 ? d.status : '试写',
        genreTags: tags,
        synopsis: synopsisRaw.trim(),
        targetReader: targetReaderVal,
        signMode: signModeVal,
        protagonists: protagonists,
        readingTags: readingTagsVal,
        contentTags: contentTagsVal,
        progress: {
          writtenChapters: isFinite(chapters) ? chapters : 0,
          wordCount: wordCount,
          note: str(d.progressNote).trim(),
        },
        referenceBooks: refs,
        uploadPlatforms: ups,
        schedule: schedule,
      };
      return { values: values, issues: issues };
    }

    function diffValues(base, next) {
      const patch = {};
      for (let i = 0; i < PATCH_KEYS.length; i++) {
        const k = PATCH_KEYS[i];
        if (JSON.stringify(base[k]) !== JSON.stringify(next[k])) patch[k] = next[k];
      }
      return patch;
    }

    function coverPalette(book) {
      const s = str((book && book.id) || (book && book.title) || 'novel');
      let hash = 0;
      for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
      return hash % 5;
    }

    // 后端浏览器名可能是小写 chrome / edge；界面按常见品牌写法展示，未知名称原样保留。
    function fanqieBrowserLabel(name) {
      const n = str(name).trim();
      if (!n) return 'Chrome';
      if (/^chrome$/i.test(n)) return 'Chrome';
      if (/^edge$/i.test(n)) return 'Edge';
      return n;
    }

    function baseFileName(p) {
      const s = str(p);
      const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
      return i >= 0 ? s.slice(i + 1) : s;
    }

    function parseCandidateNumber(fileName) {
      const m = /(?:^|[^a-z0-9])ch(?:apter)?[\s_-]*0*(\d{1,4})(?![0-9])/i.exec(str(fileName));
      if (!m) return null;
      const n = parseInt(m[1], 10);
      return n >= 1 ? n : null;
    }

    function parsePositiveInt(text) {
      const s = str(text).trim();
      if (!/^\d{1,5}$/.test(s)) return null;
      const n = parseInt(s, 10);
      return n >= 1 ? n : null;
    }

    function formatBytes(n) {
      const v = Number(n);
      if (!isFinite(v) || v < 0) return '';
      if (v < 1024) return v + ' B';
      if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10240 ? 1 : 0) + ' KB';
      return (v / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function normalizePublishJob(j) {
      const src = (j && typeof j === 'object') ? j : {};
      const errRaw = (src.error && typeof src.error === 'object') ? src.error : null;
      const n = Number(src.number);
      const warnings = Array.isArray(src.warnings) ? src.warnings.map((w) => (typeof w === 'string' ? w : (w && typeof w === 'object' ? str(w.message || w.code) : ''))).filter(Boolean) : [];
      return {
        id: str(src.id),
        projectId: str(src.projectId),
        platformBookId: str(src.platformBookId),
        number: (src.number === null || src.number === undefined || src.number === '' || !isFinite(n)) ? null : n,
        title: str(src.title),
        sourceMd: str(src.sourceMd),
        status: str(src.status) || 'unknown',
        createdAt: str(src.createdAt),
        updatedAt: str(src.updatedAt),
        submittedAt: str(src.submittedAt),
        chapterId: str(src.chapterId),
        verifyStatus: str(src.verifyStatus),
        verifyState: str(src.verifyState),
        verifyStatusText: str(src.verifyStatusText),
        warnings: warnings,
        error: errRaw ? { code: str(errRaw.code), message: str(errRaw.message), stage: str(errRaw.stage) } : null,
        outDir: str(src.outDir),
      };
    }

    // 发布数据规范化：兼容 state.fanqiePublish（recentJobs）与 /fanqie/publish/status（jobs），字段缺失安全降级。
    function normalizeFanqiePublish(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const boundBooks = asArray(raw.boundBooks).filter((b) => b && typeof b === 'object').map((b) => ({
        projectId: str(b.projectId),
        title: str(b.title),
        platformBookId: str(b.platformBookId),
        platformName: str(b.platformName) || '番茄小说',
      }));
      const candidates = asArray(raw.candidates).filter((c) => c && typeof c === 'object').map((c) => {
        const cn = Number(c.chapterNumber);
        const sz = Number(c.size);
        return {
          projectId: str(c.projectId),
          relativePath: str(c.relativePath),
          fileName: str(c.fileName) || baseFileName(c.relativePath),
          chapterNumber: (c.chapterNumber === null || c.chapterNumber === undefined || c.chapterNumber === '' || !isFinite(cn)) ? null : cn,
          mtime: str(c.mtime),
          size: (c.size === null || c.size === undefined || c.size === '' || !isFinite(sz)) ? null : sz,
        };
      }).filter((c) => !!c.relativePath);
      const jobsRaw = Array.isArray(raw.recentJobs) ? raw.recentJobs : (Array.isArray(raw.jobs) ? raw.jobs : []);
      return {
        boundBooks: boundBooks,
        candidates: candidates,
        activeJobId: str(raw.activeJobId),
        jobs: jobsRaw.filter((j) => j && typeof j === 'object').map(normalizePublishJob),
      };
    }

    // 番茄通道状态规范化：对缺失/异常字段安全降级（不信任任何未知 shape，不读取也不展示任何 Cookie/凭据字段）。
    function normalizeFanqieChannel(raw) {
      const r = (raw && typeof raw === 'object') ? raw : {};
      const b = (r.browser && typeof r.browser === 'object') ? r.browser : {};
      const wc = (r.writeCapabilities && typeof r.writeCapabilities === 'object') ? r.writeCapabilities : {};
      return {
        available: r.available === true,
        state: FANQIE_STATES.indexOf(r.state) >= 0 ? r.state : 'unknown',
        reasonCode: str(r.reasonCode),
        checkedAt: str(r.checkedAt),
        browser: { found: b.found === true, name: str(b.name), path: str(b.path) },
        profileConfigured: r.profileConfigured === true,
        sessionOpen: r.sessionOpen === true,
        writeCapabilities: { draft: wc.draft === true, publish: wc.publish === true },
        notice: str(r.notice),
        loginUrl: str(r.loginUrl),
      };
    }

    // ---------------------------------------------------------------------
    // 模型设置：规范化 / 草稿 / 校验（与后端 /model-settings/save 契约对齐）
    // ---------------------------------------------------------------------
    function normalizeModels(list) {
      const out = [];
      const seen = {};
      asArray(list).forEach((m) => {
        if (!m || typeof m !== 'object') return;
        const id = str(m.id).trim();
        if (!id || seen[id]) return;
        seen[id] = true;
        out.push({
          id: id,
          name: str(m.name),
          kind: m.kind === 'local' ? 'local' : 'api',
          provider: str(m.provider),
          model: str(m.model),
          note: str(m.note),
          enabled: m.enabled !== false,
          builtin: m.builtin === true || Object.prototype.hasOwnProperty.call(BUILTIN_KIND, id),
        });
      });
      return out;
    }

    // 第四轮口径：后端会在 modelSettings.assignments / modelDefaults 中预填一套 v0.3 参考默认方案；
    // 前端只按 state 实际返回的分配渲染（未分配以 modelId:'' 表示，合法可保存）。catalog 只读取
    // id / dept / name / duty 四个字段，不读取任何策略/强制/默认字段；modelReference 不参与任何计算，
    // 也绝不会自动套用——只有用户点击「恢复默认方案」时才深拷贝 state.modelDefaults 到草稿。
    function normalizeModelSettings(raw, catalog) {
      const src = raw && typeof raw === 'object' ? raw : {};
      const rawAssign = (src.assignments && typeof src.assignments === 'object') ? src.assignments : {};
      const assignments = {};
      asArray(catalog).forEach((role) => {
        const a = (rawAssign[role.id] && typeof rawAssign[role.id] === 'object') ? rawAssign[role.id] : {};
        assignments[role.id] = {
          modelId: str(a.modelId),
          backupModelId: str(a.backupModelId),
        };
      });
      return { updatedAt: str(src.updatedAt), models: normalizeModels(src.models), assignments: assignments };
    }

    function normalizeModelFeature(data) {
      const raw = data && data.modelSettings;
      const catalogRaw = data && data.modelRoleCatalog;
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.models) || !Array.isArray(catalogRaw) || !catalogRaw.length) {
        return { available: false, settings: null, catalog: [], defaults: null, hasDefaults: false };
      }
      const catalog = [];
      const seen = {};
      catalogRaw.forEach((r) => {
        if (!r || typeof r !== 'object' || typeof r.id !== 'string') return;
        const id = r.id.trim();
        if (!id || seen[id]) return;
        seen[id] = true;
        catalog.push({
          id: id,
          dept: str(r.dept) || '其他',
          name: str(r.name) || id,
          duty: str(r.duty),
        });
      });
      if (!catalog.length) return { available: false, settings: null, catalog: [], defaults: null, hasDefaults: false };
      const settings = normalizeModelSettings(raw, catalog);
      // 默认方案（模型池 + 岗位分配）只来自 state.modelDefaults；缺失时禁用「恢复默认方案」，绝不回退到 modelReference。
      const defRaw = data.modelDefaults;
      let defaults = null;
      if (defRaw && typeof defRaw === 'object' && Array.isArray(defRaw.models) && defRaw.models.length) {
        const defModels = normalizeModels(defRaw.models);
        if (defModels.length) {
          defaults = {
            models: defModels,
            assignments: (defRaw.assignments && typeof defRaw.assignments === 'object') ? defRaw.assignments : {},
          };
        }
      }
      return { available: true, settings: settings, catalog: catalog, defaults: defaults, hasDefaults: !!defaults };
    }

    function modelSettingsToDraft(settings, catalog) {
      const s = settings || {};
      const src = (s.assignments && typeof s.assignments === 'object') ? s.assignments : {};
      const assignments = {};
      asArray(catalog).forEach((role) => {
        const a = (src[role.id] && typeof src[role.id] === 'object') ? src[role.id] : {};
        assignments[role.id] = {
          modelId: str(a.modelId),
          backupModelId: str(a.backupModelId),
        };
      });
      return {
        models: asArray(s.models).map((m) => ({
          id: m.id,
          name: str(m.name),
          kind: m.kind === 'local' ? 'local' : 'api',
          provider: str(m.provider),
          model: str(m.model),
          note: str(m.note),
          enabled: m.enabled !== false,
          builtin: !!m.builtin,
        })),
        assignments: assignments,
      };
    }

    // 把 state.modelDefaults 深拷贝为可编辑草稿（仅用户主动点「恢复默认方案」时调用）。缺失的岗位/备用一律为空，不套用其它字段。
    function defaultsToDraft(defaults, catalog) {
      if (!defaults) return null;
      const src = (defaults.assignments && typeof defaults.assignments === 'object') ? defaults.assignments : {};
      const assignments = {};
      asArray(catalog).forEach((role) => {
        const a = (src[role.id] && typeof src[role.id] === 'object') ? src[role.id] : {};
        assignments[role.id] = { modelId: str(a.modelId), backupModelId: str(a.backupModelId) };
      });
      return {
        models: asArray(defaults.models).map((m) => ({
          id: m.id,
          name: str(m.name),
          kind: m.kind === 'local' ? 'local' : 'api',
          provider: str(m.provider),
          model: str(m.model),
          note: str(m.note),
          enabled: m.enabled !== false,
          builtin: !!m.builtin,
        })),
        assignments: assignments,
      };
    }

    // 汇总当前工坊数据里应受保护的内置模型（settings.models + defaults.models，以 builtin 字段 / 已知内置 ID 识别）。
    function collectBuiltinModels(feature) {
      const map = {};
      const add = (list) => asArray(list).forEach((m) => {
        if (!m || typeof m !== 'object') return;
        const id = str(m.id).trim();
        if (!id) return;
        const known = Object.prototype.hasOwnProperty.call(BUILTIN_KIND, id);
        if (m.builtin === true || known) map[id] = { id: id, kind: known ? BUILTIN_KIND[id] : (m.kind === 'local' ? 'local' : 'api') };
      });
      if (feature) {
        if (feature.settings) add(feature.settings.models);
        if (feature.defaults) add(feature.defaults.models);
      }
      return Object.keys(map).map((k) => map[k]);
    }

    function compileModelDraft(draft, catalog, expectedBuiltins) {
      const issues = [];
      const roles = asArray(catalog);
      const src = draft && typeof draft === 'object' ? draft : {};
      const models = asArray(src.models).map((m) => ({
        id: str(m.id).trim(),
        name: str(m.name).trim(),
        kind: m.kind === 'local' ? 'local' : 'api',
        provider: str(m.provider).trim(),
        model: str(m.model).trim(),
        note: str(m.note).trim(),
        enabled: m.enabled !== false,
      }));
      if (models.length < 1) issues.push({ key: 'models', message: '模型池至少需要保留 1 个模型。' });
      if (models.length > 12) issues.push({ key: 'models', message: '模型池最多 12 个模型，请先移除部分自定义模型。' });
      const seen = {};
      models.forEach((m, i) => {
        const label = m.name || m.id || ('第 ' + (i + 1) + ' 个模型');
        const keyId = m.id || ('index-' + i);
        if (!m.id || !/^[a-z][a-z0-9_-]{1,47}$/.test(m.id)) {
          issues.push({ key: 'model-' + keyId + '-name', message: '模型「' + label + '」的 ID 不合法：需以小写字母开头，仅含小写字母、数字、连字符或下划线，长度 2–48。' });
        }
        if (m.id && seen[m.id]) issues.push({ key: 'model-' + keyId + '-name', message: '模型 ID「' + m.id + '」重复了，请移除其中一个。' });
        seen[m.id] = true;
        if (!m.name) issues.push({ key: 'model-' + keyId + '-name', message: '请为模型「' + (m.id || '未命名') + '」填写显示名称。' });
        else if (m.name.length > 60) issues.push({ key: 'model-' + keyId + '-name', message: '模型「' + label + '」的显示名称最多 60 个字符。' });
        if (!m.provider) issues.push({ key: 'model-' + keyId + '-provider', message: '模型「' + label + '」还没有填写 Provider ID。' });
        else if (!/^[A-Za-z0-9._:/-]{1,120}$/.test(m.provider)) issues.push({ key: 'model-' + keyId + '-provider', message: 'Provider ID 只能包含字母、数字与 . _ : / -，长度 1–120。' });
        if (!m.model) issues.push({ key: 'model-' + keyId + '-model', message: '模型「' + label + '」还没有填写 Model ID。' });
        else if (!/^[A-Za-z0-9._:/-]{1,120}$/.test(m.model)) issues.push({ key: 'model-' + keyId + '-model', message: 'Model ID 只能包含字母、数字与 . _ : / -，长度 1–120。' });
        if (m.note.length > 300) issues.push({ key: 'model-' + keyId + '-note', message: '模型「' + label + '」的备注最多 300 个字符。' });
      });
      // 内置模型保护：优先按模型自身的 builtin 字段判断（并兼容旧数据中仅凭 ID 识别的历史内置模型），
      // 必须全部保留在模型池中且类型固定；expectedBuiltins 来自 state（settings + defaults），可发现被异常删除的内置模型。
      const requiredBuiltins = {};
      BUILTIN_MODEL_IDS.forEach((bid) => { requiredBuiltins[bid] = BUILTIN_KIND[bid]; });
      asArray(src.models).forEach((m) => {
        if (!m || typeof m !== 'object') return;
        const id = str(m.id).trim();
        if (!id) return;
        if (Object.prototype.hasOwnProperty.call(BUILTIN_KIND, id)) { requiredBuiltins[id] = BUILTIN_KIND[id]; return; }
        if (m.builtin === true) requiredBuiltins[id] = m.kind === 'local' ? 'local' : 'api';
      });
      asArray(expectedBuiltins).forEach((b) => {
        if (!b || !b.id) return;
        const id = str(b.id).trim();
        if (!id) return;
        requiredBuiltins[id] = Object.prototype.hasOwnProperty.call(BUILTIN_KIND, id) ? BUILTIN_KIND[id] : (b.kind === 'local' ? 'local' : 'api');
      });
      Object.keys(requiredBuiltins).forEach((bid) => {
        const found = models.find((m) => m.id === bid);
        if (!found) issues.push({ key: 'models', message: '内置模型「' + bid + '」不可缺失，请刷新页面重新读取工坊数据。' });
        else if (found.kind !== requiredBuiltins[bid]) issues.push({ key: 'model-' + bid + '-name', message: '内置模型「' + bid + '」的类型固定为 ' + requiredBuiltins[bid] + '，不可更改。' });
      });
      if (models.length > 0 && !models.some((m) => m.enabled)) issues.push({ key: 'models', message: '至少需要保留 1 个启用的模型。' });

      // 所有岗位的主用与备用 / 复核模型都由用户亲自选择；未选择（modelId:''）合法，不产生校验问题。
      // 仅当用户选了东西但引用无效（模型停用/不存在、无主用却设了备用、备用与主用相同）时才阻止保存。
      const assignments = {};
      roles.forEach((role) => {
        const a = (src.assignments && src.assignments[role.id] && typeof src.assignments[role.id] === 'object') ? src.assignments[role.id] : {};
        const roleLabel = role.id + ' ' + role.name;
        const modelId = str(a.modelId);
        const backupId = str(a.backupModelId);
        if (modelId) {
          const target = models.find((m) => m.id === modelId);
          if (!target) issues.push({ key: 'role-' + role.id, message: '岗位 ' + roleLabel + ' 的主用模型「' + modelId + '」不在模型池中，请重新选择或改为「请选择模型」。' });
          else if (!target.enabled) issues.push({ key: 'role-' + role.id, message: '岗位 ' + roleLabel + ' 选中的模型「' + (target.name || target.id) + '」已停用，请改配、重新启用它，或改为「请选择模型」。' });
        }
        if (backupId) {
          const b = models.find((m) => m.id === backupId);
          if (!modelId) issues.push({ key: 'role-' + role.id + '-backup', message: '岗位 ' + roleLabel + ' 尚未选择主用模型，不能单独设置备用 / 复核模型；请先选择主用模型，或把备用改为「不设（可选）」。' });
          else if (!b) issues.push({ key: 'role-' + role.id + '-backup', message: '岗位 ' + roleLabel + ' 的备用 / 复核模型「' + backupId + '」不在模型池中，请重新选择或设为「不设（可选）」。' });
          else if (!b.enabled) issues.push({ key: 'role-' + role.id + '-backup', message: '岗位 ' + roleLabel + ' 的备用 / 复核模型「' + (b.name || b.id) + '」已停用，请改配或设为「不设（可选）」。' });
          else if (backupId === modelId) issues.push({ key: 'role-' + role.id + '-backup', message: '岗位 ' + roleLabel + ' 的备用 / 复核模型不能与主用模型相同，请另选一个或设为「不设（可选）」。' });
        }
        const entry = { modelId: modelId };
        if (backupId) entry.backupModelId = backupId;
        assignments[role.id] = entry;
      });
      return { values: { models: models, assignments: assignments }, issues: issues };
    }

    /** 统计每个模型被多少个不同岗位引用（任意岗位的主用或备用 / 复核模型；空值不计）。 */
    function computeModelUsage(draft, catalog) {
      const map = {};
      if (!draft) return map;
      const seen = {};
      asArray(catalog).forEach((role) => {
        const a = (draft.assignments && draft.assignments[role.id]) || {};
        [str(a.modelId), str(a.backupModelId)].forEach((mid) => {
          if (!mid) return;
          const k = role.id + '|' + mid;
          if (seen[k]) return;
          seen[k] = true;
          map[mid] = (map[mid] || 0) + 1;
        });
      });
      return map;
    }

    function primaryModelOptions(models, currentId) {
      const opts = [{ value: '', label: '请选择模型' }];
      asArray(models).forEach((m) => {
        opts.push({
          value: m.id,
          label: (m.name || m.id) + (m.enabled ? '' : '（已停用）'),
          disabled: !m.enabled && m.id !== currentId,
        });
      });
      if (currentId && !opts.some((o) => o.value === currentId)) opts.push({ value: currentId, label: currentId + '（不在模型池中）' });
      return opts;
    }

    function backupModelOptions(models, currentId, primaryId) {
      const list = asArray(models);
      const opts = [{ value: '', label: '不设（可选）' }];
      // 必须先有主用模型才列出可选的备用模型；主用为空时备用下拉在界面上禁用。
      if (primaryId) {
        list.forEach((m) => {
          if (m.enabled && m.id !== primaryId) opts.push({ value: m.id, label: m.name || m.id });
        });
      }
      // 当前值始终可见：若当前备用模型已停用、不在模型池、与主用相同，或主用为空的历史数据，也保留为选项，交由行内校验提示。
      if (currentId && !opts.some((o) => o.value === currentId)) {
        const cur = list.find((m) => m.id === currentId);
        let suffix = '（不在模型池中）';
        if (!primaryId) suffix = '（需先选主用）';
        else if (cur) suffix = cur.id === primaryId ? '（与主用相同）' : '（已停用）';
        opts.push({ value: currentId, label: (cur ? (cur.name || cur.id) : currentId) + suffix });
      }
      return opts;
    }

    function modelIssueElementId(key) {
      const k = str(key);
      if (k === 'models') return 'nst-ms-issues';
      let m = /^model-(.+)-(name|provider|model)$/.exec(k);
      if (m) return 'nst-ms-model-' + safeId(m[1]) + '-' + m[2];
      m = /^role-(.+)-backup$/.exec(k);
      if (m) return 'nst-ms-role-' + safeId(m[1]) + '-backup';
      m = /^role-(.+)$/.exec(k);
      if (m) return 'nst-ms-role-' + safeId(m[1]) + '-primary';
      return 'nst-ms-issues';
    }

    // =====================================================================
    // 2. 图标（全部为原创或通用几何线性图标，currentColor，统一 stroke）
    // =====================================================================
    const ICON_PATHS = {
      book: [
        ['path', { d: 'M5.2 4h10.6A3.2 3.2 0 0 1 19 7.2V20H8.2A3.2 3.2 0 0 1 5 16.8z' }],
        ['path', { d: 'M8.4 4v16' }],
      ],
      bookOpen: [
        ['path', { d: 'M12 6.4C10.1 4.8 7.5 4.1 4.2 4.4v13.4c3.3-.3 5.9.4 7.8 2 1.9-1.6 4.5-2.3 7.8-2V4.4c-3.3-.3-5.9.4-7.8 2z' }],
        ['path', { d: 'M12 6.4v13.4' }],
      ],
      pen: [
        ['path', { d: 'M4 20l1.1-4.2L16.4 4.5a2.05 2.05 0 0 1 2.9 2.9L8 18.7z' }],
        ['path', { d: 'M14.6 6.3l3 3' }],
      ],
      shield: [
        ['path', { d: 'M12 3.2l7 2.6v5.5c0 4.4-2.8 8-7 9.5-4.2-1.5-7-5.1-7-9.5V5.8z' }],
        ['path', { d: 'M8.8 12.1l2.2 2.2 4.2-4.4' }],
      ],
      lock: [
        ['rect', { x: 5.5, y: 10.5, width: 13, height: 9.5, rx: 2 }],
        ['path', { d: 'M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5' }],
        ['path', { d: 'M12 14.4v2' }],
      ],
      external: [
        ['path', { d: 'M14 4h6v6' }],
        ['path', { d: 'M20 4l-9 9' }],
        ['path', { d: 'M18.5 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4.5 18.5v-11A1.5 1.5 0 0 1 6 6h4.5' }],
      ],
      refresh: [
        ['path', { d: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8' }],
        ['path', { d: 'M21 3v5h-5' }],
      ],
      plus: [
        ['path', { d: 'M12 5v14' }],
        ['path', { d: 'M5 12h14' }],
      ],
      arrowLeft: [
        ['path', { d: 'M19 12H5' }],
        ['path', { d: 'M11 6l-6 6 6 6' }],
      ],
      arrowRight: [
        ['path', { d: 'M5 12h14' }],
        ['path', { d: 'M13 6l6 6-6 6' }],
      ],
      check: [
        ['path', { d: 'M5 12.6l4.4 4.4L19 7.4' }],
      ],
      x: [
        ['path', { d: 'M6.5 6.5l11 11' }],
        ['path', { d: 'M17.5 6.5l-11 11' }],
      ],
      trash: [
        ['path', { d: 'M4 7h16' }],
        ['path', { d: 'M9.5 7V4.5h5V7' }],
        ['path', { d: 'M6.6 7l.8 12.5h9.2L17.4 7' }],
        ['path', { d: 'M10 11v5' }],
        ['path', { d: 'M14 11v5' }],
      ],
      cloud: [
        ['path', { d: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9z' }],
      ],
      quote: [
        ['path', { d: 'M9.8 7.2C7.2 8.4 5.6 10.6 5.6 13.6c0 1.9 1.2 3.2 2.9 3.2 1.6 0 2.7-1.1 2.7-2.7 0-1.5-1-2.5-2.4-2.6.2-1 1-1.8 2.2-2.4z' }],
        ['path', { d: 'M17 7.2c-2.6 1.2-4.2 3.4-4.2 6.4 0 1.9 1.2 3.2 2.9 3.2 1.6 0 2.7-1.1 2.7-2.7 0-1.5-1-2.5-2.4-2.6.2-1 1-1.8 2.2-2.4z' }],
      ],
      clock: [
        ['path', { d: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z' }],
        ['path', { d: 'M12 7.6V12l3 2' }],
      ],
      alert: [
        ['path', { d: 'M12 4.2l8.8 15.6H3.2z' }],
        ['path', { d: 'M12 10v4.2' }],
        ['path', { d: 'M12 17.3h.01' }],
      ],
      info: [
        ['path', { d: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z' }],
        ['path', { d: 'M12 11v5.2' }],
        ['path', { d: 'M12 7.8h.01' }],
      ],
      chevron: [
        ['path', { d: 'M6 9l6 6 6-6' }],
      ],
      sparkle: [
        ['path', { d: 'M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8z' }],
        ['path', { d: 'M18.6 15.2l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z' }],
      ],
      key: [
        ['circle', { cx: 8.6, cy: 15.4, r: 4.4 }],
        ['path', { d: 'M11.8 12.3L20 4' }],
        ['path', { d: 'M16.2 7.8l2.8 2.8' }],
        ['path', { d: 'M13.4 10.6l2 2' }],
      ],
      grid: [
        ['rect', { x: 4.5, y: 4.5, width: 6.2, height: 6.2, rx: 1.6 }],
        ['rect', { x: 13.3, y: 4.5, width: 6.2, height: 6.2, rx: 1.6 }],
        ['rect', { x: 4.5, y: 13.3, width: 6.2, height: 6.2, rx: 1.6 }],
        ['rect', { x: 13.3, y: 13.3, width: 6.2, height: 6.2, rx: 1.6 }],
      ],
      checkCircle: [
        ['path', { d: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z' }],
        ['path', { d: 'M8.4 12.2l2.4 2.4 4.8-5' }],
      ],
      cpu: [
        ['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2.5 }],
        ['rect', { x: 10, y: 10, width: 4, height: 4, rx: 1 }],
        ['path', { d: 'M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3' }],
      ],
      plug: [
        ['path', { d: 'M9 3v4M15 3v4' }],
        ['path', { d: 'M6.5 7h11v3.5a5.5 5.5 0 0 1-11 0z' }],
        ['path', { d: 'M12 16v5' }],
      ],
    };

    function Icon(props) {
      const name = props.name;
      const size = props.size || 16;
      const strokeWidth = props.strokeWidth || 1.75;
      const nodes = ICON_PATHS[name] || [];
      return h(
        'svg',
        {
          className: cx('nst-icon', props.className),
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: strokeWidth,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        nodes.map((n, i) => h(n[0], Object.assign({ key: i }, n[1])))
      );
    }

    /** 左栏入口图标：摊开的书页 + 斜立的羽毛笔（原创）。active 时加粗并局部填色。 */
    function StudioIcon(props) {
      const size = (props && props.size) || 18;
      const active = !!(props && props.active);
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: active ? 2 : 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', {
          d: 'M10.6 7.6C8.8 6.2 6.5 5.6 3.6 5.9v11.6c2.9-.3 5.2.3 7 1.7',
          fill: active ? 'currentColor' : 'none',
          fillOpacity: active ? 0.12 : 0,
        }),
        h('path', {
          d: 'M13.4 11.2c.2-2.7 1.7-4.9 4.7-6.6.5 2.8-.7 5.1-3.4 6.8z',
          fill: active ? 'currentColor' : 'none',
          fillOpacity: active ? 0.24 : 0,
        }),
        h('path', { d: 'M13.8 11.3c-1.3 2.5-1.9 5.1-1.5 7.9' }),
        h('path', { d: 'M14.9 14.3c1.5-.8 3-1.1 4.8-1.1v4.3' })
      );
    }

    // =====================================================================
    // 3. 样式（全部 .nst- 前缀；随 ctx.effect 注入与清理）
    //    仅以规范中实证存在的 --dsw-alias-* token 为基础，用 color-mix 适配浅/深主题。
    // =====================================================================
    const CSS = `
.nst-page, .nst-page *, .nst-page *::before, .nst-page *::after { box-sizing: border-box; }

.nst-page {
  --nst-serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif;
  --nst-mono: ui-monospace, "SFMono-Regular", "Cascadia Mono", Consolas, monospace;
  --nst-surface: var(--dsw-alias-bg-layer-1);
  --nst-surface-2: var(--dsw-alias-bg-layer-2);
  --nst-line: var(--dsw-alias-border-l1);
  --nst-line-strong: var(--dsw-alias-border-l2);
  --nst-ink: var(--dsw-alias-label-primary);
  --nst-ink-2: var(--dsw-alias-label-secondary);
  --nst-brand: var(--dsw-alias-brand-primary);
  --nst-brand-soft: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);
  --nst-brand-line: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent);
  --nst-brand-text: color-mix(in srgb, var(--dsw-alias-brand-primary) 82%, var(--dsw-alias-label-primary));
  --nst-amber: var(--dsw-alias-state-warn-primary);
  --nst-amber: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 66%, var(--dsw-alias-label-primary));
  --nst-amber-soft: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 13%, transparent);
  --nst-amber-line: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 34%, transparent);
  --nst-ok: var(--dsw-alias-state-success-primary);
  --nst-ok: color-mix(in srgb, var(--dsw-alias-state-success-primary) 74%, var(--dsw-alias-label-primary));
  --nst-ok-soft: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent);
  --nst-ok-line: color-mix(in srgb, var(--dsw-alias-state-success-primary) 30%, transparent);
  --nst-danger: var(--dsw-alias-state-error-primary);
  --nst-danger: color-mix(in srgb, var(--dsw-alias-state-error-primary) 82%, var(--dsw-alias-label-primary));
  --nst-danger-soft: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent);
  --nst-danger-line: color-mix(in srgb, var(--dsw-alias-state-error-primary) 32%, transparent);
  --nst-rose: #c25575;
  --nst-rose: color-mix(in srgb, #d2587a 56%, var(--dsw-alias-label-primary));
  --nst-rose-soft: color-mix(in srgb, #d2587a 11%, transparent);
  --nst-rose-line: color-mix(in srgb, #d2587a 27%, transparent);
  --nst-teal: #17877c;
  --nst-teal: color-mix(in srgb, #1c9a8c 58%, var(--dsw-alias-label-primary));
  --nst-teal-soft: color-mix(in srgb, #1c9a8c 11%, transparent);
  --nst-teal-line: color-mix(in srgb, #1c9a8c 27%, transparent);
  --nst-shadow: 0 1px 2px rgba(0, 0, 0, .04), 0 22px 44px -32px rgba(0, 0, 0, .38);
  position: relative;
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  color: var(--nst-ink);
  background-color: var(--dsw-alias-bg-base);
  background-image:
    radial-gradient(1000px 460px at 88% -120px, color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent), transparent 68%),
    radial-gradient(760px 400px at -120px 40px, color-mix(in srgb, #d99a4e 9%, transparent), transparent 66%);
  background-repeat: no-repeat;
  font-size: 14px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  text-align: left;
}
.nst-page ::selection { background: color-mix(in srgb, var(--nst-brand) 26%, transparent); }
.nst-wrap { position: relative; z-index: 1; max-width: 1160px; margin: 0 auto; padding: 36px 32px 48px; }
.nst-icon { flex: none; display: inline-block; vertical-align: -0.18em; }
.nst-mono { font-family: var(--nst-mono); }

/* ---------- 顶部品牌区 ---------- */
.nst-hero {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  padding-bottom: 24px;
  border-bottom: 1px solid var(--nst-line);
  animation: nst-rise .5s cubic-bezier(.2, .7, .2, 1) both;
}
.nst-hero::after {
  content: "";
  position: absolute;
  left: 0;
  bottom: -1px;
  width: 92px;
  height: 2px;
  border-radius: 2px;
  background: linear-gradient(90deg, var(--nst-brand), var(--nst-amber) 70%, transparent);
}
.nst-brand { display: flex; align-items: flex-start; gap: 18px; min-width: 0; }
.nst-logo {
  position: relative;
  flex: none;
  width: 56px;
  height: 56px;
  border-radius: 17px;
  display: grid;
  place-items: center;
  color: #fff;
  background:
    radial-gradient(120% 90% at 18% 8%, rgba(255, 255, 255, .30), transparent 52%),
    linear-gradient(145deg, var(--nst-brand), color-mix(in srgb, var(--nst-brand) 58%, #161a2c));
  box-shadow: 0 12px 26px -12px color-mix(in srgb, var(--nst-brand) 75%, transparent), inset 0 1px 0 rgba(255, 255, 255, .28);
}
.nst-logo::after {
  content: "";
  position: absolute;
  inset: 5px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, .22);
  pointer-events: none;
}
.nst-brand-text { min-width: 0; }
.nst-eyebrow {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 3px 0 7px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: .26em;
  text-transform: uppercase;
  color: var(--nst-ink-2);
}
.nst-eyebrow::before { content: ""; width: 20px; height: 1px; background: currentColor; opacity: .65; }
.nst-title {
  margin: 0;
  font-family: var(--nst-serif);
  font-size: 34px;
  font-weight: 700;
  line-height: 1.16;
  letter-spacing: .04em;
  color: var(--nst-ink);
  overflow-wrap: anywhere;
}
.nst-tagline {
  margin: 10px 0 0;
  font-family: var(--nst-serif);
  font-size: 14px;
  letter-spacing: .09em;
  color: var(--nst-ink-2);
  line-height: 1.6;
}
.nst-hero-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: flex-end; padding-top: 6px; }
.nst-soon {
  margin-left: 2px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: .04em;
  border: 1px solid var(--nst-line);
  color: var(--nst-ink-2);
}

/* ---------- 按钮 ---------- */
.nst-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 38px;
  padding: 0 16px;
  border-radius: 11px;
  border: 1px solid var(--nst-line-strong);
  background: var(--nst-surface);
  color: var(--nst-ink);
  font: inherit;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: .01em;
  line-height: 1.1;
  white-space: nowrap;
  cursor: pointer;
  text-decoration: none;
  user-select: none;
  transition: background .18s ease, border-color .18s ease, color .18s ease, transform .18s ease, box-shadow .18s ease;
}
.nst-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--nst-brand) 7%, var(--nst-surface)); border-color: color-mix(in srgb, var(--nst-brand) 42%, var(--nst-line-strong)); }
.nst-btn:active:not(:disabled) { transform: translateY(1px); }
.nst-btn:focus-visible, .nst-link-btn:focus-visible, .nst-add-btn:focus-visible, .nst-tab:focus-visible, .nst-tag-x:focus-visible {
  outline: 2px solid var(--nst-brand);
  outline-offset: 2px;
}
.nst-btn:disabled { opacity: .52; cursor: not-allowed; box-shadow: none; }
.nst-btn-sm { height: 32px; padding: 0 12px; border-radius: 9px; font-size: 12.5px; gap: 6px; }
.nst-btn-primary {
  background: var(--nst-brand);
  border-color: transparent;
  color: #fff;
  box-shadow: 0 10px 22px -12px color-mix(in srgb, var(--nst-brand) 80%, transparent), inset 0 1px 0 rgba(255, 255, 255, .18);
}
.nst-btn-primary:hover:not(:disabled) {
  background: color-mix(in srgb, var(--nst-brand) 88%, #000);
  border-color: transparent;
  color: #fff;
  box-shadow: 0 14px 26px -12px color-mix(in srgb, var(--nst-brand) 70%, transparent), inset 0 1px 0 rgba(255, 255, 255, .16);
}
.nst-btn-primary:disabled {
  background: color-mix(in srgb, var(--nst-brand) 9%, var(--nst-surface));
  border-color: var(--nst-line);
  color: var(--nst-ink-2);
  opacity: 1;
}
.nst-new-btn .nst-soon { color: color-mix(in srgb, var(--nst-ink-2) 92%, transparent); border-color: var(--nst-line); background: transparent; }
.nst-btn-ghost { background: transparent; border-color: var(--nst-line); }
.nst-btn-soft {
  background: var(--nst-brand-soft);
  border-color: var(--nst-brand-line);
  color: var(--nst-brand-text);
}
.nst-btn-soft:hover:not(:disabled) { background: color-mix(in srgb, var(--nst-brand) 16%, transparent); border-color: color-mix(in srgb, var(--nst-brand) 52%, transparent); }
.nst-btn-danger-ghost { background: transparent; border-color: transparent; color: var(--nst-danger); }
.nst-btn-danger-ghost:hover:not(:disabled) { background: var(--nst-danger-soft); border-color: var(--nst-danger-line); }
.nst-btn-solid-danger { background: var(--nst-danger); border-color: transparent; color: #fff; box-shadow: 0 10px 20px -12px color-mix(in srgb, var(--dsw-alias-state-error-primary) 80%, transparent); }
.nst-btn-solid-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--nst-danger) 86%, #000); border-color: transparent; color: #fff; }
.nst-link-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 2px;
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--nst-brand-text);
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
  transition: gap .18s ease, color .18s ease;
}
.nst-link-btn:hover { gap: 8px; color: var(--nst-brand); }
.nst-add-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  height: 42px;
  margin-top: 14px;
  border-radius: 12px;
  border: 1px dashed color-mix(in srgb, var(--nst-brand) 40%, var(--nst-line-strong));
  background: color-mix(in srgb, var(--nst-brand) 4%, transparent);
  color: var(--nst-brand-text);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background .18s ease, border-color .18s ease, transform .18s ease;
}
.nst-add-btn[data-tone="teal"] { border-color: color-mix(in srgb, var(--nst-teal) 40%, var(--nst-line-strong)); background: color-mix(in srgb, var(--nst-teal) 4%, transparent); color: var(--nst-teal); }
.nst-add-btn:hover:not(:disabled) { background: var(--nst-brand-soft); border-color: var(--nst-brand); }
.nst-add-btn[data-tone="teal"]:hover:not(:disabled) { background: color-mix(in srgb, var(--nst-teal) 10%, transparent); border-color: var(--nst-teal); }
.nst-add-btn:active:not(:disabled) { transform: translateY(1px); }
.nst-add-btn:disabled { opacity: .5; cursor: not-allowed; }

.nst-spinner {
  display: inline-block;
  flex: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, currentColor 28%, transparent);
  border-top-color: currentColor;
  animation: nst-spin .8s linear infinite;
}
.nst-spin { animation: nst-spin .9s linear infinite; }

/* ---------- 徽章 ---------- */
.nst-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  min-height: 22px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 650;
  letter-spacing: .02em;
  line-height: 1.4;
  white-space: normal;
}
.nst-badge-text { min-width: 0; overflow-wrap: anywhere; }
.nst-badge[data-tone="brand"] { color: var(--nst-brand-text); background: var(--nst-brand-soft); border-color: var(--nst-brand-line); }
.nst-badge[data-tone="amber"] { color: var(--nst-amber); background: var(--nst-amber-soft); border-color: var(--nst-amber-line); }
.nst-badge[data-tone="rose"] { color: var(--nst-rose); background: var(--nst-rose-soft); border-color: var(--nst-rose-line); }
.nst-badge[data-tone="teal"] { color: var(--nst-teal); background: var(--nst-teal-soft); border-color: var(--nst-teal-line); }
.nst-badge[data-tone="ok"] { color: var(--nst-ok); background: var(--nst-ok-soft); border-color: var(--nst-ok-line); }
.nst-badge[data-tone="neutral"] { color: var(--nst-ink-2); background: color-mix(in srgb, var(--nst-surface-2) 70%, transparent); border-color: var(--nst-line); }
.nst-badge[data-tone="danger"] { color: var(--nst-danger); background: var(--nst-danger-soft); border-color: var(--nst-danger-line); }
.nst-tab-dot[data-tone="amber"] { background: var(--nst-amber); box-shadow: 0 0 0 3px var(--nst-amber-soft); }

/* ---------- 统计胶囊 + 分段 tab ---------- */
.nst-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 20px;
  animation: nst-rise .5s cubic-bezier(.2, .7, .2, 1) .06s both;
}
.nst-stats { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.nst-stat {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 15px 0 12px;
  border-radius: 999px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 80%, transparent);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .03);
}
.nst-stat-ico {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--nst-brand-soft);
  color: var(--nst-brand-text);
}
.nst-stat[data-tone="amber"] .nst-stat-ico { background: var(--nst-amber-soft); color: var(--nst-amber); }
.nst-stat[data-tone="teal"] .nst-stat-ico { background: var(--nst-teal-soft); color: var(--nst-teal); }
.nst-stat-label { font-size: 12px; color: var(--nst-ink-2); letter-spacing: .03em; }
.nst-stat-num { font-family: var(--nst-serif); font-size: 18px; font-weight: 700; line-height: 1; color: var(--nst-ink); }
.nst-stat-unit { font-size: 11.5px; color: var(--nst-ink-2); margin-left: -3px; }

.nst-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--nst-surface-2) 80%, transparent);
  border: 1px solid var(--nst-line);
}
.nst-tab {
  position: relative;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 34px;
  padding: 0 18px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--nst-ink-2);
  font: inherit;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: .02em;
  cursor: pointer;
  transition: background .18s ease, color .18s ease, box-shadow .18s ease;
}
.nst-tab:hover { color: var(--nst-ink); }
.nst-tab[aria-selected="true"] {
  background: var(--nst-surface);
  color: var(--nst-ink);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .06), 0 8px 16px -12px rgba(0, 0, 0, .4);
}
.nst-tab[aria-selected="true"] .nst-tab-ico { color: var(--nst-brand); }
.nst-tab-count {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  background: color-mix(in srgb, var(--nst-ink) 8%, transparent);
  color: var(--nst-ink-2);
}
.nst-tab[aria-selected="true"] .nst-tab-count { background: var(--nst-brand-soft); color: var(--nst-brand-text); }
.nst-tab-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--nst-ok); box-shadow: 0 0 0 3px var(--nst-ok-soft); }
.nst-tab-dot + .nst-tab-dot { margin-left: 3px; }
.nst-main { margin-top: 26px; }
.nst-top-alert { margin-top: 16px; }

/* ---------- 书架 ---------- */
.nst-shelf-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.nst-section-title {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-family: var(--nst-serif);
  font-size: 20px;
  font-weight: 700;
  letter-spacing: .04em;
  line-height: 1.3;
  color: var(--nst-ink);
}
.nst-section-title::before { content: ""; width: 4px; height: 17px; border-radius: 3px; background: linear-gradient(180deg, var(--nst-brand), var(--nst-amber)); }
.nst-section-sub { margin: 6px 0 0; font-size: 12.5px; color: var(--nst-ink-2); letter-spacing: .01em; }
.nst-shelf { display: grid; grid-template-columns: repeat(auto-fill, minmax(328px, 1fr)); gap: 22px; align-items: stretch; }

.nst-book-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  padding: 22px 20px 18px;
  border-radius: 20px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 93%, transparent);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .03), 0 22px 40px -34px rgba(0, 0, 0, .42);
  cursor: pointer;
  overflow: hidden;
  transition: transform .22s cubic-bezier(.2, .7, .2, 1), box-shadow .22s ease, border-color .22s ease;
  animation: nst-rise .5s cubic-bezier(.2, .7, .2, 1) both;
  animation-delay: calc(var(--nst-i, 0) * 60ms + 90ms);
  outline: none;
}
.nst-book-card::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 3px;
  background: linear-gradient(90deg, var(--nst-card-accent, var(--nst-brand)), transparent 82%);
  opacity: .9;
}
.nst-book-card::after {
  content: "";
  position: absolute;
  right: -70px;
  top: -80px;
  width: 190px;
  height: 190px;
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in srgb, var(--nst-card-accent, var(--nst-brand)) 13%, transparent), transparent 68%);
  pointer-events: none;
}
.nst-book-card[data-palette="0"] { --nst-card-accent: #3f8f7f; }
.nst-book-card[data-palette="1"] { --nst-card-accent: #c4677f; }
.nst-book-card[data-palette="2"] { --nst-card-accent: #5a78c2; }
.nst-book-card[data-palette="3"] { --nst-card-accent: #b98a4e; }
.nst-book-card[data-palette="4"] { --nst-card-accent: #8f6cb0; }
.nst-book-card:hover {
  transform: translateY(-2px);
  border-color: var(--nst-line-strong);
  box-shadow: 0 2px 4px rgba(0, 0, 0, .04), 0 30px 50px -30px rgba(0, 0, 0, .46);
}
.nst-book-card:focus-within { border-color: color-mix(in srgb, var(--nst-brand) 55%, var(--nst-line-strong)); }
.nst-card-top { display: flex; align-items: flex-start; gap: 16px; min-width: 0; position: relative; z-index: 1; }
.nst-card-head { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 7px; }
.nst-card-kicker { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.nst-book-id { font-family: var(--nst-mono); font-size: 10.5px; letter-spacing: .08em; color: var(--nst-ink-2); opacity: .85; white-space: nowrap; }
.nst-book-title {
  margin: 0;
  font-family: var(--nst-serif);
  font-size: 21px;
  font-weight: 700;
  line-height: 1.34;
  letter-spacing: .02em;
  color: var(--nst-ink);
  overflow-wrap: anywhere;
}
.nst-author { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12.5px; color: var(--nst-ink-2); min-width: 0; flex-wrap: wrap; }
.nst-author .nst-icon { opacity: .8; }
.nst-author-name { color: var(--nst-ink); font-weight: 550; }
.nst-author-unset { color: var(--nst-ink-2); opacity: .82; border-bottom: 1px dashed color-mix(in srgb, var(--nst-ink-2) 50%, transparent); padding-bottom: 1px; }
.nst-progress { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 1px; }
.nst-mini {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 62%, transparent);
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--nst-ink-2);
  white-space: nowrap;
}
.nst-mini b { font-weight: 700; color: var(--nst-ink); font-size: 12.5px; }

.nst-cover {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  color: #f8f0e2;
  border-radius: 4px 11px 11px 4px;
  box-shadow: 0 14px 24px -14px rgba(0, 0, 0, .65), inset 0 0 0 1px rgba(255, 255, 255, .16);
  isolation: isolate;
}
.nst-cover::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 9px;
  background: linear-gradient(90deg, rgba(0, 0, 0, .42), rgba(255, 255, 255, .10) 58%, rgba(0, 0, 0, .22));
  z-index: 2;
}
.nst-cover::after {
  content: "";
  position: absolute;
  left: 16px;
  right: 7px;
  top: 7px;
  bottom: 7px;
  border: 1px solid rgba(248, 232, 204, .30);
  border-radius: 2px 6px 6px 2px;
  background-image: radial-gradient(rgba(248, 232, 204, .16) 0.7px, transparent 0.8px);
  background-size: 7px 7px;
  pointer-events: none;
  z-index: 1;
}
.nst-cover[data-size="md"] { width: 94px; height: 126px; padding-left: 8px; }
.nst-cover[data-size="sm"] { width: 62px; height: 84px; padding-left: 6px; }
.nst-cover[data-size="lg"] { width: 120px; height: 162px; padding-left: 10px; }
.nst-cover[data-palette="0"] { background: radial-gradient(130% 80% at 88% 0%, rgba(255, 226, 170, .30), transparent 55%), linear-gradient(155deg, #1d3835 0%, #2c5c54 56%, #417768 100%); }
.nst-cover[data-palette="1"] { background: radial-gradient(130% 80% at 88% 0%, rgba(255, 214, 190, .26), transparent 55%), linear-gradient(155deg, #401c27 0%, #6f2f40 56%, #8f4351 100%); }
.nst-cover[data-palette="2"] { background: radial-gradient(130% 80% at 88% 0%, rgba(205, 220, 255, .26), transparent 55%), linear-gradient(155deg, #1c2846 0%, #2e4170 56%, #3d5490 100%); }
.nst-cover[data-palette="3"] { background: radial-gradient(130% 80% at 88% 0%, rgba(255, 232, 190, .28), transparent 55%), linear-gradient(155deg, #442e1b 0%, #6f4c2c 56%, #8f673c 100%); }
.nst-cover[data-palette="4"] { background: radial-gradient(130% 80% at 88% 0%, rgba(236, 214, 255, .24), transparent 55%), linear-gradient(155deg, #2f1e39 0%, #4f355d 56%, #644575 100%); }
.nst-cover-glyph {
  position: relative;
  z-index: 2;
  font-family: var(--nst-serif);
  font-weight: 700;
  line-height: 1;
  letter-spacing: .04em;
  text-shadow: 0 2px 12px rgba(0, 0, 0, .38);
}
.nst-cover[data-size="md"] .nst-cover-glyph { font-size: 38px; }
.nst-cover[data-size="sm"] .nst-cover-glyph { font-size: 25px; }
.nst-cover[data-size="lg"] .nst-cover-glyph { font-size: 52px; }
.nst-cover-rule { position: relative; z-index: 2; width: 18px; height: 1px; margin-top: 11px; background: rgba(248, 232, 204, .58); }
.nst-cover[data-size="sm"] .nst-cover-rule { width: 12px; margin-top: 7px; }
.nst-cover-imprint {
  position: relative;
  z-index: 2;
  margin-top: 7px;
  padding-left: .26em;
  font-size: 8px;
  font-weight: 650;
  letter-spacing: .26em;
  text-transform: uppercase;
  opacity: .74;
  white-space: nowrap;
}
.nst-cover[data-size="sm"] .nst-cover-imprint { font-size: 6px; letter-spacing: .18em; margin-top: 5px; }

.nst-card-body { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 14px; flex: 1; }
.nst-block-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.nst-block-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .16em;
  color: var(--nst-ink-2);
  white-space: nowrap;
}
.nst-block-label .nst-icon { vertical-align: 0; }
.nst-block-label-ref .nst-icon { color: var(--nst-amber); }
.nst-block-label-up .nst-icon { color: var(--nst-teal); }
.nst-block-count { font-size: 11.5px; color: var(--nst-ink-2); opacity: .9; white-space: nowrap; }

.nst-ref-block {
  position: relative;
  padding: 12px 14px 13px 17px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, var(--nst-amber) 22%, var(--nst-line));
  background:
    linear-gradient(135deg, color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent), transparent 62%),
    color-mix(in srgb, var(--nst-surface-2) 52%, transparent);
  overflow: hidden;
}
.nst-ref-block::before {
  content: "";
  position: absolute;
  left: 0;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: linear-gradient(180deg, var(--nst-amber), var(--nst-rose));
}
.nst-ref-item { margin-top: 10px; padding-top: 10px; border-top: 1px dashed color-mix(in srgb, var(--nst-amber) 26%, var(--nst-line)); display: flex; flex-direction: column; gap: 5px; }
.nst-ref-line { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px 10px; flex-wrap: wrap; }
.nst-ref-name {
  margin: 0;
  min-width: 0;
  flex: 1 1 160px;
  font-family: var(--nst-serif);
  font-size: 15px;
  font-weight: 700;
  line-height: 1.45;
  letter-spacing: .01em;
  color: var(--nst-ink);
  overflow-wrap: anywhere;
}
.nst-ref-badge { flex: none; }
.nst-ref-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 7px; font-size: 12px; line-height: 1.5; color: var(--nst-ink-2); }
.nst-meta-k { opacity: .72; }
.nst-dot { opacity: .45; }
.nst-ref-counts { color: var(--nst-ink-2); }
.nst-inline-empty {
  margin: 9px 0 0;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px dashed color-mix(in srgb, var(--nst-line-strong) 80%, transparent);
  font-size: 12px;
  line-height: 1.6;
  color: var(--nst-ink-2);
}
.nst-up-block { display: flex; flex-direction: column; gap: 8px; }
.nst-up-block .nst-inline-empty { margin-top: 0; }
.nst-up-list { display: flex; flex-wrap: wrap; gap: 7px; }
.nst-up-chip {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  max-width: 100%;
  padding: 5px 10px 5px 9px;
  border-radius: 9px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 58%, transparent);
  font-size: 12px;
  line-height: 1.4;
  color: var(--nst-ink-2);
}
.nst-up-platform { display: inline-flex; align-items: center; gap: 5px; font-weight: 650; color: var(--nst-ink); }
.nst-up-platform .nst-icon { color: var(--nst-teal); }
.nst-up-dot { opacity: .4; }
.nst-up-state { font-weight: 600; }
.nst-up-state[data-tone="amber"] { color: var(--nst-amber); }
.nst-up-state[data-tone="teal"] { color: var(--nst-teal); }
.nst-up-state[data-tone="ok"] { color: var(--nst-ok); }
.nst-up-state[data-tone="neutral"] { color: var(--nst-ink-2); }
.nst-up-role[data-role="primary"] { color: var(--nst-brand-text); font-weight: 600; }
.nst-card-foot {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: auto;
  padding-top: 13px;
  border-top: 1px solid var(--nst-line);
}
.nst-updated { font-size: 11.5px; color: var(--nst-ink-2); opacity: .9; overflow-wrap: anywhere; }

/* ---------- 空态 / 加载 / 失败 ---------- */
.nst-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 54px 28px 50px;
  border-radius: 22px;
  border: 1px dashed color-mix(in srgb, var(--nst-brand) 30%, var(--nst-line-strong));
  background:
    radial-gradient(420px 200px at 50% 0%, color-mix(in srgb, var(--nst-brand) 8%, transparent), transparent 70%),
    color-mix(in srgb, var(--nst-surface) 78%, transparent);
  animation: nst-rise .5s cubic-bezier(.2, .7, .2, 1) .1s both;
}
.nst-empty-art {
  position: relative;
  display: grid;
  place-items: center;
  width: 84px;
  height: 84px;
  margin-bottom: 8px;
  border-radius: 50%;
  color: var(--nst-brand-text);
  background: linear-gradient(145deg, var(--nst-brand-soft), color-mix(in srgb, var(--nst-amber) 12%, transparent));
  border: 1px solid var(--nst-brand-line);
}
.nst-empty-ring { position: absolute; inset: -9px; border-radius: 50%; border: 1px dashed color-mix(in srgb, var(--nst-brand) 26%, transparent); }
.nst-empty-title { margin: 0; font-family: var(--nst-serif); font-size: 21px; font-weight: 700; letter-spacing: .03em; color: var(--nst-ink); }
.nst-empty-text { margin: 0; max-width: 520px; font-size: 13px; line-height: 1.75; color: var(--nst-ink-2); }
.nst-empty-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 14px; }
.nst-code {
  padding: 1px 6px;
  border-radius: 6px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 70%, transparent);
  font-family: var(--nst-mono);
  font-size: 12px;
  color: var(--nst-ink);
  overflow-wrap: anywhere;
}
.nst-loading { padding-top: 4px; }
.nst-loading-text {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  margin: 0 0 22px;
  font-size: 13px;
  color: var(--nst-ink-2);
  letter-spacing: .03em;
}
.nst-skel-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 22px 20px 18px;
  border-radius: 20px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 80%, transparent);
}
.nst-skel-row { display: flex; gap: 16px; align-items: flex-start; }
.nst-skel {
  position: relative;
  overflow: hidden;
  border-radius: 9px;
  background: color-mix(in srgb, var(--nst-ink) 8%, transparent);
}
.nst-skel::after {
  content: "";
  position: absolute;
  inset: 0;
  transform: translateX(-100%);
  background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--nst-surface) 60%, transparent), transparent);
  animation: nst-shimmer 1.5s ease-in-out infinite;
}
.nst-skel-cover { width: 94px; height: 126px; border-radius: 4px 11px 11px 4px; flex: none; }
.nst-skel-lines { flex: 1; display: flex; flex-direction: column; gap: 11px; min-width: 0; padding-top: 3px; }
.nst-skel-line { height: 12px; }
.nst-skel-block { height: 92px; border-radius: 14px; }
.nst-skel-lines-row { flex: none; flex-direction: row; padding-top: 0; }
.nst-skel-chip { height: 28px; width: 190px; border-radius: 9px; }
.nst-loadfail {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  margin-top: 30px;
  padding: 46px 28px 42px;
  border-radius: 22px;
  border: 1px solid var(--nst-danger-line);
  background:
    radial-gradient(420px 200px at 50% 0%, var(--nst-danger-soft), transparent 70%),
    color-mix(in srgb, var(--nst-surface) 86%, transparent);
}
.nst-loadfail-ico { display: grid; place-items: center; width: 56px; height: 56px; border-radius: 50%; color: var(--nst-danger); background: var(--nst-danger-soft); border: 1px solid var(--nst-danger-line); margin-bottom: 8px; }
.nst-loadfail-title { margin: 0; font-family: var(--nst-serif); font-size: 21px; font-weight: 700; letter-spacing: .03em; color: var(--nst-ink); }
.nst-loadfail-text { margin: 4px 0 0; font-size: 13.5px; line-height: 1.7; color: var(--nst-ink); max-width: 560px; overflow-wrap: anywhere; }
.nst-loadfail-sub { margin: 0 0 14px; font-size: 12.5px; color: var(--nst-ink-2); }
/* ---------- 详情页 ---------- */
.nst-detail { animation: nst-rise .42s cubic-bezier(.2, .7, .2, 1) both; }
.nst-backrow { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.nst-crumb { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--nst-ink-2); letter-spacing: .04em; }
.nst-crumb b { color: var(--nst-ink); font-weight: 600; }
.nst-detail-head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 20px 22px;
  border-radius: 20px;
  border: 1px solid var(--nst-line);
  background: linear-gradient(118deg, color-mix(in srgb, var(--nst-brand) 7%, var(--nst-surface)), var(--nst-surface) 56%);
  box-shadow: var(--nst-shadow);
  overflow: hidden;
}
.nst-detail-head::after {
  content: "";
  position: absolute;
  right: -50px;
  top: -70px;
  width: 230px;
  height: 230px;
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in srgb, var(--nst-brand) 11%, transparent), transparent 68%);
  pointer-events: none;
}
.nst-detail-titlewrap { flex: 1; min-width: 0; position: relative; z-index: 1; }
.nst-detail-kicker { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.nst-detail-kicker .nst-mono { font-size: 10.5px; letter-spacing: .08em; color: var(--nst-ink-2); }
.nst-unsaved { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600; color: var(--nst-amber); }
.nst-unsaved-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: nst-pulse 1.8s ease-in-out infinite; }
.nst-detail-title {
  margin: 0;
  font-family: var(--nst-serif);
  font-size: 26px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: .03em;
  color: var(--nst-ink);
  overflow-wrap: anywhere;
  outline: none;
}
.nst-detail-meta { margin: 7px 0 0; font-size: 12.5px; color: var(--nst-ink-2); line-height: 1.6; overflow-wrap: anywhere; }
.nst-detail-actions { position: relative; z-index: 1; display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; flex: none; }
.nst-saved-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--nst-ok);
  background: var(--nst-ok-soft);
  border: 1px solid var(--nst-ok-line);
  white-space: nowrap;
  animation: nst-fade .3s ease both;
}
.nst-detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.94fr) minmax(0, 1.06fr);
  gap: 20px;
  align-items: start;
  margin-top: 20px;
}
.nst-col { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
.nst-panel {
  min-width: 0;
  padding: 22px;
  border-radius: 20px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 94%, transparent);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .03), 0 22px 40px -36px rgba(0, 0, 0, .38);
}
.nst-panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
.nst-panel-title {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0;
  font-family: var(--nst-serif);
  font-size: 18px;
  font-weight: 700;
  letter-spacing: .03em;
  line-height: 1.3;
  color: var(--nst-ink);
}
.nst-panel-ico {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  color: var(--nst-brand-text);
  background: var(--nst-brand-soft);
  border: 1px solid var(--nst-brand-line);
}
.nst-panel-ico[data-tone="amber"] { color: var(--nst-amber); background: var(--nst-amber-soft); border-color: var(--nst-amber-line); }
.nst-panel-ico[data-tone="teal"] { color: var(--nst-teal); background: var(--nst-teal-soft); border-color: var(--nst-teal-line); }
.nst-panel-sub { margin: 6px 0 0; font-size: 12px; line-height: 1.65; color: var(--nst-ink-2); }
.nst-count {
  display: inline-grid;
  place-items: center;
  height: 20px;
  padding: 0 8px;
  margin-left: 2px;
  border-radius: 999px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 60%, transparent);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  color: var(--nst-ink-2);
  white-space: nowrap;
}
.nst-items { display: flex; flex-direction: column; gap: 14px; }
.nst-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 4px;
  padding: 26px 16px 24px;
  border-radius: 14px;
  border: 1px dashed color-mix(in srgb, var(--nst-line-strong) 85%, transparent);
  background: color-mix(in srgb, var(--nst-surface-2) 34%, transparent);
}
.nst-placeholder-ico {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-bottom: 6px;
  border-radius: 50%;
  color: var(--nst-amber);
  background: var(--nst-amber-soft);
  border: 1px solid var(--nst-amber-line);
}
.nst-placeholder-title { margin: 0; font-family: var(--nst-serif); font-size: 15px; font-weight: 700; letter-spacing: .02em; color: var(--nst-ink); }
.nst-placeholder-text { margin: 0; max-width: 380px; font-size: 12.5px; line-height: 1.7; color: var(--nst-ink-2); }
.nst-limit-note { margin: 8px 0 0; font-size: 11.5px; color: var(--nst-ink-2); text-align: center; }

/* ---------- 表单 ---------- */
.nst-form { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.nst-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; min-width: 0; }
.nst-span { grid-column: 1 / -1; }
.nst-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.nst-field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 4px 10px; flex-wrap: wrap; }
.nst-label { display: inline-flex; align-items: center; gap: 4px; font-size: 12.5px; font-weight: 650; letter-spacing: .02em; color: var(--nst-ink); line-height: 1.5; }
.nst-req { color: var(--nst-rose); font-weight: 700; }
.nst-hint { font-size: 11.5px; line-height: 1.5; color: var(--nst-ink-2); opacity: .92; }
.nst-input, .nst-textarea, .nst-select {
  display: block;
  width: 100%;
  min-width: 0;
  font: inherit;
  font-size: 13.5px;
  line-height: 1.5;
  color: var(--nst-ink);
  background: color-mix(in srgb, var(--nst-surface-2) 40%, var(--nst-surface));
  border: 1px solid var(--nst-line);
  border-radius: 10px;
  transition: border-color .16s ease, box-shadow .16s ease, background .16s ease;
  appearance: none;
  -webkit-appearance: none;
  box-shadow: inset 0 1px 1px rgba(0, 0, 0, .02);
}
.nst-input { height: 38px; padding: 0 12px; }
.nst-textarea { min-height: 92px; padding: 9px 12px; resize: vertical; display: block; }
.nst-select { height: 38px; padding: 0 34px 0 12px; cursor: pointer; }
.nst-input::placeholder, .nst-textarea::placeholder { color: var(--nst-ink-2); opacity: .7; }
.nst-input:hover:not(:disabled), .nst-textarea:hover:not(:disabled), .nst-select:hover:not(:disabled) { border-color: var(--nst-line-strong); }
.nst-input:focus, .nst-textarea:focus, .nst-select:focus {
  outline: 2px solid var(--nst-brand);
  outline-offset: 1px;
  border-color: color-mix(in srgb, var(--nst-brand) 55%, var(--nst-line));
  background: var(--nst-surface);
}
.nst-input:disabled, .nst-textarea:disabled, .nst-select:disabled { opacity: .6; cursor: not-allowed; }
.nst-input[aria-invalid="true"], .nst-textarea[aria-invalid="true"] { border-color: color-mix(in srgb, var(--nst-danger) 62%, var(--nst-line)); }
.nst-input[type="number"] { font-variant-numeric: tabular-nums; }
.nst-select-wrap { position: relative; display: block; min-width: 0; }
.nst-select-chev { position: absolute; right: 11px; top: 50%; transform: translateY(-50%); color: var(--nst-ink-2); pointer-events: none; }
.nst-select option { color: #1b1d22; background: #ffffff; }
.nst-field-error { margin: 0; display: flex; align-items: flex-start; gap: 5px; font-size: 11.5px; line-height: 1.55; color: var(--nst-danger); }
.nst-field-error[data-tone="warn"] { color: var(--nst-amber); }
.nst-form-divider { height: 1px; margin: 2px 0 0; background: var(--nst-line); }
.nst-form-caption { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 11px; font-weight: 700; letter-spacing: .16em; color: var(--nst-ink-2); }
.nst-form-caption .nst-icon { color: var(--nst-brand-text); }

.nst-tag-preview { display: flex; flex-wrap: wrap; gap: 6px; min-height: 24px; padding-top: 2px; }
.nst-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 25px;
  padding: 0 4px 0 9px;
  border-radius: 999px;
  border: 1px solid var(--nst-rose-line);
  background: var(--nst-rose-soft);
  color: var(--nst-rose);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  max-width: 100%;
}
.nst-tag-hash { opacity: .55; font-weight: 500; }
.nst-tag-x {
  appearance: none;
  display: grid;
  place-items: center;
  width: 19px;
  height: 19px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: .75;
  transition: background .16s ease, opacity .16s ease;
}
.nst-tag-x:hover { opacity: 1; background: color-mix(in srgb, var(--nst-rose) 16%, transparent); }
.nst-tags-empty { font-size: 11.5px; line-height: 24px; color: var(--nst-ink-2); opacity: .85; }

/* ---------- 可编辑条目卡 ---------- */
.nst-item-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 15px 15px 16px;
  border-radius: 16px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 32%, var(--nst-surface));
  transition: border-color .18s ease, box-shadow .18s ease;
}
.nst-item-card::before {
  content: "";
  position: absolute;
  left: 0;
  top: 16px;
  bottom: 16px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: linear-gradient(180deg, var(--nst-amber), var(--nst-rose));
  opacity: .85;
}
.nst-item-card[data-kind="platform"]::before { background: linear-gradient(180deg, var(--nst-teal), var(--nst-brand)); }
.nst-item-card:focus-within { border-color: color-mix(in srgb, var(--nst-brand) 45%, var(--nst-line-strong)); }
.nst-item-card[data-error="1"] { border-color: color-mix(in srgb, var(--nst-danger) 48%, var(--nst-line)); }
.nst-item-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; min-height: 26px; }
.nst-item-tag {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 7px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: .14em;
  line-height: 1.4;
  white-space: nowrap;
}
.nst-item-tag b { font-family: var(--nst-serif); font-size: 12px; letter-spacing: .04em; }
.nst-item-tag-ref { color: var(--nst-amber); background: var(--nst-amber-soft); border: 1px solid var(--nst-amber-line); }
.nst-item-tag-platform { color: var(--nst-teal); background: var(--nst-teal-soft); border: 1px solid var(--nst-teal-line); }
.nst-item-head .nst-btn-danger-ghost { margin-right: -6px; }

.nst-confirm-inline { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.nst-confirm-text { font-size: 12px; color: var(--nst-ink-2); line-height: 1.5; }

.nst-toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 8px 14px; flex-wrap: wrap; padding: 10px 12px; border-radius: 11px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 60%, transparent); }
.nst-toggle { position: relative; display: inline-flex; align-items: center; gap: 9px; cursor: pointer; user-select: none; font-size: 13px; font-weight: 600; color: var(--nst-ink); }
.nst-toggle-input { position: absolute; width: 1px; height: 1px; margin: 0; opacity: 0; pointer-events: none; }
.nst-toggle-track {
  position: relative;
  flex: none;
  width: 36px;
  height: 21px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--nst-ink) 20%, var(--nst-surface-2));
  border: 1px solid var(--nst-line-strong);
  transition: background .18s ease, border-color .18s ease;
}
.nst-toggle-thumb {
  position: absolute;
  left: 2px;
  top: 50%;
  width: 15px;
  height: 15px;
  margin-top: -7.5px;
  border-radius: 50%;
  background: var(--nst-surface);
  box-shadow: 0 1px 3px rgba(0, 0, 0, .35);
  transition: transform .18s cubic-bezier(.2, .7, .2, 1), background .18s ease;
}
.nst-toggle-input:checked + .nst-toggle-track { background: var(--nst-brand); border-color: transparent; }
.nst-toggle-input:checked + .nst-toggle-track .nst-toggle-thumb { transform: translateX(15px); background: #fff; }
.nst-toggle-input:focus-visible + .nst-toggle-track { outline: 2px solid var(--nst-brand); outline-offset: 2px; }
.nst-toggle-input:disabled + .nst-toggle-track { opacity: .55; }
.nst-toggle-hint { font-size: 11.5px; color: var(--nst-ink-2); line-height: 1.5; }

/* ---------- 提示条 ---------- */
.nst-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 13px;
  border-radius: 13px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 46%, var(--nst-surface));
  color: var(--nst-ink);
  font-size: 13px;
  line-height: 1.6;
}
.nst-alert > .nst-icon { margin-top: 2px; color: var(--nst-ink-2); }
.nst-alert[data-tone="error"] { border-color: var(--nst-danger-line); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--nst-surface)); }
.nst-alert[data-tone="error"] > .nst-icon { color: var(--nst-danger); }
.nst-alert[data-tone="warn"] { border-color: var(--nst-amber-line); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, var(--nst-surface)); }
.nst-alert[data-tone="warn"] > .nst-icon { color: var(--nst-amber); }
.nst-alert[data-tone="info"] { border-color: var(--nst-brand-line); background: var(--nst-brand-soft); }
.nst-alert[data-tone="info"] > .nst-icon { color: var(--nst-brand-text); }
.nst-alert-body { flex: 1; min-width: 0; }
.nst-alert-title { margin: 0; font-weight: 650; color: var(--nst-ink); }
.nst-alert-text { margin: 2px 0 0; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-alert-action { flex: none; align-self: center; }
.nst-issue-list { margin: 5px 0 0; padding-left: 18px; color: var(--nst-ink); font-size: 12.5px; line-height: 1.7; }
.nst-issue-list li::marker { color: var(--nst-danger); }
.nst-mt { margin-top: 16px; }
.nst-notice { display: flex; align-items: flex-start; gap: 6px; margin: 0; font-size: 12.5px; line-height: 1.6; font-weight: 550; color: var(--nst-ok); }
.nst-notice .nst-icon { margin-top: 2px; }

/* ---------- 底部保存条 / 未保存拦截条 / toast ---------- */
.nst-savebar {
  position: sticky;
  bottom: 14px;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  flex-wrap: wrap;
  margin-top: 20px;
  padding: 11px 14px 11px 18px;
  border-radius: 16px;
  border: 1px solid var(--nst-line-strong);
  background: color-mix(in srgb, var(--nst-surface) 91%, transparent);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  box-shadow: 0 20px 44px -24px rgba(0, 0, 0, .5), 0 1px 2px rgba(0, 0, 0, .04);
}
.nst-savebar-status { display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 600; color: var(--nst-ink-2); line-height: 1.5; }
.nst-savebar[data-dirty="1"] .nst-savebar-status { color: var(--nst-amber); }
.nst-savebar[data-dirty="0"] .nst-savebar-status { color: var(--nst-ok); }
.nst-status-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; flex: none; }
.nst-savebar[data-dirty="1"] .nst-status-dot { animation: nst-pulse 1.8s ease-in-out infinite; }
.nst-savebar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.nst-guard {
  position: sticky;
  bottom: 14px;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px 18px;
  flex-wrap: wrap;
  margin-top: 16px;
  padding: 13px 15px 13px 16px;
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--nst-amber) 46%, var(--nst-line-strong));
  background: var(--nst-surface);
  box-shadow: 0 24px 50px -22px rgba(0, 0, 0, .55), 0 1px 2px rgba(0, 0, 0, .05);
  animation: nst-slideup .22s cubic-bezier(.2, .7, .2, 1) both;
}
.nst-guard-msg { display: flex; align-items: flex-start; gap: 10px; min-width: 0; flex: 1 1 300px; }
.nst-guard-ico { display: grid; place-items: center; flex: none; width: 32px; height: 32px; border-radius: 10px; color: var(--nst-amber); background: var(--nst-amber-soft); border: 1px solid var(--nst-amber-line); }
.nst-guard-title { margin: 0; font-size: 13.5px; font-weight: 700; color: var(--nst-ink); line-height: 1.5; }
.nst-guard-desc { margin: 1px 0 0; font-size: 12.5px; color: var(--nst-ink-2); line-height: 1.55; }
.nst-guard-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.nst-toast-slot { position: sticky; bottom: 18px; z-index: 40; display: flex; justify-content: center; pointer-events: none; height: 0; }
.nst-toast {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(88vw, 560px);
  padding: 9px 16px 9px 13px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--nst-ink) 92%, var(--nst-surface));
  color: var(--nst-surface);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  box-shadow: 0 16px 34px -14px rgba(0, 0, 0, .55);
  animation: nst-toastin .26s cubic-bezier(.2, .7, .2, 1) both;
  transform: translateY(-46px);
}
.nst-toast .nst-icon { color: var(--nst-surface); }

/* ---------- 平台账号 ---------- */
.nst-accounts { max-width: 1040px; width: 100%; }
.nst-vault-warning { margin-bottom: 16px; }

/* ---------- 第九轮：账号工作台（AccountHub，一体化壳；替代 r8 的账号区堆叠合并容器） ---------- */
.nst-hub-shell {
  border: 1px solid var(--nst-line);
  border-radius: 22px;
  background: var(--nst-surface);
  box-shadow: var(--nst-shadow);
  overflow: hidden;
}
.nst-hub-head {
  display: flex;
  gap: 16px;
  align-items: flex-start;
  flex-wrap: wrap;
  padding: 22px 24px 18px;
  background:
    radial-gradient(520px 200px at 0% 0%, rgba(207, 106, 69, .11), transparent 70%),
    linear-gradient(180deg, color-mix(in srgb, var(--nst-surface-2) 40%, transparent), transparent);
}
.nst-hub-headtext { flex: 1; min-width: 0; }
.nst-hub-kicker { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; margin-bottom: 5px; font-size: 10.5px; color: var(--nst-ink-2); letter-spacing: .04em; }
.nst-hub-eyebrow { font-weight: 700; letter-spacing: .2em; text-transform: uppercase; }
.nst-hub-kicker-sep { opacity: .5; }
.nst-hub-title { margin: 0; font-family: var(--nst-serif); font-size: 22px; font-weight: 700; letter-spacing: .03em; line-height: 1.35; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-hub-lead { margin: 7px 0 0; font-size: 12.5px; line-height: 1.65; color: var(--nst-ink-2); max-width: 640px; }
.nst-hub-rail { margin-top: 14px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.nst-hub-rail-cell { min-width: 0; padding: 10px 12px; border-radius: 13px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 78%, transparent); }
.nst-hub-rail-top { display: flex; align-items: center; gap: 6px 8px; flex-wrap: wrap; }
.nst-hub-rail-label { font-size: 12px; font-weight: 650; color: var(--nst-ink); letter-spacing: .02em; }
.nst-hub-badge { max-width: 100%; }
.nst-hub-rail-helper { margin: 6px 0 0; font-size: 11.5px; line-height: 1.55; color: var(--nst-ink-2); }
.nst-hub-relnote { display: flex; align-items: flex-start; gap: 6px; margin: 12px 0 0; font-size: 11.5px; line-height: 1.65; color: var(--nst-ink-2); }
.nst-hub-relnote .nst-icon { flex: none; margin-top: 2px; }
.nst-hub-tabs { display: flex; gap: 28px; height: 44px; padding: 0 24px; border-top: 1px solid var(--nst-line); border-bottom: 1px solid var(--nst-line); }
.nst-hub-tab {
  appearance: none;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 100%;
  padding: 0 2px;
  border: 0;
  background: transparent;
  font-family: inherit;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: .02em;
  color: var(--nst-ink-2);
  cursor: pointer;
  transition: color .16s ease;
}
.nst-hub-tab:hover { color: var(--nst-ink); }
.nst-hub-tab[aria-selected="true"] { color: var(--nst-ink); }
.nst-hub-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  border-radius: 2px;
  background: linear-gradient(90deg, var(--nst-brand), var(--nst-amber));
}
.nst-hub-tab:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 2px; border-radius: 6px; }
.nst-hub-tab .nst-icon { opacity: .85; flex: none; }
.nst-hub-panel { padding: 20px 24px 24px; }
/* hidden 切换必须压过任何 display 规则，保证隐藏面板真正不可见、控件退出可访问树 */
.nst-hub-panel[hidden] { display: none !important; }
.nst-accounts-embedded { min-width: 0; }
/* 通道内嵌：去入场动画，用 gap 代替原 14/18/16px margin（双类名提权，压过后文 .nst-fq-* 的 margin） */
.nst-fq.nst-fq-embed { animation: none; display: flex; flex-direction: column; gap: 14px; }
.nst-fq.nst-fq-embed > * { margin-bottom: 0; }
.nst-fq.nst-fq-embed .nst-fq-notice { margin: 0; }
.nst-fq.nst-fq-embed .nst-fq-notice-slot:empty { display: none; } /* r9.1：无通知时不占 gap，避免双份空白 */
/* 紧凑状态带（替代原渐变英雄卡；data-state 细边框着色保留） */
.nst-fq-statusband {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 36%, transparent);
}
.nst-fq-statusband[data-state="logged_in"] { border-color: color-mix(in srgb, var(--nst-ok) 34%, var(--nst-line)); }
.nst-fq-statusband[data-state="error"],
.nst-fq-statusband[data-state="browser_missing"] { border-color: color-mix(in srgb, var(--nst-danger) 34%, var(--nst-line)); }
.nst-fq-status-title { margin: 0; font-size: 13px; font-weight: 700; letter-spacing: .02em; line-height: 1.5; color: var(--nst-ink); }
.nst-fq-checked { display: inline-flex; align-items: center; gap: 5px; margin-left: auto; font-size: 11.5px; color: var(--nst-ink-2); white-space: nowrap; }
/* 壳内业务卡降级：轻量底色、无重阴影（原 .nst-panel 基础样式保留为底） */
.nst-hub-panel .nst-fq .nst-panel,
.nst-hub-panel .nst-fq .nst-fq-security {
  border-radius: 16px;
  padding: 20px;
  background: color-mix(in srgb, var(--nst-surface-2) 42%, transparent);
  box-shadow: none;
}
/* 备忘视图内嵌：仅番茄卡（embedded）去头部/外框后直接是 vault strip → 表单 → 引导。
   r9.1：降级规则限定 .nst-account-card-embedded，未来多平台时非番茄卡保留原外框/底色/内边距/头部 */
.nst-hub-panel .nst-account-list { gap: 18px; }
.nst-hub-panel .nst-account-card.nst-account-card-embedded { border: 0; border-radius: 0; background: transparent; box-shadow: none; animation: none; overflow: visible; }
.nst-hub-panel .nst-account-card.nst-account-card-embedded .nst-account-body { padding: 0; }
.nst-hub-panel .nst-account-card.nst-account-card-embedded .nst-account-warn { padding: 0 0 14px; }
@media (max-width: 760px) {
  .nst-hub-head { padding: 18px 16px 14px; }
  .nst-hub-tabs { padding: 0 16px; }
  .nst-hub-panel { padding: 16px 16px 20px; }
  .nst-hub-title { font-size: 20px; }
  .nst-hub-rail { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .nst-hub-tabs { gap: 0; }
  .nst-hub-tab { flex: 1 1 0; justify-content: center; padding: 12px 4px; font-size: 12.5px; }
  .nst-hub-panel .nst-fq .nst-panel,
  .nst-hub-panel .nst-fq .nst-fq-security { padding: 16px 14px; border-radius: 14px; }
}
.nst-account-list { display: flex; flex-direction: column; gap: 22px; }
.nst-account-card {
  border-radius: 22px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 95%, transparent);
  box-shadow: var(--nst-shadow);
  overflow: hidden;
  animation: nst-rise .5s cubic-bezier(.2, .7, .2, 1) both;
  animation-delay: calc(var(--nst-i, 0) * 70ms + 60ms);
}
.nst-account-head {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding: 22px 24px 20px;
  border-bottom: 1px solid var(--nst-line);
  background:
    radial-gradient(420px 180px at 0% 0%, color-mix(in srgb, var(--nst-teal) 9%, transparent), transparent 70%),
    linear-gradient(180deg, color-mix(in srgb, var(--nst-surface-2) 36%, transparent), transparent);
}
.nst-plat-emblem {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 52px;
  height: 52px;
  border-radius: 16px;
  color: #fff;
  font-family: var(--nst-serif);
  font-size: 23px;
  font-weight: 700;
  line-height: 1;
  background:
    radial-gradient(120% 90% at 18% 8%, rgba(255, 255, 255, .30), transparent 52%),
    linear-gradient(145deg, #2a5d57, #3f8f7f 58%, #6aad96);
  box-shadow: 0 12px 24px -12px rgba(38, 104, 94, .7), inset 0 1px 0 rgba(255, 255, 255, .3);
}
.nst-plat-emblem[data-platform="fanqie"] {
  background:
    radial-gradient(120% 90% at 18% 8%, rgba(255, 236, 214, .34), transparent 52%),
    linear-gradient(145deg, #a8452f 0%, #cf6a45 56%, #e2a05a 100%);
  box-shadow: 0 12px 24px -12px rgba(176, 80, 52, .72), inset 0 1px 0 rgba(255, 255, 255, .3);
}
.nst-plat-emblem::after { content: ""; position: absolute; inset: 5px; border-radius: 11px; border: 1px solid rgba(255, 255, 255, .26); pointer-events: none; }
.nst-account-titlewrap { flex: 1; min-width: 0; }
.nst-account-titlerow { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.nst-account-title { margin: 0; font-family: var(--nst-serif); font-size: 22px; font-weight: 700; letter-spacing: .04em; line-height: 1.3; color: var(--nst-ink); }
.nst-account-badge { max-width: 100%; }
.nst-account-sub { margin: 7px 0 0; font-size: 12px; color: var(--nst-ink-2); letter-spacing: .02em; }
.nst-account-desc { margin: 4px 0 0; font-size: 12.5px; line-height: 1.65; color: var(--nst-ink-2); max-width: 660px; }
.nst-account-warn { padding: 16px 24px 0; }
.nst-account-body { display: grid; grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr); gap: 24px; padding: 22px 24px 24px; align-items: start; }
.nst-account-form { display: flex; flex-direction: column; gap: 15px; min-width: 0; }
.nst-account-form .nst-form { gap: 14px; }
.nst-vault-strip {
  display: flex;
  align-items: center;
  gap: 11px;
  flex-wrap: wrap;
  padding: 11px 12px;
  border-radius: 13px;
  border: 1px solid var(--nst-ok-line);
  background: linear-gradient(120deg, var(--nst-ok-soft), transparent 75%), color-mix(in srgb, var(--nst-surface-2) 30%, transparent);
}
.nst-vault-strip[data-empty="1"] { border-color: var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 36%, transparent); }
.nst-vault-lock { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 9px; color: var(--nst-ok); background: var(--nst-ok-soft); border: 1px solid var(--nst-ok-line); }
.nst-vault-strip[data-empty="1"] .nst-vault-lock { color: var(--nst-ink-2); background: color-mix(in srgb, var(--nst-surface) 70%, transparent); border-color: var(--nst-line); }
.nst-vault-info { flex: 1; min-width: 150px; display: flex; flex-direction: column; gap: 1px; }
.nst-vault-title { font-size: 12.5px; font-weight: 650; color: var(--nst-ink); line-height: 1.5; }
.nst-vault-meta { font-size: 11.5px; line-height: 1.55; color: var(--nst-ink-2); overflow-wrap: anywhere; }
.nst-form-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; margin-top: 2px; }
.nst-confirm-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 14px;
  border-radius: 13px;
  border: 1px solid var(--nst-danger-line);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, var(--nst-surface));
  animation: nst-fade .2s ease both;
}
.nst-confirm-title { margin: 0; font-size: 13px; font-weight: 650; color: var(--nst-ink); line-height: 1.5; }
.nst-confirm-desc { margin: 2px 0 0; font-size: 12px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-confirm-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }

.nst-guide {
  display: flex;
  flex-direction: column;
  gap: 13px;
  min-width: 0;
  padding: 18px 18px 17px;
  border-radius: 18px;
  border: 1px solid var(--nst-line);
  background:
    radial-gradient(280px 150px at 100% 0%, color-mix(in srgb, var(--nst-brand) 9%, transparent), transparent 70%),
    color-mix(in srgb, var(--nst-surface-2) 42%, var(--nst-surface));
}
.nst-guide-head { display: flex; align-items: center; gap: 8px; }
.nst-guide-ico { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 9px; color: var(--nst-brand-text); background: var(--nst-brand-soft); border: 1px solid var(--nst-brand-line); flex: none; }
.nst-guide-title { margin: 0; font-family: var(--nst-serif); font-size: 15px; font-weight: 700; letter-spacing: .03em; color: var(--nst-ink); }
.nst-guide-lead { margin: 0; font-size: 12.5px; line-height: 1.75; color: var(--nst-ink); }
.nst-guide-nolink { margin: 0; font-size: 12px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-ext-btn { width: 100%; height: 40px; white-space: normal; text-align: center; }
.nst-steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.nst-step { display: flex; align-items: flex-start; gap: 9px; font-size: 12.5px; line-height: 1.65; color: var(--nst-ink-2); }
.nst-step-no {
  display: grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  border-radius: 50%;
  border: 1px solid var(--nst-brand-line);
  background: var(--nst-brand-soft);
  color: var(--nst-brand-text);
  font-family: var(--nst-serif);
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}
.nst-guide-foot { display: flex; align-items: flex-start; gap: 6px; margin: 2px 0 0; padding-top: 12px; border-top: 1px dashed var(--nst-line); font-size: 11.5px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-guide-foot .nst-icon { margin-top: 2px; color: var(--nst-ok); }
.nst-empty-panel { text-align: center; padding: 42px 24px; display: flex; flex-direction: column; align-items: center; gap: 6px; }

/* ---------- 页脚 ---------- */
.nst-foot {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 7px;
  margin-top: 30px;
  padding-top: 16px;
  border-top: 1px solid var(--nst-line);
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--nst-ink-2);
  text-align: center;
  opacity: .9;
}
.nst-foot-mark { color: var(--nst-ink-2); margin-top: 2px; opacity: .8; }

/* ---------- 模型设置（第三 tab） ---------- */
.nst-models { animation: nst-rise .42s cubic-bezier(.2, .7, .2, 1) both; }
.nst-models-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 14px 18px; flex-wrap: wrap; margin-bottom: 14px; }
.nst-models-titlewrap { min-width: 0; }
.nst-models-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.nst-models-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 9px; }
.nst-models-hint { display: flex; align-items: flex-start; gap: 5px; margin: 0 0 16px; font-size: 11.5px; line-height: 1.65; color: var(--nst-ink-2); }
.nst-models-hint .nst-icon { margin-top: 2px; opacity: .8; }
.nst-meta-wait { border-style: dashed; border-color: var(--nst-amber-line); color: var(--nst-amber); background: var(--nst-amber-soft); font-weight: 600; }
.nst-meta-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 31px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 82%, transparent);
  font-size: 12px;
  color: var(--nst-ink-2);
  line-height: 1;
  white-space: nowrap;
}
.nst-meta-pill b { font-family: var(--nst-serif); font-size: 15px; font-weight: 700; color: var(--nst-ink); line-height: 1; }
.nst-meta-pill .nst-icon { color: var(--nst-ink-2); }
.nst-meta-pill[data-tone="teal"] { color: var(--nst-teal); border-color: var(--nst-teal-line); background: var(--nst-teal-soft); }
.nst-meta-pill[data-tone="teal"] b { color: var(--nst-teal); }
.nst-meta-pill[data-tone="teal"] .nst-status-dot { background: var(--nst-teal); }
.nst-meta-pill[data-tone="amber"] { color: var(--nst-amber); border-color: var(--nst-amber-line); background: var(--nst-amber-soft); }
.nst-meta-pill[data-tone="amber"] b { color: var(--nst-amber); }
.nst-meta-pill[data-tone="amber"] .nst-status-dot { background: var(--nst-amber); }
.nst-meta-soft { opacity: .88; }
.nst-meta-updated { margin-left: auto; background: transparent; }
.nst-models-notice {
  margin: 0 0 14px;
  padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid var(--nst-brand-line);
  background: var(--nst-brand-soft);
  color: var(--nst-ink);
  font-weight: 500;
}
.nst-models-notice .nst-icon { color: var(--nst-brand-text); margin-top: 2px; }
.nst-pool-panel { margin-bottom: 22px; }
.nst-pool-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: start; }

.nst-model-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 13px;
  min-width: 0;
  padding: 18px 18px 14px 21px;
  border-radius: 18px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 30%, var(--nst-surface));
  overflow: hidden;
  transition: border-color .18s ease, box-shadow .18s ease;
  animation: nst-rise .42s cubic-bezier(.2, .7, .2, 1) both;
  animation-delay: calc(var(--nst-i, 0) * 45ms + 40ms);
}
.nst-model-card::before {
  content: "";
  position: absolute;
  left: 0;
  top: 14px;
  bottom: 14px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: linear-gradient(180deg, var(--nst-teal), color-mix(in srgb, var(--nst-brand) 65%, var(--nst-teal)));
  opacity: .9;
}
.nst-model-card[data-kind="api"]::before { background: linear-gradient(180deg, var(--nst-amber), var(--nst-rose)); }
.nst-model-card:hover { border-color: var(--nst-line-strong); box-shadow: 0 18px 34px -30px rgba(0, 0, 0, .42); }
.nst-model-card:focus-within { border-color: color-mix(in srgb, var(--nst-brand) 45%, var(--nst-line-strong)); }
.nst-model-card[data-enabled="0"] {
  background:
    repeating-linear-gradient(135deg, color-mix(in srgb, var(--nst-surface-2) 46%, transparent) 0 10px, transparent 10px 22px),
    color-mix(in srgb, var(--nst-surface) 94%, transparent);
}
.nst-model-card[data-enabled="0"] .nst-model-emblem { opacity: .55; filter: saturate(.45); }
.nst-model-card[data-enabled="0"] .nst-model-name { color: var(--nst-ink-2); }
.nst-model-card[data-error="1"] { border-color: color-mix(in srgb, var(--nst-danger) 48%, var(--nst-line)); }
.nst-model-head { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
.nst-model-emblem {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 42px;
  height: 42px;
  border-radius: 13px;
  color: #fff;
  box-shadow: 0 10px 20px -12px rgba(0, 0, 0, .55), inset 0 1px 0 rgba(255, 255, 255, .3);
}
.nst-model-emblem::after { content: ""; position: absolute; inset: 4px; border-radius: 9px; border: 1px solid rgba(255, 255, 255, .24); pointer-events: none; }
.nst-model-emblem[data-kind="local"] { background: radial-gradient(120% 90% at 18% 8%, rgba(255, 255, 255, .30), transparent 52%), linear-gradient(145deg, #1f5b63 0%, #2f8a8a 58%, #57b3a2 100%); }
.nst-model-emblem[data-kind="api"] { background: radial-gradient(120% 90% at 18% 8%, rgba(255, 255, 255, .30), transparent 52%), linear-gradient(145deg, #9c4426 0%, #cf6f3f 56%, #e2a05a 100%); }
.nst-model-titlewrap { flex: 1; min-width: 0; }
.nst-model-titlerow { display: flex; align-items: center; gap: 6px 8px; flex-wrap: wrap; }
.nst-model-name { margin: 0; font-family: var(--nst-serif); font-size: 16px; font-weight: 700; letter-spacing: .02em; line-height: 1.4; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-model-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 55%, transparent);
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: .06em;
  color: var(--nst-ink-2);
  white-space: nowrap;
}
.nst-model-tag-custom { color: var(--nst-rose); border-color: var(--nst-rose-line); background: var(--nst-rose-soft); }
.nst-model-idline { display: flex; align-items: center; gap: 4px 8px; flex-wrap: wrap; margin: 3px 0 0; font-size: 11px; color: var(--nst-ink-2); line-height: 1.5; }
.nst-model-idline .nst-mono { font-size: 11px; letter-spacing: .03em; color: var(--nst-ink); opacity: .86; }
.nst-model-id-hint { opacity: .78; }
.nst-model-switch { flex: none; padding-top: 3px; }
.nst-model-switch .nst-toggle { gap: 7px; font-size: 12px; font-weight: 600; color: var(--nst-ink-2); white-space: nowrap; }
.nst-model-switch .nst-toggle-input:checked ~ .nst-toggle-text { color: var(--nst-teal); }
.nst-model-blocked {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--nst-amber-line);
  background: var(--nst-amber-soft);
  color: var(--nst-amber);
  font-size: 12px;
  line-height: 1.55;
  font-weight: 550;
  animation: nst-fade .2s ease both;
}
.nst-model-blocked .nst-icon { margin-top: 2px; }
.nst-model-fields { display: flex; flex-direction: column; gap: 12px; }
.nst-input-mono { font-family: var(--nst-mono); font-size: 12.5px; letter-spacing: .01em; }
.nst-model-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
  min-height: 30px;
  margin-top: 1px;
  padding-top: 11px;
  border-top: 1px dashed var(--nst-line);
}
.nst-model-foot-hint { font-size: 11.5px; line-height: 1.5; color: var(--nst-ink-2); }
.nst-model-foot .nst-btn-danger-ghost { margin-right: -6px; }
.nst-pool-panel .nst-add-btn { margin-top: 16px; }
.nst-pool-panel .nst-limit-note { line-height: 1.6; }

.nst-arch-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px 18px; flex-wrap: wrap; margin-bottom: 12px; }
.nst-arch-titlewrap { min-width: 0; }
.nst-arch-title { font-size: 20px; }
.nst-arch-sub { margin: 6px 0 0; font-size: 12.5px; line-height: 1.65; color: var(--nst-ink-2); max-width: 720px; }
.nst-arch-empty {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 14px;
  padding: 15px 16px;
  border-radius: 16px;
  border: 1px dashed color-mix(in srgb, var(--nst-brand) 36%, var(--nst-line-strong));
  background:
    radial-gradient(360px 140px at 0% 0%, color-mix(in srgb, var(--nst-brand) 10%, transparent), transparent 72%),
    color-mix(in srgb, var(--nst-surface) 86%, transparent);
  animation: nst-fade .3s ease both;
}
.nst-arch-empty-ico {
  display: grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 11px;
  color: var(--nst-brand-text);
  background: var(--nst-brand-soft);
  border: 1px solid var(--nst-brand-line);
}
.nst-arch-empty-body { min-width: 0; }
.nst-arch-empty-title { margin: 1px 0 0; font-family: var(--nst-serif); font-size: 15px; font-weight: 700; letter-spacing: .03em; color: var(--nst-ink); line-height: 1.5; }
.nst-arch-empty-text { margin: 2px 0 0; font-size: 12.5px; line-height: 1.7; color: var(--nst-ink-2); }
.nst-arch-note { margin-bottom: 16px; }
.nst-dept {
  margin-bottom: 16px;
  padding: 16px 16px 17px;
  border-radius: 20px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 93%, transparent);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .03), 0 20px 38px -36px rgba(0, 0, 0, .4);
}
.nst-dept-head { display: flex; align-items: center; gap: 9px; margin-bottom: 13px; min-width: 0; }
.nst-dept-mark { width: 4px; height: 18px; border-radius: 3px; background: linear-gradient(180deg, var(--nst-brand), var(--nst-amber)); flex: none; }
.nst-dept[data-accent="1"] .nst-dept-mark { background: linear-gradient(180deg, var(--nst-amber), var(--nst-rose)); }
.nst-dept[data-accent="2"] .nst-dept-mark { background: linear-gradient(180deg, var(--nst-rose), var(--nst-brand)); }
.nst-dept[data-accent="3"] .nst-dept-mark { background: linear-gradient(180deg, var(--nst-teal), var(--nst-brand)); }
.nst-dept-title { margin: 0; font-family: var(--nst-serif); font-size: 17px; font-weight: 700; letter-spacing: .04em; line-height: 1.3; color: var(--nst-ink); white-space: nowrap; }
.nst-dept-count { display: inline-grid; place-items: center; height: 20px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 60%, transparent); font-size: 11px; font-weight: 600; color: var(--nst-ink-2); white-space: nowrap; }
.nst-dept-line { flex: 1; height: 1px; min-width: 20px; background: linear-gradient(90deg, var(--nst-line), transparent); }
.nst-role-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: stretch; }
.nst-role-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  padding: 13px 14px 14px;
  border-radius: 14px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 34%, var(--nst-surface));
  transition: border-color .18s ease, box-shadow .18s ease;
}
.nst-role-card[data-assigned="0"] {
  border-style: dashed;
  background: color-mix(in srgb, var(--nst-surface-2) 24%, var(--nst-surface));
}
.nst-role-card[data-assigned="1"] {
  background:
    linear-gradient(135deg, color-mix(in srgb, var(--nst-brand) 5%, transparent), transparent 58%),
    color-mix(in srgb, var(--nst-surface-2) 34%, var(--nst-surface));
}
.nst-role-card:hover { border-color: var(--nst-line-strong); }
.nst-role-card:focus-within { border-color: color-mix(in srgb, var(--nst-brand) 45%, var(--nst-line-strong)); }
.nst-role-card[data-error="1"] { border-color: color-mix(in srgb, var(--nst-danger) 48%, var(--nst-line)); }
.nst-role-top { display: flex; align-items: center; gap: 6px 7px; flex-wrap: wrap; min-width: 0; }
.nst-role-id {
  display: inline-grid;
  place-items: center;
  height: 21px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface) 78%, transparent);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: .04em;
  color: var(--nst-ink-2);
  line-height: 1;
}
.nst-role-name { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: .01em; line-height: 1.45; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-role-badges { display: inline-flex; align-items: center; justify-content: flex-end; gap: 5px; flex-wrap: wrap; margin-left: auto; }
.nst-role-unset {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: .02em;
  color: var(--nst-ink-2);
  background: color-mix(in srgb, var(--nst-surface-2) 55%, transparent);
  border: 1px dashed var(--nst-line-strong);
  white-space: nowrap;
}
.nst-role-unset::before { content: ""; width: 5px; height: 5px; border-radius: 50%; border: 1.2px solid currentColor; }
.nst-role-fix {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--nst-danger);
  background: var(--nst-danger-soft);
  border: 1px solid var(--nst-danger-line);
  white-space: nowrap;
}
.nst-role-duty { margin: 0; font-size: 12px; line-height: 1.62; color: var(--nst-ink-2); overflow-wrap: anywhere; }
.nst-role-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px 10px; margin-top: auto; padding-top: 4px; }
.nst-role-controls .nst-field { gap: 4px; }
.nst-role-controls .nst-label { font-size: 11.5px; color: var(--nst-ink-2); letter-spacing: .04em; }
.nst-role-controls .nst-select { height: 36px; border-radius: 9px; font-size: 13px; background: var(--nst-surface); }
.nst-role-controls .nst-field-error { font-size: 11px; }
.nst-role-controls .nst-select option { color: #1b1d22; background: #ffffff; }
.nst-role-controls .nst-select:disabled { opacity: .55; cursor: not-allowed; background: color-mix(in srgb, var(--nst-surface-2) 50%, var(--nst-surface)); }

@media (max-width: 1099px) {
  .nst-pool-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 979px) {
  .nst-role-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 760px) {
  .nst-models-head { align-items: flex-start; }
  .nst-models-actions { width: 100%; justify-content: flex-start; }
  .nst-meta-updated { margin-left: 0; }
  .nst-dept { padding: 14px 13px 15px; }
  .nst-model-head { flex-wrap: wrap; }
  .nst-model-switch { margin-left: auto; }
}
@media (max-width: 560px) {
  .nst-models-actions .nst-btn { flex: 1; }
  .nst-model-card { padding: 16px 13px 13px 17px; border-radius: 16px; }
  .nst-model-head { gap: 10px; }
  .nst-model-emblem { width: 38px; height: 38px; border-radius: 12px; }
  .nst-meta-pill { height: 29px; padding: 0 10px; font-size: 11.5px; }
  .nst-meta-updated { margin-left: 0; white-space: normal; height: auto; min-height: 29px; padding-top: 5px; padding-bottom: 5px; line-height: 1.5; }
  .nst-dept { padding: 13px 11px 14px; border-radius: 16px; }
  .nst-dept-title { font-size: 16px; white-space: normal; }
  .nst-role-card { padding: 12px 12px 13px; }
  .nst-role-controls { grid-template-columns: minmax(0, 1fr); }
  .nst-role-badges { margin-left: 0; justify-content: flex-start; width: 100%; }
  .nst-tab { flex: 1 1 0; min-width: 0; padding: 0 6px; gap: 4px; font-size: 12.5px; }
  .nst-tab-count { min-width: 18px; height: 17px; padding: 0 4px; font-size: 10.5px; }
}
@media (max-width: 420px) {
  .nst-tab-count { display: none; }
  .nst-tab { padding: 0 4px; }
}

/* ---------- 番茄通道（第九轮：内嵌于账号工作台；页级标题/渐变英雄卡/入场动画已移除） ---------- */
.nst-fq-honesty { margin-bottom: 14px; }
.nst-fq-feedback { margin-bottom: 12px; }
.nst-fq-notice-slot { min-height: 0; }
.nst-fq-notice { margin: 0 0 12px; padding: 9px 12px; border-radius: 12px; border: 1px solid var(--nst-ok-line); background: var(--nst-ok-soft); color: var(--nst-ink); font-weight: 500; line-height: 1.65; animation: nst-fade .22s ease both; }
.nst-fq-notice .nst-icon { color: var(--nst-ok); margin-top: 2px; }

.nst-fq-placeholder { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 38px 22px 34px; text-align: center; }
.nst-fq-placeholder-ico { display: grid; place-items: center; width: 46px; height: 46px; border-radius: 50%; color: var(--nst-brand-text); background: var(--nst-brand-soft); border: 1px solid var(--nst-brand-line); }
.nst-fq-placeholder-ico .nst-spinner { width: 18px; height: 18px; }
.nst-fq-placeholder-text { margin: 0; max-width: 560px; font-size: 13px; line-height: 1.7; color: var(--nst-ink-2); }
.nst-fq-placeholder .nst-alert { width: 100%; text-align: left; }

.nst-fq-badge { min-height: 26px; padding: 3px 11px; font-size: 12.5px; }
.nst-fq-desc { font-size: 12.5px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-fq-meta { position: relative; z-index: 1; display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px; }
.nst-fq-meta-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  padding: 10px 12px 11px;
  border-radius: 13px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 34%, transparent);
}
.nst-fq-meta-label { font-size: 10.5px; font-weight: 700; letter-spacing: .14em; color: var(--nst-ink-2); line-height: 1.4; }
.nst-fq-meta-value { font-size: 13.5px; font-weight: 650; color: var(--nst-ink); line-height: 1.5; overflow-wrap: anywhere; }
.nst-fq-meta-value[data-ok="0"] { color: var(--nst-amber); }
.nst-fq-meta-value[data-ok="1"] { color: var(--nst-ok); }
.nst-fq-meta-sub { font-size: 11px; line-height: 1.6; color: var(--nst-ink-2); overflow-wrap: anywhere; }
.nst-fq-meta-sub.nst-mono { font-family: var(--nst-mono); font-size: 10.5px; opacity: .92; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.nst-fq-server-note { position: relative; z-index: 1; display: flex; align-items: flex-start; gap: 6px; margin: 0; font-size: 12px; line-height: 1.65; color: var(--nst-ink-2); overflow-wrap: anywhere; }
.nst-fq-server-note .nst-icon { margin-top: 3px; flex: none; }
.nst-fq-server-note.nst-fq-unavailable { padding: 9px 11px; border-radius: 11px; border: 1px solid var(--nst-amber-line); background: var(--nst-amber-soft); color: var(--nst-amber); font-weight: 550; }
.nst-fq-url { color: var(--nst-ink); opacity: .9; }
.nst-fq-reason { position: relative; z-index: 1; margin: -6px 0 0; font-size: 11px; color: var(--nst-ink-2); letter-spacing: .02em; }

.nst-fq-actions { margin-bottom: 16px; }
.nst-fq-action-row { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.nst-fq-open-btn { min-width: 172px; }
.nst-fq-ack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 14px;
  padding: 14px 15px 13px;
  border-radius: 15px;
  border: 1px solid var(--nst-brand-line);
  background:
    linear-gradient(135deg, var(--nst-brand-soft), transparent 72%),
    color-mix(in srgb, var(--nst-surface-2) 34%, transparent);
  animation: nst-fade .2s ease both;
}
.nst-fq-ack-title { display: flex; align-items: center; gap: 7px; margin: 0; font-size: 13.5px; font-weight: 700; letter-spacing: .02em; color: var(--nst-ink); line-height: 1.5; }
.nst-fq-ack-title .nst-icon { color: var(--nst-brand-text); flex: none; }
.nst-fq-ack-text { margin: 0; font-size: 12.5px; line-height: 1.8; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-fq-check { display: flex; align-items: flex-start; gap: 8px; padding: 9px 11px; border-radius: 11px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 74%, transparent); font-size: 13px; font-weight: 650; line-height: 1.55; color: var(--nst-ink); cursor: pointer; user-select: none; }
.nst-fq-checkbox { flex: none; width: 16px; height: 16px; margin: 2px 0 0; accent-color: var(--nst-brand); cursor: pointer; }
.nst-fq-checkbox:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 2px; }
.nst-fq-ack-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.nst-fq-resetbox { margin-top: 14px; }

.nst-fq-steps-panel { margin-bottom: 16px; }
.nst-fq-steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.nst-fq-step {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  padding: 14px 14px 15px;
  border-radius: 15px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 32%, var(--nst-surface));
  transition: border-color .18s ease, box-shadow .18s ease;
}
.nst-fq-step[data-active="1"] {
  border-color: color-mix(in srgb, var(--nst-brand) 46%, var(--nst-line-strong));
  background:
    linear-gradient(140deg, var(--nst-brand-soft), transparent 72%),
    color-mix(in srgb, var(--nst-surface-2) 26%, var(--nst-surface));
  box-shadow: 0 16px 30px -26px rgba(0, 0, 0, .45);
}
.nst-fq-step-no {
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  border-radius: 50%;
  border: 1px solid var(--nst-line-strong);
  background: color-mix(in srgb, var(--nst-surface) 78%, transparent);
  font-family: var(--nst-serif);
  font-size: 12.5px;
  font-weight: 700;
  color: var(--nst-ink-2);
  line-height: 1;
  flex: none;
}
.nst-fq-step[data-active="1"] .nst-fq-step-no { background: var(--nst-brand); border-color: transparent; color: #fff; box-shadow: 0 8px 16px -10px color-mix(in srgb, var(--nst-brand) 80%, transparent); }
.nst-fq-step[data-done="1"] .nst-fq-step-no { background: var(--nst-ok-soft); border-color: var(--nst-ok-line); color: var(--nst-ok); }
.nst-fq-step-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 0; font-size: 13.5px; font-weight: 700; letter-spacing: .01em; line-height: 1.5; color: var(--nst-ink); }
.nst-fq-step-tag { display: inline-flex; align-items: center; height: 19px; padding: 0 7px; border-radius: 999px; border: 1px solid var(--nst-brand-line); background: var(--nst-brand-soft); color: var(--nst-brand-text); font-size: 10px; font-weight: 700; letter-spacing: .04em; white-space: nowrap; }
.nst-fq-step-text { margin: 0; font-size: 12px; line-height: 1.72; color: var(--nst-ink-2); overflow-wrap: anywhere; }

.nst-fq-upload { margin-bottom: 16px; }
.nst-fq-upload-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.nst-fq-disabled-btn.nst-btn,
.nst-fq-disabled-btn.nst-btn:disabled {
  justify-content: flex-start;
  gap: 8px;
  min-width: 178px;
  height: 42px;
  padding: 0 14px;
  opacity: 1;
  border-style: dashed;
  border-color: var(--nst-line-strong);
  background: color-mix(in srgb, var(--nst-surface-2) 36%, transparent);
  color: var(--nst-ink-2);
  cursor: not-allowed;
  box-shadow: none;
}
.nst-fq-disabled-btn.nst-btn > .nst-icon { opacity: .7; }
.nst-fq-disabled-btn.nst-btn > span { margin-left: auto; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 70%, transparent); font-size: 10.5px; font-weight: 700; letter-spacing: .06em; line-height: 1.5; white-space: nowrap; }
.nst-fq-upload-note { margin: 0 0 9px; padding: 11px 13px; border-radius: 12px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 34%, transparent); font-size: 12.5px; line-height: 1.78; color: var(--nst-ink); }
.nst-fq-upload-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 0; font-size: 11.5px; line-height: 1.6; color: var(--nst-ink-2); }

.nst-fq-security {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px 18px 17px;
  border-radius: 18px;
  border: 1px solid var(--nst-line);
  background:
    radial-gradient(320px 160px at 100% 0%, var(--nst-teal-soft), transparent 70%),
    color-mix(in srgb, var(--nst-surface-2) 40%, var(--nst-surface));
}
.nst-fq-security-head { display: flex; align-items: center; gap: 8px; margin-bottom: 2px; }
.nst-fq-security p { margin: 0; font-size: 12.5px; line-height: 1.78; color: var(--nst-ink-2); overflow-wrap: anywhere; }
.nst-fq-security b { color: var(--nst-ink); font-weight: 650; }

@media (max-width: 979px) {
  .nst-fq-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  .nst-fq-checked { margin-left: 0; white-space: normal; }
}
@media (max-width: 560px) {
  .nst-fq-meta { grid-template-columns: minmax(0, 1fr); }
  .nst-fq-steps { grid-template-columns: minmax(0, 1fr); }
  .nst-fq-action-row .nst-btn { flex: 1 1 auto; min-width: 0; }
  .nst-fq-action-row .nst-btn-primary { flex: 1 1 100%; }
  .nst-fq-ack { padding: 12px 12px 11px; }
  .nst-fq-ack-actions .nst-btn { flex: 1; }
  .nst-fq-disabled-btn.nst-btn,
  .nst-fq-disabled-btn.nst-btn:disabled { flex: 1 1 100%; min-width: 0; }
  .nst-fq-security { padding: 14px 14px 15px; border-radius: 16px; }
}

/* ---------- 番茄通道 · 自动发布新章节（Phase 2） ---------- */
.nst-fq-pub-honest { margin-bottom: 14px; }
.nst-fq-pub-block { margin-bottom: 14px; }
.nst-fq-pub-subtitle { display: flex; align-items: center; gap: 7px; margin: 0 0 8px; font-size: 12px; font-weight: 700; letter-spacing: .1em; color: var(--nst-ink-2); line-height: 1.5; }
.nst-fq-pub-subtitle::before { content: ""; width: 3px; height: 12px; border-radius: 2px; background: linear-gradient(180deg, var(--nst-amber), var(--nst-rose)); }
.nst-fq-books { display: flex; flex-direction: column; gap: 8px; }
.nst-fq-book {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 9px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--nst-line);
  background:
    linear-gradient(120deg, color-mix(in srgb, var(--nst-amber) 7%, transparent), transparent 58%),
    color-mix(in srgb, var(--nst-surface-2) 32%, transparent);
}
.nst-fq-book-project { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 72%, transparent); font-size: 10.5px; color: var(--nst-ink-2); letter-spacing: .02em; }
.nst-fq-book-title { font-family: var(--nst-serif); font-size: 15px; font-weight: 700; letter-spacing: .02em; color: var(--nst-ink); line-height: 1.45; overflow-wrap: anywhere; }
.nst-fq-book-arrow { color: var(--nst-ink-2); opacity: .6; font-size: 12px; }
.nst-fq-book-plat { font-size: 12px; color: var(--nst-ink-2); line-height: 1.6; overflow-wrap: anywhere; }
.nst-fq-book-plat .nst-mono { color: var(--nst-ink); font-size: 11.5px; }
.nst-fq-pub-empty { margin: 0; padding: 10px 12px; border-radius: 11px; border: 1px dashed var(--nst-line-strong); font-size: 12.5px; line-height: 1.7; color: var(--nst-ink-2); }

.nst-fq-jobs { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 9px; }
.nst-fq-job {
  padding: 11px 12px 11px;
  border-radius: 13px;
  border: 1px solid var(--nst-line);
  background: color-mix(in srgb, var(--nst-surface-2) 32%, transparent);
}
.nst-fq-job[data-status="running"] { border-color: var(--nst-amber-line); background: linear-gradient(120deg, var(--nst-amber-soft), transparent 62%), color-mix(in srgb, var(--nst-surface-2) 30%, transparent); }
.nst-fq-job[data-status="submitted_for_review"] { border-color: var(--nst-ok-line); background: linear-gradient(120deg, var(--nst-ok-soft), transparent 62%), color-mix(in srgb, var(--nst-surface-2) 30%, transparent); }
.nst-fq-job[data-status="failed"], .nst-fq-job[data-status="blocked"] { border-color: var(--nst-danger-line); background: linear-gradient(120deg, var(--nst-danger-soft), transparent 62%), color-mix(in srgb, var(--nst-surface-2) 30%, transparent); }
.nst-fq-job-top { display: flex; align-items: center; justify-content: space-between; gap: 6px 10px; flex-wrap: wrap; }
.nst-fq-job-chapter { font-family: var(--nst-serif); font-size: 14.5px; font-weight: 700; letter-spacing: .02em; line-height: 1.45; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-fq-job-badge { flex: none; }
.nst-fq-job-badge .nst-spinner { width: 11px; height: 11px; border-width: 1.6px; }
.nst-fq-job-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 12px; margin-top: 5px; font-size: 11.5px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-fq-job-meta-item { display: inline-flex; align-items: baseline; gap: 4px; overflow-wrap: anywhere; }
.nst-fq-job-meta-item .nst-mono { color: var(--nst-ink); font-size: 11px; }
.nst-fq-job-runhint { display: flex; align-items: flex-start; gap: 7px; margin: 7px 0 0; font-size: 12px; line-height: 1.65; color: var(--nst-amber); font-weight: 550; }
.nst-fq-job-runhint .nst-spinner { width: 12px; height: 12px; margin-top: 3px; }
.nst-fq-job-error { display: flex; align-items: flex-start; gap: 6px; margin: 7px 0 0; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--nst-danger-line); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent); font-size: 12px; line-height: 1.65; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-fq-job-error .nst-icon { flex: none; margin-top: 2px; color: var(--nst-danger); }
.nst-fq-job-details { margin-top: 7px; }
.nst-fq-job-details > summary { display: inline-flex; align-items: center; gap: 4px; padding: 2px 3px; border-radius: 6px; font-size: 11.5px; font-weight: 600; color: var(--nst-ink-2); cursor: pointer; list-style: none; user-select: none; }
.nst-fq-job-details > summary::-webkit-details-marker { display: none; }
.nst-fq-job-details > summary::before { content: "▸"; font-size: 10px; opacity: .7; transition: transform .15s ease; display: inline-block; }
.nst-fq-job-details[open] > summary::before { transform: rotate(90deg); }
.nst-fq-job-details > summary:hover { color: var(--nst-ink); }
.nst-fq-job-details > summary:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 2px; }
.nst-fq-job-dl { display: grid; grid-template-columns: minmax(72px, auto) minmax(0, 1fr); gap: 4px 12px; margin: 8px 0 0; padding-top: 8px; border-top: 1px dashed var(--nst-line); }
.nst-fq-job-dl dt { margin: 0; font-size: 11px; line-height: 1.65; color: var(--nst-ink-2); white-space: nowrap; }
.nst-fq-job-dl dd { margin: 0; font-size: 11.5px; line-height: 1.65; color: var(--nst-ink); overflow-wrap: anywhere; }

.nst-fq-pub-loading { display: flex; align-items: center; justify-content: center; gap: 8px; margin: 0; padding: 16px 10px; font-size: 12.5px; color: var(--nst-ink-2); }
.nst-fq-pub-feedback { margin-bottom: 12px; }
.nst-fq-pub-notice-slot { min-height: 0; }
.nst-fq-pub-notice { margin: 0 0 12px; padding: 9px 12px; border-radius: 12px; border: 1px solid var(--nst-ok-line); background: var(--nst-ok-soft); color: var(--nst-ink); font-weight: 500; line-height: 1.65; animation: nst-fade .22s ease both; }
.nst-fq-pub-notice .nst-icon { color: var(--nst-ok); margin-top: 2px; }
.nst-fq-pub-lock { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 12px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--nst-amber-line); background: var(--nst-amber-soft); color: var(--nst-amber); font-size: 12.5px; line-height: 1.68; font-weight: 550; }
.nst-fq-pub-lock .nst-icon { flex: none; margin-top: 3px; }

.nst-fq-pub-form { display: flex; flex-direction: column; gap: 14px; margin-top: 2px; }
.nst-fq-pub-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }
.nst-fq-pub-target { display: flex; align-items: flex-start; gap: 6px; margin: -2px 0 0; padding: 9px 11px; border-radius: 11px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 30%, transparent); font-size: 12.5px; line-height: 1.65; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-fq-pub-target .nst-icon { flex: none; margin-top: 3px; color: var(--nst-ink-2); }
.nst-fq-pub-target[data-empty="1"] { border-color: var(--nst-amber-line); background: var(--nst-amber-soft); color: var(--nst-amber); }
.nst-fq-pub-target[data-empty="1"] .nst-icon { color: var(--nst-amber); }
.nst-fq-pub-cand { padding: 11px 12px 12px; border-radius: 13px; border: 1px dashed var(--nst-line-strong); background: color-mix(in srgb, var(--nst-surface-2) 26%, transparent); }
.nst-fq-pub-cand-title { display: flex; align-items: center; gap: 6px; margin-bottom: 7px; font-size: 12px; font-weight: 700; letter-spacing: .03em; color: var(--nst-ink); }
.nst-fq-pub-cand-title .nst-icon { color: var(--nst-brand-text); }
.nst-fq-pub-cand-dl { display: grid; grid-template-columns: minmax(64px, auto) minmax(0, 1fr); gap: 4px 12px; margin: 0; }
.nst-fq-pub-cand-dl dt { margin: 0; font-size: 11.5px; line-height: 1.65; color: var(--nst-ink-2); white-space: nowrap; }
.nst-fq-pub-cand-dl dd { margin: 0; font-size: 12px; line-height: 1.65; color: var(--nst-ink); overflow-wrap: anywhere; }

.nst-fq-pub-checks { display: flex; flex-direction: column; gap: 8px; }
.nst-fq-pub-check { font-weight: 550; font-size: 12.5px; line-height: 1.72; padding: 10px 12px; background: color-mix(in srgb, var(--nst-surface-2) 30%, transparent); }
.nst-fq-pub-check:has(.nst-fq-checkbox:disabled) { opacity: .58; cursor: not-allowed; }
.nst-fq-pub-danger-hint { display: flex; align-items: flex-start; gap: 6px; margin: 0; padding: 9px 11px; border-radius: 12px; border: 1px solid var(--nst-danger-line); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent); font-size: 12px; line-height: 1.68; color: color-mix(in srgb, var(--nst-danger) 52%, var(--nst-ink)); }
.nst-fq-pub-danger-hint .nst-icon { flex: none; margin-top: 2px; color: var(--nst-danger); }
.nst-fq-pub-actions { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.nst-fq-pub-submit { min-width: 212px; }
.nst-fq-pub-confirm {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 2px;
  padding: 14px 15px 13px;
  border-radius: 15px;
  border: 1px solid var(--nst-amber-line);
  background:
    linear-gradient(135deg, var(--nst-amber-soft), transparent 72%),
    color-mix(in srgb, var(--nst-surface-2) 30%, transparent);
  animation: nst-fade .2s ease both;
}
.nst-fq-pub-summary { display: grid; grid-template-columns: minmax(92px, auto) minmax(0, 1fr); gap: 5px 12px; margin: 0; }
.nst-fq-pub-summary dt { margin: 0; font-size: 11.5px; line-height: 1.7; color: var(--nst-ink-2); white-space: nowrap; }
.nst-fq-pub-summary dd { margin: 0; font-size: 12.5px; line-height: 1.7; font-weight: 550; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-fq-pub-confirm-warn { display: flex; align-items: flex-start; gap: 6px; margin: 0; font-size: 12px; line-height: 1.68; color: var(--nst-amber); font-weight: 550; }
.nst-fq-pub-confirm-warn .nst-icon { flex: none; margin-top: 2px; }

@media (max-width: 760px) {
  .nst-fq-pub-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .nst-fq-pub-actions .nst-btn { flex: 1 1 auto; min-width: 0; }
  .nst-fq-pub-actions .nst-btn-primary { flex: 1 1 100%; }
  .nst-fq-pub-submit { min-width: 0; }
  .nst-fq-pub-summary, .nst-fq-pub-cand-dl, .nst-fq-job-dl { grid-template-columns: minmax(0, 1fr); gap: 1px 0; }
  .nst-fq-pub-summary dt, .nst-fq-pub-cand-dl dt, .nst-fq-job-dl dt { margin-top: 6px; white-space: normal; }
  .nst-fq-pub-summary dt:first-child, .nst-fq-pub-cand-dl dt:first-child, .nst-fq-job-dl dt:first-child { margin-top: 0; }
  .nst-fq-pub-confirm { padding: 12px 12px 11px; }
}

/* ---------- 更新计划（作品详情 · 仅排期设置，不执行定时任务） ---------- */
.nst-sched { margin-bottom: 18px; }
.nst-sched-honest { margin-bottom: 14px; }
.nst-sched-hint { display: flex; align-items: flex-start; gap: 6px; margin: 0 0 12px; padding: 9px 11px; border-radius: 11px; border: 1px solid var(--nst-amber-line); background: var(--nst-amber-soft); color: var(--nst-amber); font-size: 12.5px; line-height: 1.65; font-weight: 550; animation: nst-fade .2s ease both; }
.nst-sched-hint .nst-icon { flex: none; margin-top: 2px; }
.nst-sched-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: stretch; }
.nst-sched-card { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 15px 15px 14px; border-radius: 16px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 32%, var(--nst-surface)); transition: border-color .18s ease, box-shadow .18s ease; }
.nst-sched-card[data-kind="write"][data-enabled="1"] { border-color: color-mix(in srgb, var(--nst-brand) 38%, var(--nst-line)); background: linear-gradient(150deg, var(--nst-brand-soft), transparent 62%), color-mix(in srgb, var(--nst-surface-2) 26%, var(--nst-surface)); box-shadow: 0 18px 34px -30px rgba(0, 0, 0, .45); }
.nst-sched-card[data-kind="upload"][data-enabled="1"] { border-color: var(--nst-amber-line); background: linear-gradient(150deg, var(--nst-amber-soft), transparent 62%), color-mix(in srgb, var(--nst-surface-2) 26%, var(--nst-surface)); box-shadow: 0 18px 34px -30px rgba(0, 0, 0, .45); }
.nst-sched-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px 12px; flex-wrap: wrap; }
.nst-sched-card-titlewrap { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
.nst-sched-card-ico { display: grid; place-items: center; flex: none; width: 34px; height: 34px; border-radius: 11px; color: var(--nst-brand-text); background: var(--nst-brand-soft); border: 1px solid var(--nst-brand-line); }
.nst-sched-card-ico[data-tone="amber"] { color: var(--nst-amber); background: var(--nst-amber-soft); border-color: var(--nst-amber-line); }
.nst-sched-card-title { margin: 0; font-family: var(--nst-serif); font-size: 16px; font-weight: 700; letter-spacing: .03em; line-height: 1.4; color: var(--nst-ink); }
.nst-sched-card-sub { margin: 2px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-sched-switch { position: relative; display: inline-flex; align-items: center; gap: 8px; flex: none; padding: 4px 2px; cursor: pointer; user-select: none; }
.nst-sched-switch-input { position: absolute; width: 1px; height: 1px; margin: 0; opacity: 0; pointer-events: none; }
.nst-sched-switch-track { position: relative; display: inline-block; flex: none; width: 34px; height: 20px; border-radius: 999px; border: 1px solid var(--nst-line-strong); background: color-mix(in srgb, var(--nst-surface-2) 70%, var(--nst-line)); transition: background .18s ease, border-color .18s ease; }
.nst-sched-switch-thumb { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--nst-surface); box-shadow: 0 2px 5px rgba(0, 0, 0, .25); transition: transform .18s cubic-bezier(.2, .7, .2, 1); }
.nst-sched-switch-input:checked + .nst-sched-switch-track { background: var(--nst-brand); border-color: transparent; }
.nst-sched-switch-input:checked + .nst-sched-switch-track .nst-sched-switch-thumb { transform: translateX(14px); }
.nst-sched-card[data-kind="upload"] .nst-sched-switch-input:checked + .nst-sched-switch-track { background: var(--nst-amber); }
.nst-sched-switch-input:focus-visible + .nst-sched-switch-track { outline: 2px solid var(--nst-brand); outline-offset: 2px; }
.nst-sched-switch-text { font-size: 12.5px; font-weight: 650; color: var(--nst-ink); line-height: 1.4; white-space: nowrap; }
.nst-sched-fields { display: flex; flex-direction: column; gap: 12px; }
.nst-sched-fields[data-disabled="1"] .nst-sched-field { opacity: .58; }
.nst-sched-field { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.nst-sched-field-head { display: flex; align-items: center; justify-content: space-between; gap: 6px 10px; flex-wrap: wrap; }
.nst-sched-label { font-size: 11.5px; font-weight: 700; letter-spacing: .08em; color: var(--nst-ink-2); line-height: 1.5; }
.nst-sched-presets { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.nst-sched-preset { appearance: none; -webkit-appearance: none; border: 1px solid transparent; background: transparent; padding: 3px 8px; min-height: 24px; border-radius: 999px; font-family: inherit; font-size: 11.5px; font-weight: 600; line-height: 1.4; color: var(--nst-ink-2); cursor: pointer; transition: color .15s ease, background .15s ease, border-color .15s ease; }
.nst-sched-preset:hover:not(:disabled) { color: var(--nst-ink); background: color-mix(in srgb, var(--nst-surface-2) 64%, transparent); }
.nst-sched-preset[data-on="1"] { color: var(--nst-brand-text); background: var(--nst-brand-soft); border-color: var(--nst-brand-line); }
.nst-sched-card[data-kind="upload"] .nst-sched-preset[data-on="1"] { color: var(--nst-amber); background: var(--nst-amber-soft); border-color: var(--nst-amber-line); }
.nst-sched-preset:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; }
.nst-sched-preset:disabled { cursor: not-allowed; opacity: .6; }
.nst-sched-days { display: flex; flex-wrap: wrap; gap: 6px; }
.nst-sched-day { appearance: none; -webkit-appearance: none; flex: 1 1 0; min-width: 40px; min-height: 34px; padding: 5px 4px; border-radius: 10px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 72%, transparent); font-family: inherit; font-size: 12px; font-weight: 550; line-height: 1.3; color: var(--nst-ink-2); cursor: pointer; transition: background .15s ease, color .15s ease, border-color .15s ease, box-shadow .15s ease; }
.nst-sched-day:hover:not(:disabled) { border-color: var(--nst-line-strong); color: var(--nst-ink); }
.nst-sched-day[data-on="1"] { color: var(--nst-brand-text); background: var(--nst-brand-soft); border-color: var(--nst-brand-line); font-weight: 700; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--nst-brand) 22%, transparent); }
.nst-sched-card[data-kind="upload"] .nst-sched-day[data-on="1"] { color: var(--nst-amber); background: var(--nst-amber-soft); border-color: var(--nst-amber-line); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--nst-amber) 22%, transparent); }
.nst-sched-day:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; }
.nst-sched-day:disabled { cursor: not-allowed; opacity: .55; }
.nst-sched-timerow { display: flex; align-items: center; gap: 8px 10px; flex-wrap: wrap; }
.nst-sched-time { width: 128px; height: 38px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--nst-line-strong); background: color-mix(in srgb, var(--nst-surface) 86%, transparent); color: var(--nst-ink); font-family: var(--nst-mono); font-size: 13.5px; font-weight: 600; letter-spacing: .04em; line-height: 1.4; color-scheme: light dark; }
.nst-sched-time:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; border-color: transparent; }
.nst-sched-time[aria-invalid="true"] { border-color: var(--nst-danger); }
.nst-sched-time:disabled { opacity: .62; cursor: not-allowed; }
.nst-sched-timezone { font-size: 11px; color: var(--nst-ink-2); line-height: 1.5; }
.nst-sched-err { display: flex; align-items: flex-start; gap: 5px; margin: 0; font-size: 12px; line-height: 1.6; color: var(--nst-danger); font-weight: 550; }
.nst-sched-err .nst-icon { flex: none; margin-top: 2px; }
.nst-sched-modes { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.nst-sched-mode { appearance: none; -webkit-appearance: none; display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 6px 12px; border-radius: 10px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 72%, transparent); font-family: inherit; font-size: 12.5px; font-weight: 600; line-height: 1.4; color: var(--nst-ink-2); cursor: pointer; transition: background .15s ease, color .15s ease, border-color .15s ease; }
.nst-sched-mode:hover:not(:disabled) { color: var(--nst-ink); border-color: var(--nst-line-strong); }
.nst-sched-mode[data-on="1"] { color: var(--nst-amber); background: var(--nst-amber-soft); border-color: var(--nst-amber-line); font-weight: 700; }
.nst-sched-mode:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; }
.nst-sched-mode:disabled { cursor: not-allowed; opacity: .6; }
.nst-sched-scheduled { display: flex; flex-direction: column; gap: 12px; }
.nst-sched-afterbox { display: flex; flex-direction: column; gap: 6px; padding: 11px 12px; border-radius: 12px; border: 1px dashed var(--nst-amber-line); background: color-mix(in srgb, var(--nst-amber-soft) 55%, transparent); }
.nst-sched-afterhint { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12.5px; font-weight: 650; line-height: 1.55; color: var(--nst-amber); }
.nst-sched-afterhint .nst-icon { flex: none; }
.nst-sched-aftersub { margin: 0; font-size: 11.5px; line-height: 1.65; color: var(--nst-ink-2); }
.nst-sched-summary { display: flex; align-items: center; gap: 6px; margin-top: auto; padding: 9px 11px; border-radius: 11px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 70%, transparent); font-size: 12.5px; font-weight: 600; line-height: 1.55; color: var(--nst-ink-2); overflow-wrap: anywhere; }
.nst-sched-summary .nst-icon { flex: none; opacity: .85; }
.nst-sched-summary[data-on="1"] { color: var(--nst-ink); }
.nst-sched-summary[data-kind="write"][data-on="1"] { border-color: var(--nst-brand-line); background: var(--nst-brand-soft); color: var(--nst-brand-text); }
.nst-sched-summary[data-kind="upload"][data-on="1"] { border-color: var(--nst-amber-line); background: var(--nst-amber-soft); color: var(--nst-amber); }

/* 书架卡片：更新计划紧凑摘要 */
.nst-card-sched { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 0 0 10px; }
.nst-card-sched-chip { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; padding: 3px 8px; border-radius: 999px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 42%, transparent); font-size: 11px; line-height: 1.55; color: var(--nst-ink-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nst-card-sched-chip .nst-icon { flex: none; opacity: .8; }
.nst-card-sched-chip[data-kind="write"][data-on="1"] { color: var(--nst-brand-text); border-color: var(--nst-brand-line); background: var(--nst-brand-soft); }
.nst-card-sched-chip[data-kind="upload"][data-on="1"] { color: var(--nst-amber); border-color: var(--nst-amber-line); background: var(--nst-amber-soft); }

@media (max-width: 860px) {
  .nst-sched-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .nst-sched-card { padding: 13px 12px 12px; border-radius: 14px; }
  .nst-sched-card-head { align-items: flex-start; }
  .nst-sched-switch { padding: 2px 0; }
  .nst-sched-day { flex: 1 1 calc(25% - 6px); min-width: 52px; min-height: 36px; }
  .nst-sched-time { width: 100%; max-width: 180px; height: 40px; font-size: 14px; }
  .nst-sched-mode { flex: 1 1 auto; justify-content: center; }
}

/* ---------- 作品详情二级视图切换：作品信息｜创作档案 ---------- */
.nst-detail-subtabs { display: flex; align-items: center; gap: 4px; margin: 0 0 16px; padding: 4px; width: fit-content; max-width: 100%; border-radius: 13px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 46%, transparent); flex-wrap: wrap; }
.nst-detail-subtab { appearance: none; -webkit-appearance: none; display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 14px; border-radius: 10px; border: 1px solid transparent; background: transparent; font-family: inherit; font-size: 13px; font-weight: 600; line-height: 1.4; color: var(--nst-ink-2); cursor: pointer; transition: color .16s ease, background .16s ease, box-shadow .16s ease; white-space: nowrap; }
.nst-detail-subtab:hover { color: var(--nst-ink); }
.nst-detail-subtab[aria-selected="true"] { color: var(--nst-brand-text); background: var(--nst-surface); border-color: var(--nst-brand-line); box-shadow: 0 8px 18px -14px rgba(0, 0, 0, .4), inset 0 1px 0 rgba(255, 255, 255, .18); font-weight: 700; }
.nst-detail-subtab:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; }
.nst-detail-subtab-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--nst-amber); box-shadow: 0 0 0 3px var(--nst-amber-soft); flex: none; }

/* ---------- 平台对齐字段（目标读者 / 签约模式 / 主要角色 / 阅读标签 / 内容标签 / 简介计数） ---------- */
.nst-pf-block { display: flex; flex-direction: column; gap: 12px; padding: 13px 13px 14px; border-radius: 14px; border: 1px solid var(--nst-line); background: linear-gradient(155deg, color-mix(in srgb, var(--nst-brand) 5%, transparent), transparent 55%), color-mix(in srgb, var(--nst-surface-2) 28%, transparent); }
.nst-pf-head { display: flex; flex-direction: column; gap: 2px; }
.nst-pf-title { display: flex; align-items: center; gap: 6px; margin: 0; font-family: var(--nst-serif); font-size: 15px; font-weight: 700; letter-spacing: .03em; line-height: 1.45; color: var(--nst-ink); }
.nst-pf-title .nst-icon { color: var(--nst-brand-text); flex: none; }
.nst-pf-sub { margin: 0; font-size: 11.5px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-mt-sm { margin-top: 2px; }
.nst-mt-xs { margin-top: -4px; }
.nst-seg { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; padding: 3px; border-radius: 11px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 44%, transparent); width: 100%; }
.nst-seg-btn { appearance: none; -webkit-appearance: none; flex: 1 1 0; min-width: 64px; height: 34px; padding: 0 10px; border-radius: 8px; border: 1px solid transparent; background: transparent; font-family: inherit; font-size: 12.5px; font-weight: 600; line-height: 1.4; color: var(--nst-ink-2); cursor: pointer; transition: color .15s ease, background .15s ease, border-color .15s ease; white-space: nowrap; }
.nst-seg-btn:hover:not(:disabled) { color: var(--nst-ink); }
.nst-seg-btn[data-on="1"] { color: var(--nst-brand-text); background: var(--nst-surface); border-color: var(--nst-brand-line); font-weight: 700; box-shadow: 0 6px 14px -12px rgba(0, 0, 0, .4); }
.nst-seg-btn:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; }
.nst-seg-btn:disabled { opacity: .6; cursor: not-allowed; }

.nst-pf-group { display: flex; flex-direction: column; gap: 10px; padding-top: 12px; border-top: 1px dashed var(--nst-line); }
.nst-pf-group-head { display: flex; align-items: baseline; gap: 4px 10px; flex-wrap: wrap; }
.nst-pf-group-title { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 13px; font-weight: 700; letter-spacing: .04em; line-height: 1.5; color: var(--nst-ink); }
.nst-pf-group-title .nst-icon { color: var(--nst-amber); flex: none; }
.nst-pf-group-hint { font-size: 11px; line-height: 1.6; color: var(--nst-ink-2); }
.nst-tag-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px 12px; align-items: start; }
.nst-taggroup { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 9px 10px 10px; border-radius: 12px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 64%, transparent); }
.nst-taggroup[data-error="1"] { border-color: var(--nst-danger-line); }
.nst-taggroup-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.nst-taggroup-label { font-size: 11.5px; font-weight: 700; letter-spacing: .06em; color: var(--nst-ink); line-height: 1.5; }
.nst-taggroup-count { font-size: 10.5px; font-family: var(--nst-mono); color: var(--nst-ink-2); line-height: 1.5; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 42%, transparent); white-space: nowrap; }
.nst-taggroup[data-full="1"] .nst-taggroup-count { color: var(--nst-amber); border-color: var(--nst-amber-line); background: var(--nst-amber-soft); }
.nst-taggroup-inputrow { display: flex; align-items: center; gap: 6px; }
.nst-taggroup-input.nst-input { flex: 1; min-width: 0; height: 34px; padding: 0 9px; font-size: 12.5px; border-radius: 9px; }
.nst-taggroup-add.nst-btn { flex: none; height: 34px; padding: 0 9px; gap: 4px; min-height: 0; }
.nst-taggroup-chips { display: flex; flex-wrap: wrap; gap: 5px; min-height: 24px; align-items: center; }
.nst-taggroup-chips .nst-tag-chip { max-width: 100%; padding: 3px 5px 3px 8px; font-size: 11.5px; line-height: 1.5; gap: 3px; }
.nst-taggroup-chips .nst-tags-empty { font-size: 11.5px; }
.nst-taggroup-msg { margin: 0; font-size: 11.5px; line-height: 1.55; }
.nst-taggroup-msg.nst-field-error { color: var(--nst-danger); font-weight: 550; }
.nst-taggroup-msg:not(.nst-field-error) { color: var(--nst-amber); font-weight: 550; }

.nst-syn-wrap { display: flex; flex-direction: column; gap: 5px; }
.nst-counter-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.nst-counter { font-family: var(--nst-mono); font-size: 11.5px; font-weight: 600; color: var(--nst-ink-2); line-height: 1.5; }
.nst-counter[data-over="1"] { color: var(--nst-danger); font-weight: 700; }
.nst-counter-hint { font-size: 11px; color: var(--nst-ink-2); line-height: 1.5; }

/* ---------- 作品详情二级视图：创作档案（拆书档案） ---------- */
.nst-archive { display: flex; flex-direction: column; gap: 14px; animation: nst-rise .36s cubic-bezier(.2, .7, .2, 1) both; }
.nst-archive-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; }
.nst-archive-headtext { min-width: 0; }
.nst-archive-title { display: flex; align-items: center; gap: 8px; margin: 0 0 4px; font-family: var(--nst-serif); font-size: 20px; font-weight: 700; letter-spacing: .03em; line-height: 1.4; color: var(--nst-ink); }
.nst-archive-title .nst-icon { color: var(--nst-brand-text); flex: none; }
.nst-archive-sub { margin: 0; font-size: 12.5px; line-height: 1.7; color: var(--nst-ink-2); max-width: 720px; }
.nst-archive-headmeta { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; font-size: 11.5px; color: var(--nst-ink-2); line-height: 1.6; }
.nst-archive-total { font-weight: 600; }
.nst-archive-updated { font-family: var(--nst-mono); font-size: 11px; opacity: .9; }
.nst-archive-state { display: flex; align-items: center; justify-content: center; gap: 9px; padding: 42px 18px; border-radius: 18px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 32%, var(--nst-surface)); font-size: 13px; color: var(--nst-ink-2); text-align: center; }
.nst-archive-state.nst-archive-fail { flex-direction: column; gap: 6px; padding: 30px 18px 28px; border-color: var(--nst-danger-line); background: linear-gradient(160deg, color-mix(in srgb, var(--nst-danger-soft) 55%, transparent), transparent 65%), color-mix(in srgb, var(--nst-surface-2) 30%, var(--nst-surface)); }
.nst-archive-state-ico { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 50%; color: var(--nst-danger); background: var(--nst-danger-soft); border: 1px solid var(--nst-danger-line); margin-bottom: 2px; }
.nst-archive-state-title { margin: 0; font-family: var(--nst-serif); font-size: 16px; font-weight: 700; color: var(--nst-ink); line-height: 1.5; }
.nst-archive-state-text { margin: 0; max-width: 600px; font-size: 12.5px; line-height: 1.7; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-archive-state-sub { margin: 0; max-width: 600px; font-size: 12px; line-height: 1.7; color: var(--nst-ink-2); }
.nst-archive-fail .nst-btn { margin-top: 8px; }
.nst-archive-main { display: flex; flex-direction: column; gap: 12px; }
.nst-archive-notice { display: flex; align-items: flex-start; gap: 7px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--nst-amber-line); background: var(--nst-amber-soft); color: var(--nst-amber); font-size: 12.5px; font-weight: 550; line-height: 1.65; }
.nst-archive-notice .nst-icon { flex: none; margin-top: 2px; }
.nst-archive-success { display: flex; align-items: center; gap: 6px; margin: 0; padding: 9px 12px; border-radius: 12px; border: 1px solid var(--nst-ok-line); background: var(--nst-ok-soft); color: var(--nst-ink); font-size: 12.5px; font-weight: 550; line-height: 1.65; animation: nst-fade .2s ease both; }
.nst-archive-success .nst-icon { color: var(--nst-ok); flex: none; }
.nst-archive-saveerr { display: flex; align-items: flex-start; gap: 8px; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--nst-danger-line); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--nst-ink); }
.nst-archive-saveerr > .nst-icon { flex: none; margin-top: 2px; color: var(--nst-danger); }
.nst-archive-saveerr-title { margin: 0; font-size: 12.5px; font-weight: 700; line-height: 1.55; color: var(--nst-danger); }
.nst-archive-saveerr-text { margin: 2px 0 0; font-size: 12.5px; line-height: 1.65; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-archive-grid { display: grid; grid-template-columns: 246px minmax(0, 1fr); gap: 14px; align-items: start; }
.nst-archive-nav { display: flex; flex-direction: column; gap: 4px; padding: 8px; border-radius: 16px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 34%, var(--nst-surface)); max-height: 620px; overflow-y: auto; position: sticky; top: 12px; }
.nst-archive-navitem { appearance: none; -webkit-appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 44px; padding: 7px 8px 7px 9px; border-radius: 10px; border: 1px solid transparent; background: transparent; text-align: left; font-family: inherit; color: var(--nst-ink-2); cursor: pointer; transition: background .15s ease, color .15s ease, border-color .15s ease; }
.nst-archive-navitem:hover { color: var(--nst-ink); background: color-mix(in srgb, var(--nst-surface) 62%, transparent); }
.nst-archive-navitem[data-active="1"] { color: var(--nst-brand-text); background: linear-gradient(120deg, var(--nst-brand-soft), transparent 88%), var(--nst-surface); border-color: var(--nst-brand-line); box-shadow: 0 8px 16px -16px rgba(0, 0, 0, .45); }
.nst-archive-navitem:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; }
.nst-archive-navico { display: grid; place-items: center; flex: none; width: 25px; height: 25px; border-radius: 8px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 66%, transparent); color: var(--nst-ink-2); }
.nst-archive-navitem[data-active="1"] .nst-archive-navico { color: var(--nst-brand-text); border-color: var(--nst-brand-line); background: color-mix(in srgb, var(--nst-brand-soft) 80%, var(--nst-surface)); }
.nst-archive-navtext { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.nst-archive-navtitle { font-size: 12px; font-weight: 650; line-height: 1.45; letter-spacing: .01em; overflow-wrap: anywhere; }
.nst-archive-navcount { font-size: 10px; font-family: var(--nst-mono); color: var(--nst-ink-2); line-height: 1.4; opacity: .9; }
.nst-archive-navdot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--nst-amber); box-shadow: 0 0 0 3px var(--nst-amber-soft); }
.nst-archive-pane { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 15px 15px 13px; border-radius: 16px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 88%, transparent); box-shadow: 0 16px 34px -32px rgba(0, 0, 0, .4); }
.nst-archive-pane-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px 12px; flex-wrap: wrap; }
.nst-archive-pane-title { margin: 0 0 2px; font-family: var(--nst-serif); font-size: 17px; font-weight: 700; letter-spacing: .02em; line-height: 1.45; color: var(--nst-ink); overflow-wrap: anywhere; }
.nst-archive-pane-desc { margin: 0; font-size: 12px; line-height: 1.65; color: var(--nst-ink-2); }
.nst-archive-pane-key { flex: none; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface-2) 42%, transparent); font-size: 10.5px; color: var(--nst-ink-2); line-height: 1.6; }
.nst-archive-editor { display: block; width: 100%; min-height: 380px; padding: 13px 14px; border-radius: 12px; border: 1px solid var(--nst-line-strong); background: color-mix(in srgb, var(--nst-surface) 92%, transparent); color: var(--nst-ink); font-family: var(--nst-mono), ui-monospace, 'Cascadia Code', Consolas, 'Microsoft YaHei UI', monospace; font-size: 13px; line-height: 1.8; letter-spacing: .01em; resize: vertical; tab-size: 2; overflow-y: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.nst-archive-editor::placeholder { color: var(--nst-ink-2); opacity: .72; }
.nst-archive-editor:focus-visible { outline: 2px solid var(--nst-brand); outline-offset: 1px; border-color: transparent; }
.nst-archive-editor:disabled { opacity: .72; cursor: progress; }
.nst-archive-pane-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px 12px; flex-wrap: wrap; }
.nst-archive-count { font-family: var(--nst-mono); font-size: 11.5px; font-weight: 600; color: var(--nst-ink-2); line-height: 1.5; }
.nst-archive-foot-hint { font-size: 11px; color: var(--nst-ink-2); line-height: 1.5; }
.nst-archive-savebar { display: flex; align-items: center; justify-content: space-between; gap: 10px 14px; flex-wrap: wrap; padding: 11px 14px; border-radius: 14px; border: 1px solid var(--nst-line); background: color-mix(in srgb, var(--nst-surface) 82%, transparent); position: sticky; bottom: 10px; z-index: 3; backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); box-shadow: 0 12px 28px -22px rgba(0, 0, 0, .45); }
.nst-archive-savebar[data-dirty="1"] { border-color: var(--nst-amber-line); }
.nst-archive-savebar-status { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 550; line-height: 1.5; color: var(--nst-ink-2); min-width: 0; }
.nst-archive-savebar[data-dirty="1"] .nst-archive-savebar-status { color: var(--nst-ink); }
.nst-archive-savebar-actions { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }

@media (max-width: 979px) {
  .nst-archive-grid { grid-template-columns: 208px minmax(0, 1fr); gap: 11px; }
  .nst-archive-navtitle { font-size: 11.5px; }
}
@media (max-width: 760px) {
  .nst-archive-grid { grid-template-columns: minmax(0, 1fr); }
  .nst-archive-nav { position: static; flex-direction: row; max-height: none; overflow-x: auto; overflow-y: hidden; padding: 6px; gap: 5px; }
  .nst-archive-navitem { flex: none; width: auto; min-height: 36px; padding: 5px 10px; white-space: nowrap; }
  .nst-archive-navico { width: 22px; height: 22px; }
  .nst-archive-navtext { flex-direction: row; align-items: center; gap: 6px; }
  .nst-archive-navcount { display: none; }
  .nst-tag-grid { grid-template-columns: minmax(0, 1fr); }
  .nst-archive-headmeta { align-items: flex-start; }
  .nst-archive-editor { min-height: 300px; font-size: 13px; }
}
@media (max-width: 560px) {
  .nst-detail-subtabs { width: 100%; }
  .nst-detail-subtab { flex: 1 1 0; justify-content: center; padding: 0 8px; }
  .nst-pf-block { padding: 11px 10px 12px; border-radius: 12px; }
  .nst-archive-pane { padding: 12px 11px 11px; border-radius: 14px; }
  .nst-archive-title { font-size: 18px; }
  .nst-archive-savebar { padding: 10px 11px; bottom: 6px; }
  .nst-archive-savebar-actions { width: 100%; }
  .nst-archive-savebar-actions .nst-btn { flex: 1 1 auto; }
  .nst-archive-savebar-actions .nst-btn-primary { flex: 1 1 100%; }
  .nst-seg-btn { min-width: 56px; font-size: 12px; }
}

/* ---------- 动效 ---------- */
@keyframes nst-rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
@keyframes nst-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes nst-slideup { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
@keyframes nst-toastin { from { opacity: 0; transform: translateY(-30px) scale(.97); } to { opacity: 1; transform: translateY(-46px) scale(1); } }
@keyframes nst-spin { to { transform: rotate(360deg); } }
@keyframes nst-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }
@keyframes nst-shimmer { to { transform: translateX(100%); } }

/* ---------- 响应式 ---------- */
@media (max-width: 1100px) {
  .nst-wrap { padding: 30px 24px 44px; }
  .nst-detail-grid { gap: 16px; }
  .nst-col { gap: 16px; }
  .nst-panel { padding: 19px; }
  .nst-account-body { gap: 18px; padding: 20px; }
  .nst-account-head { padding: 20px; }
  .nst-account-warn { padding: 14px 20px 0; }
  .nst-shelf { gap: 18px; }
}
@media (max-width: 979px) {
  .nst-detail-grid { grid-template-columns: minmax(0, 1fr); }
  .nst-account-body { grid-template-columns: minmax(0, 1fr); }
  .nst-account-form { order: 1; }
  .nst-guide { order: 2; }
}
@media (max-width: 760px) {
  .nst-wrap { padding: 24px 18px 40px; }
  .nst-hero { flex-direction: column; gap: 16px; padding-bottom: 20px; }
  .nst-hero-actions { justify-content: flex-start; padding-top: 0; }
  .nst-title { font-size: 29px; }
  .nst-logo { width: 48px; height: 48px; border-radius: 14px; }
  .nst-logo::after { inset: 4px; border-radius: 10px; }
  .nst-toolbar { align-items: stretch; gap: 12px; margin-top: 16px; }
  .nst-stats { gap: 8px; }
  .nst-tabs { width: 100%; }
  .nst-tab { flex: 1; padding: 0 10px; }
  .nst-main { margin-top: 20px; }
  .nst-shelf-head { align-items: flex-start; margin-bottom: 14px; }
  .nst-detail-head { flex-wrap: wrap; gap: 14px; padding: 16px; }
  .nst-detail-actions { width: 100%; justify-content: flex-start; }
  .nst-detail-title { font-size: 23px; }
  .nst-savebar { padding: 11px 12px; }
  .nst-guard { padding: 12px 13px; }
  .nst-account-head { padding: 18px; gap: 13px; }
  .nst-account-warn { padding: 14px 18px 0; }
  .nst-account-body { padding: 18px; }
  .nst-account-title { font-size: 20px; }
  .nst-loadfail { padding: 36px 18px 34px; }
}
@media (max-width: 560px) {
  .nst-wrap { padding: 20px 14px 36px; }
  .nst-brand { gap: 13px; }
  .nst-title { font-size: 26px; }
  .nst-tagline { font-size: 12.5px; letter-spacing: .05em; }
  .nst-eyebrow { font-size: 9.5px; letter-spacing: .2em; }
  .nst-hero-actions { width: 100%; }
  .nst-hero-actions .nst-btn { flex: 1; }
  .nst-stat { height: 34px; padding: 0 11px 0 8px; gap: 6px; }
  .nst-stat-ico { width: 20px; height: 20px; }
  .nst-stat-label { font-size: 11.5px; }
  .nst-stat-num { font-size: 16px; }
  .nst-shelf { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .nst-book-card { padding: 20px 15px 15px; border-radius: 18px; gap: 14px; }
  .nst-card-top { gap: 13px; }
  .nst-cover[data-size="md"] { width: 80px; height: 108px; }
  .nst-cover[data-size="md"] .nst-cover-glyph { font-size: 32px; }
  .nst-cover[data-size="md"] .nst-cover-imprint { font-size: 6.5px; letter-spacing: .18em; }
  .nst-cover[data-size="md"]::after { left: 14px; right: 6px; top: 6px; bottom: 6px; }
  .nst-book-title { font-size: 19px; }
  .nst-panel { padding: 16px 14px; border-radius: 17px; }
  .nst-item-card { padding: 13px 12px 14px 14px; border-radius: 14px; }
  .nst-grid-2 { grid-template-columns: minmax(0, 1fr); }
  .nst-detail-actions .nst-btn { flex: 1; }
  .nst-saved-chip { flex: 1 1 100%; justify-content: center; }
  .nst-savebar { flex-direction: column; align-items: stretch; gap: 10px; }
  .nst-savebar-status { justify-content: center; }
  .nst-savebar-actions .nst-btn { flex: 1; }
  .nst-guard-actions { width: 100%; }
  .nst-guard-actions .nst-btn { flex: 1; }
  .nst-account-head { padding: 16px 14px; }
  .nst-plat-emblem { width: 44px; height: 44px; border-radius: 13px; font-size: 20px; }
  .nst-plat-emblem::after { inset: 4px; border-radius: 9px; }
  .nst-account-title { font-size: 19px; }
  .nst-account-body { padding: 15px 14px 16px; gap: 16px; }
  .nst-account-warn { padding: 12px 14px 0; }
  .nst-form-actions .nst-btn { flex: 1 1 auto; }
  .nst-form-actions .nst-btn-primary { flex: 1 1 100%; }
  .nst-confirm-box { padding: 11px 12px; }
  .nst-confirm-actions .nst-btn { flex: 1; }
  .nst-guide { padding: 15px 14px; }
  .nst-ref-block { padding: 11px 11px 12px 15px; }
  .nst-empty { padding: 40px 16px 36px; }
  .nst-foot { font-size: 11px; }
  .nst-skel-card { padding: 20px 15px 15px; }
  .nst-skel-cover { width: 80px; height: 108px; }
}

@media (prefers-reduced-motion: reduce) {
  .nst-page *, .nst-page *::before, .nst-page *::after {
    animation-duration: .001ms !important;
    animation-iteration-count: 1 !important;
    animation-delay: 0ms !important;
    transition-duration: .001ms !important;
    scroll-behavior: auto !important;
  }
  .nst-book-card:hover { transform: none; }
  .nst-spinner { border-top-color: currentColor; opacity: .75; }
  .nst-toast { transform: translateY(-46px); }
}
`;
    // =====================================================================
    // 4. 基础组件
    // =====================================================================
    function Badge(props) {
      return h('span', { className: cx('nst-badge', props.className), 'data-tone': props.tone || 'neutral' },
        props.icon ? h(Icon, { name: props.icon, size: 12, strokeWidth: 1.9 }) : null,
        h('span', { className: 'nst-badge-text' }, props.children));
    }

    function Alert(props) {
      const tone = props.tone || 'info';
      const fallbackIcon = tone === 'error' || tone === 'warn' ? 'alert' : tone === 'ok' ? 'checkCircle' : 'info';
      return h('div', { className: cx('nst-alert', props.className), 'data-tone': tone, role: props.role, id: props.id },
        h(Icon, { name: props.icon || fallbackIcon, size: 16 }),
        h('div', { className: 'nst-alert-body' },
          props.title ? h('p', { className: 'nst-alert-title' }, props.title) : null,
          props.text ? h('p', { className: 'nst-alert-text' }, props.text) : null,
          props.children || null),
        props.action ? h('div', { className: 'nst-alert-action' }, props.action) : null);
    }

    function Field(props) {
      const errorId = props.id + '-err';
      return h('div', { className: cx('nst-field', props.span ? 'nst-span' : null) },
        h('div', { className: 'nst-field-head' },
          h('label', { className: 'nst-label', htmlFor: props.id },
            props.label,
            props.required ? h('span', { className: 'nst-req', 'aria-hidden': 'true' }, '*') : null),
          props.hint ? h('span', { className: 'nst-hint' }, props.hint) : null),
        props.children,
        props.error ? h('p', { className: 'nst-field-error', id: errorId, 'data-tone': props.tone === 'warn' ? 'warn' : 'error' }, props.error) : null);
    }

    function TextInput(props) {
      const invalid = props.invalid;
      const className = props.className;
      const rest = Object.assign({}, props);
      delete rest.invalid;
      delete rest.className;
      return h('input', Object.assign({
        type: 'text',
        className: cx('nst-input', className),
        'aria-invalid': invalid ? 'true' : undefined,
      }, rest));
    }

    function TextArea(props) {
      const invalid = props.invalid;
      const className = props.className;
      const rest = Object.assign({}, props);
      delete rest.invalid;
      delete rest.className;
      return h('textarea', Object.assign({
        className: cx('nst-textarea', className),
        'aria-invalid': invalid ? 'true' : undefined,
      }, rest));
    }

    function Select(props) {
      return h('span', { className: 'nst-select-wrap' },
        h('select', {
          id: props.id,
          className: 'nst-select',
          value: props.value,
          disabled: !!props.disabled,
          'aria-invalid': props.invalid ? 'true' : undefined,
          'aria-describedby': props['aria-describedby'],
          onChange: (e) => props.onChange(e.target.value),
        }, (props.options || []).map((o) => h('option', { key: o.value, value: o.value, disabled: !!o.disabled }, o.label))),
        h(Icon, { name: 'chevron', size: 16, className: 'nst-select-chev' }));
    }

    function Toggle(props) {
      return h('label', { className: 'nst-toggle', htmlFor: props.id },
        h('input', {
          id: props.id,
          type: 'checkbox',
          role: 'switch',
          className: 'nst-toggle-input',
          checked: !!props.checked,
          disabled: !!props.disabled,
          onChange: (e) => props.onChange(e.target.checked),
        }),
        h('span', { className: 'nst-toggle-track', 'aria-hidden': 'true' }, h('span', { className: 'nst-toggle-thumb' })),
        h('span', { className: 'nst-toggle-text' }, props.label));
    }

    function ConfirmInline(props) {
      return h('span', { className: 'nst-confirm-inline', role: 'group', 'aria-label': props.text },
        h('span', { className: 'nst-confirm-text' }, props.text),
        h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', onClick: props.onCancel, disabled: !!props.disabled, autoFocus: true }, props.cancelLabel || '取消'),
        h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-solid-danger', onClick: props.onConfirm, disabled: !!props.disabled }, props.confirmLabel || '确认移除'));
    }

    function Spinner() {
      return h('span', { className: 'nst-spinner', 'aria-hidden': 'true' });
    }

    function Cover(props) {
      const b = props.book || {};
      const title = str(b.title).trim();
      let glyph = '书';
      if (title) {
        try { glyph = Array.from(title)[0] || '书'; } catch (e) { glyph = title.charAt(0) || '书'; }
      }
      return h('div', { className: 'nst-cover', 'data-size': props.size || 'md', 'data-palette': String(coverPalette(b)), 'aria-hidden': 'true' },
        h('span', { className: 'nst-cover-glyph' }, glyph),
        h('span', { className: 'nst-cover-rule' }),
        h('span', { className: 'nst-cover-imprint' }, 'Novel Atelier'));
    }

    function StatCapsule(props) {
      return h('span', { className: 'nst-stat', 'data-tone': props.tone || 'brand', role: 'listitem' },
        h('span', { className: 'nst-stat-ico' }, h(Icon, { name: props.icon, size: 13, strokeWidth: 1.9 })),
        h('span', { className: 'nst-stat-label' }, props.label),
        h('b', { className: 'nst-stat-num' }, String(props.value)),
        h('span', { className: 'nst-stat-unit' }, props.unit));
    }

    // =====================================================================
    // 5. 作品书架
    // =====================================================================
    function BookCard(props) {
      const book = props.book;
      const title = str(book.title).trim() || '未命名作品';
      const palette = coverPalette(book);
      const statusMeta = BOOK_STATUS[book.status] || { label: str(book.status) || '试写', tone: 'neutral' };
      const penName = str(book.penName).trim();
      const progress = book.progress && typeof book.progress === 'object' ? book.progress : {};
      const chNum = Number(progress.writtenChapters);
      const chapters = (progress.writtenChapters === null || progress.writtenChapters === undefined || progress.writtenChapters === '' || !isFinite(chNum)) ? null : chNum;
      const wcNum = Number(progress.wordCount);
      const wordCount = (progress.wordCount === null || progress.wordCount === undefined || progress.wordCount === '' || !isFinite(wcNum)) ? null : wcNum;
      const refs = asArray(book.referenceBooks);
      const ups = asArray(book.uploadPlatforms);
      const updated = formatDateTime(book.updatedAt);
      const schedBadges = scheduleShelfBadges(book.schedule);

      const open = (e) => {
        if (e) {
          if (e.target && e.target.closest && e.target.closest('button, a')) return;
          const sel = window.getSelection ? window.getSelection() : null;
          if (sel && String(sel).length > 0) return;
        }
        props.onOpen(book.id);
      };

      return h('article', {
        className: 'nst-book-card',
        'data-palette': String(palette),
        style: { '--nst-i': String(props.index || 0) },
        onClick: open,
      },
        h('div', { className: 'nst-card-top' },
          h(Cover, { book: book, size: 'md' }),
          h('div', { className: 'nst-card-head' },
            h('div', { className: 'nst-card-kicker' },
              h('span', { className: 'nst-book-id' }, 'NO. ' + str(book.id).toUpperCase()),
              h(Badge, { tone: statusMeta.tone }, statusMeta.label)),
            h('h3', { className: 'nst-book-title' }, title),
            h('p', { className: 'nst-author' },
              h(Icon, { name: 'pen', size: 13 }),
              penName ? h('span', { className: 'nst-author-name' }, '笔名 · ' + penName) : h('span', { className: 'nst-author-unset' }, '笔名未设置')),
            h('div', { className: 'nst-progress' },
              h('span', { className: 'nst-mini' }, chapters === null ? '章数未记录' : ['已写 ', h('b', { key: 'n' }, String(chapters)), ' 章']),
              h('span', { className: 'nst-mini' }, wordCount === null ? '字数未统计' : ['字数 ', h('b', { key: 'n' }, formatInt(wordCount))])))),
        h('div', { className: 'nst-card-body' },
          h('section', { className: 'nst-ref-block', 'aria-label': '参考母本' },
            h('div', { className: 'nst-block-head' },
              h('span', { className: 'nst-block-label nst-block-label-ref' }, h(Icon, { name: 'quote', size: 13 }), '参考母本'),
              h('span', { className: 'nst-block-count' }, refs.length ? refs.length + ' 部' : '尚未登记')),
            refs.length === 0
              ? h('p', { className: 'nst-inline-empty' }, '尚未登记参考母本。进入详情添加，写清来处与学习边界。')
              : refs.map((r, i) => {
                const rt = str(r && r.title).trim();
                const ra = str(r && r.author).trim();
                const rp = str(r && r.platformName).trim();
                const iso = str(r && r.isolationStatus).trim();
                const sp = asArray(r && r.sellingPoints).length;
                const tk = asArray(r && r.takeaways).length;
                return h('div', { className: 'nst-ref-item', key: i },
                  h('div', { className: 'nst-ref-line' },
                    h('p', { className: 'nst-ref-name' }, rt ? '《' + rt + '》' : '（书名未填写）'),
                    h(Badge, { tone: iso ? 'ok' : 'amber', icon: iso ? 'shield' : 'alert', className: 'nst-ref-badge' }, iso || '隔离状态未填写')),
                  h('div', { className: 'nst-ref-meta' },
                    h('span', null, h('span', { className: 'nst-meta-k' }, '作者 '), ra || '未填写'),
                    h('span', { className: 'nst-dot', 'aria-hidden': 'true' }, '·'),
                    h('span', null, rp || '平台未填写'),
                    h('span', { className: 'nst-dot', 'aria-hidden': 'true' }, '·'),
                    h('span', { className: 'nst-ref-counts' }, '卖点 ' + sp + ' 条 / 要点 ' + tk + ' 条')));
              })),
          h('section', { className: 'nst-up-block', 'aria-label': '上传平台' },
            h('div', { className: 'nst-block-head' },
              h('span', { className: 'nst-block-label nst-block-label-up' }, h(Icon, { name: 'cloud', size: 14 }), '上传平台'),
              h('span', { className: 'nst-block-count' }, ups.length ? ups.length + ' 项计划' : '尚未安排')),
            ups.length === 0
              ? h('p', { className: 'nst-inline-empty' }, '还没有安排发布计划。')
              : h('div', { className: 'nst-up-list' }, ups.map((u, i) => {
                const pn = str(u && u.platformName) || str(u && u.platformId) || '未选择平台';
                const sm = UPLOAD_STATUS[u && u.status] || { label: str(u && u.status) || '计划发布', tone: 'neutral' };
                const rm = ROLE_META[u && u.role] || ROLE_META.primary;
                return h('span', { className: 'nst-up-chip', key: i },
                  h('span', { className: 'nst-up-platform' }, h(Icon, { name: 'cloud', size: 13 }), pn),
                  h('span', { className: 'nst-up-dot', 'aria-hidden': 'true' }, '·'),
                  h('span', { className: 'nst-up-state', 'data-tone': sm.tone }, sm.label),
                  h('span', { className: 'nst-up-dot', 'aria-hidden': 'true' }, '·'),
                  h('span', { className: 'nst-up-role', 'data-role': (u && u.role) === 'secondary' ? 'secondary' : 'primary' }, rm.label));
              })))),
        h('div', { className: 'nst-card-sched', 'aria-label': '更新计划摘要' },
          h('span', { className: 'nst-card-sched-chip', 'data-kind': 'write', 'data-on': schedBadges.writeOn ? '1' : '0' },
            h(Icon, { name: 'pen', size: 11 }), h('span', null, '写作：' + schedBadges.write)),
          h('span', { className: 'nst-card-sched-chip', 'data-kind': 'upload', 'data-on': schedBadges.uploadOn ? '1' : '0' },
            h(Icon, { name: 'cloud', size: 11 }), h('span', null, '上传：' + schedBadges.upload))),
        h('div', { className: 'nst-card-foot' },
          h('span', { className: 'nst-updated' }, updated ? '更新于 ' + updated : '尚无更新记录'),
          h('button', {
            type: 'button',
            className: 'nst-link-btn',
            'aria-label': '查看《' + title + '》详情',
            onClick: (e) => { e.stopPropagation(); props.onOpen(book.id); },
          }, '查看详情', h(Icon, { name: 'arrowRight', size: 14 }))));
    }

    function ShelfView(props) {
      const books = props.books;
      const refCount = books.reduce((n, b) => n + asArray(b.referenceBooks).length, 0);
      const upCount = books.reduce((n, b) => n + asArray(b.uploadPlatforms).length, 0);
      return h('section', { 'aria-labelledby': 'nst-sec-shelf' },
        h('div', { className: 'nst-shelf-head' },
          h('div', null,
            h('h2', { className: 'nst-section-title', id: 'nst-sec-shelf' }, '作品书架'),
            h('p', { className: 'nst-section-sub' }, books.length
              ? '共 ' + books.length + ' 部作品 · ' + refCount + ' 部参考母本 · ' + upCount + ' 项上传计划'
              : '每一部作品，都会在这里留下一份可追溯的档案。'))),
        books.length === 0
          ? h('div', { className: 'nst-empty' },
            h('div', { className: 'nst-empty-art', 'aria-hidden': 'true' },
              h('span', { className: 'nst-empty-ring' }),
              h(Icon, { name: 'bookOpen', size: 34, strokeWidth: 1.5 })),
            h('h3', { className: 'nst-empty-title' }, '书架还是空的'),
            h('p', { className: 'nst-empty-text' },
              '把作品放入 ', h('code', { className: 'nst-code' }, 'novel-team/projects/<id>/'), ' 后点击「重新读取」，工坊会自动为它建立档案。新的故事，正在路上。'),
            h('div', { className: 'nst-empty-actions' },
              h('button', { type: 'button', className: 'nst-btn nst-btn-primary', onClick: props.onRefresh, disabled: !!props.refreshing },
                h(Icon, { name: 'refresh', size: 15, className: props.refreshing ? 'nst-spin' : '' }),
                props.refreshing ? '读取中…' : '重新读取')))
          : h('div', { className: 'nst-shelf' }, books.map((b, i) => h(BookCard, { key: b.id, book: b, index: i, onOpen: props.onOpen }))));
    }

    function LoadingView() {
      const cards = [0, 1, 2];
      return h('div', { className: 'nst-loading', role: 'status', 'aria-live': 'polite' },
        h('p', { className: 'nst-loading-text' }, h(Spinner), '正在读取工坊数据…'),
        h('div', { className: 'nst-shelf', 'aria-hidden': 'true' }, cards.map((i) => h('div', { className: 'nst-skel-card', key: i },
          h('div', { className: 'nst-skel-row' },
            h('div', { className: 'nst-skel nst-skel-cover' }),
            h('div', { className: 'nst-skel-lines' },
              h('div', { className: 'nst-skel nst-skel-line', style: { width: '42%' } }),
              h('div', { className: 'nst-skel nst-skel-line', style: { width: '86%', height: '22px' } }),
              h('div', { className: 'nst-skel nst-skel-line', style: { width: '58%' } }),
              h('div', { className: 'nst-skel nst-skel-line', style: { width: '72%' } }))),
          h('div', { className: 'nst-skel nst-skel-block' }),
          h('div', { className: 'nst-skel-lines nst-skel-lines-row' },
            h('div', { className: 'nst-skel nst-skel-chip' }),
            h('div', { className: 'nst-skel nst-skel-chip', style: { width: '130px' } }))))));
    }

    // =====================================================================
    // 6. 详情页的可编辑条目卡
    // =====================================================================
    function RefItemCard(props) {
      const p = props.bookId + '-ref-' + props.index;
      const item = props.item;
      const change = (key) => (e) => props.onChange(key, e.target.value);
      const urlWarn = urlWarning(item.url);
      return h('article', { className: 'nst-item-card', 'data-kind': 'ref', 'data-error': props.titleError ? '1' : undefined },
        h('div', { className: 'nst-item-head' },
          h('span', { className: 'nst-item-tag nst-item-tag-ref' }, '母本 ', h('b', null, pad2(props.index + 1))),
          props.confirming
            ? h(ConfirmInline, {
              text: '确定移除这部参考母本？保存后生效。',
              confirmLabel: '确认移除',
              disabled: props.disabled,
              onCancel: props.onCancelRemove,
              onConfirm: props.onConfirmRemove,
            })
            : h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-danger-ghost', onClick: props.onAskRemove, disabled: props.disabled },
              h(Icon, { name: 'trash', size: 14 }), '移除')),
        h('div', { className: 'nst-grid-2' },
          h(Field, { id: p + '-title', label: '书名', required: true, span: true, error: props.titleError },
            h(TextInput, {
              id: p + '-title', value: item.title, onChange: change('title'),
              placeholder: '参考书名（不带书名号）', maxLength: 120, autoComplete: 'off',
              invalid: !!props.titleError,
              'aria-describedby': props.titleError ? p + '-title-err' : undefined,
            })),
          h(Field, { id: p + '-author', label: '作者' },
            h(TextInput, { id: p + '-author', value: item.author, onChange: change('author'), placeholder: '作者名', maxLength: 80, autoComplete: 'off' })),
          h(Field, { id: p + '-platform', label: '平台' },
            h(TextInput, { id: p + '-platform', value: item.platformName, onChange: change('platformName'), placeholder: '例如：番茄小说', maxLength: 60, autoComplete: 'off' })),
          h(Field, { id: p + '-url', label: '链接', span: true, hint: '选填', tone: 'warn', error: urlWarn },
            h(TextInput, {
              id: p + '-url', value: item.url, onChange: change('url'), placeholder: 'https://…', inputMode: 'url',
              maxLength: 2048, autoComplete: 'off', 'aria-describedby': urlWarn ? p + '-url-err' : undefined,
            })),
          h(Field, { id: p + '-selling', label: '母本卖点', hint: '每行一条，最多 20 条、每条 300 字内', span: true, error: props.sellingError },
            h(TextArea, {
              id: p + '-selling', rows: 3, value: item.sellingPoints, onChange: change('sellingPoints'),
              placeholder: '每行一条：公开简介里的钩子、榜单表现、题材组合…',
              invalid: !!props.sellingError, 'aria-describedby': props.sellingError ? p + '-selling-err' : undefined,
            })),
          h(Field, { id: p + '-takeaways', label: '学习要点', hint: '每行一条，最多 20 条、每条 300 字内', span: true, error: props.takeawayError },
            h(TextArea, {
              id: p + '-takeaways', rows: 3, value: item.takeaways, onChange: change('takeaways'),
              placeholder: '每行一条：只迁移哪些抽象方法，明确不复用哪些内容…',
              invalid: !!props.takeawayError, 'aria-describedby': props.takeawayError ? p + '-takeaways-err' : undefined,
            })),
          h(Field, { id: p + '-similarity', label: '相似度 / 原创隔离说明', span: true },
            h(TextInput, { id: p + '-similarity', value: item.similarity, onChange: change('similarity'), placeholder: '例如：低 / 抽象层：仅迁移题材引擎，不做同题仿写', maxLength: 200, autoComplete: 'off' })),
          h(Field, { id: p + '-isolation', label: '隔离状态' },
            h(TextInput, { id: p + '-isolation', value: item.isolationStatus, onChange: change('isolationStatus'), placeholder: '例如：原创隔离已声明', maxLength: 120, list: 'nst-isolation-options', autoComplete: 'off' })),
          h(Field, { id: p + '-date', label: '证据日期', hint: 'YYYY-MM-DD' },
            h(TextInput, { id: p + '-date', value: item.evidenceDate, onChange: change('evidenceDate'), placeholder: '2026-12-20', maxLength: 10, inputMode: 'numeric', autoComplete: 'off' })),
          h(Field, { id: p + '-source', label: '来源', span: true },
            h(TextInput, { id: p + '-source', value: item.source, onChange: change('source'), placeholder: '例如：research/reference-notes.md', maxLength: 200, autoComplete: 'off' }))));
    }

    function UploadItemCard(props) {
      const p = props.bookId + '-up-' + props.index;
      const item = props.item;
      const platforms = props.platforms || [];
      const platformOptions = platforms.map((x) => ({ value: x.id, label: x.name || x.id }));
      if (item.platformId && !platforms.some((x) => x.id === item.platformId)) {
        platformOptions.push({ value: item.platformId, label: (item.platformName || item.platformId) + '（当前目录未收录）' });
      }
      if (!platformOptions.length) platformOptions.push({ value: '', label: '暂无可用平台' });
      const urlWarn = urlWarning(item.url);
      return h('article', { className: 'nst-item-card', 'data-kind': 'platform' },
        h('div', { className: 'nst-item-head' },
          h('span', { className: 'nst-item-tag nst-item-tag-platform' }, '平台 ', h('b', null, pad2(props.index + 1))),
          props.confirming
            ? h(ConfirmInline, {
              text: '确定移除这项发布计划？保存后生效。',
              confirmLabel: '确认移除',
              disabled: props.disabled,
              onCancel: props.onCancelRemove,
              onConfirm: props.onConfirmRemove,
            })
            : h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-danger-ghost', onClick: props.onAskRemove, disabled: props.disabled },
              h(Icon, { name: 'trash', size: 14 }), '移除')),
        h('div', { className: 'nst-grid-2' },
          h(Field, { id: p + '-platform', label: '平台' },
            h(Select, {
              id: p + '-platform', value: item.platformId || '', options: platformOptions,
              disabled: !platforms.length, onChange: (v) => props.onChange('__platform', v),
            })),
          h(Field, { id: p + '-role', label: '发布角色' },
            h(Select, { id: p + '-role', value: item.role, options: ROLE_OPTIONS, onChange: (v) => props.onChange('role', v) })),
          h(Field, { id: p + '-status', label: '发布状态' },
            h(Select, { id: p + '-status', value: item.status, options: UPLOAD_OPTIONS, onChange: (v) => props.onChange('status', v) })),
          h(Field, { id: p + '-bookid', label: '平台书目 ID', hint: '选填' },
            h(TextInput, { id: p + '-bookid', value: item.bookId, onChange: (e) => props.onChange('bookId', e.target.value), placeholder: '发布后由平台生成的书目 ID', maxLength: 120, autoComplete: 'off' }))),
        h(Field, { id: p + '-url', label: '书目链接', hint: '选填', tone: 'warn', error: urlWarn },
          h(TextInput, {
            id: p + '-url', value: item.url, onChange: (e) => props.onChange('url', e.target.value), placeholder: 'https://…', inputMode: 'url',
            maxLength: 2048, autoComplete: 'off', 'aria-describedby': urlWarn ? p + '-url-err' : undefined,
          })),
        h('div', { className: 'nst-toggle-row' },
          h(Toggle, { id: p + '-login', checked: !!item.loginRequired, onChange: (v) => props.onChange('loginRequired', v), label: '需要登录后发布', disabled: props.disabled }),
          h('span', { className: 'nst-toggle-hint' }, '仅作计划提醒，工坊不会自动登录或上传。')));
    }
    // 更新计划区域：两张并排子卡（新章写作 / 上传发布）；受控组件，修改后把完整 schedule 草稿回传给 BookDetail。
    // 诚实声明：仅保存排期，不执行任何定时任务。时间 / 星期行内实时校验，同时 compileDraft 也会生成 issues 阻止保存。
    function ScheduleSection(props) {
      const disabled = !!props.disabled;
      const errFor = typeof props.errFor === 'function' ? props.errFor : function () { return ''; };
      const s = normalizeSchedule(props.schedule);
      const w = s.write;
      const u = s.upload;
      const [hint, setHint] = useState('');
      const commit = (next) => { if (typeof props.onChange === 'function') props.onChange(normalizeSchedule(next)); };
      const setWrite = (patch) => { setHint(''); commit(Object.assign({}, s, { write: Object.assign({}, w, patch) })); };
      const setUpload = (patch) => { setHint(''); commit(Object.assign({}, s, { upload: Object.assign({}, u, patch) })); };

      // 取消最后一天：不改变草稿，给出提示（至少保留 1 天）。
      const toggleDay = (which, day) => {
        const src = which === 'write' ? w.days : u.days;
        const on = src.indexOf(day) >= 0;
        if (on && src.length <= 1) {
          setHint((which === 'write' ? '写作计划' : '上传计划') + '至少保留 1 天；如需全部取消，请先关闭上方的启用开关。');
          return;
        }
        const next = cleanScheduleDays(on ? src.filter((d) => d !== day) : src.concat([day]), []);
        if (which === 'write') setWrite({ days: next }); else setUpload({ days: next });
      };
      const applyPreset = (which, kind) => {
        const days = schedulePresetDays(kind);
        if (which === 'write') setWrite({ days: days }); else setUpload({ days: days });
      };

      // 行内实时校验（不必等点击保存）：time 必填且为 HH:MM(24h)；days 至少 1 天（上传仅在按计划时间上传时要求）。
      const liveWTime = !w.time ? '请填写「新章写作」的时间（HH:MM，24 小时制，例如 09:00）。' : (!SCHEDULE_TIME_RE.test(w.time) ? '「新章写作」时间格式不正确，请使用 HH:MM（24 小时制，例如 09:00）。' : '');
      const liveWDays = w.days.length === 0 ? '「新章写作」至少需要选择 1 天（周一到周日）。' : '';
      const liveUTime = !u.time ? '请填写「上传发布」的时间（HH:MM，24 小时制，例如 21:00）。' : (!SCHEDULE_TIME_RE.test(u.time) ? '「上传发布」时间格式不正确，请使用 HH:MM（24 小时制，例如 21:00）。' : '');
      const liveUDays = (u.mode === 'scheduled' && u.days.length === 0) ? '「上传发布」至少需要选择 1 天（周一到周日）。' : '';
      const wTimeShown = liveWTime || errFor('schedule-write-time');
      const uTimeShown = liveUTime || errFor('schedule-upload-time');
      const wDaysShown = liveWDays || errFor('schedule-write-days');
      const uDaysShown = liveUDays || errFor('schedule-upload-days');

      const renderSwitch = (which, checked, label) => h('label', { className: 'nst-sched-switch', htmlFor: 'nst-sched-' + which + '-enabled' },
        h('input', {
          id: 'nst-sched-' + which + '-enabled', type: 'checkbox', role: 'switch', className: 'nst-sched-switch-input',
          checked: checked === true, 'aria-checked': checked === true ? 'true' : 'false', 'aria-label': label, disabled: disabled,
          onChange: (e) => { const v = !!e.target.checked; if (which === 'write') setWrite({ enabled: v }); else setUpload({ enabled: v }); },
        }),
        h('span', { className: 'nst-sched-switch-track', 'aria-hidden': 'true' }, h('span', { className: 'nst-sched-switch-thumb' })),
        h('span', { className: 'nst-sched-switch-text' }, label));

      const renderDays = (which) => {
        const isW = which === 'write';
        const sel = isW ? w.days : u.days;
        const planOn = isW ? w.enabled : (u.enabled && u.mode === 'scheduled');
        const base = 'nst-sched-' + which;
        const errText = isW ? wDaysShown : uDaysShown;
        return h('div', { className: 'nst-sched-field' },
          h('div', { className: 'nst-sched-field-head' },
            h('span', { className: 'nst-sched-label', id: base + '-days-label' }, isW ? '写作日' : '上传日'),
            h('div', { className: 'nst-sched-presets', role: 'group', 'aria-label': (isW ? '写作日' : '上传日') + '快捷选择' },
              SCHEDULE_PRESETS.map((p) => {
                const pd = schedulePresetDays(p.key);
                const active = sel.length === pd.length && pd.every((d) => sel.indexOf(d) >= 0);
                return h('button', {
                  type: 'button', key: p.key, id: base + '-preset-' + p.key, className: 'nst-sched-preset',
                  disabled: disabled || !planOn, 'data-on': active ? '1' : '0',
                  onClick: () => applyPreset(which, p.key),
                }, p.label);
              })),
          ),
          h('div', { className: 'nst-sched-days', role: 'group', 'aria-labelledby': base + '-days-label' },
            SCHEDULE_WEEK.map((d) => {
              const on = sel.indexOf(d) >= 0;
              return h('button', {
                type: 'button', key: d, id: base + '-day-' + d, className: 'nst-sched-day',
                'data-on': on ? '1' : '0', 'aria-pressed': on ? 'true' : 'false',
                'aria-label': SCHEDULE_DAY_LABEL[d] + (on ? '（已选）' : ''),
                disabled: disabled || !planOn,
                onClick: () => toggleDay(which, d),
              }, SCHEDULE_DAY_LABEL[d]);
            })),
          errText ? h('p', { className: 'nst-sched-err', role: 'alert', id: base + '-days-err' }, h(Icon, { name: 'alert', size: 13 }), h('span', null, errText)) : null);
      };

      const renderTime = (which) => {
        const isW = which === 'write';
        const val = isW ? w.time : u.time;
        const errText = isW ? wTimeShown : uTimeShown;
        const planOn = isW ? w.enabled : (u.enabled && u.mode === 'scheduled');
        const id = 'nst-sched-' + which + '-time';
        return h('div', { className: 'nst-sched-field nst-sched-timefield' },
          h('label', { className: 'nst-sched-label', htmlFor: id }, isW ? '写作时间' : '上传时间'),
          h('div', { className: 'nst-sched-timerow' },
            h('input', {
              id: id, type: 'time', className: 'nst-sched-time', value: val, step: 60, required: true, autoComplete: 'off',
              disabled: disabled || !planOn,
              'aria-invalid': errText ? 'true' : undefined,
              'aria-describedby': errText ? id + '-err' : undefined,
              onChange: (e) => { const v = e.target.value; if (isW) setWrite({ time: v }); else setUpload({ time: v }); },
            }),
            h('span', { className: 'nst-sched-timezone' }, '北京时间 · 24 小时制（HH:MM）')),
          errText ? h('p', { className: 'nst-sched-err', role: 'alert', id: id + '-err' }, h(Icon, { name: 'alert', size: 13 }), h('span', null, errText)) : null);
      };

      const writeCard = h('div', { className: 'nst-sched-card', 'data-kind': 'write', 'data-enabled': w.enabled ? '1' : '0', role: 'group', 'aria-labelledby': 'nst-sched-write-title' },
        h('div', { className: 'nst-sched-card-head' },
          h('div', { className: 'nst-sched-card-titlewrap' },
            h('span', { className: 'nst-sched-card-ico' }, h(Icon, { name: 'pen', size: 16 })),
            h('div', null,
              h('h4', { className: 'nst-sched-card-title', id: 'nst-sched-write-title' }, '新章写作'),
              h('p', { className: 'nst-sched-card-sub' }, '设置每周哪几天、什么时间写新章'))),
          renderSwitch('write', w.enabled, '启用写作计划')),
        h('div', { className: 'nst-sched-fields', 'data-disabled': w.enabled ? undefined : '1' },
          renderDays('write'),
          renderTime('write')),
        h('div', { className: 'nst-sched-summary', 'data-on': w.enabled ? '1' : '0', 'data-kind': 'write', id: 'nst-sched-write-summary' },
          h(Icon, { name: w.enabled ? 'clock' : 'info', size: 13 }),
          h('span', null, scheduleWriteSummary(s))));

      const uploadCard = h('div', { className: 'nst-sched-card', 'data-kind': 'upload', 'data-enabled': u.enabled ? '1' : '0', role: 'group', 'aria-labelledby': 'nst-sched-upload-title' },
        h('div', { className: 'nst-sched-card-head' },
          h('div', { className: 'nst-sched-card-titlewrap' },
            h('span', { className: 'nst-sched-card-ico', 'data-tone': 'amber' }, h(Icon, { name: 'cloud', size: 16 })),
            h('div', null,
              h('h4', { className: 'nst-sched-card-title', id: 'nst-sched-upload-title' }, '上传发布'),
              h('p', { className: 'nst-sched-card-sub' }, '设置每周哪几天、什么时间上传，或在新章定稿后上传'))),
          renderSwitch('upload', u.enabled, '启用上传计划')),
        h('div', { className: 'nst-sched-fields', 'data-disabled': u.enabled ? undefined : '1' },
          h('div', { className: 'nst-sched-field' },
            h('span', { className: 'nst-sched-label', id: 'nst-sched-upload-mode-label' }, '上传方式'),
            h('div', { className: 'nst-sched-modes', role: 'radiogroup', 'aria-labelledby': 'nst-sched-upload-mode-label' },
              h('button', {
                type: 'button', role: 'radio', id: 'nst-sched-upload-mode-scheduled', className: 'nst-sched-mode',
                'aria-checked': u.mode === 'scheduled' ? 'true' : 'false', 'data-on': u.mode === 'scheduled' ? '1' : '0',
                disabled: disabled || !u.enabled, onClick: () => setUpload({ mode: 'scheduled' }),
              }, h(Icon, { name: 'clock', size: 13 }), '按计划时间上传'),
              h('button', {
                type: 'button', role: 'radio', id: 'nst-sched-upload-mode-after_write', className: 'nst-sched-mode',
                'aria-checked': u.mode === 'after_write' ? 'true' : 'false', 'data-on': u.mode === 'after_write' ? '1' : '0',
                disabled: disabled || !u.enabled, onClick: () => setUpload({ mode: 'after_write' }),
              }, h(Icon, { name: 'pen', size: 13 }), '新章定稿后上传'))),
          u.mode === 'scheduled'
            ? h('div', { className: 'nst-sched-scheduled' }, renderDays('upload'), renderTime('upload'))
            : h('div', { className: 'nst-sched-afterbox' },
              h('p', { className: 'nst-sched-afterhint', id: 'nst-sched-upload-after-hint' }, h(Icon, { name: 'info', size: 13 }), h('span', null, '新章定稿后触发上传排期')),
              h('p', { className: 'nst-sched-aftersub' }, '切换到「按计划时间上传」可设置星期与上传时间；选择此项时星期与时间不参与排期。'),
              uTimeShown ? h('p', { className: 'nst-sched-err', role: 'alert', id: 'nst-sched-upload-time-err' }, h(Icon, { name: 'alert', size: 13 }), h('span', null, uTimeShown)) : null)),
        h('div', { className: 'nst-sched-summary', 'data-on': u.enabled ? '1' : '0', 'data-kind': 'upload', id: 'nst-sched-upload-summary' },
          h(Icon, { name: u.enabled ? 'clock' : 'info', size: 13 }),
          h('span', null, scheduleUploadSummary(s))));

      return h('section', { className: 'nst-panel nst-sched', 'aria-labelledby': 'nst-sched-title' },
        h('div', { className: 'nst-panel-head' },
          h('div', null,
            h('h3', { className: 'nst-panel-title', id: 'nst-sched-title' },
              h('span', { className: 'nst-panel-ico' }, h(Icon, { name: 'clock', size: 16 })), '更新计划'),
            h('p', { className: 'nst-panel-sub' }, '设置这本书什么时候写新章、什么时候上传。以下为北京时间（Asia/Shanghai）。'))),
        h(Alert, {
          tone: 'warn', icon: 'info', className: 'nst-sched-honest', title: '仅保存排期，尚未定时执行',
          text: '当前版本仅保存你的排期设置，工坊尚未接入后台定时执行器，不会自动写章或自动上传。',
        }),
        hint ? h('p', { className: 'nst-sched-hint', role: 'status', 'aria-live': 'polite' }, h(Icon, { name: 'info', size: 13 }), h('span', null, hint)) : null,
        h('div', { className: 'nst-sched-grid' }, writeCard, uploadCard));
    }

    // 平台对齐标签组编辑器：受控 chips + 输入框 + 添加/移除；上限、30 字、重复项在前端即时拦截并提示。
    // onChange 回传新的字符串数组（只包含已确认加入的标签）；输入框内的未提交文字只存在于本组件内部状态。
    function TagGroupEditor(props) {
      const tags = asArray(props.tags);
      const max = props.max;
      const disabled = !!props.disabled;
      const error = props.error || '';
      const inputId = props.id + '-input';
      const [text, setText] = useState('');
      const [hint, setHint] = useState('');
      const atLimit = tags.length >= max;
      const addTag = () => {
        if (disabled) return;
        if (atLimit) { setHint('最多添加 ' + max + ' 项，请先移除不需要的标签。'); return; }
        const v = str(text).trim();
        if (!v) { setHint('请输入标签内容后再添加。'); return; }
        if (charLen(v) > PLATFORM_TAG_LEN) { setHint('单个标签最多 30 个字符，请精简后再添加。'); return; }
        if (tags.indexOf(v) >= 0) { setHint('标签「' + v + '」已存在，无需重复添加。'); return; }
        setHint('');
        setText('');
        props.onChange(tags.concat([v]));
      };
      const removeTag = (tag) => {
        if (disabled) return;
        setHint('');
        props.onChange(tags.filter((t) => t !== tag));
      };
      const msg = error || hint;
      return h('div', { className: 'nst-taggroup', 'data-group': props.id, 'data-error': error ? '1' : undefined, 'data-full': atLimit ? '1' : undefined },
        h('div', { className: 'nst-taggroup-head' },
          h('label', { className: 'nst-taggroup-label', htmlFor: inputId }, props.label),
          h('span', { className: 'nst-taggroup-count', id: props.id + '-count' }, tags.length + ' / ' + max)),
        h('div', { className: 'nst-taggroup-inputrow' },
          h('input', {
            id: inputId, type: 'text', className: 'nst-input nst-taggroup-input', value: text,
            placeholder: atLimit ? ('已达上限 ' + max + ' 项') : (props.placeholder || ('输入' + props.label + '标签后点击添加')),
            maxLength: PLATFORM_TAG_LEN, autoComplete: 'off', disabled: disabled || atLimit,
            'aria-invalid': error ? 'true' : undefined, 'aria-describedby': msg ? props.id + '-msg' : undefined,
            onChange: (e) => { setText(e.target.value); if (hint) setHint(''); },
            onKeyDown: (e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } },
          }),
          h('button', {
            type: 'button', id: props.id + '-add', className: 'nst-btn nst-btn-sm nst-btn-ghost nst-taggroup-add',
            disabled: disabled || atLimit || !str(text).trim(), onClick: addTag,
          }, h(Icon, { name: 'plus', size: 13 }), '添加')),
        h('div', { className: 'nst-taggroup-chips', role: 'list', 'aria-label': props.label + '已添加标签' },
          tags.length
            ? tags.map((t) => h('span', { className: 'nst-tag-chip', key: t, role: 'listitem' },
              h('span', { className: 'nst-tag-hash', 'aria-hidden': 'true' }, '#'),
              t,
              h('button', {
                type: 'button', className: 'nst-tag-x', 'aria-label': '移除标签 ' + t, title: '移除标签', disabled: disabled,
                onClick: () => removeTag(t),
              }, h(Icon, { name: 'x', size: 11, strokeWidth: 2.2 }))))
            : h('span', { className: 'nst-tags-empty' }, '尚未添加' + props.label + '（选填）')),
        msg ? h('p', { className: error ? 'nst-field-error nst-taggroup-msg' : 'nst-taggroup-msg', id: props.id + '-msg', role: hint && !error ? 'status' : undefined }, msg) : null);
    }

    // =====================================================================
    // 7. 作品详情（受控表单；draft 由 StudioPanel 持有以支持未保存拦截）
    // =====================================================================
    function BookDetail(props) {
      const book = props.book;
      const platforms = props.platforms || [];
      const draft = props.draft;
      const issues = props.issues || [];
      const showErrors = props.showErrors;
      const dirty = props.dirty;
      const saving = props.saving;
      const setDraft = props.setDraft;
      const [confirm, setConfirm] = useState(null);
      const titleRef = useRef(null);
      // 创作档案 / 拆书档案：与作品信息各自独立的本地草稿；仅在切到「创作档案」时首次 GET 懒加载。
      const [detailView, setDetailView] = useState('info');
      const [archStatus, setArchStatus] = useState('idle'); // idle | loading | ready | error
      const [archError, setArchError] = useState('');
      const [archErrorStatus, setArchErrorStatus] = useState(0);
      const [archSections, setArchSections] = useState(null); // 已保存基线
      const [archDraft, setArchDraft] = useState(null); // 可编辑草稿（8 个 section 字符串）
      const [archSeeded, setArchSeeded] = useState(false);
      const [archUpdatedAt, setArchUpdatedAt] = useState('');
      const [archSavedAt, setArchSavedAt] = useState(null);
      const [archSaving, setArchSaving] = useState(false);
      const [archSection, setArchSection] = useState('worldview');
      const [archNotice, setArchNotice] = useState('');
      const [archPending, setArchPending] = useState(null); // 'info' 表示正在确认是否放弃档案草稿切回作品信息
      const mountedRef = useRef(true);
      const bid = safeId(book.id);
      const title = str(book.title).trim() || '未命名作品';
      const statusMeta = BOOK_STATUS[book.status] || { label: str(book.status) || '试写', tone: 'neutral' };

      const issueMap = useMemo(() => {
        const m = {};
        issues.forEach((it) => { if (!m[it.key]) m[it.key] = it.message; });
        return m;
      }, [issues]);
      const errFor = (key) => (showErrors && issueMap[key]) ? issueMap[key] : '';
      const liveErr = (key) => issueMap[key] || '';
      const tagPreview = parseTags(draft.tagsText);

      useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
          if (typeof props.onArchiveDirtyChange === 'function') props.onArchiveDirtyChange(false);
        };
      }, []);
      const archDirty = !!(archDraft && archSections && !sameArchiveSections(archDraft, archSections));
      useEffect(() => {
        if (typeof props.onArchiveDirtyChange === 'function') props.onArchiveDirtyChange(detailView === 'archive' && archDirty);
      }, [detailView, archDirty]);

      useEffect(() => {
        const el = titleRef.current;
        if (el && el.focus) {
          try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
      }, [book.id]);

      const setField = (key, value) => setDraft((d) => (d ? Object.assign({}, d, { [key]: value }) : d));
      // ---- 平台对齐字段编辑：主角两槽、阅读标签 / 内容标签对象（值均为字符串或字符串数组） ----
      const setProtagonist = (index, value) => setDraft((d) => {
        if (!d) return d;
        const arr = normalizeProtagonists(d.protagonists);
        arr[index] = value;
        return Object.assign({}, d, { protagonists: arr });
      });
      const setTagField = (bucket, group, value) => setDraft((d) => {
        if (!d) return d;
        const cur = (d[bucket] && typeof d[bucket] === 'object') ? d[bucket] : {};
        return Object.assign({}, d, { [bucket]: Object.assign({}, cur, { [group]: value }) });
      });

      // ---- 创作档案：懒加载、切换、编辑、保存 ----
      const loadArchive = async () => {
        setArchStatus('loading');
        setArchError('');
        setArchErrorStatus(0);
        setArchNotice('');
        try {
          const res = await getJson('/books/archive?id=' + encodeURIComponent(book.id));
          if (!mountedRef.current) return;
          const rawArch = (res && res.archive && typeof res.archive === 'object') ? res.archive : {};
          const secs = archiveSectionsFrom(rawArch.sections);
          setArchSections(secs);
          setArchDraft(archiveSectionsFrom(secs));
          setArchSeeded(res && res.seeded === true);
          setArchUpdatedAt(str(rawArch.updatedAt));
          setArchSavedAt(null);
          setArchStatus('ready');
        } catch (err) {
          if (!mountedRef.current) return;
          setArchStatus('error');
          setArchError(friendlyError(err));
          setArchErrorStatus(Number(err && err.status) || 0);
        }
      };

      const selectDetailView = (target) => {
        if (target === detailView) return;
        if (target === 'archive') {
          setArchPending(null);
          setDetailView('archive');
          if (archStatus === 'idle') loadArchive();
          return;
        }
        if (archSaving) { setArchNotice('正在保存档案，请稍候…'); return; }
        if (archDirty) { setArchPending('info'); return; }
        setArchPending(null);
        setArchNotice('');
        setDetailView('info');
      };

      const onSubTabKeyDown = (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        selectDetailView(detailView === 'info' ? 'archive' : 'info');
      };

      const setArchiveSectionText = (key, value) => setArchDraft((d) => (d ? Object.assign({}, d, { [key]: value }) : d));

      const resetArchiveDraft = () => {
        if (!archSections || !archDraft || archSaving) return;
        setArchDraft(archiveSectionsFrom(archSections));
        setArchNotice('已还原为上次保存的档案内容');
      };

      const saveArchive = async () => {
        if (archSaving || !archDraft || !archSections || archStatus !== 'ready') return;
        const changed = {};
        ARCHIVE_KEYS.forEach((k) => {
          if (str(archDraft[k]) !== str(archSections[k])) changed[k] = str(archDraft[k]);
        });
        if (!Object.keys(changed).length) return;
        setArchSaving(true);
        setArchError('');
        setArchErrorStatus(0);
        setArchNotice('');
        try {
          const res = await postJson('/books/archive/save', { id: book.id, sections: changed });
          if (!mountedRef.current) return;
          const rawArch = (res && res.archive && typeof res.archive === 'object') ? res.archive : {};
          const rawSecs = (rawArch.sections && typeof rawArch.sections === 'object') ? rawArch.sections : null;
          const nextSecs = {};
          ARCHIVE_KEYS.forEach((kk) => {
            if (rawSecs && Object.prototype.hasOwnProperty.call(rawSecs, kk) && typeof rawSecs[kk] === 'string') nextSecs[kk] = rawSecs[kk];
            else if (Object.prototype.hasOwnProperty.call(changed, kk)) nextSecs[kk] = changed[kk];
            else nextSecs[kk] = str(archDraft[kk]);
          });
          setArchSections(nextSecs);
          setArchDraft(archiveSectionsFrom(nextSecs));
          setArchSeeded(false);
          setArchUpdatedAt(str(rawArch.updatedAt) || new Date().toISOString());
          setArchSavedAt(new Date());
          setArchError('');
          setArchNotice('档案已保存 · ' + formatClock(new Date()));
        } catch (err) {
          if (mountedRef.current) {
            setArchError(friendlyError(err));
            setArchErrorStatus(Number(err && err.status) || 0);
          }
        } finally {
          if (mountedRef.current) setArchSaving(false);
        }
      };

      const patchRef = (index, key, value) => setDraft((d) => {
        if (!d) return d;
        return Object.assign({}, d, { referenceBooks: d.referenceBooks.map((r, i) => (i === index ? Object.assign({}, r, { [key]: value }) : r)) });
      });
      const addRef = () => {
        setConfirm(null);
        setDraft((d) => (d ? Object.assign({}, d, { referenceBooks: d.referenceBooks.concat([emptyRef()]) }) : d));
      };
      const removeRef = (index) => {
        setConfirm(null);
        setDraft((d) => (d ? Object.assign({}, d, { referenceBooks: d.referenceBooks.filter((r, i) => i !== index) }) : d));
      };
      const patchUp = (index, key, value) => setDraft((d) => {
        if (!d) return d;
        return Object.assign({}, d, {
          uploadPlatforms: d.uploadPlatforms.map((u, i) => {
            if (i !== index) return u;
            if (key === '__platform') {
              const plat = platforms.find((x) => x.id === value);
              return Object.assign({}, u, { platformId: value, platformName: plat ? plat.name : u.platformName });
            }
            const next = {};
            next[key] = value;
            return Object.assign({}, u, next);
          }),
        });
      });
      const addPlatform = () => {
        setConfirm(null);
        setDraft((d) => {
          if (!d || !platforms.length) return d;
          const used = {};
          d.uploadPlatforms.forEach((u) => { used[u.platformId] = true; });
          // 后端约束：同一 platformId 只能登记一条发布计划，因此只添加尚未出现的平台。
          const fresh = platforms.find((p) => !used[p.id]);
          if (!fresh) return d;
          const item = {
            platformId: fresh.id,
            platformName: fresh.name || fresh.id,
            role: 'primary',
            status: 'planned',
            bookId: '',
            url: '',
            loginRequired: true,
          };
          return Object.assign({}, d, { uploadPlatforms: d.uploadPlatforms.concat([item]) });
        });
      };
      const removeUp = (index) => {
        setConfirm(null);
        setDraft((d) => (d ? Object.assign({}, d, { uploadPlatforms: d.uploadPlatforms.filter((u, i) => i !== index) }) : d));
      };
      const removeTag = (tag) => setField('tagsText', parseTags(draft.tagsText).filter((t) => t !== tag).join('、'));

      const chaptersErr = errFor('chapters');
      const wcErr = errFor('wordCount');
      const tagsErr = errFor('tags');
      const refs = draft.referenceBooks;
      const ups = draft.uploadPlatforms;
      const savingNow = !!saving;
      const usedPlatformIds = {};
      ups.forEach((u) => { usedPlatformIds[u.platformId] = true; });
      const unusedPlatforms = platforms.filter((p) => !usedPlatformIds[p.id]);
      const canAddPlatform = platforms.length > 0 && unusedPlatforms.length > 0 && ups.length < 20;
      // 平台对齐字段渲染用防御式读取（旧草稿 / 异常数据不崩）。
      const rTags = (draft.readingTags && typeof draft.readingTags === 'object') ? draft.readingTags : { main: '', theme: [], role: [], plot: [] };
      const cTags = (draft.contentTags && typeof draft.contentTags === 'object') ? draft.contentTags : { plot: [], emotion: [], persona: [], worldview: [] };
      const protagVals = normalizeProtagonists(draft.protagonists);
      const synopsisRawText = str(draft.synopsis);
      const synopsisLen = charLen(synopsisRawText);
      const archivedSectionMeta = ARCHIVE_SECTIONS.find((sec) => sec.key === archSection) || ARCHIVE_SECTIONS[0];

      // ---------------- 创作档案视图节点（仅 detailView==='archive' 时渲染；独立草稿 + 独立保存） ----------------
      const archSectionCount = (key) => charLen(str(archDraft && archDraft[key]));
      const archTotalCount = ARCHIVE_KEYS.reduce((n, k) => n + (archDraft ? charLen(str(archDraft[k])) : 0), 0);
      let archiveBody = null;
      if (archStatus === 'loading') {
        archiveBody = h('div', { className: 'nst-archive-state', role: 'status', 'aria-live': 'polite' }, h(Spinner), h('span', null, '正在读取创作档案…'));
      } else if (archStatus === 'error') {
        const legacyHint = (archErrorStatus === 404 || /接口不存在|未找到该接口|NOT_FOUND/i.test(archError)) ? '当前工坊服务可能尚未提供创作档案接口（旧版后端），请升级插件后重试。' : '';
        archiveBody = h('div', { className: 'nst-archive-state nst-archive-fail', role: 'alert' },
          h('span', { className: 'nst-archive-state-ico' }, h(Icon, { name: 'alert', size: 20 })),
          h('p', { className: 'nst-archive-state-title' }, '无法读取创作档案'),
          h('p', { className: 'nst-archive-state-text' }, archError || '读取失败，请稍后重试。'),
          legacyHint ? h('p', { className: 'nst-archive-state-sub' }, legacyHint) : null,
          h('button', { type: 'button', id: 'nst-archive-retry', className: 'nst-btn nst-btn-primary', onClick: () => { if (archStatus !== 'loading') loadArchive(); } }, h(Icon, { name: 'refresh', size: 15 }), '重试'));
      } else if (archStatus === 'ready' && archDraft && archSections) {
        const curText = str(archDraft[archSection]);
        const curLen = charLen(curText);
        archiveBody = h('div', { className: 'nst-archive-main' },
          archSeeded ? h('div', { className: 'nst-archive-notice', id: 'nst-archive-seeded', role: 'status' },
            h(Icon, { name: 'sparkle', size: 15 }), h('span', null, '已从项目里的世界观/人物/大纲/文风/对标研究文件自动汇编初稿，编辑保存后写入档案')) : null,
          archNotice ? h('p', { className: 'nst-archive-success', role: 'status', 'aria-live': 'polite', id: 'nst-archive-notice' }, h(Icon, { name: 'info', size: 14 }), h('span', null, archNotice)) : null,
          archError ? h('div', { className: 'nst-archive-saveerr', role: 'alert', id: 'nst-archive-saveerror' },
            h(Icon, { name: 'alert', size: 15 }),
            h('div', null, h('p', { className: 'nst-archive-saveerr-title' }, '档案保存没有成功'),
              h('p', { className: 'nst-archive-saveerr-text' }, archError + ' 已编辑的内容都还在，请检查后重试。'))) : null,
          h('div', { className: 'nst-archive-grid' },
            h('div', { className: 'nst-archive-nav', role: 'tablist', 'aria-label': '档案分区', 'aria-orientation': 'vertical' },
              ARCHIVE_SECTIONS.map((sec) => {
                const active = sec.key === archSection;
                const cnt = archSectionCount(sec.key);
                return h('button', {
                  type: 'button', key: sec.key, role: 'tab', id: 'nst-archive-tab-' + sec.key, className: 'nst-archive-navitem',
                  'aria-selected': active ? 'true' : 'false', tabIndex: active ? 0 : -1,
                  'data-active': active ? '1' : undefined,
                  onClick: () => { setArchSection(sec.key); setArchNotice(''); },
                  onKeyDown: (e) => {
                    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                    e.preventDefault();
                    const idx = ARCHIVE_KEYS.indexOf(sec.key);
                    const nextIdx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + ARCHIVE_KEYS.length) % ARCHIVE_KEYS.length;
                    const nk = ARCHIVE_KEYS[nextIdx];
                    setArchSection(nk);
                    setArchNotice('');
                    try {
                      const btn = document.getElementById('nst-archive-tab-' + nk);
                      if (btn && btn.focus) btn.focus();
                    } catch (e0) { /* ignore */ }
                  },
                }, h('span', { className: 'nst-archive-navico', 'aria-hidden': 'true' }, h(Icon, { name: sec.icon, size: 15 })),
                  h('span', { className: 'nst-archive-navtext' }, h('span', { className: 'nst-archive-navtitle' }, sec.title), h('span', { className: 'nst-archive-navcount' }, cnt ? (cnt + ' 字') : '空')),
                  (str(archDraft[sec.key]) !== str(archSections[sec.key])) ? h('span', { className: 'nst-archive-navdot', 'aria-label': '已修改', role: 'img' }) : null);
              })),
            h('div', { className: 'nst-archive-pane', role: 'tabpanel', id: 'nst-archive-panel', 'aria-labelledby': 'nst-archive-tab-' + archivedSectionMeta.key },
              h('div', { className: 'nst-archive-pane-head' },
                h('div', null,
                  h('h4', { className: 'nst-archive-pane-title', id: 'nst-archive-sec-title' }, archivedSectionMeta.title),
                  h('p', { className: 'nst-archive-pane-desc', id: 'nst-archive-sec-desc' }, archivedSectionMeta.desc)),
                h('span', { className: 'nst-archive-pane-key nst-mono' }, archivedSectionMeta.key)),
              h('textarea', {
                id: 'nst-archive-editor', className: 'nst-archive-editor', rows: 18, spellCheck: false,
                value: curText, placeholder: archivedSectionMeta.placeholder,
                'aria-labelledby': 'nst-archive-sec-title', 'aria-describedby': 'nst-archive-sec-desc',
                disabled: archSaving,
                onChange: (e) => setArchiveSectionText(archivedSectionMeta.key, e.target.value),
              }),
              h('div', { className: 'nst-archive-pane-foot' },
                h('span', { className: 'nst-archive-count', id: 'nst-archive-count' }, curLen + ' 字'),
                h('span', { className: 'nst-archive-foot-hint' }, 'Markdown 纯文本 · 仅在本机保存，不会上传或发布'))),
          ),
          h('div', { className: 'nst-archive-savebar', 'data-dirty': archDirty ? '1' : '0' },
            h('span', { className: 'nst-archive-savebar-status', id: 'nst-archive-status', role: 'status', 'aria-live': 'polite' },
              archSaving ? [h(Spinner, { key: 's' }), h('span', { key: 't' }, '正在保存档案…')]
                : archDirty ? [h('span', { key: 'd', className: 'nst-status-dot', 'aria-hidden': 'true' }), h('span', { key: 't' }, '档案有未保存的更改')]
                  : [h(Icon, { key: 'i', name: 'checkCircle', size: 15 }), h('span', { key: 't' }, archSavedAt ? ('档案已保存 · ' + formatClock(archSavedAt)) : '档案与已保存内容一致')]),
            h('span', { className: 'nst-archive-savebar-actions' },
              h('button', { type: 'button', className: 'nst-btn nst-btn-ghost', id: 'nst-archive-reset', onClick: resetArchiveDraft, disabled: !archDirty || archSaving }, h(Icon, { name: 'refresh', size: 14 }), '还原档案'),
              h('button', { type: 'button', className: 'nst-btn nst-btn-primary', id: 'nst-archive-save', onClick: saveArchive, disabled: !archDirty || archSaving, 'aria-busy': archSaving ? 'true' : undefined },
                archSaving ? h(Spinner) : h(Icon, { name: 'check', size: 15, strokeWidth: 2 }), archSaving ? '保存中…' : '保存档案'))));
      }
      const archiveNode = h('div', { className: 'nst-archive', id: 'nst-archive-view', role: 'tabpanel', 'aria-labelledby': 'nst-detail-subtab-archive' },
        h('div', { className: 'nst-archive-head' },
          h('div', { className: 'nst-archive-headtext' },
            h('h3', { className: 'nst-archive-title', id: 'nst-archive-title' }, h(Icon, { name: 'bookOpen', size: 18 }), '创作档案'),
            h('p', { className: 'nst-archive-sub' }, '把世界观、力量体系、人物关系、大纲、章节拆书卡、文风圣经、连续性账本与对标研究沉淀为这本书的长期档案。纯文本 Markdown，仅保存在本机。')),
          h('div', { className: 'nst-archive-headmeta' },
            h('span', { className: 'nst-archive-total' }, '全部 8 个分区 · 共 ' + archTotalCount + ' 字'),
            archUpdatedAt ? h('span', { className: 'nst-archive-updated' }, '最近更新 · ' + formatDateTime(archUpdatedAt)) : null)),
        archiveBody);

      return h('div', { className: 'nst-detail' },
        h('div', { className: 'nst-backrow' },
          h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', onClick: props.onBack },
            h(Icon, { name: 'arrowLeft', size: 15 }), '返回书架'),
          h('span', { className: 'nst-crumb' }, '作品书架', h('span', { 'aria-hidden': 'true' }, '/'), h('b', null, '作品详情'))),

        h('div', { className: 'nst-detail-head' },
          h(Cover, { book: book, size: 'sm' }),
          h('div', { className: 'nst-detail-titlewrap' },
            h('div', { className: 'nst-detail-kicker' },
              h('span', { className: 'nst-mono' }, 'ID · ' + str(book.id)),
              h(Badge, { tone: statusMeta.tone }, statusMeta.label),
              (dirty || (detailView === 'archive' && archDirty)) ? h('span', { className: 'nst-unsaved' }, h('span', { className: 'nst-unsaved-dot', 'aria-hidden': 'true' }), '有未保存的更改') : null),
            h('h2', { className: 'nst-detail-title', ref: titleRef, tabIndex: -1 }, title),
            h('p', { className: 'nst-detail-meta' },
              '笔名 ' + (str(book.penName).trim() || '未设置'),
              ' · 已写 ' + (book.progress && isFinite(Number(book.progress.writtenChapters)) ? Number(book.progress.writtenChapters) : 0) + ' 章',
              (book.progress && book.progress.wordCount !== null && book.progress.wordCount !== undefined && book.progress.wordCount !== '' && isFinite(Number(book.progress.wordCount)))
                ? ' · 字数 ' + formatInt(book.progress.wordCount)
                : ' · 字数未统计')),
          h('div', { className: 'nst-detail-actions' },
            detailView === 'archive'
              ? ((archSavedAt && !archDirty && !archSaving) ? h('span', { className: 'nst-saved-chip' },
                h(Icon, { name: 'check', size: 13, strokeWidth: 2.2 }), '档案已保存 · ' + formatClock(archSavedAt)) : null)
              : [
                (props.savedAt && !dirty && !savingNow) ? h('span', { key: 'saved', className: 'nst-saved-chip' },
                  h(Icon, { name: 'check', size: 13, strokeWidth: 2.2 }), '已保存 · ' + formatClock(props.savedAt)) : null,
                h('button', {
                  key: 'reset', type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', onClick: props.onReset,
                  disabled: !dirty || savingNow, title: '放弃未保存的修改，恢复到上次保存的内容',
                }, h(Icon, { name: 'refresh', size: 14 }), '还原'),
                h('button', {
                  key: 'save', type: 'button', className: 'nst-btn nst-btn-primary', onClick: props.onSave,
                  disabled: !dirty || savingNow, 'aria-busy': savingNow ? 'true' : undefined,
                }, savingNow ? h(Spinner) : h(Icon, { name: 'check', size: 16, strokeWidth: 2 }), savingNow ? '保存中…' : '保存修改'),
              ])),

        // ---------------- 二级视图切换：作品信息（默认）｜创作档案 ----------------
        h('div', { className: 'nst-detail-subtabs', role: 'tablist', 'aria-label': '作品详情视图' },
          h('button', {
            type: 'button', role: 'tab', id: 'nst-detail-subtab-info', className: 'nst-detail-subtab',
            'aria-selected': detailView === 'info' ? 'true' : 'false', tabIndex: detailView === 'info' ? 0 : -1,
            onClick: () => selectDetailView('info'), onKeyDown: onSubTabKeyDown,
          }, h(Icon, { name: 'pen', size: 14 }), '作品信息'),
          h('button', {
            type: 'button', role: 'tab', id: 'nst-detail-subtab-archive', className: 'nst-detail-subtab',
            'aria-selected': detailView === 'archive' ? 'true' : 'false', tabIndex: detailView === 'archive' ? 0 : -1,
            onClick: () => selectDetailView('archive'), onKeyDown: onSubTabKeyDown,
          }, h(Icon, { name: 'bookOpen', size: 14 }), '创作档案',
            archDirty ? h('span', { className: 'nst-detail-subtab-dot', 'aria-label': '创作档案有未保存的修改', role: 'img' }) : null)),

        detailView === 'archive' ? archiveNode : [
        (showErrors && issues.length > 0) ? h(Alert, {
          tone: 'error', role: 'alert', className: 'nst-mt',
          title: '还有 ' + issues.length + ' 处内容需要先完善，暂时不能保存',
        }, h('ul', { className: 'nst-issue-list' }, issues.map((it, i) => h('li', { key: i }, it.message)))) : null,

        props.saveError ? h(Alert, {
          tone: 'error', role: 'alert', className: 'nst-mt',
          title: '保存没有成功',
          text: props.saveError + ' 已填写的内容都还在，请检查后重试。',
        }) : null,

        // ---------------- 更新计划（仅排期设置；与其它 BookDetail 字段一起随「保存修改」保存） ----------------
        h(ScheduleSection, {
          schedule: draft.schedule,
          disabled: savingNow,
          errFor: errFor,
          onChange: (next) => setField('schedule', next),
        }),

        h('div', { className: 'nst-detail-grid' },
          // ---------------- 左栏：作品信息 ----------------
          h('div', { className: 'nst-col' },
            h('section', { className: 'nst-panel', 'aria-labelledby': 'nst-sec-info' },
              h('div', { className: 'nst-panel-head' },
                h('div', null,
                  h('h3', { className: 'nst-panel-title', id: 'nst-sec-info' },
                    h('span', { className: 'nst-panel-ico' }, h(Icon, { name: 'pen', size: 16 })), '作品信息'),
                  h('p', { className: 'nst-panel-sub' }, '书名与作品 ID 由工坊档案只读提供，其余信息可随时修订。'))),
              h('div', { className: 'nst-form' },
                h('div', { className: 'nst-grid-2' },
                  h(Field, { id: bid + '-pen', label: '作者笔名', hint: '留空显示为「笔名未设置」' },
                    h(TextInput, {
                      id: bid + '-pen', value: draft.penName, onChange: (e) => setField('penName', e.target.value),
                      placeholder: '例如：青山见我', maxLength: 60, autoComplete: 'off',
                    })),
                  h(Field, { id: bid + '-status', label: '连载状态' },
                    h(Select, { id: bid + '-status', value: draft.status, options: STATUS_OPTIONS, onChange: (v) => setField('status', v) }))),
                // ---------------- 平台对齐字段（对应番茄作家后台的分类 / 标签 / 简介） ----------------
                h('div', { className: 'nst-pf-block' },
                  h('div', { className: 'nst-pf-head' },
                    h('h4', { className: 'nst-pf-title' }, h(Icon, { name: 'cloud', size: 14 }), '平台对齐信息'),
                    h('p', { className: 'nst-pf-sub' }, PLATFORM_FIELD_HINT)),
                  h('div', { className: 'nst-grid-2' },
                    h('div', { className: 'nst-field' },
                      h('div', { className: 'nst-field-head' },
                        h('span', { className: 'nst-label', id: bid + '-tr-label' }, '目标读者'),
                        h('span', { className: 'nst-hint' }, '番茄作家后台「目标读者」')),
                      h('div', { className: 'nst-seg', role: 'radiogroup', 'aria-labelledby': bid + '-tr-label' },
                        [{ value: '', label: '未设置', key: 'none' }, { value: '男频', label: '男频', key: 'male' }, { value: '女频', label: '女频', key: 'female' }].map((opt) => h('button', {
                          type: 'button', key: opt.key, id: bid + '-targetReader-' + opt.key, role: 'radio',
                          className: 'nst-seg-btn', 'aria-checked': draft.targetReader === opt.value ? 'true' : 'false',
                          'data-on': draft.targetReader === opt.value ? '1' : '0', disabled: savingNow,
                          onClick: () => setField('targetReader', opt.value),
                        }, opt.label)))),
                    h(Field, { id: bid + '-signMode', label: '签约模式', hint: '番茄作家后台「签约模式」' },
                      h(Select, {
                        id: bid + '-signMode', value: draft.signMode || '',
                        options: [{ value: '', label: '未设置' }, { value: '连载', label: '连载' }, { value: '半连载', label: '半连载' }, { value: '完本', label: '完本' }],
                        disabled: savingNow, onChange: (v) => setField('signMode', v),
                      }))),
                  h('div', { className: 'nst-grid-2 nst-mt-sm' },
                    h(Field, { id: bid + '-protag-1', label: '主角1', hint: '1–5 个字，可留空', error: liveErr('protagonist-1') },
                      h(TextInput, {
                        id: bid + '-protag-1', value: protagVals[0], maxLength: PLATFORM_PROTAG_LEN, autoComplete: 'off',
        placeholder: '例如：林夏', onChange: (e) => setProtagonist(0, e.target.value),
                        invalid: !!liveErr('protagonist-1'), 'aria-describedby': liveErr('protagonist-1') ? bid + '-protag-1-err' : undefined,
                      })),
                    h(Field, { id: bid + '-protag-2', label: '主角2', hint: '选填 · 1–5 个字，不可与主角1相同', error: liveErr('protagonist-2') },
                      h(TextInput, {
                        id: bid + '-protag-2', value: protagVals[1], maxLength: PLATFORM_PROTAG_LEN, autoComplete: 'off',
                        placeholder: '选填', onChange: (e) => setProtagonist(1, e.target.value),
                        invalid: !!liveErr('protagonist-2'), 'aria-describedby': liveErr('protagonist-2') ? bid + '-protag-2-err' : undefined,
                      }))),
                  liveErr('protagonists') ? h('p', { className: 'nst-field-error nst-mt-xs', role: 'alert', id: bid + '-protagonists-err' }, liveErr('protagonists')) : null,

                  h('div', { className: 'nst-pf-group' },
                    h('div', { className: 'nst-pf-group-head' },
                      h('h5', { className: 'nst-pf-group-title' }, h(Icon, { name: 'bookOpen', size: 14 }), '阅读标签'),
                      h('span', { className: 'nst-pf-group-hint' }, '主分类 1 项；主题 / 角色 / 情节各最多 2 项；每项 ≤30 字')),
                    h(Field, { id: bid + '-rt-main', label: '主分类', hint: '选填 · 最多 1 项 · ≤30 字', error: liveErr('readingTags-main') },
                      h(TextInput, {
                        id: bid + '-rt-main', value: str(rTags.main), maxLength: PLATFORM_TAG_LEN, autoComplete: 'off',
                        placeholder: '例如：古风世情', disabled: savingNow,
                        onChange: (e) => setTagField('readingTags', 'main', e.target.value),
                        invalid: !!liveErr('readingTags-main'), 'aria-describedby': liveErr('readingTags-main') ? bid + '-rt-main-err' : undefined,
                      })),
                    h('div', { className: 'nst-tag-grid' },
                      READING_TAG_KEYS.map((g) => h(TagGroupEditor, {
                        key: 'rt-' + g, id: bid + '-rt-' + g, label: READING_TAG_LABELS[g], tags: asArray(rTags[g]), max: READING_TAG_LIMITS[g],
                        error: liveErr('readingTags-' + g), disabled: savingNow,
        placeholder: g === 'theme' ? '如：古言探案、宅斗' : (g === 'role' ? '如：1v1双强、团宠' : '如：迷雾探案、复仇'),
                        onChange: (next) => setTagField('readingTags', g, next),
                      })))),

                  h('div', { className: 'nst-pf-group' },
                    h('div', { className: 'nst-pf-group-head' },
                      h('h5', { className: 'nst-pf-group-title' }, h(Icon, { name: 'quote', size: 14 }), '内容标签'),
                      h('span', { className: 'nst-pf-group-hint' }, '情节 ≤4 / 情感 ≤2 / 人设 ≤4 / 世界观 ≤1；每项 ≤30 字')),
                    h('div', { className: 'nst-tag-grid' },
                      CONTENT_TAG_KEYS.map((g) => h(TagGroupEditor, {
                        key: 'ct-' + g, id: bid + '-ct-' + g, label: CONTENT_TAG_LABELS[g], tags: asArray(cTags[g]), max: CONTENT_TAG_LIMITS[g],
                        error: liveErr('contentTags-' + g), disabled: savingNow,
        placeholder: g === 'plot' ? '如：迷雾探案、反转' : (g === 'emotion' ? '如：暗恋成真、虐恋' : (g === 'persona' ? '如：女强、冷面判官' : '如：古代架空')),
                        onChange: (next) => setTagField('contentTags', g, next),
                      }))))),

                h(Field, { id: bid + '-synopsis', label: '作品简介', hint: '显示在书架与后续投稿资料中 · 可留空 · 最多 500 字', error: liveErr('synopsis') },
                  h('div', { className: 'nst-syn-wrap' },
                    h(TextArea, {
                      id: bid + '-synopsis', rows: 5, value: draft.synopsis, onChange: (e) => setField('synopsis', e.target.value),
                      placeholder: '用两三句话写下故事的核心钩子与卖点…', maxLength: SYNOPSIS_MAX, disabled: savingNow,
                      invalid: !!liveErr('synopsis'), 'aria-describedby': liveErr('synopsis') ? bid + '-synopsis-err' : bid + '-synopsis-count',
                    }),
                    h('div', { className: 'nst-counter-row' },
                      h('span', { className: 'nst-counter', id: bid + '-synopsis-count', 'data-over': synopsisLen > SYNOPSIS_MAX ? '1' : undefined }, synopsisLen + ' / ' + SYNOPSIS_MAX),
                      h('span', { className: 'nst-counter-hint' }, '当前字数 / 上限')))),
                h('div', { className: 'nst-form-divider' }),

                h('p', { className: 'nst-form-caption' }, h(Icon, { name: 'book', size: 14 }), '写作进度'),
                h('div', { className: 'nst-grid-2' },
                  h(Field, { id: bid + '-chapters', label: '已写章数', hint: '同一章不同版本不重复计', error: chaptersErr },
                    h(TextInput, {
                      id: bid + '-chapters', type: 'number', inputMode: 'numeric', min: 0, step: 1,
                      value: draft.chapters, onChange: (e) => setField('chapters', e.target.value),
                      invalid: !!chaptersErr, 'aria-describedby': chaptersErr ? bid + '-chapters-err' : undefined,
                    })),
                  h(Field, { id: bid + '-wc', label: '累计字数', hint: '留空表示未统计', error: wcErr },
                    h(TextInput, {
                      id: bid + '-wc', type: 'number', inputMode: 'numeric', min: 0, step: 1,
                      value: draft.wordCount, onChange: (e) => setField('wordCount', e.target.value),
                      placeholder: '留空 = 未统计', invalid: !!wcErr, 'aria-describedby': wcErr ? bid + '-wc-err' : undefined,
                    }))),
                h(Field, { id: bid + '-pnote', label: '进度备注', hint: '选填' },
                  h(TextInput, {
                    id: bid + '-pnote', value: draft.progressNote, onChange: (e) => setField('progressNote', e.target.value),
                    placeholder: '例如：已有初稿 ch001–ch003，修订稿未重复计章…', maxLength: 500, autoComplete: 'off',
                  }))))),

          // ---------------- 右栏：参考母本 + 上传平台 ----------------
          h('div', { className: 'nst-col' },
            h('section', { className: 'nst-panel', 'aria-labelledby': 'nst-sec-refs' },
              h('div', { className: 'nst-panel-head' },
                h('div', null,
                  h('h3', { className: 'nst-panel-title', id: 'nst-sec-refs' },
                    h('span', { className: 'nst-panel-ico', 'data-tone': 'amber' }, h(Icon, { name: 'quote', size: 15 })),
                    '参考母本',
                    h('span', { className: 'nst-count' }, refs.length + ' 部')),
                  h('p', { className: 'nst-panel-sub' }, '记录来处，是为了更清楚地原创。卖点与学习要点每行写一条。'))),
              refs.length
                ? h('div', { className: 'nst-items' }, refs.map((r, i) => h(RefItemCard, {
                  key: i, bookId: bid, index: i, item: r,
                  onChange: (k, v) => patchRef(i, k, v),
                  confirming: !!(confirm && confirm.kind === 'ref' && confirm.index === i),
                  onAskRemove: () => setConfirm({ kind: 'ref', index: i }),
                  onCancelRemove: () => setConfirm(null),
                  onConfirmRemove: () => removeRef(i),
                  disabled: savingNow,
                  titleError: errFor('ref-' + i + '-title'),
                  sellingError: errFor('ref-' + i + '-selling'),
                  takeawayError: errFor('ref-' + i + '-takeaways'),
                })))
                : h('div', { className: 'nst-placeholder' },
                  h('span', { className: 'nst-placeholder-ico' }, h(Icon, { name: 'quote', size: 19 })),
                  h('p', { className: 'nst-placeholder-title' }, '还没有登记参考母本'),
                  h('p', { className: 'nst-placeholder-text' }, '把启发过这本书的作品记下来，并写清楚「学什么、不学什么」。')),
              h('button', {
                type: 'button', className: 'nst-add-btn', onClick: addRef,
                disabled: savingNow || refs.length >= 20,
              }, h(Icon, { name: 'plus', size: 15 }), '添加参考母本'),
              refs.length >= 20 ? h('p', { className: 'nst-limit-note' }, '最多登记 20 部参考母本。') : null),

            h('section', { className: 'nst-panel', 'aria-labelledby': 'nst-sec-ups' },
              h('div', { className: 'nst-panel-head' },
                h('div', null,
                  h('h3', { className: 'nst-panel-title', id: 'nst-sec-ups' },
                    h('span', { className: 'nst-panel-ico', 'data-tone': 'teal' }, h(Icon, { name: 'cloud', size: 16 })),
                    '上传平台',
                    h('span', { className: 'nst-count' }, ups.length + ' 项')),
                  h('p', { className: 'nst-panel-sub' }, '记录发布计划与进度。工坊不会自动上传或提交，发布请在各平台官网完成。'))),
              ups.length
                ? h('div', { className: 'nst-items' }, ups.map((u, i) => h(UploadItemCard, {
                  key: i, bookId: bid, index: i, item: u, platforms: platforms,
                  onChange: (k, v) => patchUp(i, k, v),
                  confirming: !!(confirm && confirm.kind === 'up' && confirm.index === i),
                  onAskRemove: () => setConfirm({ kind: 'up', index: i }),
                  onCancelRemove: () => setConfirm(null),
                  onConfirmRemove: () => removeUp(i),
                  disabled: savingNow,
                })))
                : h('div', { className: 'nst-placeholder' },
                  h('span', { className: 'nst-placeholder-ico', style: { color: 'var(--nst-teal)', background: 'var(--nst-teal-soft)', borderColor: 'var(--nst-teal-line)' } }, h(Icon, { name: 'cloud', size: 20 })),
                  h('p', { className: 'nst-placeholder-title' }, '还没有安排上传平台'),
                  h('p', { className: 'nst-placeholder-text' }, '先登记一个计划，例如在番茄小说以主平台发布；之后可随时更新状态。')),
              h('button', {
                type: 'button', className: 'nst-add-btn', 'data-tone': 'teal', onClick: addPlatform,
                disabled: savingNow || !canAddPlatform,
              }, h(Icon, { name: 'plus', size: 15 }), '添加平台'),
              !platforms.length ? h('p', { className: 'nst-limit-note' }, '平台目录为空，暂时无法添加上传平台。') : null,
              (platforms.length > 0 && ups.length < 20 && unusedPlatforms.length === 0)
                ? h('p', { className: 'nst-limit-note' }, '当前平台目录中的平台都已登记（每个平台仅支持一条发布计划，例如番茄小说只能登记一条）。')
                : null,
              ups.length >= 20 ? h('p', { className: 'nst-limit-note' }, '最多添加 20 项上传平台。') : null))),

        h('datalist', { id: 'nst-isolation-options' },
          ['原创隔离已声明', '原创隔离待评估', '仅作抽象方法参考'].map((v) => h('option', { key: v, value: v }))),

        h('div', { className: 'nst-savebar', 'data-dirty': dirty ? '1' : '0' },
          h('span', { className: 'nst-savebar-status' },
            savingNow
              ? [h(Spinner, { key: 's' }), h('span', { key: 't' }, '保存中…')]
              : dirty
                ? [h('span', { key: 'd', className: 'nst-status-dot', 'aria-hidden': 'true' }), h('span', { key: 't' }, '有未保存的更改')]
                : [h(Icon, { key: 'i', name: 'checkCircle', size: 15 }), h('span', { key: 't' }, (props.savedAt ? '已保存 · ' + formatClock(props.savedAt) : '所有更改均已保存'))]),
          h('span', { className: 'nst-savebar-actions' },
            h('button', { type: 'button', className: 'nst-btn nst-btn-ghost', onClick: props.onReset, disabled: !dirty || savingNow }, '还原'),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-primary', onClick: props.onSave,
              disabled: !dirty || savingNow, 'aria-busy': savingNow ? 'true' : undefined,
            }, savingNow ? h(Spinner) : h(Icon, { name: 'check', size: 16, strokeWidth: 2 }), savingNow ? '保存中…' : (dirty ? '保存修改' : '已保存')))),
        ],
        archPending === 'info' ? h(GuardBar, {
          text: '创作档案还有未保存的修改；切换回「作品信息」前，请先保存或放弃这些修改。',
          onKeep: () => setArchPending(null),
          onDiscard: () => { setArchPending(null); setArchDraft(archSections ? archiveSectionsFrom(archSections) : null); setArchNotice(''); setDetailView('info'); },
        }) : null);
    }

    function GuardBar(props) {
      return h('div', { className: 'nst-guard', role: 'alertdialog', 'aria-modal': 'false', 'aria-labelledby': 'nst-guard-title', 'aria-describedby': 'nst-guard-desc' },
        h('div', { className: 'nst-guard-msg' },
          h('span', { className: 'nst-guard-ico' }, h(Icon, { name: 'alert', size: 17 })),
          h('div', null,
            h('p', { className: 'nst-guard-title', id: 'nst-guard-title' }, '有未保存的更改'),
            h('p', { className: 'nst-guard-desc', id: 'nst-guard-desc' }, props.text))),
        h('div', { className: 'nst-guard-actions' },
          h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-primary', onClick: props.onKeep, autoFocus: true }, '继续编辑'),
          h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-danger-ghost', onClick: props.onDiscard }, props.discardLabel || '放弃更改并离开')));
    }
    // =====================================================================
    // 8. 平台账号
    // =====================================================================
    function AccountCard(props) {
      const platform = props.platform;
      const account = props.account;
      const pid = safeId(platform.id);
      const f = 'nst-acct-' + pid;
      const [accLabel, setAccLabel] = useState('');
      const [kind, setKind] = useState(account.credentialKind || 'password');
      const [secret, setSecret] = useState('');
      const [note, setNote] = useState(account.note || '');
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [confirmClear, setConfirmClear] = useState(false);
      const aliveRef = useRef(true);

      useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
      }, []);

      const hasCred = !!account.hasCredential;
      const configured = hasCred || account.status !== 'unconfigured' || !!account.accountMasked || !!account.note;
      const statusMeta = ACCOUNT_STATUS[account.status] || ACCOUNT_STATUS.unconfigured;
      const kinds = (platform.credentialKinds && platform.credentialKinds.length ? platform.credentialKinds : CRED_KINDS).filter((k) => CRED_LABEL[k]);
      const kindOptions = kinds.map((k) => ({ value: k, label: CRED_LABEL[k] }));
      if (kind && !kindOptions.some((o) => o.value === kind)) kindOptions.push({ value: kind, label: CRED_LABEL[kind] || kind });
      const kindLabel = CRED_LABEL[account.credentialKind] || CRED_LABEL.password;
      const loginUrl = isHttpUrl(platform.loginUrl) ? platform.loginUrl.trim() : '';
      const displayName = platform.name || platform.id;
      const extLabel = /小说$/.test(displayName) ? '打开' + displayName.replace(/小说$/, '') + '作家专区' : '打开' + displayName + '官网';
      const updatedText = formatDateTime(account.updatedAt);
      const anyBusy = busy !== '';
      const inputsLocked = busy === 'save' || busy === 'clear';
      const masked = account.accountMasked || '';
      const labelPlaceholder = hasCred ? ((masked || '已保存') + '（留空保持不变）') : '手机号 / 用户名 / 作者号';

      const handleSave = async () => {
        if (busy) return;
        setError('');
        setNotice('');
        const acc = accLabel.trim();
        const sec = secret;
        const hasSec = sec.trim().length > 0;
        const noteTrim = note.trim();
        if (hasSec && utf8ByteLength(sec) > 4096) {
          setError('凭证内容过长（最多 4096 字节，约 1365 个汉字或 4096 个英文字符），请缩短后再保存。');
          return;
        }
        const payload = { platformId: platform.id };
        if (!hasCred) {
          if (!acc && !hasSec) { setError('请填写登录账号与凭证内容后再保存。'); return; }
          if (!acc) { setError('请填写登录账号（手机号 / 用户名 / 作者号）。首次保存需要同时提供登录账号与凭证。'); return; }
          if (!hasSec) { setError('请填写凭证内容（' + (CRED_LABEL[kind] || '凭证') + '）。首次保存需要同时提供登录账号与凭证。'); return; }
          payload.accountLabel = acc;
          payload.credentialKind = kind;
          payload.secret = sec;
          payload.note = noteTrim;
        } else {
          const serverKind = account.credentialKind || 'password';
          if (acc) payload.accountLabel = acc;
          if (hasSec) {
            payload.secret = sec;
            payload.credentialKind = kind;
          } else if (kind !== serverKind) {
            setError('更换凭证类型时，请同时输入新的凭证内容；原来的密文不会被改动。');
            return;
          }
          if (noteTrim !== str(account.note).trim()) payload.note = noteTrim;
          if (Object.keys(payload).length <= 1) { setError('还没有需要保存的更改。可以填写新的账号标识、凭证内容或备注。'); return; }
        }
        setBusy('save');
        try {
          const res = await postJson('/accounts/save', payload);
          if (!aliveRef.current) return;
          const fallback = Object.assign({}, account, {
            hasCredential: true,
            status: (hasCred && !payload.secret) ? account.status : 'pending_verification',
            accountMasked: acc ? maskLocally(acc) : account.accountMasked,
            credentialKind: payload.credentialKind || account.credentialKind || 'password',
            note: payload.note !== undefined ? payload.note : account.note,
            updatedAt: new Date().toISOString(),
          });
          const returned = (res && res.account && typeof res.account === 'object') ? res.account : {};
          const merged = Object.assign({}, fallback, returned, { platformId: platform.id });
          setAccLabel('');
          setSecret('');
          setNote(str(merged.note));
          if (merged.credentialKind) setKind(merged.credentialKind);
          setConfirmClear(false);
          props.onAccountSaved(merged);
          const t = formatClock(new Date());
          setNotice('已保存 · ' + t + '，账号与凭证输入框已清空。');
          if (props.onToast) props.onToast(payload.secret ? '登录信息已加密保存（待验证）· ' + t : '账号信息已保存 · ' + t);
          try {
            await props.onRefresh();
            if (aliveRef.current) setNotice('已保存 · ' + t + '，状态已同步，账号与凭证输入框已清空。');
          } catch (e2) {
            if (aliveRef.current) setNotice('已保存 · ' + t + '；状态同步未成功，可稍后点击「刷新状态」。');
          }
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      const handleClear = async () => {
        if (busy) return;
        setBusy('clear');
        setError('');
        setNotice('');
        try {
          const res = await postJson('/accounts/clear', { platformId: platform.id });
          if (!aliveRef.current) return;
          const fallback = normalizeAccount(Object.assign({}, account, {
            hasCredential: false, status: 'unconfigured', accountMasked: '', note: '', credentialKind: 'password',
            updatedAt: new Date().toISOString(),
          }), platform.id);
          const returned = (res && res.account && typeof res.account === 'object') ? res.account : {};
          const merged = Object.assign({}, fallback, returned, { platformId: platform.id });
          setAccLabel('');
          setSecret('');
          setNote('');
          setKind('password');
          setConfirmClear(false);
          props.onAccountSaved(merged);
          const t = formatClock(new Date());
          setNotice('已清除该平台保存的凭据与登录状态 · ' + t);
          if (props.onToast) props.onToast('已清除保存的凭据与登录状态 · ' + t);
          try {
            await props.onRefresh();
          } catch (e2) { /* 本地已重置；下次刷新时再从服务端同步 */ }
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      const handleMark = async () => {
        if (busy) return;
        setBusy('mark');
        setError('');
        setNotice('');
        try {
          const res = await postJson('/accounts/save', { platformId: platform.id, status: 'user_confirmed' });
          if (!aliveRef.current) return;
          const fallback = Object.assign({}, account, { status: 'user_confirmed', updatedAt: new Date().toISOString() });
          const returned = (res && res.account && typeof res.account === 'object') ? res.account : {};
          const merged = Object.assign({}, fallback, returned, { platformId: platform.id });
          props.onAccountSaved(merged);
          const t = formatClock(new Date());
          const pendingInput = !!(accLabel.trim() || secret.trim());
          setNotice('已标记为本人确认登录（插件未验证）· ' + t + (pendingInput ? '；上方填写的账号或凭证尚未保存，请另行点击「保存登录信息」。' : ''));
          if (props.onToast) props.onToast('已标记为本人确认登录，插件未验证实际登录状态');
          try {
            await props.onRefresh();
          } catch (e2) { /* 保留本地标记，稍后可手动刷新 */ }
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      const handleRefresh = async () => {
        if (busy) return;
        setBusy('refresh');
        setError('');
        setNotice('');
        try {
          await props.onRefresh();
          if (aliveRef.current) setNotice('状态已刷新 · ' + formatClock(new Date()));
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      const askClear = () => {
        setError('');
        setNotice('');
        setConfirmClear(true);
      };

      // 第九轮：embedded（账号工作台内的番茄账号卡）去页级头部与外框——h2/h3/纹章/状态徽章归 AccountHub 抬头唯一一套；
      // head 移除后原 aria-labelledby 目标节点不再存在，改用 aria-label，禁止悬空引用。其余字段/校验/事件/state 全部不动。
      const embedded = !!props.embedded;
      return h('section', embedded
        ? { className: 'nst-account-card nst-account-card-embedded', 'aria-label': displayName + ' 登录备忘' }
        : { className: 'nst-account-card', 'aria-labelledby': f + '-title' },
        embedded ? null : h('div', { className: 'nst-account-head' },
          h('div', { className: 'nst-plat-emblem', 'data-platform': platform.id, 'aria-hidden': 'true' },
            h('span', null, Array.from(displayName)[0] || '平')),
          h('div', { className: 'nst-account-titlewrap' },
            h('div', { className: 'nst-account-titlerow' },
              h('h3', { className: 'nst-account-title', id: f + '-title' }, displayName),
              h(Badge, { tone: statusMeta.tone, icon: statusMeta.icon, className: 'nst-account-badge' }, statusMeta.label)),
            h('p', { className: 'nst-account-sub' }, updatedText ? '最近更新 · ' + updatedText : '尚未保存过登录信息'),
            h('p', { className: 'nst-account-desc' }, statusMeta.desc))),

        (props.vaultAvailable === false) ? h('div', { className: 'nst-account-warn' },
          h(Alert, {
            tone: 'warn', role: 'status', title: '当前无法使用系统加密',
            text: '保存凭据将会失败，工坊不会以明文落盘。你仍然可以更新备注或手动标记状态；凭据保存请在系统加密恢复后再试。',
          })) : null,

        h('div', { className: 'nst-account-body' },
          h('div', { className: 'nst-account-form' },
            hasCred
              ? h('div', { className: 'nst-vault-strip' },
                h('span', { className: 'nst-vault-lock' }, h(Icon, { name: 'lock', size: 15 })),
                h('div', { className: 'nst-vault-info' },
                  h('span', { className: 'nst-vault-title' }, '已加密保存在本机'),
                  h('span', { className: 'nst-vault-meta' }, '账号 ' + (masked || '未记录标识') + ' · ' + kindLabel + (account.note ? ' · 已填写备注' : ''))),
                h(Badge, { tone: 'ok', icon: 'shield' }, '密文存储'))
              : h('div', { className: 'nst-vault-strip', 'data-empty': '1' },
                h('span', { className: 'nst-vault-lock' }, h(Icon, { name: 'lock', size: 15 })),
                h('div', { className: 'nst-vault-info' },
                  h('span', { className: 'nst-vault-title' }, '尚未保存登录信息'),
                  h('span', { className: 'nst-vault-meta' }, '保存后只显示掩码账号，凭证内容永不回显。'))),

            h('div', { className: 'nst-form', role: 'group', 'aria-label': displayName + ' 登录信息' },
              h('div', { className: 'nst-grid-2' },
                h(Field, { id: f + '-label', label: '登录账号', hint: '手机号 / 用户名 / 作者号' },
                  h(TextInput, {
                    id: f + '-label', value: accLabel, onChange: (e) => setAccLabel(e.target.value),
                    placeholder: labelPlaceholder, autoComplete: 'off', spellCheck: false, maxLength: 120, disabled: inputsLocked,
                  })),
                h(Field, { id: f + '-kind', label: '凭证类型', hint: hasCred ? '更换类型需同时输入新凭证' : undefined },
                  h(Select, { id: f + '-kind', value: kind, options: kindOptions, onChange: setKind, disabled: inputsLocked }))),
              h(Field, { id: f + '-secret', label: '凭证内容', hint: hasCred ? '留空表示不修改已保存的凭证' : '保存成功后输入框会自动清空' },
                h(TextInput, {
                  id: f + '-secret', type: 'password', value: secret, onChange: (e) => setSecret(e.target.value),
                  placeholder: hasCred ? '已保存，留空则不修改' : ('请输入' + (CRED_LABEL[kind] || '凭证')),
                  autoComplete: 'new-password', spellCheck: false, maxLength: 4096, disabled: inputsLocked,
                })),
              h(Field, { id: f + '-note', label: '备注', hint: '选填，最多 500 字' },
                h(TextArea, {
                  id: f + '-note', rows: 3, value: note, onChange: (e) => setNote(e.target.value),
                  placeholder: '例如：账号用途、绑定手机尾号，或下次登录前的提醒…', maxLength: 500, disabled: inputsLocked,
                })),

              error ? h(Alert, { tone: 'error', role: 'alert', title: '操作没有成功', text: error }) : null,
              (notice && !error) ? h('p', { className: 'nst-notice' }, h(Icon, { name: 'check', size: 14, strokeWidth: 2.2 }), h('span', null, notice)) : null,

              confirmClear ? h('div', { className: 'nst-confirm-box', role: 'group', 'aria-label': '确认清除已保存凭据' },
                h('div', { className: 'nst-confirm-copy' },
                  h('p', { className: 'nst-confirm-title' }, '确认清除该平台的已保存凭据？'),
                  h('p', { className: 'nst-confirm-desc' }, '密文、掩码账号、备注与登录状态都会被移除，且无法恢复。')),
                h('div', { className: 'nst-confirm-actions' },
                  h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', onClick: () => setConfirmClear(false), disabled: anyBusy, autoFocus: true }, '取消'),
                  h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-solid-danger', onClick: handleClear, disabled: anyBusy }, busy === 'clear' ? '清除中…' : '确认清除'))) : null,

              h('div', { className: 'nst-form-actions' },
                h('button', {
                  type: 'button', className: 'nst-btn nst-btn-primary', onClick: handleSave,
                  disabled: anyBusy, 'aria-busy': busy === 'save' ? 'true' : undefined,
                }, busy === 'save' ? h(Spinner) : h(Icon, { name: 'lock', size: 15 }), busy === 'save' ? '保存中…' : '保存登录信息'),
                configured ? h('button', {
                  type: 'button', className: 'nst-btn nst-btn-danger-ghost', onClick: askClear,
                  disabled: anyBusy || confirmClear,
                }, h(Icon, { name: 'trash', size: 15 }), '清除已保存凭据') : null,
                hasCred ? h('button', {
                  type: 'button', className: 'nst-btn nst-btn-ghost', onClick: handleMark,
                  disabled: anyBusy || account.status === 'user_confirmed',
                  title: '在官网完成登录后手动标记；插件不会验证登录状态',
                }, busy === 'mark' ? h(Spinner) : h(Icon, { name: 'check', size: 15 }),
                  account.status === 'user_confirmed' ? '已标记本人登录' : (busy === 'mark' ? '标记中…' : '标记本人已登录')) : null,
                h('button', { type: 'button', className: 'nst-btn nst-btn-ghost', onClick: handleRefresh, disabled: anyBusy },
                  h(Icon, { name: 'refresh', size: 15, className: busy === 'refresh' ? 'nst-spin' : '' }),
                  busy === 'refresh' ? '刷新中…' : '刷新状态'))),

          h('aside', { className: 'nst-guide', 'aria-label': displayName + ' 官网登录引导' },
            h('div', { className: 'nst-guide-head' },
              h('span', { className: 'nst-guide-ico' }, h(Icon, { name: 'shield', size: 16 })),
              h('h4', { className: 'nst-guide-title' }, '官网登录引导')),
            h('p', { className: 'nst-guide-lead' }, '登录信息仅加密保存在本机。插件不会自动登录或提交登录表单；实际登录可能需要短信、扫码、验证码或实名，请前往官网完成。'),
            loginUrl
              ? h('a', { className: 'nst-btn nst-btn-soft nst-ext-btn', href: loginUrl, target: '_blank', rel: 'noopener noreferrer' },
                h('span', null, extLabel), h(Icon, { name: 'external', size: 15 }))
              : h('p', { className: 'nst-guide-nolink' }, '当前平台目录未提供有效的官网登录地址，请从官方渠道进入。'),
            h('ol', { className: 'nst-steps' },
              h('li', { className: 'nst-step' }, h('span', { className: 'nst-step-no' }, '1'), h('span', null, '在本页加密保存登录账号与凭证，作为你自己的登录备忘。')),
              h('li', { className: 'nst-step' }, h('span', { className: 'nst-step-no' }, '2'), h('span', null, '打开官网，在官方页面完成登录（可能需要短信、扫码、验证码或实名）。')),
              h('li', { className: 'nst-step' }, h('span', { className: 'nst-step-no' }, '3'), h('span', null, '回到这里点击「标记本人已登录」；这只是你的确认，插件未验证登录态。'))),
            h('p', { className: 'nst-guide-foot' }, h(Icon, { name: 'lock', size: 13 }), '接口从不返回明文，密码框永不回填；清除后密文与状态一并移除。')))));
    }

    function AccountsPanel(props) {
      const platforms = props.platforms || [];
      const accounts = props.accounts || [];
      // 第九轮：embedded=true（账号工作台「登录备忘」视图内）不渲染页级 h2——「平台账号」由 AccountHub 渲染且仅一次；
      // vaultWarning 与空目录占位原样留在备忘视图；番茄账号卡以 embedded 身份去头部/外框，非番茄平台卡保持原样。
      const embedded = !!props.embedded;
      return h('section', embedded
        ? { className: 'nst-accounts-embedded', 'aria-label': '登录备忘视图' }
        : { className: 'nst-accounts', 'aria-labelledby': 'nst-sec-accounts' },
        embedded ? null : h('div', { className: 'nst-shelf-head' },
          h('div', null,
            h('h2', { className: 'nst-section-title', id: 'nst-sec-accounts' }, '平台账号'),
            h('p', { className: 'nst-section-sub' }, '在一个地方安放各平台的登录备忘与官方入口。登录动作始终由你在官网完成。'))),
        props.vaultWarning ? h(Alert, {
          tone: 'warn', role: 'status', className: 'nst-vault-warning',
          title: '凭据库文件当前无法读取',
          text: '已保存的凭据可能已失效。重新保存登录信息时，工坊会先备份旧文件再重建凭据库；遇到此提示请先不要手动删除任何数据文件。',
        }) : null,
        platforms.length
          ? h('div', { className: 'nst-account-list' }, platforms.map((p, i) => {
            const acc = normalizeAccount(accounts.find((a) => a.platformId === p.id), p.id);
            return h('div', { key: p.id, style: { '--nst-i': String(i) }, className: 'nst-account-wrap' },
              h(AccountCard, {
                platform: p, account: acc, vaultAvailable: props.vaultAvailable,
                onAccountSaved: props.onAccountSaved, onRefresh: props.onRefresh, onToast: props.onToast,
                embedded: p.id === 'fanqie',
              }));
          }))
          : h('div', { className: 'nst-panel nst-empty-panel' },
            h('p', { className: 'nst-placeholder-title' }, '平台目录为空'),
            h('p', { className: 'nst-placeholder-text' }, '工坊服务暂未返回可配置的平台。请确认插件后端已正确加载，然后点击右上角「刷新」。')));
    }

    // =====================================================================
      // 8.4 平台账号工作台（一体化「番茄小说账号工作台」）
    //     一个账号对象、两种用途、两组独立状态：唯一纹章抬头同时亮出「专用通道」与「登录备忘」，
    //     下划线式二级标签默认「番茄通道」。AccountHub 自身零请求：不发任何 /fanqie/* 或 /accounts/*；
    //     两个内嵌视图始终同时挂载、仅 hidden 切换——切标签不卸载、不丢备忘草稿与通道确认/发布状态、不重启轮询。
    // =====================================================================
    const HUB_VIEWS = ['channel', 'memo'];
    // 抬头「专用通道」状态：通道未返回（props.channel == null）或值异常时安全回退，不转圈、不报错抢占。
    const HUB_CHANNEL_PENDING = { label: '尚未读取', tone: 'neutral', icon: 'info' };
    // 抬头「登录备忘」短标签映射（完整状态说明留在备忘视图内）；tone/icon 与 ACCOUNT_STATUS 语义一致。
    const HUB_MEMO_BADGE = {
      unconfigured: { label: '未配置', tone: 'neutral', icon: null },
      pending_verification: { label: '已保存 · 待验证', tone: 'amber', icon: 'clock' },
      user_confirmed: { label: '已标记本人登录', tone: 'ok', icon: 'shield' },
    };
    const HUB_RENOTE = '两组登录态各自独立、互不相通：清除任意一边都不影响另一边；加密备忘只供你自己查阅，不会被专用窗口使用、自动填入或用于自动登录。';

    function AccountHub(props) {
      const [hubView, setHubView] = useState('channel');
      const platforms = props.platforms || [];
      const accounts = props.accounts || [];

      // 抬头只做展示；对异常 channel 值做防御（normalize 失败 → neutral 尚未读取），不让 Hub 白屏。
      let chMeta = HUB_CHANNEL_PENDING;
      const rawCh = props.channel != null ? props.channel : null;
      if (rawCh) {
        try {
          const m = FANQIE_STATE_META[normalizeFanqieChannel(rawCh).state];
          if (m) chMeta = m;
        } catch (e) {
          chMeta = HUB_CHANNEL_PENDING;
        }
      }
      // 备忘状态回退：平台目录为空 / 账号数据缺失 → unconfigured「未配置」。
      const fqAccount = normalizeAccount(accounts.find((a) => a && a.platformId === 'fanqie'), 'fanqie');
      const memoMeta = HUB_MEMO_BADGE[fqAccount.status] || HUB_MEMO_BADGE.unconfigured;

      const selectView = (next) => {
        if (HUB_VIEWS.indexOf(next) < 0 || next === hubView) return;
        setHubView(next);
      };
      // 键盘：左右循环、Home/End 到首尾；选择随焦点自动激活，焦点留在被选中的标签上。
      const onHubKeyDown = (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return; // r9.1：修饰键不切视图（避免与浏览器/系统快捷键冲突）
        const key = e.key;
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
        e.preventDefault();
        let next = hubView;
        if (key === 'Home') next = HUB_VIEWS[0];
        else if (key === 'End') next = HUB_VIEWS[HUB_VIEWS.length - 1];
        else {
          const idx = HUB_VIEWS.indexOf(hubView);
          next = HUB_VIEWS[(idx + (key === 'ArrowRight' ? 1 : HUB_VIEWS.length - 1)) % HUB_VIEWS.length];
        }
        if (next === hubView) return;
        setHubView(next);
        setTimeout(() => {
          const el = document.getElementById('nst-hub-tab-' + next);
          if (el && el.focus) el.focus();
        }, 0);
      };

      const hubTab = (view, label, iconName) => h('button', {
        type: 'button', role: 'tab', id: 'nst-hub-tab-' + view, className: 'nst-hub-tab',
        'aria-selected': hubView === view ? 'true' : 'false',
        'aria-controls': 'nst-hub-panel-' + view,
        tabIndex: hubView === view ? 0 : -1,
        onClick: () => selectView(view), onKeyDown: onHubKeyDown,
      }, h(Icon, { name: iconName, size: 14 }), label);

      return h('section', { className: 'nst-accounts', 'aria-labelledby': 'nst-sec-accounts' },
        h('div', { className: 'nst-shelf-head' },
          h('div', null,
            h('h2', { className: 'nst-section-title', id: 'nst-sec-accounts' }, '平台账号'),
            h('p', { className: 'nst-section-sub' }, '一个账号工作台：登录备忘、官方入口与番茄专用通道都在这里。'))),
        h('div', { className: 'nst-hub-shell' },
          // ---------- 账号抬头：唯一纹章 + 唯一 h3 + 眉标/定位句 + 双状态栏 + 关系句（两组状态两个视图下都可见） ----------
          h('div', { className: 'nst-hub-head' },
            h('div', { className: 'nst-plat-emblem', 'data-platform': 'fanqie', 'aria-hidden': 'true' },
              h('span', null, '番')),
            h('div', { className: 'nst-hub-headtext' },
              h('div', { className: 'nst-hub-kicker' },
                h('span', { className: 'nst-hub-eyebrow' }, 'Fanqie Channel'),
                h('span', { className: 'nst-hub-kicker-sep', 'aria-hidden': 'true' }, '·'),
                h('span', { className: 'nst-mono' }, '作家后台专用通道')),
              h('h3', { className: 'nst-hub-title' }, '番茄小说'),
              h('p', { className: 'nst-hub-lead' }, '同一个番茄账号，两种用法：专用窗口用来登录作家后台、发布新章节；加密备忘只在本机替你记住登录信息。'),
              h('div', { className: 'nst-hub-rail', role: 'group', 'aria-label': '番茄登录状态（两组互不相通）' },
                h('div', { className: 'nst-hub-rail-cell' },
                  h('div', { className: 'nst-hub-rail-top' },
                    h('span', { className: 'nst-hub-rail-label' }, '专用通道'),
                    h(Badge, { tone: chMeta.tone, icon: chMeta.icon, className: 'nst-hub-badge' }, chMeta.label)),
                  h('p', { className: 'nst-hub-rail-helper' }, '登录态只在专用 Chrome profile；插件只读检测，不读取 Cookie。')),
                h('div', { className: 'nst-hub-rail-cell' },
                  h('div', { className: 'nst-hub-rail-top' },
                    h('span', { className: 'nst-hub-rail-label' }, '登录备忘'),
                    h(Badge, { tone: memoMeta.tone, icon: memoMeta.icon, className: 'nst-hub-badge' }, memoMeta.label)),
                  h('p', { className: 'nst-hub-rail-helper' }, '仅本机加密保存；「已标记本人登录」是你自己的确认，插件未验证。'))),
              h('p', { className: 'nst-hub-relnote' },
                h(Icon, { name: 'info', size: 13 }),
                h('span', null, HUB_RENOTE)))),
          // ---------- 二级标签：下划线式，默认「番茄通道」；不与顶层页签共用 id 前缀 ----------
          h('div', { className: 'nst-hub-tabs', role: 'tablist', 'aria-label': '番茄账号视图' },
            hubTab('channel', '番茄通道', 'plug'),
            hubTab('memo', '登录备忘', 'lock')),
          // ---------- 两个视图始终同时挂载，仅用 hidden 切换（条件渲染会丢草稿/重置轮询，禁止） ----------
          h('div', {
            className: 'nst-hub-panel', id: 'nst-hub-panel-channel', role: 'tabpanel',
            'aria-labelledby': 'nst-hub-tab-channel', hidden: hubView === 'memo' ? true : undefined,
          }, h(FanqiePanel, {
            channel: props.channel != null ? props.channel : null,
            publishState: props.publishState != null ? props.publishState : null,
            onChannelUpdate: props.onChannelUpdate, onPublishUpdate: props.onPublishUpdate,
            onFetchChannel: props.onFetchChannel, onToast: props.onToast,
          })),
          h('div', {
            className: 'nst-hub-panel', id: 'nst-hub-panel-memo', role: 'tabpanel',
            'aria-labelledby': 'nst-hub-tab-memo', hidden: hubView === 'channel' ? true : undefined,
          }, h(AccountsPanel, {
            embedded: true,
            platforms: platforms, accounts: accounts,
            vaultAvailable: props.vaultAvailable, vaultWarning: props.vaultWarning,
            onAccountSaved: props.onAccountSaved, onRefresh: props.onRefreshAccounts, onToast: props.onToast,
          }))));
    }

    // =====================================================================
    // 8.5 模型设置（第三 tab：模型池 + 架构模型分配；草稿由 StudioPanel 持有）
    // =====================================================================
    function ModelPoolCard(props) {
      const m = props.model;
      const idx = props.index;
      const p = 'nst-ms-model-' + safeId(m.id);
      const isBuiltin = !!m.builtin;
      const isLocal = m.kind === 'local';
      const disabled = !!props.saving;
      const errs = props.errors || {};
      const hasErr = !!(errs.name || errs.provider || errs.model || errs.note);
      return h('article', {
        className: 'nst-model-card',
        style: { '--nst-i': String(idx) },
        'data-kind': isLocal ? 'local' : 'api',
        'data-enabled': m.enabled ? '1' : '0',
        'data-error': hasErr ? '1' : undefined,
        'aria-label': (str(m.name).trim() || m.id) + ' 模型卡',
      },
        h('div', { className: 'nst-model-head' },
          h('span', { className: 'nst-model-emblem', 'data-kind': isLocal ? 'local' : 'api', 'aria-hidden': 'true' },
            h(Icon, { name: isLocal ? 'cpu' : 'sparkle', size: 20 })),
          h('div', { className: 'nst-model-titlewrap' },
            h('div', { className: 'nst-model-titlerow' },
              h('h4', { className: 'nst-model-name' }, str(m.name).trim() || '未命名模型'),
              h(Badge, { tone: isLocal ? 'teal' : 'amber', icon: isLocal ? 'cpu' : 'sparkle' }, isLocal ? '本地' : 'API'),
              isBuiltin
                ? h('span', { className: 'nst-model-tag' }, '内置')
                : h('span', { className: 'nst-model-tag nst-model-tag-custom' }, '自定义')),
            h('p', { className: 'nst-model-idline' },
              h('span', { className: 'nst-mono' }, m.id),
              h('span', { className: 'nst-model-id-hint' }, isBuiltin ? '内置 ID · 不可修改' : '自定义 ID · 不可修改'))),
          h('div', { className: 'nst-model-switch' },
            h(Toggle, {
              id: p + '-enabled',
              checked: !!m.enabled,
              disabled: disabled,
              onChange: (v) => props.onToggle(idx, v),
              label: m.enabled ? '已启用' : '已停用',
            }))),
        props.blockedMsg ? h('p', { className: 'nst-model-blocked', role: 'status' },
          h(Icon, { name: 'alert', size: 13 }), h('span', null, props.blockedMsg)) : null,
        h('div', { className: 'nst-model-fields' },
          h(Field, { id: p + '-name', label: '显示名称', required: true, hint: '最多 60 字', error: errs.name },
            h(TextInput, {
              id: p + '-name', value: m.name, onChange: (e) => props.onChange(idx, 'name', e.target.value),
              placeholder: '例如：本地 Strata · Qwen', maxLength: 60, autoComplete: 'off', disabled: disabled,
              invalid: !!errs.name, 'aria-describedby': errs.name ? p + '-name-err' : undefined,
            })),
          h('div', { className: 'nst-grid-2' },
            h(Field, { id: p + '-provider', label: 'Provider ID', required: true, hint: '字母、数字与 . _ : / -', error: errs.provider },
              h(TextInput, {
                id: p + '-provider', className: 'nst-input-mono', value: m.provider, onChange: (e) => props.onChange(idx, 'provider', e.target.value),
                placeholder: '例如 qwen / local', maxLength: 120, autoComplete: 'off', spellCheck: false, disabled: disabled,
                invalid: !!errs.provider, 'aria-describedby': errs.provider ? p + '-provider-err' : undefined,
              })),
            h(Field, { id: p + '-model', label: 'Model ID', required: true, hint: '上游模型标识，1–120 字符', error: errs.model },
              h(TextInput, {
                id: p + '-model', className: 'nst-input-mono', value: m.model, onChange: (e) => props.onChange(idx, 'model', e.target.value),
                placeholder: '例如 qwen4-35b-a3b-balanced', maxLength: 120, autoComplete: 'off', spellCheck: false, disabled: disabled,
                invalid: !!errs.model, 'aria-describedby': errs.model ? p + '-model-err' : undefined,
              }))),
          h('div', { className: 'nst-grid-2' },
            h(Field, { id: p + '-kind', label: '模型类型', hint: isBuiltin ? '内置类型固定，不可更改' : undefined },
              h(Select, {
                id: p + '-kind', value: isLocal ? 'local' : 'api', options: MODEL_KIND_OPTIONS,
                onChange: (v) => props.onChange(idx, 'kind', v), disabled: disabled || isBuiltin,
              })),
            h(Field, { id: p + '-note', label: '备注', hint: '选填，最多 300 字', error: errs.note },
              h(TextInput, {
                id: p + '-note', value: m.note, onChange: (e) => props.onChange(idx, 'note', e.target.value),
                placeholder: '例如：用于润色与去 AI 味', maxLength: 300, autoComplete: 'off', disabled: disabled,
                invalid: !!errs.note, 'aria-describedby': errs.note ? p + '-note-err' : undefined,
              })))),
        h('div', { className: 'nst-model-foot' },
          h('span', { className: 'nst-model-foot-hint' },
            isBuiltin
              ? '内置模型始终保留在模型池中，不可移除'
              : (props.usage > 0 ? ('正被 ' + props.usage + ' 个岗位引用，暂不可移除') : '尚未被岗位引用，可移除')),
          !isBuiltin
            ? (props.confirming
              ? h(ConfirmInline, {
                text: '移除这个自定义模型？保存后生效。', confirmLabel: '确认移除', disabled: disabled,
                onCancel: props.onCancelRemove, onConfirm: props.onConfirmRemove,
              })
              : h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-danger-ghost', onClick: props.onAskRemove, disabled: disabled },
                h(Icon, { name: 'trash', size: 14 }), '移除'))
            : null));
    }

    function ModelSettingsPanel(props) {
      const feature = props.feature;
      const draft = props.draft;
      const catalog = (feature && feature.catalog) ? feature.catalog : [];
      const [confirmRemove, setConfirmRemove] = useState('');
      const [blocked, setBlocked] = useState({});
      const [pendingFocus, setPendingFocus] = useState('');

      useEffect(() => {
        if (!pendingFocus) return;
        const el = document.getElementById('nst-ms-model-' + safeId(pendingFocus) + '-name');
        if (el && typeof el.focus === 'function') {
          try {
            el.focus();
            if (typeof el.select === 'function') el.select();
          } catch (e) { /* ignore */ }
        }
        setPendingFocus('');
      }, [pendingFocus, draft ? draft.models.length : 0]);

      if (!feature || !feature.available || !draft) {
        return h('section', { className: 'nst-models', 'aria-labelledby': 'nst-sec-models' },
          h('div', { className: 'nst-shelf-head' },
            h('div', null,
              h('h2', { className: 'nst-section-title', id: 'nst-sec-models' }, '模型设置'),
              h('p', { className: 'nst-section-sub' }, MODELS_SUBTITLE))),
          h('div', { className: 'nst-panel nst-empty-panel', role: 'status' },
            h('span', { className: 'nst-placeholder-ico', style: { color: 'var(--nst-teal)', background: 'var(--nst-teal-soft)', borderColor: 'var(--nst-teal-line)' } },
              h(Icon, { name: 'cpu', size: 20 })),
            h('p', { className: 'nst-placeholder-title' }, '模型设置数据尚未就绪'),
            h('p', { className: 'nst-placeholder-text' }, '当前工坊服务还没有返回模型池与岗位分配数据。请确认插件已升级到包含「模型设置」的版本，然后点击右上角「刷新」重新读取。')));
      }

      const models = draft.models;
      const roles = catalog;
      const enabledCount = models.filter((m) => m.enabled).length;
      const localCount = models.filter((m) => m.kind === 'local').length;
      const apiCount = models.filter((m) => m.kind === 'api').length;
      const updatedText = formatDateTime(feature.settings && feature.settings.updatedAt);
      const issues = props.issues || [];
      const showErrors = !!props.showErrors;
      const saving = !!props.saving;
      const dirty = !!props.dirty;
      const issueMap = {};
      issues.forEach((it) => { if (!issueMap[it.key]) issueMap[it.key] = it.message; });
      const errFor = (key) => ((showErrors && issueMap[key]) ? issueMap[key] : '');
      // 用户主权口径：没有任何默认 / 建议分配，只统计“用户已经选择了主用模型的岗位”。
      const assignedCount = roles.filter((r) => {
        const a = draft.assignments && draft.assignments[r.id];
        return !!(a && str(a.modelId));
      }).length;
      const unassignedCount = roles.length - assignedCount;
      const allUnassigned = roles.length > 0 && assignedCount === 0;
      const hasAnySelection = roles.some((r) => {
        const a = draft.assignments && draft.assignments[r.id];
        return !!(a && (str(a.modelId) || str(a.backupModelId)));
      });
      const usageCounts = computeModelUsage(draft, roles);
      const blockedTextFor = (id) => {
        const blk = blocked[id];
        if (!blk) return '';
        if (blk.usage !== undefined && (usageCounts[id] || 0) <= 0) return '';
        return blk.text;
      };
      const depts = [];
      roles.forEach((role) => {
        let g = null;
        for (let i = 0; i < depts.length; i++) if (depts[i].name === role.dept) g = depts[i];
        if (!g) { g = { name: role.dept, roles: [] }; depts.push(g); }
        g.roles.push(role);
      });

      const edit = (fn) => { setBlocked({}); props.setDraft(fn); };
      const updateModel = (index, key, value) => edit((d) => (d
        ? Object.assign({}, d, { models: d.models.map((m, i) => (i === index ? Object.assign({}, m, { [key]: value }) : m)) })
        : d));
      const toggleModel = (index, nextEnabled) => {
        const m = models[index];
        if (!m) return;
        if (!nextEnabled) {
          const used = usageCounts[m.id] || 0;
          if (used > 0) {
            setBlocked((b) => Object.assign({}, b, { [m.id]: { text: '仍被 ' + used + ' 个岗位使用，请先改配这些岗位的主用或备用模型，再停用它。', usage: used } }));
            return;
          }
          if (enabledCount <= 1 && m.enabled) {
            setBlocked((b) => Object.assign({}, b, { [m.id]: { text: '至少需要保留 1 个启用的模型，请先启用其它模型。' } }));
            return;
          }
        }
        setConfirmRemove('');
        updateModel(index, 'enabled', !!nextEnabled);
      };
      const updateAssign = (roleId, key, value) => edit((d) => {
        if (!d) return d;
        const cur = d.assignments[roleId] || { modelId: '', backupModelId: '' };
        const next = Object.assign({}, cur, { [key]: value });
        // 主用改为空（未分配）或改到与当前备用相同时，自动清空该岗位的备用模型（备用不能脱离主用，也不能与主用相同）。
        if (key === 'modelId' && (!value || (str(next.backupModelId) && str(next.backupModelId) === value))) next.backupModelId = '';
        return Object.assign({}, d, { assignments: Object.assign({}, d.assignments, { [roleId]: next }) });
      });
      const addModel = () => {
        if (saving || models.length >= 12) return;
        const used = {};
        models.forEach((m) => { used[m.id] = true; });
        let n = 1;
        while (used['custom-' + n]) n += 1;
        const id = 'custom-' + n;
        setConfirmRemove('');
        setBlocked({});
        props.setDraft((d) => (d
          ? Object.assign({}, d, { models: d.models.concat([{ id: id, name: '新模型', kind: 'api', provider: '', model: '', note: '', enabled: true, builtin: false }]) })
          : d));
        setPendingFocus(id);
      };
      const askRemove = (index) => {
        const m = models[index];
        if (!m || m.builtin) return;
        const used = usageCounts[m.id] || 0;
        if (used > 0) {
          setConfirmRemove('');
          setBlocked((b) => Object.assign({}, b, { [m.id]: { text: '仍被 ' + used + ' 个岗位使用，请先改配这些岗位的主用或备用模型，再移除它。', usage: used } }));
          return;
        }
        setBlocked({});
        setConfirmRemove(m.id);
      };
      const confirmRemoveModel = (index) => {
        setConfirmRemove('');
        edit((d) => (d ? Object.assign({}, d, { models: d.models.filter((m, i) => i !== index) }) : d));
      };

      const renderRole = (role) => {
        const rid = safeId(role.id);
        const a = (draft.assignments && draft.assignments[role.id]) ? draft.assignments[role.id] : { modelId: '', backupModelId: '' };
        const primaryFieldId = 'nst-ms-role-' + rid + '-primary';
        const backupFieldId = 'nst-ms-role-' + rid + '-backup';
        const primaryErr = errFor('role-' + role.id);
        const backupErr = errFor('role-' + role.id + '-backup');
        const modelId = str(a.modelId);
        const backupId = str(a.backupModelId);
        const isAssigned = !!modelId;
        const selModel = models.find((m) => m.id === modelId);
        const selNeedsFix = isAssigned && (!selModel || !selModel.enabled);
        return h('article', {
          className: 'nst-role-card', key: role.id,
          'data-assigned': isAssigned ? '1' : '0',
          'data-error': (primaryErr || backupErr) ? '1' : undefined,
        },
          h('div', { className: 'nst-role-top' },
            h('span', { className: 'nst-role-id nst-mono' }, role.id),
            h('h5', { className: 'nst-role-name' }, role.name),
            h('div', { className: 'nst-role-badges' },
              !isAssigned
                ? h('span', { className: 'nst-role-unset' }, '待你设置')
                : (selNeedsFix ? h('span', { className: 'nst-role-fix', title: '当前选中的模型已停用或不在模型池中' }, '需改配') : null))),
          role.duty ? h('p', { className: 'nst-role-duty' }, role.duty) : null,
          h('div', { className: 'nst-role-controls' },
            h(Field, { id: primaryFieldId, label: '主用模型', error: primaryErr },
              h(Select, {
                id: primaryFieldId, value: modelId, options: primaryModelOptions(models, modelId),
                onChange: (v) => updateAssign(role.id, 'modelId', v), disabled: saving,
                invalid: !!primaryErr, 'aria-describedby': primaryErr ? primaryFieldId + '-err' : undefined,
              })),
            h(Field, { id: backupFieldId, label: '备用 / 复核模型（可选）', hint: isAssigned ? '疑难 / 重点章时启用' : '先选择主用模型', error: backupErr },
              h(Select, {
                id: backupFieldId, value: backupId, options: backupModelOptions(models, backupId, modelId),
                onChange: (v) => updateAssign(role.id, 'backupModelId', v), disabled: saving || !isAssigned,
                invalid: !!backupErr, 'aria-describedby': backupErr ? backupFieldId + '-err' : undefined,
              }))));
      };

      return h('div', { className: 'nst-models' },
        h('div', { className: 'nst-models-head' },
          h('div', { className: 'nst-models-titlewrap' },
            h('h2', { className: 'nst-section-title', id: 'nst-sec-models' }, '模型设置'),
            h('p', { className: 'nst-section-sub' }, MODELS_SUBTITLE)),
          h('div', { className: 'nst-models-actions' },
            (props.savedAt && !dirty && !saving) ? h('span', { className: 'nst-saved-chip' },
              h(Icon, { name: 'check', size: 13, strokeWidth: 2.2 }), '模型设置已保存 · ' + formatClock(props.savedAt)) : null,
            (dirty && !saving) ? h('span', { className: 'nst-unsaved' },
              h('span', { className: 'nst-unsaved-dot', 'aria-hidden': 'true' }), '有未保存的更改') : null,
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-sm nst-btn-soft', onClick: props.onRestoreDefaults,
              disabled: saving || !props.hasDefaults,
              title: props.hasDefaults ? '用默认方案覆盖当前草稿的模型池与 26 个岗位分配（仅本页草稿，保存后生效）' : '当前工坊数据缺少默认方案，暂时无法恢复',
            }, h(Icon, { name: 'refresh', size: 14 }), '恢复默认方案'),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', onClick: props.onClear,
              disabled: saving || !hasAnySelection,
              title: '清空所有岗位的主用与备用模型选择（仅本页草稿，不影响模型池；保存后生效）',
            }, h(Icon, { name: 'trash', size: 14 }), '清空全部岗位'),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-primary', onClick: props.onSave,
              disabled: !dirty || saving, 'aria-busy': saving ? 'true' : undefined,
            }, saving ? h(Spinner) : h(Icon, { name: 'check', size: 16, strokeWidth: 2 }), saving ? '保存中…' : '保存模型设置'))),

        h('div', { className: 'nst-models-meta', role: 'list', 'aria-label': '模型设置统计' },
          h('span', { className: 'nst-meta-pill', role: 'listitem' },
            h(Icon, { name: 'cpu', size: 13 }), '模型 ', h('b', null, String(models.length)), ' 个',
            h('span', { className: 'nst-meta-soft' }, '· 启用 ' + enabledCount)),
          h('span', { className: 'nst-meta-pill', 'data-tone': 'teal', role: 'listitem' },
            h('span', { className: 'nst-status-dot', 'aria-hidden': 'true' }), '本地 ', h('b', null, String(localCount))),
          h('span', { className: 'nst-meta-pill', 'data-tone': 'amber', role: 'listitem' },
            h('span', { className: 'nst-status-dot', 'aria-hidden': 'true' }), 'API ', h('b', null, String(apiCount))),
          h('span', { className: 'nst-meta-pill', 'data-tone': assignedCount > 0 ? 'teal' : undefined, role: 'listitem' },
            h(Icon, { name: 'checkCircle', size: 13 }), '已分配 ', h('b', null, String(assignedCount)), ' / ' + roles.length),
          h('span', { className: 'nst-meta-pill', 'data-tone': unassignedCount > 0 ? 'amber' : undefined, role: 'listitem' },
            h(Icon, { name: 'pen', size: 13 }), '未分配 ', h('b', null, String(unassignedCount))),
          allUnassigned ? h('span', { className: 'nst-meta-pill nst-meta-wait', role: 'listitem' }, '待你设置') : null,
          h('span', { className: 'nst-meta-pill nst-meta-updated', role: 'listitem' },
            h(Icon, { name: 'clock', size: 13 }), updatedText ? '最近保存 ' + updatedText : '尚未保存过模型设置')),

        h('p', { className: 'nst-models-hint' },
          h(Icon, { name: 'info', size: 12 }),
          '默认方案只是起点：可以改动任意岗位的主用或备用模型，也可以清空全部岗位重新设置；保存后以你的设置为准。'),

        props.notice ? h('p', { className: 'nst-notice nst-models-notice' }, h(Icon, { name: 'info', size: 14 }), h('span', null, props.notice)) : null,

        props.error ? h(Alert, {
          tone: 'error', role: 'alert', className: 'nst-mt', title: '模型设置没有保存成功',
          text: props.error + ' 已填写的模型设置都还在，请检查后重试。',
        }) : null,

        (showErrors && issues.length > 0) ? h(Alert, {
          tone: 'error', role: 'alert', className: 'nst-mt', id: 'nst-ms-issues',
          title: '还有 ' + issues.length + ' 处内容需要先完善，暂时不能保存',
        }, h('ul', { className: 'nst-issue-list' }, issues.map((it, i) => h('li', { key: i }, it.message)))) : null,

        // ---------------- 区块 A：模型池 ----------------
        h('section', { className: 'nst-panel nst-pool-panel', 'aria-labelledby': 'nst-ms-pool-title' },
          h('div', { className: 'nst-panel-head' },
            h('div', null,
              h('h3', { className: 'nst-panel-title', id: 'nst-ms-pool-title' },
                h('span', { className: 'nst-panel-ico' }, h(Icon, { name: 'cpu', size: 16 })),
                '模型池',
                h('span', { className: 'nst-count' }, models.length + ' / 12')),
              h('p', { className: 'nst-panel-sub' }, '工坊可调用的模型清单：本地引擎与 API 模型。只有启用的模型才会出现在岗位的主用选项中。'))),
          h('div', { className: 'nst-pool-grid' }, models.map((m, i) => h(ModelPoolCard, {
            key: m.id, model: m, index: i,
            errors: {
              name: errFor('model-' + m.id + '-name'),
              provider: errFor('model-' + m.id + '-provider'),
              model: errFor('model-' + m.id + '-model'),
              note: errFor('model-' + m.id + '-note'),
            },
            usage: usageCounts[m.id] || 0,
            blockedMsg: blockedTextFor(m.id),
            confirming: confirmRemove === m.id,
            saving: saving,
            onChange: updateModel,
            onToggle: toggleModel,
            onAskRemove: () => askRemove(i),
            onCancelRemove: () => setConfirmRemove(''),
            onConfirmRemove: () => confirmRemoveModel(i),
          }))),
          h('button', {
            type: 'button', className: 'nst-add-btn', onClick: addModel,
            disabled: saving || models.length >= 12,
          }, h(Icon, { name: 'plus', size: 15 }), '添加模型'),
          models.length >= 12
            ? h('p', { className: 'nst-limit-note' }, '模型池已达 12 个上限；如需新增，请先移除未被岗位引用的自定义模型。')
            : h('p', { className: 'nst-limit-note' }, '自定义模型 ID 自动生成（custom-1、custom-2…，自动避让已占用编号）；内置模型始终保留在模型池中，可改名称与参数，不可移除。')),

        // ---------------- 区块 B：架构模型分配 ----------------
        h('section', { className: 'nst-arch', 'aria-labelledby': 'nst-ms-arch-title' },
          h('div', { className: 'nst-arch-head' },
            h('div', { className: 'nst-arch-titlewrap' },
              h('h3', { className: 'nst-panel-title nst-arch-title', id: 'nst-ms-arch-title' },
                h('span', { className: 'nst-panel-ico', 'data-tone': 'amber' }, h(Icon, { name: 'key', size: 16 })),
                '架构模型分配',
                h('span', { className: 'nst-count' }, roles.length + ' 个岗位')),
              h('p', { className: 'nst-arch-sub' }, '每个岗位的主用与备用 / 复核模型都可以自由修改：默认已为你预填一套方案（v0.3 参考），也可以把任意岗位改为未分配，或清空后重新设置。'))),
          allUnassigned ? h('div', { className: 'nst-arch-empty', role: 'status' },
            h('span', { className: 'nst-arch-empty-ico', 'aria-hidden': 'true' }, h(Icon, { name: 'pen', size: 16 })),
            h('div', { className: 'nst-arch-empty-body' },
              h('p', { className: 'nst-arch-empty-title' }, '当前还没有为任何岗位选择模型。'),
              h('p', { className: 'nst-arch-empty-text' }, '可以在下方逐岗选择主用模型，需要时再选一个备用 / 复核模型；也可以点「恢复默认方案」填入 v0.3 参考方案。保存后以你的设置为准，未分配岗位保持为空。'))) : null,
          h(Alert, {
            tone: 'info', icon: 'info', className: 'nst-arch-note',
            text: '保存后以你的设置为准（未分配的岗位保持为空）；修改只影响本工坊保存的分配表，不会改动 DSH 全局模型或当前会话模型，API 凭证由 DSH 模型配置管理。',
          }),
          depts.map((dept, di) => h('section', {
            className: 'nst-dept', key: dept.name, 'data-accent': String(di % 4),
            'aria-labelledby': 'nst-ms-dept-' + di,
          },
            h('div', { className: 'nst-dept-head' },
              h('span', { className: 'nst-dept-mark', 'aria-hidden': 'true' }),
              h('h4', { className: 'nst-dept-title', id: 'nst-ms-dept-' + di }, dept.name),
              h('span', { className: 'nst-dept-count' }, dept.roles.length + ' 个岗位'),
              h('span', { className: 'nst-dept-line', 'aria-hidden': 'true' })),
            h('div', { className: 'nst-role-grid' }, dept.roles.map(renderRole))))),

        // ---------------- sticky 保存条 ----------------
        h('div', { className: 'nst-savebar', 'data-dirty': dirty ? '1' : '0' },
          h('span', { className: 'nst-savebar-status' },
            saving
              ? [h(Spinner, { key: 's' }), h('span', { key: 't' }, '保存中…')]
              : dirty
                ? [h('span', { key: 'd', className: 'nst-status-dot', 'aria-hidden': 'true' }), h('span', { key: 't' }, '有未保存的更改 · 仅重置本页草稿，保存后才会生效')]
                : [h(Icon, { key: 'i', name: 'checkCircle', size: 15 }), h('span', { key: 't' }, props.savedAt ? ('模型设置已保存 · ' + formatClock(props.savedAt)) : (updatedText ? ('模型设置已保存 · ' + updatedText) : '当前为已保存的模型设置'))]),
          h('span', { className: 'nst-savebar-actions' },
            h('button', { type: 'button', className: 'nst-btn nst-btn-ghost', onClick: props.onReset, disabled: !dirty || saving }, '还原'),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-primary', onClick: props.onSave,
              disabled: !dirty || saving, 'aria-busy': saving ? 'true' : undefined,
            }, saving ? h(Spinner) : h(Icon, { name: 'check', size: 16, strokeWidth: 2 }), saving ? '保存中…' : (dirty ? '保存模型设置' : '已保存')))));
    }

    // =====================================================================
    // 8.6 番茄通道（第八轮起位于「平台账号」页签内：仅专用登录窗口 + 只读登录状态检测；不提供上传 / 存草稿 / 发布）
    // =====================================================================
    function FanqiePanel(props) {
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [ackOpen, setAckOpen] = useState(false);
      const [ackChecked, setAckChecked] = useState(false);
      const [confirmReset, setConfirmReset] = useState(false);
      const [fetchedChannel, setFetchedChannel] = useState(null);
      const aliveRef = useRef(true);
      const autoLoadedRef = useRef(false);

      useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
      }, []);

      const rawChannel = props.channel != null ? props.channel : fetchedChannel;

      // 只读 GET /fanqie/status：进入「平台账号」页签且 state.fanqieChannel 缺失时自动调用一次，或由「刷新状态 / 重试」手动触发。
      const loadStatus = async (manual) => {
        setBusy('status');
        setError('');
        if (manual) setNotice('');
        try {
          const res = await props.onFetchChannel();
          if (!aliveRef.current) return;
          if (res && typeof res === 'object') setFetchedChannel(res);
          setNotice(manual ? '通道状态已刷新。' : '已读取通道状态。');
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      useEffect(() => {
        if (props.channel == null && !autoLoadedRef.current) {
          autoLoadedRef.current = true;
          loadStatus(false);
        }
        // 仅在挂载时按需拉取只读状态；绝不自动打开浏览器，也绝不自动发送任何写请求。
      }, []);

      // ---------------- 自动发布新章节（Phase 2）本地状态与轮询（所有 hooks 必须在条件 return 之前） ----------------
      const [publish, setPublish] = useState(() => normalizeFanqiePublish(props.publishState));
      const [pubUnsupported, setPubUnsupported] = useState(false);
      const [pubLoaded, setPubLoaded] = useState(() => !!normalizeFanqiePublish(props.publishState));
      const [pubLoading, setPubLoading] = useState(false);
      const [pubError, setPubError] = useState('');
      const [pubNotice, setPubNotice] = useState('');
      const [projectId, setProjectId] = useState('');
      const [sourceKey, setSourceKey] = useState('');
      const [numberText, setNumberText] = useState('');
      const [titleText, setTitleText] = useState('');
      const [check1, setCheck1] = useState(false);
      const [check2, setCheck2] = useState(false);
      const [confirmOpen, setConfirmOpen] = useState(false);
      const [submittingPublish, setSubmittingPublish] = useState(false);
      const autoPubLoadedRef = useRef(false);
      const pubRefreshingRef = useRef(false);
      const pollInFlightRef = useRef(false);
      const pollFailsRef = useRef(0);
      const pollStartRef = useRef(0);

      const commitPublish = (rawLike) => {
        const np = normalizeFanqiePublish(rawLike);
        if (!np) return null;
        setPublish(np);
        setPubLoaded(true);
        if (props.onPublishUpdate) {
          props.onPublishUpdate({ boundBooks: np.boundBooks, candidates: np.candidates, activeJobId: np.activeJobId, recentJobs: np.jobs });
        }
        return np;
      };

      const loadPublishStatus = async (manual) => {
        if (pubRefreshingRef.current) return null;
        pubRefreshingRef.current = true;
        setPubLoading(true);
        setPubError('');
        try {
          const res = await getJson('/fanqie/publish/status');
          if (!aliveRef.current) return null;
          const np = commitPublish({ boundBooks: res && res.boundBooks, candidates: res && res.candidates, activeJobId: res && res.activeJobId, recentJobs: res && res.jobs });
          setPubUnsupported(false);
          if (manual) setPubNotice('发布状态已刷新。');
          return np;
        } catch (err) {
          if (!aliveRef.current) return null;
          if (err && err.status === 404) { setPubUnsupported(true); setPubError(''); return null; }
          setPubError('刷新发布状态失败：' + friendlyError(err));
          return null;
        } finally {
          pubRefreshingRef.current = false;
          if (aliveRef.current) setPubLoading(false);
        }
      };

      // 父级 state.fanqiePublish（例如头部刷新后）变化时同步到本地发布状态。
      useEffect(() => {
        const np = normalizeFanqiePublish(props.publishState);
        if (np) { setPublish(np); setPubLoaded(true); }
      }, [props.publishState]);

      // 进入「平台账号」页签：旧 state 缺 fanqiePublish 时自动只读 GET /fanqie/publish/status 一次（不提交、不启动浏览器）。
      useEffect(() => {
        if (props.publishState == null && !autoPubLoadedRef.current) {
          autoPubLoadedRef.current = true;
          loadPublishStatus(false);
        }
      }, []);

      const publishJobs = publish ? publish.jobs : [];
      const hasRunningJob = publishJobs.some((j) => j.status === 'running' || j.status === 'queued');

      // 仅当存在 running 任务时每 2 秒轮询 GET /fanqie/publish/status；running 结束 / 卸载 / 超时（约 5 分钟）自动停止。
      useEffect(() => {
        if (!hasRunningJob) return undefined;
        pollStartRef.current = Date.now();
        pollFailsRef.current = 0;
        let stopped = false;
        const timer = setInterval(async () => {
          if (stopped || !aliveRef.current) return;
          if (Date.now() - pollStartRef.current > PUBLISH_POLL_MAX_MS) {
            clearInterval(timer);
            if (aliveRef.current) setPubNotice('发布仍在进行中，自动刷新已暂停（已超过约 5 分钟）。请勿关闭登录窗口；稍后可点击「刷新发布状态」查看最新进度。');
            return;
          }
          if (pollInFlightRef.current) return;
          pollInFlightRef.current = true;
          try {
            const res = await getJson('/fanqie/publish/status');
            if (stopped || !aliveRef.current) return;
            pollFailsRef.current = 0;
            commitPublish({ boundBooks: res && res.boundBooks, candidates: res && res.candidates, activeJobId: res && res.activeJobId, recentJobs: res && res.jobs });
          } catch (err) {
            if (err && err.status === 404) { clearInterval(timer); if (aliveRef.current) setPubUnsupported(true); return; }
            pollFailsRef.current += 1;
            if (pollFailsRef.current >= 3) {
              clearInterval(timer);
              if (aliveRef.current) setPubError('自动刷新发布状态连续失败 3 次，已暂停轮询：' + friendlyError(err) + ' 可稍后点击「刷新发布状态」重试。');
            }
          } finally {
            pollInFlightRef.current = false;
          }
        }, PUBLISH_POLL_MS);
        return () => { stopped = true; clearInterval(timer); };
      }, [hasRunningJob]);

      // running → 终态时给出一次提示；失败 / 拦截不会自动重试。
      const prevRunningRef = useRef(false);
      useEffect(() => {
        const wasRunning = prevRunningRef.current;
        prevRunningRef.current = hasRunningJob;
        if (!wasRunning || hasRunningJob || !publish) return;
        const done = publish.jobs.filter((j) => j.status !== 'running' && j.status !== 'queued').slice().sort((a, b) => str(b.updatedAt || b.createdAt).localeCompare(str(a.updatedAt || a.createdAt)))[0];
        if (!done) return;
        if (done.status === 'submitted_for_review') {
          setPubNotice('发布任务已结束：第 ' + (done.number !== null ? done.number : '?') + ' 章已提交审核（审核中，尚未公开发布），请以平台审核结果为准。');
        } else if (done.status === 'failed') {
          setPubError('发布未完成：' + ((done.error && done.error.message) || '任务失败，请查看发布记录。') + ' 插件不会自动重试；确认原因后可修改信息重新提交。');
        } else if (done.status === 'blocked') {
          setPubError('发布已拦截：' + ((done.error && done.error.message) || '请查看发布记录。') + ' 插件不会自动重试。');
        } else {
          setPubNotice('发布任务状态已更新为：' + (PUBLISH_JOB_STATUS[done.status] ? PUBLISH_JOB_STATUS[done.status].label : done.status) + '。');
        }
      }, [hasRunningJob, publish]);

      // 默认项目：第一本已绑定书目；发布数据变化时保持用户已选的有效项目。
      useEffect(() => {
        if (!publish) return;
        const bb = publish.boundBooks;
        if (!bb.length) { if (projectId) setProjectId(''); return; }
        if (!bb.some((b) => b.projectId === projectId)) {
          const pref = bb[0];
          setProjectId(pref.projectId);
        }
      }, [publish, projectId]);

      // 定稿文件默认值：仅当所选项目只有 1 个候选时自动选中并预填序号；多个候选时不替用户选。
      useEffect(() => {
        if (!publish) return;
        const list = publish.candidates.filter((c) => c.projectId === projectId).slice().sort((a, b) => {
          const an = (typeof a.chapterNumber === 'number') ? a.chapterNumber : Number.MAX_SAFE_INTEGER;
          const bn = (typeof b.chapterNumber === 'number') ? b.chapterNumber : Number.MAX_SAFE_INTEGER;
          if (an !== bn) return an - bn;
          return str(a.fileName).localeCompare(str(b.fileName), 'zh-CN');
        });
        const valid = list.some((c) => (c.relativePath || c.fileName) === sourceKey);
        if (!valid) {
          setConfirmOpen(false);
          setCheck1(false);
          setCheck2(false);
          if (list.length === 1) {
            const c = list[0];
            setSourceKey(c.relativePath || c.fileName);
            const cn = (typeof c.chapterNumber === 'number' && c.chapterNumber >= 1) ? c.chapterNumber : parseCandidateNumber(c.fileName);
            setNumberText(cn ? String(cn) : '');
          } else if (sourceKey) {
            setSourceKey('');
            setNumberText('');
          }
        }
      }, [publish, projectId]);

      const applyChannel = (raw) => {
        if (raw && typeof raw === 'object' && aliveRef.current) {
          props.onChannelUpdate(raw);
          if (props.channel == null) setFetchedChannel(raw);
        }
      };

      const handleOpen = async () => {
        if (busy || !ackChecked) return;
        setBusy('open');
        setError('');
        setNotice('');
        try {
          // 只有用户明确勾选「我已知晓，由我本人登录」并点击「确认并打开」后才会发送 acknowledge:true。
          const res = await postJson('/fanqie/login/open', { platformId: 'fanqie', acknowledge: true });
          if (!aliveRef.current) return;
          if (res && res.channel) applyChannel(res.channel);
          setAckOpen(false);
          setAckChecked(false);
          const already = !!(res && res.alreadyOpen);
          setNotice(already
            ? '登录窗口已打开。请在已打开的专用 Chrome 窗口内由你本人完成登录（扫码 / 短信 / 密码），完成后再点「检测登录状态」。'
            : '已打开番茄登录窗口。请在专用 Chrome 窗口内由你本人完成登录（扫码 / 短信 / 密码），完成后再点「检测登录状态」。');
          if (props.onToast) props.onToast(already ? '登录窗口已打开' : '已打开番茄登录窗口');
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      const handleProbe = async () => {
        if (busy) return;
        setBusy('probe');
        setError('');
        setNotice('');
        try {
          const res = await postJson('/fanqie/probe', {});
          if (!aliveRef.current) return;
          const next = (res && res.channel && typeof res.channel === 'object') ? res.channel : null;
          if (next) applyChannel(next);
          setConfirmReset(false);
          const st = next ? normalizeFanqieChannel(next).state : normalizeFanqieChannel(rawChannel).state;
          if (st === 'logged_in') setNotice('已进入作家后台（插件只读探针确认；未验证发布能力）。');
          else if (st === 'not_logged_in') setNotice('还没有检测到作家后台，请在弹出的 Chrome 窗口完成登录后再试。');
          else if (st === 'window_closed') setNotice('登录窗口已关闭。如需继续，请重新打开登录窗口并完成登录。');
          else if (st === 'browser_missing') setNotice('未找到可用的 Chrome，请先安装 Chrome 后再试。');
          else if (st === 'profile_busy') setNotice('专用窗口被占用，请稍后重试，或直接在该窗口中完成登录。');
          else if (st === 'error') setNotice('检测时出现异常，请稍后点击「检测登录状态」重试。');
          else if (st === 'unknown') setNotice('暂时还没有读到作家后台页面，请稍等片刻后再点击「检测登录状态」重试。');
          else setNotice('检测完成。');
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      const handleClose = async () => {
        if (busy || !normalizeFanqieChannel(rawChannel).sessionOpen) return;
        setBusy('close');
        setError('');
        setNotice('');
        try {
          const res = await postJson('/fanqie/login/close', {});
          if (!aliveRef.current) return;
          if (res && res.channel) applyChannel(res.channel);
          setAckOpen(false);
          setAckChecked(false);
          setConfirmReset(false);
          setNotice('已关闭本插件打开的登录窗口（仅限本插件打开的窗口，不会影响你的其他 Chrome 窗口）。');
          if (props.onToast) props.onToast('已关闭登录窗口');
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      const handleReset = async () => {
        if (busy) return;
        setBusy('reset');
        setError('');
        setNotice('');
        try {
          const res = await postJson('/fanqie/profile/reset', { confirm: true });
          if (!aliveRef.current) return;
          if (res && res.channel) applyChannel(res.channel);
          setConfirmReset(false);
          setAckOpen(false);
          setAckChecked(false);
          setNotice('已清除专用 Chrome profile 中的登录态，并关闭本插件打开的窗口；不影响其他 Chrome / Edge，下次需要重新登录。');
          if (props.onToast) props.onToast('已清除番茄通道登录状态');
        } catch (err) {
          if (aliveRef.current) setError(friendlyError(err));
        } finally {
          if (aliveRef.current) setBusy('');
        }
      };

      if (rawChannel == null) {
        // 第九轮：不再渲染页级「番茄通道」h2 与副标题（唯一 h2「平台账号」/h3「番茄小说」归 AccountHub）；
        // head 移除后 aria-labelledby 无目标，改用 aria-label，禁止悬空引用。hooks/effects/请求逻辑零改动。
        return h('section', { className: 'nst-fq nst-fq-embed', 'aria-label': '番茄通道内容' },
          error
            ? h('div', { className: 'nst-panel nst-fq-placeholder' },
              h(Alert, { tone: 'error', role: 'alert', title: '无法读取番茄通道状态', text: error }),
              h('p', { className: 'nst-fq-placeholder-text' }, '当前工坊服务没有返回通道状态。请确认插件已升级到包含「番茄通道」的版本，然后重试；若仍失败，请联系维护者。'),
              h('button', {
                type: 'button', className: 'nst-btn nst-btn-primary', disabled: busy === 'status',
                onClick: () => { if (!busy) loadStatus(true); },
              }, h(Icon, { name: 'refresh', size: 15, className: busy === 'status' ? 'nst-spin' : '' }), busy === 'status' ? '读取中…' : '重试'))
            : h('div', { className: 'nst-panel nst-fq-placeholder', role: 'status', 'aria-live': 'polite' },
              h('span', { className: 'nst-fq-placeholder-ico' }, h(Spinner)),
              h('p', { className: 'nst-fq-placeholder-text' }, '正在读取番茄通道状态…')));
      }

      const ch = normalizeFanqieChannel(rawChannel);
      const meta = FANQIE_STATE_META[ch.state] || FANQIE_STATE_META.unknown;
      const checkedText = formatDateTime(ch.checkedAt);
      const browserName = fanqieBrowserLabel(ch.browser.name);
      const anyBusy = busy !== '';
      const openLabel = (ch.sessionOpen || ch.state === 'logged_in') ? '重新打开番茄登录窗口' : '打开番茄登录窗口';
      const capsOn = ch.writeCapabilities.draft || ch.writeCapabilities.publish;
      let activeStep = 1;
      if (ch.browser.found) {
        if (ch.state === 'logged_in') activeStep = 4;
        else if (ch.state === 'not_logged_in' || ch.sessionOpen) activeStep = 3;
        else activeStep = 2;
      }
      const steps = [
        { title: '确认浏览器', text: ch.browser.found ? ('已检测到 ' + browserName + '，可以继续下一步。') : '未在本机找到 Chrome。请先安装 Chrome（或等待后续的浏览器路径配置），再回到本页重试。' },
        { title: '打开专用登录窗口', text: '点击「打开番茄登录窗口」。插件只会打开一个独立的 Chrome 窗口，不读取或导出 Cookie，也不会自动登录。' },
        { title: '由你本人完成登录', text: '在窗口内用扫码 / 短信 / 密码登录（插件不代填、不碰验证码）。登录态由专用 Chrome profile 保存。' },
        { title: '检测登录状态', text: '登录完成后回到这里点「检测登录状态」，直到状态显示「已进入作家后台」。' },
      ];
      const loginUrlOk = isHttpUrl(ch.loginUrl);

      // ---------------- 自动发布新章节：派生状态与处理函数 ----------------
      const channelReady = ch.state === 'logged_in' && ch.sessionOpen === true;
      const publishSupport = !pubUnsupported && (pubLoaded || publish != null);
      const boundBooks = publish ? publish.boundBooks : [];
      const allCandidates = publish ? publish.candidates : [];
      const allJobs = publish ? publish.jobs : [];
      const runningJob = allJobs.find((j) => j.status === 'running' || j.status === 'queued') || null;
      const activeJobIsQueued = !!(runningJob && runningJob.status === 'queued');
      const candidateKey = (c) => c.relativePath || c.fileName;
      const projectCandidates = allCandidates.filter((c) => c.projectId === projectId).slice().sort((a, b) => {
        const an = (typeof a.chapterNumber === 'number') ? a.chapterNumber : Number.MAX_SAFE_INTEGER;
        const bn = (typeof b.chapterNumber === 'number') ? b.chapterNumber : Number.MAX_SAFE_INTEGER;
        if (an !== bn) return an - bn;
        return str(a.fileName).localeCompare(str(b.fileName), 'zh-CN');
      });
      const selectedBook = boundBooks.find((b) => b.projectId === projectId) || null;
      const selectedCand = projectCandidates.find((c) => candidateKey(c) === sourceKey) || null;
      const parsedNumber = parsePositiveInt(numberText);
      const titleTrim = titleText.trim();
      const titleLen = titleTrim.length;
      const titleValid = titleLen >= 5 && titleLen <= 30;
      const formReady = !!(channelReady && publishSupport && selectedBook && selectedCand && parsedNumber !== null && titleValid && check1 && check2 && !hasRunningJob && !submittingPublish);
      const primaryDisabled = submittingPublish || !formReady || confirmOpen;
      const pendingParts = allJobs.filter((j) => j.projectId === projectId && (j.status === 'running' || j.status === 'queued' || j.status === 'submitted_for_review') && j.number !== null).map((j) => '第 ' + j.number + ' 章' + (j.status === 'running' ? '发布中' : (j.status === 'queued' ? '排队中' : '审核中')));
      const emptyCandidatesText = '暂无待发布的新定稿章节' + (pendingParts.length ? '（已提交章节：' + pendingParts.join('、') + '）' : '');
      const titleHint = '标题需 5–30 字 · 当前 ' + titleLen + ' 字';
      const autoCandidateNumber = selectedCand ? ((typeof selectedCand.chapterNumber === 'number' && selectedCand.chapterNumber >= 1) ? selectedCand.chapterNumber : parseCandidateNumber(selectedCand.fileName)) : null;
      const fieldDisabled = !channelReady || !publishSupport || submittingPublish;
      const controlsDisabled = fieldDisabled || hasRunningJob;

      const invalidatePublishConfirm = () => {
        setConfirmOpen(false);
        setCheck1(false);
        setCheck2(false);
        setPubError('');
      };
      const handleProjectChange = (v) => {
        invalidatePublishConfirm();
        setProjectId(v);
        setSourceKey('');
        setNumberText('');
        setTitleText('');
      };
      const handleCandidateChange = (key) => {
        invalidatePublishConfirm();
        setSourceKey(key);
        const c = projectCandidates.find((x) => candidateKey(x) === key) || null;
        let n = null;
        if (c) n = (typeof c.chapterNumber === 'number' && c.chapterNumber >= 1) ? c.chapterNumber : parseCandidateNumber(c.fileName);
        setNumberText(n ? String(n) : '');
      };
      const handleNumberChange = (v) => { invalidatePublishConfirm(); setNumberText(v); };
      const handleTitleChange = (v) => { invalidatePublishConfirm(); setTitleText(v); };
      const handleCheck1 = (v) => { setConfirmOpen(false); setCheck1(v); setPubError(''); };
      const handleCheck2 = (v) => { setConfirmOpen(false); setCheck2(v); setPubError(''); };

      // 主按钮：只做校验并展开页内确认摘要，不发送任何请求。
      const openPublishConfirm = () => {
        if (submittingPublish) return;
        setPubError('');
        if (!channelReady) { setPubError('请先打开专用登录窗口并点击「检测登录状态」，直到状态显示「已进入作家后台」后再提交。'); return; }
        if (!selectedBook) { setPubError('请选择要发布到的已绑定书目。'); return; }
        if (hasRunningJob) { setPubError('已有发布任务正在进行中，请等待完成后再提交；同一章已成功提交会被后端拒绝，请勿重复提交。'); return; }
        if (!selectedCand) { setPubError(emptyCandidatesText + '。请等待后端返回新的候选定稿章节后再试。'); return; }
        if (parsedNumber === null) { setPubError('章节序号需为不小于 1 的整数。'); return; }
        if (!titleValid) { setPubError('章节标题需为 5–30 个字（当前 ' + titleLen + ' 字）。'); return; }
        if (!check1 || !check2) { setPubError('请先勾选两项确认（最终定稿不可撤回、AI 声明如实为“是”）。'); return; }
        setPubNotice('');
        setConfirmOpen(true);
      };
      const cancelPublishConfirm = () => { if (submittingPublish) return; setConfirmOpen(false); };

      // 页内确认后的真正提交：再次完整校验并二次确认两项勾选，POST /fanqie/publish/chapter。
      const submitPublish = async () => {
        if (submittingPublish) return;
        const problems = [];
        if (!channelReady) problems.push('请先打开专用登录窗口并检测登录状态，直到状态显示「已进入作家后台」。');
        if (!selectedBook) problems.push('请选择要发布到的已绑定书目。');
        if (!selectedCand) problems.push('请选择要发布的定稿文件。');
        if (parsedNumber === null) problems.push('章节序号需为不小于 1 的整数。');
        if (!titleValid) problems.push('章节标题需为 5–30 个字（当前 ' + titleLen + ' 字）。');
        if (!check1 || !check2) problems.push('请先勾选两项确认。');
        if (hasRunningJob) problems.push('已有发布任务正在进行中，请等待完成后再提交。');
        if (problems.length) { setPubError(problems.join(' ')); setConfirmOpen(false); return; }
        setSubmittingPublish(true);
        setPubError('');
        setPubNotice('');
        try {
          const book = selectedBook;
          const cand = selectedCand;
          const num = parsedNumber;
          const res = await postJson('/fanqie/publish/chapter', {
            projectId: book.projectId,
            number: num,
            title: titleTrim,
            sourceMd: cand.relativePath,
            aiDeclaration: 'yes',
            confirm: { checked: true, bookTitle: book.title },
          });
          if (!aliveRef.current) return;
          const returnedJob = (res && res.job && typeof res.job === 'object') ? normalizePublishJob(res.job) : null;
          const nowIso = new Date().toISOString();
          if (returnedJob) {
            if (!returnedJob.projectId) returnedJob.projectId = book.projectId;
            if (!returnedJob.platformBookId) returnedJob.platformBookId = book.platformBookId;
            if (returnedJob.number === null) returnedJob.number = num;
            if (!returnedJob.title) returnedJob.title = titleTrim;
            if (!returnedJob.sourceMd) returnedJob.sourceMd = cand.relativePath;
            if (!returnedJob.status || returnedJob.status === 'unknown') returnedJob.status = 'running';
            if (!returnedJob.createdAt) returnedJob.createdAt = nowIso;
            if (!returnedJob.updatedAt) returnedJob.updatedAt = nowIso;
          }
          const job = returnedJob || { id: '', projectId: book.projectId, platformBookId: book.platformBookId, number: num, title: titleTrim, sourceMd: cand.relativePath, status: 'running', createdAt: nowIso, updatedAt: nowIso, chapterId: '', verifyStatus: '', error: null, outDir: '' };
          const cur = publish || { boundBooks: [], candidates: [], activeJobId: '', jobs: [] };
          const next = Object.assign({}, cur, {
            jobs: [job].concat(cur.jobs.filter((j) => !job.id || j.id !== job.id)),
            activeJobId: job.status === 'running' ? (job.id || cur.activeJobId) : cur.activeJobId,
            candidates: cur.candidates.filter((c) => !(c.projectId === book.projectId && (c.relativePath === cand.relativePath || (job.number !== null && c.chapterNumber === job.number)))),
          });
          setConfirmOpen(false);
          setCheck1(false);
          setCheck2(false);
          setSourceKey('');
          setNumberText('');
          setTitleText('');
          commitPublish({ boundBooks: next.boundBooks, candidates: next.candidates, activeJobId: next.activeJobId, recentJobs: next.jobs });
          setPubNotice('已提交发布任务：第 ' + num + ' 章《' + titleTrim + '》正在发布并提交审核，请勿关闭登录窗口…');
          if (props.onToast) props.onToast('已提交发布任务，等待平台审核 · ' + formatClock(new Date()));
          if (job.status !== 'running') loadPublishStatus(false);
        } catch (err) {
          if (aliveRef.current) setPubError(friendlyError(err) + ' 已填写的内容都还在，请检查后重试；同一章已成功提交会被后端拒绝。');
        } finally {
          if (aliveRef.current) setSubmittingPublish(false);
        }
      };

      // ---------------- 旧后端降级：保留原「上传与发布」禁用占位 ----------------
      const legacyUploadCard = h('section', { className: 'nst-panel nst-fq-upload', 'aria-labelledby': 'nst-fq-upload-title' },
        h('div', { className: 'nst-panel-head' },
          h('div', null,
            h('h4', { className: 'nst-panel-title', id: 'nst-fq-upload-title' },
              h('span', { className: 'nst-panel-ico', 'data-tone': 'amber' }, h(Icon, { name: 'cloud', size: 16 })),
              '上传与发布',
              h('span', { className: 'nst-count' }, '未开放')),
            h('p', { className: 'nst-panel-sub' }, '下面两项只是能力占位，当前不可点击；本页不会调用任何上传、存草稿或发布接口。'))),
        h('div', { className: 'nst-fq-upload-row' },
          h('button', { type: 'button', className: 'nst-btn nst-fq-disabled-btn', disabled: true, 'aria-disabled': 'true', id: 'nst-fq-draft' },
            h(Icon, { name: 'cloud', size: 15 }), '存草稿', h('span', null, '未开放')),
          h('button', { type: 'button', className: 'nst-btn nst-fq-disabled-btn', disabled: true, 'aria-disabled': 'true', id: 'nst-fq-publish' },
            h(Icon, { name: 'sparkle', size: 15 }), '发布到番茄', h('span', null, '未开放'))),
        h('p', { className: 'nst-fq-upload-note' }, FANQIE_UPLOAD_NOTE),
        h('p', { className: 'nst-fq-upload-meta' }, h(Icon, { name: 'clock', size: 12 }), '已准备好上传资料：暂无（上传包功能将在下一阶段提供）'),
        h('p', { className: 'nst-fq-upload-meta' }, h(Icon, { name: 'info', size: 12 }), '当前工坊服务尚未提供自动发布接口，暂显示旧版占位；升级后端并刷新后即可使用「自动发布新章节」。'));

      // ---------------- 最近发布记录 ----------------
      const publishRecentRows = allJobs.map((j, ji) => {
        const stMeta = PUBLISH_JOB_STATUS[j.status] || { label: j.status || '未知状态', tone: 'neutral', icon: 'info' };
        const isRun = j.status === 'running' || j.status === 'queued';
        const isBad = j.status === 'failed' || j.status === 'blocked';
        const when = formatDateTime(j.updatedAt || j.createdAt);
        const submittedWhen = formatDateTime(j.submittedAt || j.updatedAt || j.createdAt);
        const errMsg = (j.error && j.error.message) || '';
        const verifyText = j.verifyStatus || j.verifyStatusText;
        const hasDetails = !!(j.chapterId || j.id || errMsg || j.sourceMd || j.outDir || j.error || j.verifyState || j.submittedAt || j.warnings.length);
        return h('li', { className: 'nst-fq-job', key: j.id || ('job-' + ji), 'data-status': j.status },
          h('div', { className: 'nst-fq-job-top' },
            h('span', { className: 'nst-fq-job-chapter' }, (j.number !== null ? ('第 ' + j.number + ' 章') : '章节号未知') + (j.title ? ('《' + j.title + '》') : '')),
            h(Badge, { tone: stMeta.tone, icon: stMeta.icon, className: 'nst-fq-job-badge' }, isRun ? [h(Spinner, { key: 's' }), stMeta.label] : stMeta.label)),
          h('div', { className: 'nst-fq-job-meta' },
            j.chapterId ? h('span', { className: 'nst-fq-job-meta-item' }, '章节 ID ', h('span', { className: 'nst-mono' }, j.chapterId)) : null,
            verifyText ? h('span', { className: 'nst-fq-job-meta-item' }, '校验状态 ', h('span', { className: 'nst-mono' }, verifyText)) : null,
            (!isRun && j.status === 'submitted_for_review') ? h('span', { className: 'nst-fq-job-meta-item' }, '提交于 ' + submittedWhen) : null,
            (!isRun && j.status !== 'submitted_for_review' && when) ? h('span', { className: 'nst-fq-job-meta-item' }, '更新于 ' + when) : null,
            (isRun && when) ? h('span', { className: 'nst-fq-job-meta-item' }, '开始于 ' + when) : null),
          isRun ? h('p', { className: 'nst-fq-job-runhint' }, h(Spinner), h('span', null, (j.status === 'queued' ? '排队中' : '发布中') + '，请勿关闭登录窗口；页面每 2 秒自动刷新进度，完成后状态会变为「已提交审核」。')) : null,
          (isBad && errMsg) ? h('p', { className: 'nst-fq-job-error', role: 'status' }, h(Icon, { name: 'alert', size: 13 }), h('span', null, (j.status === 'blocked' ? '已拦截：' : '发布未完成：') + errMsg)) : null,
          hasDetails ? h('details', { className: 'nst-fq-job-details' },
            h('summary', null, '查看详情'),
            h('dl', { className: 'nst-fq-job-dl' },
              j.id ? [h('dt', { key: 'tk' }, '任务 ID'), h('dd', { key: 'tv', className: 'nst-mono' }, j.id)] : null,
              j.sourceMd ? [h('dt', { key: 'sk' }, '定稿文件'), h('dd', { key: 'sv', className: 'nst-mono' }, j.sourceMd)] : null,
              j.platformBookId ? [h('dt', { key: 'bk' }, '番茄书目 ID'), h('dd', { key: 'bv', className: 'nst-mono' }, j.platformBookId)] : null,
              j.outDir ? [h('dt', { key: 'ok' }, '回执目录'), h('dd', { key: 'ov', className: 'nst-mono' }, j.outDir)] : null,
              j.verifyState ? [h('dt', { key: 'qk' }, '平台校验态'), h('dd', { key: 'qv', className: 'nst-mono' }, j.verifyState)] : null,
              j.submittedAt ? [h('dt', { key: 'tk2' }, '提交时间'), h('dd', { key: 'tv2' }, submittedWhen)] : null,
              (j.error && j.error.code) ? [h('dt', { key: 'ek' }, '错误代码'), h('dd', { key: 'ev', className: 'nst-mono' }, j.error.code)] : null,
              (j.error && j.error.stage) ? [h('dt', { key: 'stk' }, '失败阶段'), h('dd', { key: 'stv', className: 'nst-mono' }, j.error.stage)] : null,
              j.warnings.length ? [h('dt', { key: 'wk' }, '提示'), h('dd', { key: 'wv' }, j.warnings.join(' / '))] : null,
              j.createdAt ? [h('dt', { key: 'ck' }, '创建时间'), h('dd', { key: 'cv' }, formatDateTime(j.createdAt))] : null,
              j.updatedAt ? [h('dt', { key: 'uk' }, '更新时间'), h('dd', { key: 'uv' }, formatDateTime(j.updatedAt))] : null)) : null);
      });

      // ---------------- 自动发布新章节卡（Phase 2） ----------------
      const publishCard = h('section', { className: 'nst-panel nst-fq-upload nst-fq-pub', 'aria-labelledby': 'nst-fq-upload-title' },
        h('div', { className: 'nst-panel-head' },
          h('div', null,
            h('h4', { className: 'nst-panel-title', id: 'nst-fq-upload-title' },
              h('span', { className: 'nst-panel-ico', 'data-tone': 'amber' }, h(Icon, { name: 'cloud', size: 16 })),
              '上传与发布 · 自动发布新章节',
              h('span', { className: 'nst-count' }, '仅提交审核')),
            h('p', { className: 'nst-panel-sub' }, '把已定稿的新章节通过专用登录窗口提交到已绑定的番茄书目并送入平台审核。')),
          h('button', {
            type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', id: 'nst-fq-pub-refresh',
            onClick: () => { if (!pubLoading) { setPubError(''); loadPublishStatus(true); } }, disabled: pubLoading,
          }, h(Icon, { name: 'refresh', size: 14, className: pubLoading ? 'nst-spin' : '' }), pubLoading ? '刷新中…' : '刷新发布状态')),

        h(Alert, { tone: 'warn', icon: 'shield', className: 'nst-fq-pub-honest', title: FANQIE_PUBLISH_HONEST_TITLE, text: FANQIE_PUBLISH_HONEST_TEXT }),

        // 已绑定书目
        h('div', { className: 'nst-fq-pub-block' },
          h('h4', { className: 'nst-fq-pub-subtitle' }, '已绑定书目'),
          boundBooks.length
            ? h('div', { className: 'nst-fq-books' }, boundBooks.map((b) => h('div', { className: 'nst-fq-book', key: b.projectId },
              h('span', { className: 'nst-fq-book-project nst-mono' }, b.projectId),
              h('span', { className: 'nst-fq-book-title' }, '《' + (b.title || b.projectId) + '》'),
              h('span', { className: 'nst-fq-book-arrow', 'aria-hidden': 'true' }, '→'),
              h('span', { className: 'nst-fq-book-plat' }, (b.platformName || '番茄小说') + ' · 书目 ID ', h('span', { className: 'nst-mono' }, b.platformBookId || '未记录')))))
            : h('p', { className: 'nst-fq-pub-empty' }, '尚未绑定番茄书目；绑定后才能自动发布新章节。')),

        // 最近发布记录
        h('div', { className: 'nst-fq-pub-block' },
          h('h4', { className: 'nst-fq-pub-subtitle' }, '最近发布记录'),
          allJobs.length
            ? h('ul', { className: 'nst-fq-jobs' }, publishRecentRows)
            : h('p', { className: 'nst-fq-pub-empty' }, '暂无发布记录。')),

        (!publish && pubLoading) ? h('p', { className: 'nst-fq-pub-loading', role: 'status' }, h(Spinner), h('span', null, '正在读取发布能力与定稿章节…')) : null,
        (!publish && !pubLoading && pubError) ? h(Alert, {
          tone: 'error', role: 'alert', className: 'nst-fq-pub-feedback', title: '无法读取发布信息', text: pubError,
          action: h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', onClick: () => { if (!pubLoading) loadPublishStatus(true); }, disabled: pubLoading }, '重试'),
        }) : null,
        (publish && pubError) ? h(Alert, { tone: 'error', role: 'alert', className: 'nst-fq-pub-feedback', title: '发布操作没有成功', text: pubError }) : null,
        h('div', { className: 'nst-fq-pub-notice-slot', role: 'status', 'aria-live': 'polite' },
          pubNotice ? h('p', { className: 'nst-notice nst-fq-pub-notice' }, h(Icon, { name: 'info', size: 14 }), h('span', null, pubNotice)) : null),

        // 登录门槛提示
        (!channelReady && publishSupport) ? h('div', { className: 'nst-fq-pub-lock', role: 'status' },
          h(Icon, { name: 'lock', size: 14 }),
          h('span', null, ch.state === 'logged_in'
            ? '当前登录窗口未打开。请点击上方「重新打开番茄登录窗口」，在窗口内保持登录后再检测登录状态。'
            : '自动发布需要先登录：请点击上方「' + openLabel + '」，由你本人在专用窗口中完成登录，再点击「检测登录状态」，直到状态显示「已进入作家后台」。')) : null,

        // 自动发布表单
        publishSupport ? h('div', { className: 'nst-fq-pub-form' },
          h('div', { className: 'nst-fq-pub-grid' },
            h(Field, { id: 'nst-fq-pub-project', label: '项目（已绑定书目）' },
              h(Select, {
                id: 'nst-fq-pub-project', value: projectId || '',
                options: boundBooks.length ? boundBooks.map((b) => ({ value: b.projectId, label: b.projectId + ' · 《' + (b.title || b.projectId) + '》' })) : [{ value: '', label: '尚未绑定书目' }],
                onChange: handleProjectChange, disabled: controlsDisabled || !boundBooks.length,
              })),
            h(Field, { id: 'nst-fq-pub-file', label: '定稿文件', hint: '仅列出后端返回的尚未提交的新定稿（定稿目录由后端判定）' },
              projectCandidates.length
                ? h(Select, {
                  id: 'nst-fq-pub-file', value: sourceKey || '',
                  options: [{ value: '', label: '请选择定稿文件' }].concat(projectCandidates.map((c) => ({ value: candidateKey(c), label: (c.fileName || baseFileName(c.relativePath)) + ' · ' + c.relativePath }))),
                  onChange: handleCandidateChange, disabled: controlsDisabled,
                })
                : h(Select, { id: 'nst-fq-pub-file', value: '', options: [{ value: '', label: '暂无待发布定稿章节' }], onChange: () => {}, disabled: true }))),

          h('p', { className: 'nst-fq-pub-target', 'data-empty': projectCandidates.length ? undefined : '1' },
            h(Icon, { name: 'info', size: 13 }),
            projectCandidates.length
              ? h('span', null, '目标：《' + ((selectedBook && selectedBook.title) || '—') + '》 → ' + ((selectedBook && selectedBook.platformName) || '番茄小说') + ' · 书目 ID ', h('span', { className: 'nst-mono' }, (selectedBook && selectedBook.platformBookId) || '未记录'))
              : h('span', null, emptyCandidatesText)),

          h('div', { className: 'nst-fq-pub-grid' },
            h(Field, { id: 'nst-fq-pub-number', label: '章节序号', hint: '不小于 1 的整数，可修改', error: (numberText !== '' && parsedNumber === null) ? '章节序号需为不小于 1 的整数。' : '' },
              h(TextInput, {
                id: 'nst-fq-pub-number', type: 'number', inputMode: 'numeric', min: 1, step: 1, value: numberText,
                onChange: (e) => handleNumberChange(e.target.value), placeholder: autoCandidateNumber ? ('例如 ' + autoCandidateNumber) : '例如 4',
                disabled: controlsDisabled, invalid: numberText !== '' && parsedNumber === null,
              })),
            h(Field, { id: 'nst-fq-pub-title', label: '章节标题', hint: titleHint, error: (titleText !== '' && !titleValid) ? '章节标题需为 5–30 个字。' : '' },
              h(TextInput, {
                id: 'nst-fq-pub-title', value: titleText, onChange: (e) => handleTitleChange(e.target.value), placeholder: '请输入 5–30 字的章节标题',
                maxLength: 30, autoComplete: 'off', disabled: controlsDisabled, invalid: titleText !== '' && !titleValid,
              }))),

          selectedCand ? h('div', { className: 'nst-fq-pub-cand' },
            h('div', { className: 'nst-fq-pub-cand-title' }, h(Icon, { name: 'book', size: 14 }), '定稿文件信息'),
            h('dl', { className: 'nst-fq-pub-cand-dl' },
              h('dt', null, '文件名'), h('dd', { className: 'nst-mono' }, selectedCand.fileName || baseFileName(selectedCand.relativePath)),
              h('dt', null, '相对路径'), h('dd', { className: 'nst-mono' }, selectedCand.relativePath),
              h('dt', null, '大小'), h('dd', null, (selectedCand.size !== null ? formatBytes(selectedCand.size) : '未记录') + ' · 正文由后端从定稿文件读取，本页不展示正文内容'),
              h('dt', null, '修改时间'), h('dd', null, formatDateTime(selectedCand.mtime) || '未记录')))
            : null,

          h('div', { className: 'nst-fq-pub-checks' },
            h('label', { className: 'nst-fq-check nst-fq-pub-check', htmlFor: 'nst-fq-pub-check1' },
              h('input', { id: 'nst-fq-pub-check1', type: 'checkbox', className: 'nst-fq-checkbox', checked: check1, disabled: controlsDisabled, onChange: (e) => handleCheck1(!!e.target.checked) }),
              h('span', null, PUBLISH_CONFIRM_1)),
            h('label', { className: 'nst-fq-check nst-fq-pub-check', htmlFor: 'nst-fq-pub-check2' },
              h('input', { id: 'nst-fq-pub-check2', type: 'checkbox', className: 'nst-fq-checkbox', checked: check2, disabled: controlsDisabled, onChange: (e) => handleCheck2(!!e.target.checked) }),
              h('span', null, PUBLISH_CONFIRM_2))),
          h('p', { className: 'nst-fq-pub-danger-hint' },
            h(Icon, { name: 'alert', size: 13 }),
            h('span', null, '提交后将进入平台审核，不可在插件内直接撤回；同一章已成功提交会被后端拒绝，请不要重复提交。插件不会自动重试失败任务，也不会声称“已发布 / 已公开”。')),

          h('div', { className: 'nst-fq-pub-actions' },
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-primary nst-fq-pub-submit', id: 'nst-fq-pub-submit', onClick: openPublishConfirm,
              disabled: primaryDisabled, 'aria-expanded': confirmOpen ? 'true' : 'false', 'aria-controls': 'nst-fq-pub-confirm-panel',
            }, submittingPublish ? h(Spinner) : h(Icon, { name: 'cloud', size: 15 }), submittingPublish ? '提交中…' : (hasRunningJob ? (activeJobIsQueued ? '排队中，请稍候…' : '发布中，请稍候…') : '自动发布并提交审核')),
            h('button', { type: 'button', className: 'nst-btn nst-btn-ghost', id: 'nst-fq-pub-refresh2', onClick: () => { if (!pubLoading) { setPubError(''); loadPublishStatus(true); } }, disabled: pubLoading },
              h(Icon, { name: 'refresh', size: 15, className: pubLoading ? 'nst-spin' : '' }), pubLoading ? '刷新中…' : '刷新发布状态')),

          confirmOpen ? h('div', { className: 'nst-fq-pub-confirm', id: 'nst-fq-pub-confirm-panel', role: 'group', 'aria-labelledby': 'nst-fq-pub-confirm-title' },
            h('p', { className: 'nst-fq-ack-title', id: 'nst-fq-pub-confirm-title' }, h(Icon, { name: 'shield', size: 15 }), '提交前请核对发布摘要'),
            h('dl', { className: 'nst-fq-pub-summary' },
              h('dt', null, '书名'), h('dd', null, '《' + ((selectedBook && selectedBook.title) || '—') + '》'),
              h('dt', null, '平台 / 书目 ID'), h('dd', null, ((selectedBook && selectedBook.platformName) || '番茄小说') + ' · ', h('span', { className: 'nst-mono' }, (selectedBook && selectedBook.platformBookId) || '—')),
              h('dt', null, '章节'), h('dd', null, '第 ' + (parsedNumber !== null ? parsedNumber : '?') + ' 章 · 《' + (titleTrim || '—') + '》'),
              h('dt', null, '定稿文件'), h('dd', { className: 'nst-mono' }, selectedCand ? selectedCand.relativePath : '—'),
              h('dt', null, 'AI 声明'), h('dd', null, '是（是否使用AI：是）'),
              h('dt', null, '提交后'), h('dd', null, '进入平台审核，不可在插件内直接撤回；不代表已发布或已公开')),
            h('p', { className: 'nst-fq-pub-confirm-warn' }, h(Icon, { name: 'alert', size: 13 }), h('span', null, '请再次确认：所选文件是该章最终定稿，且内容确为 AI 辅助创作。提交后同一章重复提交会被后端拒绝。')),
            h('div', { className: 'nst-fq-ack-actions' },
              h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', id: 'nst-fq-pub-cancel', onClick: cancelPublishConfirm, disabled: submittingPublish }, '取消'),
              h('button', {
                type: 'button', className: 'nst-btn nst-btn-sm nst-btn-primary', id: 'nst-fq-pub-confirm', onClick: submitPublish, disabled: submittingPublish || !formReady,
              }, submittingPublish ? h(Spinner) : h(Icon, { name: 'check', size: 15, strokeWidth: 2 }), submittingPublish ? '正在提交…' : '确认发布并提交审核'))) : null)
          : null);

      return h('section', { className: 'nst-fq nst-fq-embed', 'aria-label': '番茄通道内容' },

        // ---------------- 紧凑状态带（替代原渐变英雄卡：去第二枚纹章/眉标/大标题/胶囊；data-state、aria-labelledby、Badge、meta.desc、最近检测全部保留） ----------------
        h('div', { className: 'nst-fq-statusband', 'data-state': ch.state, 'aria-labelledby': 'nst-fq-title' },
          h('h4', { className: 'nst-fq-status-title', id: 'nst-fq-title' }, '专用通道状态'),
          h(Badge, { tone: meta.tone, icon: meta.icon, className: 'nst-fq-badge' }, meta.label),
          h('span', { className: 'nst-fq-desc' }, meta.desc),
          h('span', { className: 'nst-fq-checked' }, h(Icon, { name: 'clock', size: 13 }), checkedText ? ('最近检测 · ' + checkedText) : '尚未检测')),

        // 诚实说明条：写入能力仅开放“自动发布新章节并提交审核”（移到状态带之后，不再抢占首屏；逐字保留）
        h(Alert, {
          tone: 'warn', icon: 'shield', className: 'nst-fq-honesty',
          title: FANQIE_PUBLISH_HONEST_TITLE,
          text: FANQIE_PUBLISH_HONEST_TEXT + ' 登录仍只通过专用 Chrome 窗口由你本人完成，插件只读检测是否已进入作家后台。',
        }),

        error ? h(Alert, { tone: 'error', role: 'alert', title: '操作没有成功', text: error, className: 'nst-fq-feedback' }) : null,
        h('div', { className: 'nst-fq-notice-slot', role: 'status', 'aria-live': 'polite' },
          notice ? h('p', { className: 'nst-notice nst-fq-notice' }, h(Icon, { name: 'info', size: 14 }), h('span', null, notice)) : null),

        // ---------------- 四格状态详情（原英雄卡内 .nst-fq-meta 与服务端说明行，内容全部保留） ----------------
        h('div', { className: 'nst-fq-meta' },
            h('div', { className: 'nst-fq-meta-item' },
              h('span', { className: 'nst-fq-meta-label' }, '最近检测'),
              h('span', { className: 'nst-fq-meta-value' }, checkedText || '尚未检测'),
              checkedText ? h('span', { className: 'nst-fq-meta-sub' }, '本地时间') : null),
            h('div', { className: 'nst-fq-meta-item' },
              h('span', { className: 'nst-fq-meta-label' }, '浏览器'),
              h('span', { className: 'nst-fq-meta-value', 'data-ok': ch.browser.found ? '1' : '0' }, ch.browser.found ? ('已找到 · ' + browserName) : '未找到 Chrome'),
              h('span', { className: 'nst-fq-meta-sub nst-mono', title: ch.browser.path || undefined }, ch.browser.found ? (ch.browser.path || '使用系统默认 Chrome') : '请安装 Chrome 后再试')),
            h('div', { className: 'nst-fq-meta-item' },
              h('span', { className: 'nst-fq-meta-label' }, '专用 profile'),
              h('span', { className: 'nst-fq-meta-value' }, ch.profileConfigured ? '已建立' : '未建立'),
              h('span', { className: 'nst-fq-meta-sub' }, '登录窗口：' + (ch.sessionOpen ? '已打开' : '未打开'))),
            h('div', { className: 'nst-fq-meta-item' },
              h('span', { className: 'nst-fq-meta-label' }, '写入能力'),
              publishSupport
                ? h('span', { className: 'nst-fq-meta-value', 'data-ok': capsOn ? '1' : undefined }, '自动提交审核 已开放 · 草稿写入 ' + (ch.writeCapabilities.draft ? '已开启' : '未开启') + ' · 直接发布 ' + (ch.writeCapabilities.publish ? '已开启' : '未开启'))
                : h('span', { className: 'nst-fq-meta-value', 'data-ok': capsOn ? '1' : '0' }, '草稿写入 ' + (ch.writeCapabilities.draft ? '已开启' : '未开启') + ' · 发布 ' + (ch.writeCapabilities.publish ? '已开启' : '未开启')),
              h('span', { className: 'nst-fq-meta-sub' }, publishSupport ? '仅支持自动发布新章节并提交审核；不会自动发布已有草稿，也不代表已公开' : '当前仅只读检测登录状态，不写入任何内容'))),
          ch.available === false ? h('div', { className: 'nst-fq-server-note nst-fq-unavailable', role: 'status' },
            h(Icon, { name: 'alert', size: 13 }), h('span', null, '通道当前不可用：' + (ch.notice || '请检查插件配置与浏览器环境后重试。'))) : null,
          (ch.available !== false && ch.notice) ? h('p', { className: 'nst-fq-server-note' }, h(Icon, { name: 'info', size: 13 }), h('span', null, ch.notice)) : null,
          ch.reasonCode ? h('p', { className: 'nst-fq-reason' }, '原因代码 · ', h('span', { className: 'nst-mono' }, ch.reasonCode)) : null,
          loginUrlOk ? h('p', { className: 'nst-fq-server-note' }, h(Icon, { name: 'external', size: 13 }), h('span', null, '专用窗口将打开：', h('span', { className: 'nst-fq-url nst-mono' }, ch.loginUrl))) : null,

        // ---------------- 操作区 ----------------
        h('section', { className: 'nst-panel nst-fq-actions', 'aria-labelledby': 'nst-fq-actions-title' },
          h('div', { className: 'nst-panel-head' },
            h('div', null,
              h('h4', { className: 'nst-panel-title', id: 'nst-fq-actions-title' },
                h('span', { className: 'nst-panel-ico', 'data-tone': 'amber' }, h(Icon, { name: 'plug', size: 16 })), '通道操作'),
              h('p', { className: 'nst-panel-sub' }, '所有动作都需要你手动点击：进入本页不会自动打开浏览器，也不会自动发送任何写请求。'))),
          h('div', { className: 'nst-fq-action-row' },
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-primary nst-fq-open-btn', id: 'nst-fq-open',
              'aria-expanded': ackOpen ? 'true' : 'false', 'aria-controls': 'nst-fq-ack-panel',
              disabled: anyBusy,
              onClick: () => { if (anyBusy) return; setError(''); setNotice(''); setConfirmReset(false); setAckOpen((v) => !v); setAckChecked(false); },
            }, busy === 'open' ? h(Spinner) : h(Icon, { name: 'external', size: 15 }), busy === 'open' ? '正在打开登录窗口…' : openLabel),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-ghost', id: 'nst-fq-probe', onClick: handleProbe, disabled: anyBusy,
            }, busy === 'probe' ? h(Spinner) : h(Icon, { name: 'refresh', size: 15 }), busy === 'probe' ? '检测中…' : '检测登录状态'),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-ghost', id: 'nst-fq-close', onClick: handleClose,
              disabled: anyBusy || !ch.sessionOpen,
              title: ch.sessionOpen ? '只关闭本插件打开的登录窗口，不影响其他 Chrome 窗口' : '当前没有由本插件打开的登录窗口',
            }, busy === 'close' ? h(Spinner) : h(Icon, { name: 'x', size: 14 }), busy === 'close' ? '关闭中…' : '关闭登录窗口'),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-danger-ghost', id: 'nst-fq-reset',
              onClick: () => { if (anyBusy) return; setError(''); setNotice(''); setAckOpen(false); setAckChecked(false); setConfirmReset((v) => !v); },
              disabled: anyBusy || !ch.profileConfigured,
              title: ch.profileConfigured ? '清除专用 profile 中的登录态（需再次确认）' : '专用 profile 尚未建立，无需清除',
            }, h(Icon, { name: 'trash', size: 15 }), '清除登录状态'),
            h('button', {
              type: 'button', className: 'nst-btn nst-btn-ghost', id: 'nst-fq-refresh', onClick: () => { if (!anyBusy) loadStatus(true); },
              disabled: anyBusy, title: '只读刷新通道状态（不会打开窗口）',
            }, h(Icon, { name: 'refresh', size: 15, className: busy === 'status' ? 'nst-spin' : '' }), busy === 'status' ? '刷新中…' : '刷新状态')),

          // 首次打开前的页内确认面板：必须勾选后才可点「确认并打开」
          ackOpen ? h('div', { className: 'nst-fq-ack', id: 'nst-fq-ack-panel', role: 'group', 'aria-labelledby': 'nst-fq-ack-title' },
            h('p', { className: 'nst-fq-ack-title', id: 'nst-fq-ack-title' }, h(Icon, { name: 'shield', size: 15 }), '打开登录窗口前，请先确认'),
            h('p', { className: 'nst-fq-ack-text', id: 'nst-fq-ack-text' }, FANQIE_ACK_TEXT),
            h('label', { className: 'nst-fq-check', htmlFor: 'nst-fq-ack-check' },
              h('input', {
                id: 'nst-fq-ack-check', type: 'checkbox', className: 'nst-fq-checkbox', checked: ackChecked,
                disabled: anyBusy, 'aria-describedby': 'nst-fq-ack-text',
                onChange: (e) => setAckChecked(!!e.target.checked),
              }),
              h('span', null, FANQIE_ACK_LABEL)),
            h('div', { className: 'nst-fq-ack-actions' },
              h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', disabled: anyBusy, onClick: () => { setAckOpen(false); setAckChecked(false); } }, '取消'),
              h('button', {
                type: 'button', className: 'nst-btn nst-btn-sm nst-btn-primary', id: 'nst-fq-open-confirm', onClick: handleOpen,
                disabled: anyBusy || !ackChecked,
                title: ackChecked ? '在独立的 Chrome 窗口中打开番茄作家后台登录页' : ('请先勾选「' + FANQIE_ACK_LABEL + '」'),
              }, busy === 'open' ? h(Spinner) : h(Icon, { name: 'check', size: 15, strokeWidth: 2 }), busy === 'open' ? '正在打开…' : '确认并打开'))) : null,

          // 清除登录状态的页内二次确认
          confirmReset ? h('div', { className: 'nst-confirm-box nst-fq-resetbox', role: 'group', 'aria-label': '确认清除登录状态' },
            h('div', { className: 'nst-confirm-copy' },
              h('p', { className: 'nst-confirm-title' }, '确认清除番茄通道的登录状态？'),
              h('p', { className: 'nst-confirm-desc' }, FANQIE_RESET_TEXT)),
            h('div', { className: 'nst-confirm-actions' },
              h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', disabled: anyBusy, onClick: () => setConfirmReset(false) }, '取消'),
              h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-solid-danger', id: 'nst-fq-reset-confirm', disabled: anyBusy, onClick: handleReset }, busy === 'reset' ? '清除中…' : '确认清除'))) : null),

        // ---------------- 新手指引（四步） ----------------
        h('section', { className: 'nst-panel nst-fq-steps-panel', 'aria-labelledby': 'nst-fq-steps-title' },
          h('div', { className: 'nst-panel-head' },
            h('div', null,
              h('h4', { className: 'nst-panel-title', id: 'nst-fq-steps-title' },
                h('span', { className: 'nst-panel-ico' }, h(Icon, { name: 'bookOpen', size: 16 })), '新手指引'),
              h('p', { className: 'nst-panel-sub' }, '四步完成专用登录：每一步都由你本人操作，插件只负责打开专用窗口与只读检测。'))),
          h('ol', { className: 'nst-fq-steps' }, steps.map((s, i) => h('li', {
            className: 'nst-fq-step', key: s.title,
            'data-active': (i + 1) === activeStep ? '1' : undefined,
            'data-done': (i + 1) < activeStep ? '1' : undefined,
            'aria-current': (i + 1) === activeStep ? 'step' : undefined,
          },
            h('span', { className: 'nst-fq-step-no', 'aria-hidden': 'true' }, (i + 1) < activeStep ? h(Icon, { name: 'check', size: 13, strokeWidth: 2.2 }) : String(i + 1)),
            h('h4', { className: 'nst-fq-step-title' }, s.title, (i + 1) === activeStep ? h('span', { className: 'nst-fq-step-tag' }, '当前步骤') : null),
            h('p', { className: 'nst-fq-step-text' }, s.text))))),

        // ---------------- 上传与发布：自动发布新章节并提交审核（旧后端降级为原禁用占位） ----------------
        (pubUnsupported && !publish) ? legacyUploadCard : (publishSupport ? publishCard : h('section', { className: 'nst-panel nst-fq-upload', 'aria-labelledby': 'nst-fq-upload-title' },
          h('div', { className: 'nst-panel-head' },
            h('div', null,
              h('h4', { className: 'nst-panel-title', id: 'nst-fq-upload-title' },
                h('span', { className: 'nst-panel-ico', 'data-tone': 'amber' }, h(Icon, { name: 'cloud', size: 16 })),
                '上传与发布 · 自动发布新章节',
                h('span', { className: 'nst-count' }, '读取中')),
              h('p', { className: 'nst-panel-sub' }, '正在读取发布能力、已绑定书目与定稿章节…'))),
          pubError ? h(Alert, { tone: 'error', role: 'alert', title: '无法读取发布信息', text: pubError }) : h('p', { className: 'nst-fq-pub-loading', role: 'status' }, h(Spinner), h('span', null, '正在读取发布能力与定稿章节…')))),

        // ---------------- 登录安全说明 ----------------
        h('section', { className: 'nst-fq-security', 'aria-labelledby': 'nst-fq-sec-title' },
          h('div', { className: 'nst-fq-security-head' },
            h('span', { className: 'nst-guide-ico' }, h(Icon, { name: 'shield', size: 16 })),
            h('h4', { className: 'nst-guide-title', id: 'nst-fq-sec-title' }, '登录安全说明')),
          h('p', null, '通道登录态只存在于', h('b', null, '专用 Chrome profile'), '中：插件只在页面读取 URL 与页面文本，以判断你是否已进入作家后台；不读取、不导出、不保存 Cookie，也不会看到或存储你的番茄账号密码。'),
          h('p', null, '「平台账号」里通过系统加密保存的密码 / 令牌只是你自己的登录备忘，', h('b', null, '不会'), '被用于这个登录窗口，不会被自动填入，也不会用于任何自动登录。'),
          h('p', null, '关闭登录窗口或「清除登录状态」只影响本插件打开的专用窗口与专用 profile，不会影响你日常使用的 Chrome / Edge 及其他浏览器数据。')
        ));
    }

    // =====================================================================
    // 9. 页面主体（数据加载 / 导航守卫 / 保存 / 刷新）
    // =====================================================================
    function StudioPanel() {
      const [data, setData] = useState(null);
      const [loadError, setLoadError] = useState('');
      const [loadNonce, setLoadNonce] = useState(0);
      const [tab, setTab] = useState('books');
      const [view, setView] = useState({ mode: 'shelf', bookId: '' });
      const [draft, setDraft] = useState(null);
      const [archiveDirty, setArchiveDirty] = useState(false); // 创作档案子视图的未保存状态（由 BookDetail 上报）
      const [detailNonce, setDetailNonce] = useState(0); // 详情视图重置（刷新放弃 / 重新打开时让 BookDetail 重新挂载）
      const [pendingNav, setPendingNav] = useState(null);
      const [saving, setSaving] = useState(false);
      const [saveError, setSaveError] = useState('');
      const [savedAt, setSavedAt] = useState(null);
      const [showErrors, setShowErrors] = useState(false);
      const [refreshing, setRefreshing] = useState(false);
      const [refreshError, setRefreshError] = useState('');
      const [toast, setToast] = useState(null);
      // 模型设置（第三 tab）草稿与保存状态
      const [modelDraft, setModelDraft] = useState(null);
      const [modelSaving, setModelSaving] = useState(false);
      const [modelError, setModelError] = useState('');
      const [modelShowErrors, setModelShowErrors] = useState(false);
      const [modelSavedAt, setModelSavedAt] = useState(null);
      const [modelNotice, setModelNotice] = useState('');
      const pageRef = useRef(null);
      const toastTimer = useRef(null);
      const aliveRef = useRef(true);

      useEffect(() => {
        aliveRef.current = true;
        return () => {
          aliveRef.current = false;
          if (toastTimer.current) { clearTimeout(toastTimer.current); toastTimer.current = null; }
        };
      }, []);

      useEffect(() => {
        let alive = true;
        fetchState().then((raw) => {
          if (!alive) return;
          setData(normalizeState(raw));
          setLoadError('');
        }).catch((err) => {
          if (alive) setLoadError(friendlyError(err));
        });
        return () => { alive = false; };
      }, [loadNonce]);

      useEffect(() => {
        const el = pageRef.current;
        if (el) el.scrollTop = 0;
      }, [tab, view.mode, view.bookId]);

      useEffect(() => {
        if (!pendingNav) return undefined;
        const onKey = (e) => { if (e.key === 'Escape' || e.key === 'Esc') setPendingNav(null); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [pendingNav]);

      const books = data ? data.books : [];
      const platforms = data ? data.platforms : NO_PLATFORMS;
      const accounts = data ? data.accounts : [];
      const book = (view.mode === 'detail' && data) ? (books.find((b) => b.id === view.bookId) || null) : null;

      const compile = useMemo(() => (draft ? compileDraft(draft, platforms) : null), [draft, platforms]);
      const baseValues = useMemo(() => (book ? compileDraft(bookToDraft(book), platforms).values : null), [book, platforms]);
      const dirty = !!compile && !!baseValues && Object.keys(diffValues(baseValues, compile.values)).length > 0;
      const issues = compile ? compile.issues : [];

      const modelFeature = useMemo(() => normalizeModelFeature(data), [data]);
      const modelCatalog = modelFeature.catalog;
      const modelBuiltins = useMemo(() => collectBuiltinModels(modelFeature), [modelFeature]);
      const modelCompile = useMemo(
        () => ((modelDraft && modelFeature.available) ? compileModelDraft(modelDraft, modelCatalog, modelBuiltins) : null),
        [modelDraft, modelFeature.available, modelCatalog, modelBuiltins]
      );
      const modelBaseValues = useMemo(
        () => (modelFeature.available ? compileModelDraft(modelSettingsToDraft(modelFeature.settings, modelCatalog), modelCatalog, modelBuiltins).values : null),
        [modelFeature, modelCatalog, modelBuiltins]
      );
      const modelDirty = !!(modelCompile && modelBaseValues) && JSON.stringify(modelCompile.values) !== JSON.stringify(modelBaseValues);
      const modelIssues = modelCompile ? modelCompile.issues : [];

      const showToast = (text) => {
        setToast({ text: text, id: Date.now() + '-' + Math.random() });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => {
          toastTimer.current = null;
          if (aliveRef.current) setToast(null);
        }, 4200);
      };

      const applyBook = (savedBook) => {
        setData((prev) => {
          if (!prev) return prev;
          const exists = prev.books.some((b) => b.id === savedBook.id);
          return Object.assign({}, prev, {
            books: exists ? prev.books.map((b) => (b.id === savedBook.id ? savedBook : b)) : prev.books,
          });
        });
      };

      const applyAccount = (savedAccount) => {
        if (!savedAccount || !savedAccount.platformId) return;
        setData((prev) => {
          if (!prev) return prev;
          const list = prev.accounts.slice();
          const idx = list.findIndex((a) => a.platformId === savedAccount.platformId);
          if (idx >= 0) list[idx] = Object.assign({}, list[idx], savedAccount);
          else list.push(savedAccount);
          return Object.assign({}, prev, { accounts: list });
        });
      };

      const resetModelUi = () => {
        setModelError('');
        setModelShowErrors(false);
        setModelSavedAt(null);
        setModelNotice('');
      };

      const enterModelsDraft = () => {
        const mf = normalizeModelFeature(data);
        setModelDraft(mf.available ? modelSettingsToDraft(mf.settings, mf.catalog) : null);
        resetModelUi();
      };

      // 用户主动「恢复默认方案」：深拷贝 state.modelDefaults（模型池 + 26 岗分配）到草稿，仅本地 dirty，不自动保存；
      // 默认数据只来自 state.modelDefaults，绝不回退到 modelReference 或任何硬编码方案。
      const applyRestoreDefaults = () => {
        const mf = normalizeModelFeature(data);
        if (!mf.available || !mf.hasDefaults) {
          setModelNotice('当前工坊数据缺少默认方案，暂时无法恢复；请点击右上角「刷新」重新读取后再试。');
          showToast('缺少默认方案数据，无法恢复');
          return;
        }
        const dd = defaultsToDraft(mf.defaults, mf.catalog);
        if (!dd) return;
        const curDraft = modelDraft;
        const mfBuiltins = collectBuiltinModels(mf);
        const beforeVals = curDraft ? compileModelDraft(curDraft, mf.catalog, mfBuiltins).values : null;
        const targetVals = compileModelDraft(dd, mf.catalog, mfBuiltins).values;
        const targetJson = JSON.stringify(targetVals);
        const wasDefault = !!beforeVals && JSON.stringify(beforeVals) === targetJson;
        const sameAsSaved = !!modelBaseValues && JSON.stringify(modelBaseValues) === targetJson;
        setModelDraft(dd);
        setModelError('');
        setModelShowErrors(false);
        setModelSavedAt(null);
        const noticeText = wasDefault
          ? '当前草稿已是默认方案，无需恢复。'
          : (sameAsSaved
            ? '已恢复默认方案；当前草稿与已保存内容一致，无需再保存。'
            : '已恢复默认方案，记得点保存生效。模型池与全部岗位的主用 / 备用模型已重置为默认草稿（尚未写入工坊）。');
        setModelNotice(noticeText);
        showToast(wasDefault ? '当前草稿已是默认方案' : (sameAsSaved ? '已恢复默认方案（与已保存一致）' : '已恢复默认方案，记得点保存生效'));
      };

      const requestRestoreDefaults = () => {
        if (!modelFeature.available || !modelFeature.hasDefaults || !modelDraft || modelSaving) return;
        if (modelDirty) {
          setPendingNav({ type: 'restoreDefaults' });
          return;
        }
        applyRestoreDefaults();
      };

      // 用户主动「清空全部岗位」：仅把草稿里所有岗位的主用 / 备用选择置空（模型池保持不变），不套用任何系统预设。
      const applyClearAssignments = () => {
        const mf = normalizeModelFeature(data);
        if (!mf.available || !modelDraft) return;
        const cur = modelDraft.assignments || {};
        const hadSelection = mf.catalog.some((r) => {
          const a = cur[r.id] || {};
          return !!str(a.modelId) || !!str(a.backupModelId);
        });
        const assignments = {};
        mf.catalog.forEach((role) => { assignments[role.id] = { modelId: '', backupModelId: '' }; });
        const nextDraft = Object.assign({}, modelDraft, { assignments: assignments });
        const nextVals = compileModelDraft(nextDraft, mf.catalog, collectBuiltinModels(mf)).values;
        const sameAsSaved = !!modelBaseValues && JSON.stringify(nextVals) === JSON.stringify(modelBaseValues);
        setModelDraft((d) => (d ? Object.assign({}, d, { assignments: assignments }) : d));
        setModelError('');
        setModelShowErrors(false);
        setModelSavedAt(null);
        setModelNotice(!hadSelection
          ? '所有岗位当前都还没有选择模型，请逐岗设置后再保存。'
          : (sameAsSaved
            ? '全部岗位的主用与备用模型选择已清空，与已保存状态一致。'
            : '已清空全部岗位的主用与备用模型选择（仅本页草稿，尚未保存）。模型池保持不变；点击「保存模型设置」后生效，也可点「还原」回到上次保存的内容。'));
        showToast(!hadSelection ? '所有岗位当前都未分配模型' : (sameAsSaved ? '已清空全部岗位的模型选择（与已保存一致）' : '已清空全部岗位的模型选择（尚未保存）'));
      };

      const clearDetailState = () => {
        setDraft(null);
        setSavedAt(null);
        setSaveError('');
        setShowErrors(false);
        setPendingNav(null);
        setArchiveDirty(false);
        setDetailNonce((n) => n + 1);
      };

      const goShelfNow = () => {
        setView({ mode: 'shelf', bookId: '' });
        clearDetailState();
      };

      const reloadState = async (opts) => {
        const o = opts || {};
        setRefreshing(true);
        try {
          const fresh = normalizeState(await fetchState());
          if (!aliveRef.current) return null;
          setData(fresh);
          setRefreshError('');
          if (o.refreshModel) {
            const mf = normalizeModelFeature(fresh);
            setModelDraft(mf.available ? modelSettingsToDraft(mf.settings, mf.catalog) : null);
            setModelError('');
            setModelShowErrors(false);
            setModelSavedAt(null);
            setModelNotice('');
          }
          if (o.resetDraftFor) {
            const nb = fresh.books.find((b) => b.id === o.resetDraftFor);
            if (nb) {
              setDraft(bookToDraft(nb));
              setSaveError('');
              setShowErrors(false);
            } else {
              setView({ mode: 'shelf', bookId: '' });
              setDraft(null);
            }
            setSavedAt(null);
          }
          return fresh;
        } catch (err) {
          if (aliveRef.current) setRefreshError(friendlyError(err));
          return null;
        } finally {
          if (aliveRef.current) setRefreshing(false);
        }
      };

      // 番茄通道：动作返回的 channel 写回 state（保留其它字段）；缺失 fanqieChannel 时只读 GET /fanqie/status。
      const applyFanqieChannel = (raw) => {
        if (!raw || typeof raw !== 'object') return;
        setData((prev) => (prev ? Object.assign({}, prev, { fanqieChannel: raw }) : prev));
      };

      const applyFanqiePublish = (raw) => {
        if (!raw || typeof raw !== 'object') return;
        setData((prev) => (prev ? Object.assign({}, prev, { fanqiePublish: raw }) : prev));
      };

      const loadFanqieStatus = async () => {
        const res = await getJson('/fanqie/status');
        const raw = (res && res.channel && typeof res.channel === 'object')
          ? res.channel
          : ((res && res.fanqieChannel && typeof res.fanqieChannel === 'object') ? res.fanqieChannel : null);
        if (!raw) throw new Error('工坊服务返回了无法识别的通道状态。');
        if (aliveRef.current) setData((prev) => (prev ? Object.assign({}, prev, { fanqieChannel: raw }) : prev));
        return raw;
      };

      // 供账号卡使用：失败时抛出，由卡片内联展示错误；成功后同步整个 state。
      const refreshFromAccounts = async () => {
        const fresh = normalizeState(await fetchState());
        if (aliveRef.current) {
          setData(fresh);
          setRefreshError('');
        }
        return fresh;
      };

      const switchToTab = (next) => {
        setTab(next);
        setRefreshError('');
        setPendingNav(null);
        if (next === 'models') {
          setView({ mode: 'shelf', bookId: '' });
          setDraft(null);
          setSavedAt(null);
          setSaveError('');
          setShowErrors(false);
          enterModelsDraft();
        } else {
          setModelDraft(null);
          resetModelUi();
          if (next === 'books') {
            goShelfNow();
          } else {
            setView({ mode: 'shelf', bookId: '' });
            clearDetailState();
          }
        }
      };

      const requestTab = (next) => {
        if (next === tab) return;
        if (tab === 'books' && (dirty || (view.mode === 'detail' && archiveDirty))) {
          setPendingNav({ type: 'tab', tab: next });
          return;
        }
        if (tab === 'models' && modelDirty) {
          setPendingNav({ type: 'tab', tab: next });
          return;
        }
        switchToTab(next);
      };

      const requestBack = () => {
        if (dirty || (view.mode === 'detail' && archiveDirty)) {
          setPendingNav({ type: 'shelf' });
          return;
        }
        goShelfNow();
      };

      const requestRefresh = () => {
        if (refreshing || !data) return;
        if ((tab === 'books' && (dirty || (view.mode === 'detail' && archiveDirty))) || (tab === 'models' && modelDirty)) {
          setPendingNav({ type: 'refresh' });
          return;
        }
        reloadState({
          resetDraftFor: (tab === 'books' && view.mode === 'detail' && book) ? view.bookId : null,
          refreshModel: tab === 'models',
        });
      };

      const requestClearAssignments = () => {
        if (!modelFeature.available || !modelDraft || modelSaving) return;
        const cur = modelDraft.assignments || {};
        const hasSelection = modelFeature.catalog.some((r) => {
          const a = cur[r.id] || {};
          return !!str(a.modelId) || !!str(a.backupModelId);
        });
        if (!hasSelection) {
          setModelNotice('所有岗位当前都还没有选择模型，请逐岗设置后再保存。');
          showToast('所有岗位当前都未分配模型');
          return;
        }
        if (modelDirty) {
          setPendingNav({ type: 'clearAssignments' });
          return;
        }
        applyClearAssignments();
      };

      const onTabKeyDown = (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const idx = TAB_ORDER.indexOf(tab);
        const next = TAB_ORDER[(idx + (e.key === 'ArrowRight' ? 1 : TAB_ORDER.length - 1)) % TAB_ORDER.length];
        const blocked = (tab === 'books' && dirty) || (tab === 'models' && modelDirty);
        requestTab(next);
        if (!blocked) {
          setTimeout(() => {
            const el = document.getElementById('nst-tab-' + next);
            if (el && el.focus) el.focus();
          }, 0);
        }
      };

      const openBook = (id) => {
        const found = data ? data.books.find((b) => b.id === id) : null;
        if (!found) return;
        setTab('books');
        setView({ mode: 'detail', bookId: id });
        setDraft(bookToDraft(found));
        setArchiveDirty(false);
        setDetailNonce((n) => n + 1);
        setSavedAt(null);
        setSaveError('');
        setShowErrors(false);
        setPendingNav(null);
        setRefreshError('');
      };

      const resetDraftToSaved = () => {
        if (!book) return;
        setDraft(bookToDraft(book));
        setSaveError('');
        setShowErrors(false);
        setSavedAt(null);
        showToast('已还原为上次保存的内容');
      };

      const saveBook = async () => {
        if (!book || !compile || !baseValues || saving) return;
        if (compile.issues.length > 0) {
          setShowErrors(true);
          setSaveError('');
          return;
        }
        const nextPatch = diffValues(baseValues, compile.values);
        if (Object.keys(nextPatch).length === 0) return;
        setSaving(true);
        setSaveError('');
        try {
          const res = await postJson('/books/save', { id: book.id, patch: nextPatch });
          if (!aliveRef.current) return;
          const returned = (res && res.book && typeof res.book === 'object' && typeof res.book.id === 'string') ? res.book : {};
          const merged = Object.assign({}, book, nextPatch, returned);
          applyBook(merged);
          setDraft(bookToDraft(merged));
          setSavedAt(new Date());
          setShowErrors(false);
          setSaveError('');
          showToast('作品已保存 · ' + formatClock(new Date()));
        } catch (err) {
          if (aliveRef.current) setSaveError(friendlyError(err));
        } finally {
          if (aliveRef.current) setSaving(false);
        }
      };

      const resetModelDraftToSaved = () => {
        const mf = normalizeModelFeature(data);
        if (!mf.available) return;
        setModelDraft(modelSettingsToDraft(mf.settings, mf.catalog));
        resetModelUi();
        showToast('已还原为上次保存的模型设置');
      };

      const saveModels = async () => {
        if (!modelDraft || !modelCompile || !modelBaseValues || modelSaving || !modelFeature.available) return;
        if (modelCompile.issues.length > 0) {
          setModelShowErrors(true);
          setModelError('');
          const firstKey = modelCompile.issues[0].key;
          setTimeout(() => {
            try {
              const el = document.getElementById(modelIssueElementId(firstKey));
              if (el) {
                if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
                if (typeof el.focus === 'function') el.focus({ preventScroll: true });
              }
            } catch (e) { /* ignore */ }
          }, 50);
          return;
        }
        if (!modelDirty) return;
        setModelSaving(true);
        setModelError('');
        try {
          const res = await postJson('/model-settings/save', { models: modelCompile.values.models, assignments: modelCompile.values.assignments });
          if (!aliveRef.current) return;
          const returned = (res && res.modelSettings && typeof res.modelSettings === 'object') ? res.modelSettings : {};
          const mergedRaw = {
            updatedAt: str(returned.updatedAt) || new Date().toISOString(),
            models: Array.isArray(returned.models) ? returned.models : modelCompile.values.models,
            assignments: (returned.assignments && typeof returned.assignments === 'object') ? returned.assignments : modelCompile.values.assignments,
          };
          const normalized = normalizeModelSettings(mergedRaw, modelCatalog);
          setData((prev) => (prev ? Object.assign({}, prev, { modelSettings: normalized }) : prev));
          setModelDraft(modelSettingsToDraft(normalized, modelCatalog));
          setModelSavedAt(new Date());
          setModelShowErrors(false);
          setModelError('');
          setModelNotice('');
          showToast('模型设置已保存 · ' + formatClock(new Date()));
        } catch (err) {
          if (aliveRef.current) setModelError(friendlyError(err));
        } finally {
          if (aliveRef.current) setModelSaving(false);
        }
      };

      const discardPending = () => {
        const target = pendingNav;
        if (!target) return;
        setPendingNav(null);
        if (target.type === 'tab') {
          switchToTab(target.tab);
        } else if (target.type === 'shelf') {
          goShelfNow();
        } else if (target.type === 'clearAssignments') {
          applyClearAssignments();
        } else if (target.type === 'restoreDefaults') {
          applyRestoreDefaults();
        } else if (target.type === 'refresh') {
          if (tab === 'models') {
            resetModelUi();
            reloadState({ refreshModel: true });
          } else {
            if (archiveDirty) {
              setArchiveDirty(false);
              setDetailNonce((n) => n + 1);
            }
            setSavedAt(null);
            setSaveError('');
            setShowErrors(false);
            reloadState({ resetDraftFor: (view.mode === 'detail' && view.bookId) ? view.bookId : null });
          }
        }
      };

      let guardText = '';
      if (pendingNav) {
        if (pendingNav.type === 'tab') {
          const targetLabel = TAB_LABEL[pendingNav.tab] || pendingNav.tab;
          if (tab === 'models') guardText = '切换到「' + targetLabel + '」前，请先保存或放弃当前的模型设置修改。';
          else if (archiveDirty && dirty) guardText = '切换到「' + targetLabel + '」前，请先保存或放弃当前作品的修改与创作档案的未保存内容。';
          else if (archiveDirty) guardText = '切换到「' + targetLabel + '」前，请先保存或放弃当前的创作档案修改。';
          else guardText = '切换到「' + targetLabel + '」前，请先保存或放弃当前作品的修改。';
        } else if (pendingNav.type === 'shelf') {
          if (archiveDirty && dirty) guardText = '返回书架前，请先保存或放弃当前作品的修改与创作档案的未保存内容。';
          else if (archiveDirty) guardText = '返回书架前，请先保存或放弃当前的创作档案修改。';
          else guardText = '返回书架前，请先保存或放弃当前作品的修改。';
        } else if (pendingNav.type === 'clearAssignments') {
          guardText = '清空全部岗位会移除当前草稿中所有岗位的主用与备用模型选择（模型池保持不变）；请确认是否继续。';
        } else if (pendingNav.type === 'restoreDefaults') {
          guardText = '恢复默认方案会用默认的模型池与岗位分配覆盖当前未保存的草稿修改；请确认是否继续。';
        } else {
          if (tab === 'models') guardText = '刷新会重新读取最新数据，当前未保存的模型设置修改将被覆盖。';
          else if (archiveDirty && !dirty) guardText = '刷新会重新读取最新数据，当前未保存的创作档案修改将被覆盖。';
          else guardText = '刷新会重新读取最新数据，当前未保存的修改将被覆盖。';
        }
      }

      const hero = h('header', { className: 'nst-hero' },
        h('div', { className: 'nst-brand' },
          h('div', { className: 'nst-logo', 'aria-hidden': 'true' }, h(Icon, { name: 'bookOpen', size: 27, strokeWidth: 1.55 })),
          h('div', { className: 'nst-brand-text' },
            h('p', { className: 'nst-eyebrow' }, 'Novel Atelier'),
            h('h1', { className: 'nst-title' }, 'AI 小说工坊'),
            h('p', { className: 'nst-tagline' }, '每一本好故事，都有它的来处与归处。'))),
        h('div', { className: 'nst-hero-actions' },
          h('button', {
            type: 'button', className: 'nst-btn nst-btn-ghost', onClick: requestRefresh,
            disabled: refreshing || !data, 'aria-busy': refreshing ? 'true' : undefined, title: '重新读取工坊数据',
          }, h(Icon, { name: 'refresh', size: 15, className: refreshing ? 'nst-spin' : '' }), refreshing ? '刷新中…' : '刷新'),
          h('button', {
            type: 'button', className: 'nst-btn nst-btn-primary nst-new-btn', disabled: true,
            title: '新建作品功能即将上线', 'aria-label': '新建作品（即将上线）',
          }, h(Icon, { name: 'plus', size: 15 }), '新建作品', h('span', { className: 'nst-soon' }, '即将上线'))));

      const footer = h('footer', { className: 'nst-foot' },
        h('span', { className: 'nst-foot-mark', 'aria-hidden': 'true' }, h(Icon, { name: 'book', size: 13 })),
        h('span', null, 'AI 小说工坊 · 作品档案与模型分配保存在本机；平台登录信息仅加密保存在本机，工坊不会自动登录或上传。'));

      if (!data) {
        return h('div', { className: 'nst-page', ref: pageRef },
          h('div', { className: 'nst-wrap' },
            hero,
            loadError
              ? h('div', { className: 'nst-loadfail', role: 'alert' },
                h('div', { className: 'nst-loadfail-ico' }, h(Icon, { name: 'alert', size: 24 })),
                h('h2', { className: 'nst-loadfail-title' }, '暂时没能读到工坊数据'),
                h('p', { className: 'nst-loadfail-text' }, loadError),
                h('p', { className: 'nst-loadfail-sub' }, '作品档案都还在本机。请确认 DSH 与工坊服务正在运行，然后重试。'),
                h('button', { type: 'button', className: 'nst-btn nst-btn-primary', onClick: () => { setLoadError(''); setLoadNonce((n) => n + 1); } },
                  h(Icon, { name: 'refresh', size: 15 }), '重试'))
              : h(LoadingView),
            footer));
      }

      const refTotal = books.reduce((n, b) => n + asArray(b.referenceBooks).length, 0);
      const upTotal = books.reduce((n, b) => n + asArray(b.uploadPlatforms).length, 0);
      const hasAnyCred = accounts.some((a) => a && a.hasCredential);
      const fanqieInfo = (data && data.fanqieChannel && typeof data.fanqieChannel === 'object') ? normalizeFanqieChannel(data.fanqieChannel) : null;
      const fanqieDotTone = fanqieInfo ? (fanqieInfo.state === 'logged_in' ? 'ok' : (fanqieInfo.sessionOpen ? 'amber' : '')) : '';

      let content = null;
      if (tab === 'models') {
        content = h(ModelSettingsPanel, {
          feature: modelFeature, draft: modelDraft, issues: modelIssues, showErrors: modelShowErrors,
          dirty: modelDirty, saving: modelSaving, error: modelError, savedAt: modelSavedAt, notice: modelNotice,
          onSave: saveModels, onClear: requestClearAssignments, onRestoreDefaults: requestRestoreDefaults, onReset: resetModelDraftToSaved,
          hasDefaults: modelFeature.hasDefaults, setDraft: setModelDraft,
        });
      } else if (tab === 'accounts') {
      // 平台账号工作台：一体化「番茄小说账号工作台」，内嵌专用通道与登录备忘。
        // AccountHub 仅在 accounts 页签挂载（离开仍卸载，与旧一致）：唯一纹章抬头同时亮出「专用通道」「登录备忘」两组独立状态，
        // 下划线二级标签默认「番茄通道」；两个内嵌视图始终同时挂载、仅 hidden 切换（不丢备忘草稿与通道确认/发布状态、不重启轮询）。
        // AccountHub 自身零请求；fanqieChannel/fanqiePublish 缺字段时的自动只读拉取仍由 FanqiePanel 挂载 effect 承担。
        content = h(AccountHub, {
          platforms: platforms, accounts: accounts,
          vaultAvailable: data.vaultAvailable, vaultWarning: data.vaultWarning,
          onAccountSaved: applyAccount, onRefreshAccounts: refreshFromAccounts, onToast: showToast,
          channel: (data.fanqieChannel != null) ? data.fanqieChannel : null,
          publishState: (data.fanqiePublish != null) ? data.fanqiePublish : null,
          onChannelUpdate: applyFanqieChannel, onPublishUpdate: applyFanqiePublish, onFetchChannel: loadFanqieStatus,
        });
      } else if (view.mode === 'detail' && book && draft && compile) {
        content = h(BookDetail, {
          key: book.id + ':' + detailNonce,
          book: book, platforms: platforms, draft: draft, issues: issues,
          showErrors: showErrors, dirty: dirty, saving: saving, saveError: saveError, savedAt: savedAt,
          setDraft: setDraft, onSave: saveBook, onReset: resetDraftToSaved, onBack: requestBack,
          onArchiveDirtyChange: setArchiveDirty,
        });
      } else {
        content = h(ShelfView, { books: books, onOpen: openBook, onRefresh: requestRefresh, refreshing: refreshing });
      }

      return h('div', { className: 'nst-page', ref: pageRef },
        h('div', { className: 'nst-wrap' },
          hero,
          h('div', { className: 'nst-toolbar' },
            h('div', { className: 'nst-stats', role: 'list', 'aria-label': '工坊统计' },
              h(StatCapsule, { tone: 'brand', icon: 'book', label: '作品', value: books.length, unit: '本' }),
              h(StatCapsule, { tone: 'amber', icon: 'quote', label: '参考母本', value: refTotal, unit: '部' }),
              h(StatCapsule, { tone: 'teal', icon: 'cloud', label: '上传平台', value: upTotal, unit: '个' })),
            h('div', { className: 'nst-tabs', role: 'tablist', 'aria-label': '工坊分区' },
              h('button', {
                type: 'button', role: 'tab', id: 'nst-tab-books', className: 'nst-tab',
                'aria-selected': tab === 'books' ? 'true' : 'false', 'aria-controls': 'nst-tabpanel',
                tabIndex: tab === 'books' ? 0 : -1, onClick: () => requestTab('books'), onKeyDown: onTabKeyDown,
              }, h(Icon, { name: 'grid', size: 15, className: 'nst-tab-ico' }), '作品书架', h('span', { className: 'nst-tab-count' }, String(books.length))),
              h('button', {
                type: 'button', role: 'tab', id: 'nst-tab-models', className: 'nst-tab',
                'aria-selected': tab === 'models' ? 'true' : 'false', 'aria-controls': 'nst-tabpanel',
                tabIndex: tab === 'models' ? 0 : -1, onClick: () => requestTab('models'), onKeyDown: onTabKeyDown,
              }, h(Icon, { name: 'cpu', size: 15, className: 'nst-tab-ico' }), '模型设置',
                (tab === 'models' && modelDirty) ? h('span', { className: 'nst-tab-dot', style: { background: 'var(--nst-amber)', boxShadow: '0 0 0 3px var(--nst-amber-soft)' }, role: 'img', 'aria-label': '有未保存的模型设置修改' }) : null),
              h('button', {
                type: 'button', role: 'tab', id: 'nst-tab-accounts', className: 'nst-tab',
                'aria-selected': tab === 'accounts' ? 'true' : 'false', 'aria-controls': 'nst-tabpanel',
                tabIndex: tab === 'accounts' ? 0 : -1, onClick: () => requestTab('accounts'), onKeyDown: onTabKeyDown,
              }, h(Icon, { name: 'key', size: 15, className: 'nst-tab-ico' }), '平台账号',
                // 第八轮：原「番茄通道」页签的状态点并入本按钮——两种来源各自独立、aria-label 语义准确（凭据备忘 / 番茄后台 / 番茄窗口），互不误报；激活时不显示。
                (tab !== 'accounts' && hasAnyCred) ? h('span', { className: 'nst-tab-dot', role: 'img', 'aria-label': '已有保存的登录信息' }) : null,
                (tab !== 'accounts' && fanqieDotTone) ? h('span', { className: 'nst-tab-dot', 'data-tone': fanqieDotTone === 'amber' ? 'amber' : undefined, role: 'img', 'aria-label': fanqieDotTone === 'ok' ? '已进入番茄作家后台' : '番茄登录窗口已打开' }) : null))),
          refreshError ? h(Alert, {
            tone: 'error', role: 'alert', className: 'nst-top-alert', title: '刷新没有成功', text: refreshError,
            action: h('button', { type: 'button', className: 'nst-btn nst-btn-sm nst-btn-ghost', onClick: () => setRefreshError('') }, '知道了'),
          }) : null,
          h('div', { className: 'nst-main', id: 'nst-tabpanel', role: 'tabpanel', 'aria-labelledby': 'nst-tab-' + tab },
            content),
          pendingNav ? h(GuardBar, {
            text: guardText, onKeep: () => setPendingNav(null), onDiscard: discardPending,
            discardLabel: pendingNav.type === 'clearAssignments' ? '确认清空' : (pendingNav.type === 'restoreDefaults' ? '确认恢复' : undefined),
          }) : null,
          h('div', { className: 'nst-toast-slot', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
            toast ? h('div', { className: 'nst-toast', key: toast.id }, h(Icon, { name: 'check', size: 15, strokeWidth: 2.3 }), h('span', null, toast.text)) : null),
          footer));
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style');
          tag.setAttribute('data-dsh-plugin', 'novel-studio');
          tag.textContent = CSS;
          document.head.appendChild(tag);
          return () => {
            try { tag.remove(); } catch (e) { /* ignore */ }
          };
        }, 'novel-studio: styles');

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 28,
          label: '小说工坊',
        }, StudioIcon));

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, StudioPanel));
      },
    };
  },
});
