# 更新日志 · Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)；本文件记录所有值得注意的变更。

## [0.2.0] — 2026-12-21 · 平台对齐信息与创作/拆书档案

### 新增

- **作品信息对齐番茄上传平台（`lib/store.js`、`index.js`、`client.js`）**：`meta.json` 新增 `targetReader`（`""` / `男频` / `女频`）、`signMode`（`""` / `连载` / `半连载` / `完本`）、`protagonists`（最多 2 位，每位 trim 后 1–5 字，去重）、`readingTags`（`main` 主分类 ≤30 字；`theme` / `role` / `plot` 各 ≤2 项）、`contentTags`（`plot` ≤4 / `emotion` ≤2 / `persona` ≤4 / `worldview` ≤1 项）；所有标签每项 trim 后 1–30 字、去重。`synopsis` 上限由 4000 收紧为 **500** 字（旧数据中超长简介读取兼容、不截断、不改盘）。保存仍走 `POST /novel-studio/api/books/save` 白名单 patch；非法值返回 `400 INVALID_PLATFORM_FIELDS` 且整笔不落盘；读取旧 `meta.json` 时补默认值，单个已存字段损坏仅该字段回退默认。界面新增「平台对齐信息」区（目标读者分段、签约模式、主角、阅读/内容标签分组编辑、简介计数与行内错误提示），旧 `genreTags` 输入不再显示但数据仍保留兼容。
- **每书创作 / 拆书档案（新增 `lib/archive.js`）**：独立文件 `<dataRoot>/projects/<id>/archive.json`（与 `meta.json` 并列），固定 8 个 section：`worldview` 世界观、`systems` 规则/力量·数值体系、`characters` 人物与关系、`outline` 大纲、`chapters` 章节拆书卡/细纲卡、`style` 文风与写作圣经、`ledger` 伏笔/事实/连续性账本、`research` 拆书与对标研究。所有值为 Markdown/纯文字符串；每节 ≤150,000 字符、8 节合计 ≤220,000 字符。
- **档案 HTTP API（`index.js`）**：
  - `GET /novel-studio/api/books/archive?id=<项目ID>`：返回 `{ ok:true, archive, seeded }`；`archive.json` 不存在时只读汇编既有项目文件作为 seed（`worldview ← bible/world.md`、`characters ← bible/characters.md`、`outline ← outlines/vol01-outline.md`、`style ← 首个存在的 bible/style-v2.1.md → style-v2.0.md → style.md`、`research ← research/target-analysis.md`；`systems` / `chapters` / `ledger` 为空），**不写盘**；存在但损坏/不合规返回 `409 ARCHIVE_UNREADABLE`，不静默覆盖。
  - `POST /novel-studio/api/books/archive/save`：`{ id, sections:{ <8 个固定键的任意子集>: string } }`，支持部分保存（未提供的节保留当前内容，首次保存以 seed 为底），首次保存才原子写出完整 8 节的 `archive.json` 并保留 `.bak`、更新 `updatedAt`；非法输入 `400 INVALID_ARCHIVE` 且不落盘；不触碰 `meta.json`、`studio-data.json`、原稿或研究文件；不提供删除接口。
- **作品详情「创作档案」二级视图（`client.js`）**：在「作品书架」的「作品信息｜创作档案」之间切换；首次进入档案时懒加载，8 节导航、独立草稿与 dirty 守卫、按变化节提交保存、失败保留草稿可重试、旧后端 404 兼容提示；档案内容不出现在 `GET /state`。

### 开源版可移植化保持与测试

- 保留并验证 v0.1.0 的开源改造：`lib/store.js` 的 `DEFAULT_DATA_ROOT` 仍为 `~/.dsh/dsh-novel-studio`（`os.homedir()` 推导），支持 `NOVEL_STUDIO_DATA_ROOT`（显式 `config.dataRoot` 优先）；`cordis.patch.yml` 不写个人 `dataRoot`；CDP 专用 profile 仍随 `dataRoot`；默认回填不写演示数据，`NOVEL_STUDIO_SEED_DEMO=1` 时才为 `projects/trial01` 写入虚构演示 seed（v0.2.0 起也包含平台字段默认值）；新模块 `lib/archive.js` 同样遵循 `resolveConfig`/环境变量。
- 新增并脱敏测试：`tests/platform-fields.test.mjs`、`tests/archive.test.mjs`、`tests/ui-book-info-archive.test.mjs`；同步更新既有测试中的路由数量、简介 500 上限断言与合成夹具。所有真实书名、作者/角色名、书号、章节名与情节文案均替换为明显虚构的占位内容。
- `tests/portability.test.mjs` 增加 `lib/archive.js` 对 `NOVEL_STUDIO_DATA_ROOT` 的回归断言与发行元数据检查。
- 发行元数据升至 `0.2.0`，`files` 显式纳入 `lib/archive.js`；README 与 `docs/ARCHITECTURE.md` 已补充平台对齐字段 schema/限制、档案 8 节与 GET/POST API 说明。
- 测试结果（Windows / Node v24.11）：`node --test tests/*.test.mjs` 共 **128 项：127 通过、1 跳过（可选真实 Chrome 活体探针，默认跳过）、0 失败**；`node --check` 全部通过；`npm pack --dry-run` 通过。
- 仓库仍不包含：内部调研/设计报告、自测报告、部署备份、实测截图、真实数据（meta / archive / studio-data / secrets / channel / profile）或任何真实账号凭据。

