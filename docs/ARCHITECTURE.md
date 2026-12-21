# 架构说明 · Architecture

本文描述 Novel Studio（`dsh-novel-studio`）0.1.0 开源版的运行时结构、数据模型与安全边界。源码即最终依据；如文档与实现不一致，以源码与测试为准。

## 1. 总览

```text
┌──────────────────────────── DSH Web（浏览器） ────────────────────────────┐
│  client.js（手写、零构建）                                                  │
│    ctx.slots.register('sidebar.panellist', id=novel-studio, label=小说工坊)  │
│    ctx.slots.register('main', key=novel-studio) → StudioPanel               │
│         │ 同源 fetch（写请求带 x-novel-studio: 1 + JSON）                    │
└─────────┼──────────────────────────────────────────────────────────────────┘
          ▼
┌──────────────────────────── DSH Host（Node ESM） ─────────────────────────┐
│  index.js  apply(ctx, rawConfig)                                            │
│    注入 ['webServer']，注册 /novel-studio/api/* 精确路由（默认需认证）        │
│    ├─ lib/store.js          数据根、原子写、队列、回填、作品/模型/计划校验      │
│    ├─ lib/vault.js          Windows DPAPI 保险库（Node ↔ PowerShell 管道）    │
│    ├─ lib/fanqie-channel.js 专用 Chrome 登录窗口 + 只读探针 + 状态持久化       │
│    ├─ lib/fanqie-publish.js 发布任务编排、防重、串行、状态映射                 │
│    └─ lib/fanqie/                                                     │
│         cdp.mjs           DevToolsActivePort / /json/list / 本机 WebSocket    │
│         draft.mjs         定稿清洗、分段、统计、回环比对                       │
│         fanqie-flow.mjs   作者后台页面流程与 PilotStop 停止条件               │
└─────────────────────────────────────────────────────────────────────────────┘
          │                                    │
          ▼                                    ▼
  <dataRoot>/ 本地文件              专用 Chrome profile（本机回环 CDP）
```

- **Host**：单文件入口 `index.js`，ESM，无第三方依赖；通过 `ctx.effect` 管理通道/发布器生命周期，所有路由以 `ctx.webServer.register({ kind:'exact', path, handler })` 注册。
- **Client**：单文件 `client.js`，通过 `ctx.slots.inject` 注册侧边栏入口与主面板；不拉取外部 CDN、不引用任何第三方运行时库。
- **平台边界**：插件不调用任何官方/私有上传 API；平台写入只通过本机 Chrome DevTools Protocol 驱动作者后台网页完成。

## 2. Host API 路由

