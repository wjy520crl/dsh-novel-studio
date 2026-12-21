# 更新日志 · Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)；本文件记录所有值得注意的变更。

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