## [0.1.0] — 2026-12-21 · 初始开源发行版

首个可公开分发、可独立运行/测试的开源版本（MIT）。由内部原型整理而来，发布副本已做可移植化与脱敏；不包含任何个人数据、内部文档、备份、截图或真实账号信息。

### 新增 / 包含的能力

- **DSH 插件形态**：标准 bundle（`cordis.patch.yml`）+ Host 入口（`index.js`，`/novel-studio/api/*`）+ 手写零构建 Client 入口（`client.js`，侧边栏「小说工坊」与主面板）+ 中英文 locale + 原创 SVG 图标。
- **作品书架**：发现 `projects/<id>/`，按通用规则回填最小 `meta.json`；维护书名、笔名、状态、题材标签、简介、进度、参考母本与上传平台计划；原子写 + `.bak` + 幂等回填、既有档案永不覆盖。
- **平台账号与登录备忘**：Windows DPAPI（CurrentUser）保险库，密文落盘、掩码展示、状态确认、幂等清除、损坏恢复与失败关闭；HTTP 响应不含明文/密文。
- **模型池与 26 岗模型分配**：3 个内置模型位（`local-strata`、`api-main`、`api-flash-1017`）、自定义模型、全部 26 岗可配置主用与可选备用、默认预填方案、只读参考方案、历史配置兼容。
- **更新计划（schedule）**：每本书的写作/上传计划（启用、星期、时间、时区，上传模式 `scheduled`/`after_write`）校验与持久化；不含定时执行器。
- **番茄通道**：经显式确认打开专用 Chrome 登录窗口；只读 CDP 登录检测；状态持久化；仅关闭本插件启动的窗口；确认后仅重置专用 profile；不读取 Cookie/正文。
- **自动发布新章节送审**：针对本人已绑定番茄书目的新章节定稿，候选发现、绑定与输入校验、双重人工确认、AI 声明、同书同章与同稿哈希防重、单任务串行、失败不自动重试、只读回验与如实状态映射（审核中/已发布/未验证/失败/被拦截）、任务记录上限 100 条、审计目录。
- **写请求防伪与统一错误形状**：自定义头 + 同源 + JSON 校验；统一 `{ ok:false, error:{ code, message } }`，不泄露堆栈或请求体。

### 开源版可移植化与脱敏

- 默认数据根改为跨用户可移植的 `~/.dsh/dsh-novel-studio`（`os.homedir()` 运行时推导），支持环境变量 `NOVEL_STUDIO_DATA_ROOT`；`cordis.patch.yml` 移除个人 `dataRoot`，仅保留 `openLoginUrl`。
- 专用 Chrome profile 默认路径改为 `<dataRoot>/channel/fanqie/profile`。
- 移除内置的个人作品回填 seed：默认所有目录均按通用规则发现；新增**可选虚构演示 seed**（`NOVEL_STUDIO_SEED_DEMO=1` 且存在 `projects/trial01` 时才启用）与 `examples/trial01/` 虚构示例。
- 测试夹具中的真实书名、章节名、书号、章节号全部替换为明显虚构的占位值；新增 `tests/portability.test.mjs` 锁定默认路径、环境变量、演示开关与发行元数据。
- 包名改为 `dsh-novel-studio`，补充 `license: MIT`、`scripts.test`、`engines.node`、`author`、`keywords`，修正 `files` 列表；新增 README、LICENSE、SECURITY、NOTICE、CHANGELOG 与架构文档。
- 仓库不包含：内部调研与设计报告、部署备份、实测过程目录与截图、自测报告、设计笔记、真实数据（meta / studio-data / secrets / channel / profile）。

### 测试

- `node --test tests/*.test.mjs`：7 个测试文件，覆盖后端/数据层、模型设置、更新计划、番茄通道、自动发布、前端账号工作台回归与可移植性；全部使用临时目录与合成夹具。可选真实 Chrome 活体探针默认跳过（`FANQIE_LIVE_PROBE=1` 时启用）。