所有路由位于 `/novel-studio/api/` 下，**未设置 `auth` 匿名标志**，沿用 DSH webServer 的默认认证。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/state` | 安全状态视图：`books`、`platforms`、`accounts`（掩码/状态）、`settings`、`vaultAvailable`、`modelSettings`、`modelRoleCatalog`、`modelDefaults`、`modelReference`、`fanqieChannel`、`fanqiePublish`。只读，不返回任何明文/密文/正文；会幂等调用回填以发现新作品。 |
| POST | `/books/save` | 保存已有作品的白名单字段（`penName`、`status`、`genreTags`、`synopsis`、`progress`、`referenceBooks`、`uploadPlatforms`、`schedule`）；返回完整 book。 |
| POST | `/accounts/save` | 保存/更新平台账号元数据与（可选）DPAPI 加密后的凭据；只回安全视图。保险库不可用且带凭据时 `503`，不落明文。 |
| POST | `/accounts/clear` | 幂等清除账号元数据与密文条目。 |
| POST | `/model-settings/save` | 保存模型池与 26 岗分配（只写 `studio-data.json` + `.bak`，不接触保险库）；`resetDefaults: true` 可恢复预填默认方案。 |
| GET | `/fanqie/status` | 番茄通道只读安全摘要；不启动浏览器、不探测、不写盘。 |
| POST | `/fanqie/login/open` | 需显式确认后打开可见的专用 Chrome 登录窗口（`alreadyOpen` 幂等）。 |
| POST | `/fanqie/probe` | 只读 CDP 探针：仅按 URL 与可见文本前 N 字分类登录态；不落正文/HTML/Cookie。 |
| POST | `/fanqie/login/close` | 仅关闭本插件启动并记录的子进程窗口。 |
| POST | `/fanqie/profile/reset` | 需 `confirm: true`；仅删除 `<dataRoot>/channel/fanqie/profile`，失败返回 `409 PROFILE_LOCKED`。 |
| POST | `/fanqie/upload` | 历史占位路由：固定 `409 CAPABILITY_DISABLED`，不读请求体、不启动浏览器。 |
| GET | `/fanqie/publish/status` | 发布只读状态：`boundBooks`、`candidates`、`jobs`（最近优先，≤20）、`activeJobId?`。 |
| POST | `/fanqie/publish/chapter` | 校验通过后异步启动「新章节提交审核」任务，立即返回 `202 { ok:true, job }`。 |

### 写请求防伪

`isTrustedWrite(req)` 同时要求：

1. 请求头 `x-novel-studio: 1`（跨站请求会触发预检，而本服务不发送任何 CORS 允许头）；
2. 若带 `Sec-Fetch-Site`，必须为 `same-origin`；
3. 若带 `Origin`，其 host 必须与 `Host` 一致且协议为 http(s)；
4. `Content-Type` 去掉参数后必须为 `application/json`。

请求体上限 256 KiB；超限 `413 BODY_TOO_LARGE`；JSON 解析失败 `400 INVALID_JSON`。错误统一为 `{ ok:false, error:{ code, message } }`；未预期错误只记录通用标记 `[novel-studio] internal-error` 并返回通用 500，不打印堆栈、请求体或凭据。

## 3. 数据模型（`<dataRoot>`）

### 3.1 `projects/<id>/meta.json`

```jsonc
{
  "schemaVersion": 1,
  "id": "my-novel-01",
  "title": "书名（只读，来自回填）",
  "penName": "",
  "status": "试写 | 连载中 | 暂停 | 完结",
  "genreTags": ["…"],
  "synopsis": "",
  "progress": { "writtenChapters": 0, "wordCount": null, "note": "" },
  "referenceBooks": [{
    "title": "", "author": "", "platformName": "", "url": "",
    "sellingPoints": [], "takeaways": [], "similarity": "",
    "isolationStatus": "", "evidenceDate": "", "source": ""
  }],
  "uploadPlatforms": [{
    "platformId": "fanqie", "platformName": "番茄小说", "role": "primary | secondary",
    "status": "planned | submitted | published | paused", "bookId": "", "url": "", "loginRequired": true
  }],
  "schedule": {
    "timezone": "Asia/Shanghai",
    "write":  { "enabled": false, "days": [1,2,3,4,5,6,7], "time": "09:00" },
    "upload": { "enabled": false, "mode": "scheduled | after_write", "days": [1,2,3,4,5,6,7], "time": "21:00" }
  },
  "createdAt": "…", "updatedAt": "…",
  "backfill": { "version": 1, "sources": ["proposals/original-pitch.md", "drafts*/chNNN*"] }
}
```

- 写入采用同目录临时文件 + rename 的原子写，修改既有文件前生成 `.bak`；同一 `dataRoot` 的异步写操作通过串行队列执行。
- `discoverBooks` 只返回存在且可解析的 `meta.json`；损坏文件不覆盖、不展示，保存时报 `409 META_UNREADABLE`。
- 缺失字段在读取时归一化补默认值（不改盘）；`schedule` 损坏时回退默认计划但不影响整本书可读。

### 3.2 回填与可选演示 seed

- `ensureBackfill(config, options)` 只读扫描 `projects/` 下合法 ID 的目录，为缺少 `meta.json` 的目录写入**通用最小档案**：
  - 标题取自 `proposals/original-pitch.md` 首行 `# 原创立项书｜《书名》`，取不到则回退目录名；
  - 统计 `drafts*` 目录下 `chNNN*` 文件，按章号去重；
  - 不编造参考书、标签、简介或平台绑定；不创建 `projects/` 目录。
- **演示 seed 默认关闭**。仅当 `process.env.NOVEL_STUDIO_SEED_DEMO === '1'`（或调用方显式传 `{ seedDemo: true }`）且目录为 `trial01` 时，才写入 `buildDemoSeed()` 生成的虚构示例（标题「星灯照夜（示例）」、虚构参考母本、空书号等）。已有 `meta.json` 永不覆盖。
- `NOVEL_STUDIO_DATA_ROOT` 仅在配置未显式提供 `dataRoot` 时生效；`NOVEL_STUDIO_SEED_DEMO`、`NOVEL_STUDIO_DATA_ROOT` 均在调用时读取。

### 3.3 `studio-data.json`

保存账号元数据（平台、掩码标签、状态、备注、凭据种类——**不含任何明文/密文凭据**）、界面设置，以及 `modelSettings`：

```jsonc
{
  "modelSettings": {
    "updatedAt": "…",
    "models": [
      { "id": "local-strata", "name": "…", "kind": "local", "provider": "…", "model": "…", "note": "…", "enabled": true, "builtin": true },
      { "id": "api-main", "…": "…" },
      { "id": "api-flash-1017", "…": "…" }
      // + 自定义模型（合计最多 12 个）
    ],
    "assignments": {
      "M01": { "modelId": "local-strata", "backupModelId": "…（可选）" }
      // 26 个岗位各自独立；modelId 可为 ""（留空）
    }
  }
}
```

- 三个内置模型位的 `id` 固定且不可删除/改名/改 kind；`builtin` 由服务端派生。
- 保存时校验引用完整性：被非空主用/备用引用的模型不可删除或停用；预填默认方案仅作初始值，保存后以用户显式设置为准。
- 模型设置只做配置保存与校验，**不调用任何模型**。

### 3.4 `secrets.vault.json`

- 仅保存 DPAPI 密文（base64）与算法标识（`dpapi-currentuser`）；明文/密文经 Node ↔ PowerShell 的 stdin/stdout 管道传递，不进 argv、环境变量、日志或错误消息。
- 任何加密/解密失败都关闭失败（`503`），不降级明文持久化；HTTP API 不暴露解密函数或导出接口。

### 3.5 `channel/`

| 路径 | 内容 |
| --- | --- |
| `channel/state.json`（+ `.bak`） | 番茄通道安全元状态：通道状态（`unknown`/`not_logged_in`/`logged_in`/`window_closed`/`browser_missing`/`profile_busy`/`error`）、最近检测时间、同意版本等；不保存正文/HTML/Cookie/token。 |
| `channel/fanqie/profile/` | 专用 Chrome profile，由 Chrome 自行管理；插件只创建目录、读取 Chrome 写出的 `DevToolsActivePort`、在确认重置时删除该目录。 |
| `channel/publish-jobs.json`（+ `.bak`） | 发布任务记录，最多 100 条；仅保存项目 ID、平台书 ID、章号/标题、源文件相对路径与哈希、状态、结果摘要、错误码、`outDir` 等安全字段。 |
| `channel/audit/<jobId>/` | 每次发布运行的截图/日志审计目录（可能含页面内容，仅本机留存）。 |

底层 `lib/fanqie/cdp.mjs` 的 `DEFAULT_PROFILE_DIR` 默认由 `NOVEL_STUDIO_DATA_ROOT` 或 `~/.dsh/dsh-novel-studio` 推导为 `<dataRoot>/channel/fanqie/profile`，可被 `FANQIE_PROFILE_DIR` 覆盖；通道管理器实际使用的 profile 路径由 `dataRoot` 计算为 `<dataRoot>/channel/fanqie/profile`。

## 4. 番茄通道（只读检测）

- **浏览器探测顺序**：`config.browserPath` 优先，其次 Windows 常见安装位置的 Chrome / Edge。
- **打开登录窗口**：需 `acknowledge: true` 与 `platformId: 'fanqie'`；以专用 profile 启动可见 Chrome，并带上远程调试端口参数；等待 Chrome 写出的 `DevToolsActivePort` 与可识别的作家后台页面目标。超时则只清理本次启动的子进程并如实置 `error`。
- **只读探针**：读取本机回环地址的 `/json/list`，通过 WebSocket 读取当前页面 URL 与可见文本片段并分类；分类规则要求明确的已登录标记，**绝不默认 `logged_in`**；任何 WebSocket/读取失败都返回 `error` 且不更新 `lastSeenLoggedInAt`。
- **锁定与关闭**：profile 被其它 Chrome 占用（存在锁文件）返回 `409 PROFILE_LOCKED`；`dispose()` 只移除监听，不杀用户正在使用的登录窗口；`close` 只关闭本管理器启动的进程。
- **重置**：`confirm: true` 才执行；解析后的目标必须精确等于 `<dataRoot>/channel/fanqie/profile`；删除失败返回 `409 PROFILE_LOCKED`。

## 5. 自动发布（新章节送审）

### 5.1 前置校验

`POST /fanqie/publish/chapter` 的请求体核心字段：`projectId`、`number`（1–9999 的整数）、`title`（trim 后 5–30 个 Unicode 码点）、`sourceMd`（项目内相对路径、`.md`、真实存在的常规文件且非符号链接越界）、`aiDeclaration: 'yes'`、`confirm: { checked: true, bookTitle }`。可选 `platformBookId` 必须与绑定书号一致。

- 仅当 `meta.uploadPlatforms` 中存在 `platformId = 'fanqie'` 且 `bookId` 非空、`role = 'primary'`（或生效的绑定条目）时才视为已绑定；平台书号绑定以服务器上的 `meta.json` 为准，不信任请求体自报值。
- 候选章节来自项目内可识别的定稿文件（如 `drafts-human/chNNN-v*.md`、`final/chNNN*.md`、`chapters/chNNN*.md`）；已被已提交/成功状态的同章号任务覆盖的候选会被排除。
- 已提交类状态集合（用于防重）：`submitting`、`submitted_for_review`、`reviewing`、`submitted_unverified`、`published`、`submitted`、`success`、`succeeded`、`verified_published`。

### 5.2 防重与串行

- 同一时间只允许一个活动任务（`running`/`queued`）；已有活动任务时返回 `409 PUBLISH_BUSY`。
- 同一平台书 + 同一章号已处于已提交类状态 → `409 CHAPTER_ALREADY_SUBMITTED`（带已有任务摘要）。
- 同一项目 + 同一份定稿文件 SHA-256 已成功提交过 → 同样拒绝并带已有任务摘要。
- 终态 `failed`/`blocked` **绝不自动重试**；由用户确认原因后人工重新提交。任务记录最多 100 条；满载时优先清理最旧的 `failed`/`blocked` 记录，若全为已提交类则返回 `409 JOB_LIMIT_REACHED`。

### 5.3 执行与状态

1. `startJob` 先将任务以 `running` 持久化，再调用 runner（生产为 `lib/fanqie/fanqie-flow.mjs` 的 `runPublishChapter`；测试注入 fake runner）。
2. runner 不使用任何私有写入 API：它在专用已登录 Chrome 中打开作者后台的发布页，填写序号/标题，粘贴清洗后的定稿正文并做回环比对，处理平台提示后进入发布设置（如实选择 AI 声明），确认提交，并只读回验页面状态。
3. **停止条件**：验证码、风控、协议、未知弹窗、页面结构不匹配、回环不一致、标题/序号校验失败、目标不是预期章节等都会抛出 `PilotStop`；任务被标记为 `blocked`（保留安全错误码，不保存敏感 `details` 内容），普通异常标记为 `failed`。
4. 成功提交后 `job.status = 'submitted_for_review'`，并记录只读回验结果：`verifyState` ∈ `published`（页面明确显示已发布/已公开等）、`reviewing`（审核中/待审核等）、`other`、`unknown`，同时保存 `verifyStatus`/`verifyStatusText` 摘要与必要的 `warnings`（如 AI 字段缺失、草稿箱仍含标题、验证页存在可见弹窗）。**只有 `verifyState === 'published'` 才视为已发布**；提交成功不等于已发布或已公开。
5. 生产 runner 在调用前检查专用 Chrome 的 `DevToolsActivePort`；专用通道未打开时不启动浏览器，直接以 `blocked/CHANNEL_NOT_OPEN` 结束。

### 5.4 定稿处理

`lib/fanqie/draft.mjs` 负责：去 BOM、可选去掉首个 Markdown 标题行、按空行分段、统计段落与字数、生成正文哈希；正文段落内容不被改写。`compareBody` 在粘贴后回读比对，任何不一致即停止。

## 6. 客户端结构

- `client.js` 通过 `ctx.slots.inject('sidebar.panellist', …)` 注册 `id: 'novel-studio'` 的入口（label「小说工坊」），通过 `ctx.slots.inject('main', …)` 注册主面板。
- 主面板三个页签：**作品书架**、**模型设置**、**平台账号**；「平台账号」内嵌「番茄通道」与「登录备忘」两个始终挂载、仅切换可见性的子视图，并承载发布区。
- 所有网络请求走同源 `/novel-studio/api/*`；写请求携带 `x-novel-studio: 1` 与 JSON；轮询仅在任务运行中启用，终态后停止。
- UI 回归测试在 `tests/ui-accounts-fanqie.test.mjs` 中通过自写迷你渲染器在 Node `vm` 内加载真实 `client.js` 执行，不启动浏览器、不访问网络。

## 7. 测试结构

| 文件 | 说明 |
| --- | --- |
| `tests/backend.test.mjs` | 数据层/回填/保存/模型默认/DPAPI/HTTP 全链路（本文件显式设置 `NOVEL_STUDIO_SEED_DEMO=1` 以覆盖可选演示 seed 的历史断言；默认关闭行为由 `portability.test.mjs` 验证）。 |
| `tests/model-settings.test.mjs` | 模型池与 26 岗分配、迁移、负例、HTTP、并发。 |
| `tests/schedule.test.mjs` | 更新计划默认/读取/保存/合并/校验/HTTP；回填默认不启用演示 seed。 |
| `tests/fanqie-channel.test.mjs` | 登录分类、专用 Chrome 参数、探针失败关闭、profile 重置；含 1 条可选活体探针默认跳过。 |
| `tests/fanqie-publish.test.mjs` | 候选发现、防重、串行、状态映射、失败处理、持久化、HTTP（fake runner）。 |
| `tests/ui-accounts-fanqie.test.mjs` | 账号工作台 UI 结构与交互回归、静态扫描。 |
| `tests/portability.test.mjs` | 开源版新增：默认数据根、环境变量优先级、演示 seed 开关、CDP profile 默认路径、发行元数据与静态隐私卫生。 |

所有测试的数据根均为系统临时目录；平台调用使用 fake runner / 假 CDP；DPAPI 用例只对合成的 canary 字符串在本机执行真实 PowerShell DPAPI 加解密。测试进程不读写真实数据根，也不向真实平台发送内容。
