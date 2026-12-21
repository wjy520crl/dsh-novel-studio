# Novel Studio · AI 小说工坊

> 一个运行在 DeepSeek Harness（DSH）里的本地优先小说工作台插件：在左侧栏管理作品档案、参考母本、模型分配与更新计划，并为**你自己已绑定**的番茄小说作品提交新章节审核。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D6)
![Runtime deps: none](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)

> 说明：本项目是独立的社区开源项目，与番茄小说、字节跳动、DeepSeek 均无隶属、合作或官方背书关系。第三方名称与商标归各自权利人所有。

---

## 这是什么

写长篇小说时，真正零散的不是正文，而是围绕正文的一切：这本书的笔名、题材、进度、参考过哪些母本、上传到哪个平台、哪个模型负责哪类工作、每周哪几天更新、上一章到底有没有送审成功。

**Novel Studio** 把这些收进 DSH 的一个侧边栏面板里：

- 数据默认保存在**你自己电脑上的一个目录**（`~/.dsh/dsh-novel-studio`），不依赖云端数据库；
- 前端是原生 DSH Client 插件（手写、零构建），Host 是纯 Node ESM 插件（**零第三方运行时依赖**）；
- 平台登录备忘用 **Windows DPAPI（CurrentUser）** 加密，只能由当前 Windows 用户解密；
- 番茄自动发布只做一件事：把**你已绑定作品**的**新章节定稿**，在专用已登录 Chrome 中提交审核，并如实回读状态。

它不替你写作，不替你选模型，也不保证平台永远一个样。它只是把能确定的事做扎实：保存、校验、留痕、防重、失败即停。

---

## 功能一览

| 模块 | 能做什么 |
| --- | --- |
| **左侧栏入口** | 安装后在 DSH 侧边栏出现「小说工坊」，打开即进入单页面工作台，分为「作品书架」「模型设置」「平台账号」三个分区；作品详情内设「作品信息｜创作档案」两个二级视图。 |
| **作品与参考母本** | 管理每本书的标题、笔名、连载状态、写作进度、简介（≤500 字）、平台对齐信息；维护参考母本列表（书名、作者、平台、链接、卖点、可迁移要点、相似度、原创隔离声明、证据日期、来源），以及上传平台计划。保存为原子写并保留 `.bak` 备份。 |
| **平台对齐信息（v0.2.0 新增）** | 按番茄作家后台的字段口径整理元数据：目标读者、签约模式、最多 2 位主角、阅读标签（主分类 / 主题 / 角色 / 情节）、内容标签（情节 / 情感 / 人设 / 世界观）、简介 500 字上限；带前端行内提示与后端严格校验。仅在本机保存整理，不会自动同步或提交到平台后台。 |
| **创作 / 拆书档案（v0.2.0 新增）** | 每本书独立的 `archive.json`，固定 8 个分区（世界观、规则/力量·数值体系、人物与关系、大纲、章节拆书卡/细纲卡、文风与写作圣经、伏笔/事实/连续性账本、拆书与对标研究），支持分节 Markdown 编辑、独立草稿与脏守卫、部分保存、自动 `.bak`；旧项目可从既有 `bible/`、`outlines/`、`research/` 文件只读汇编初稿。 |
| **上传平台与登录备忘** | 记录平台账号标识与登录状态（未配置 / 待验证 / 本人已确认），可选保存口令、Token 或会话备忘；口令类密文只以 Windows DPAPI 加密后落盘，界面与接口只返回掩码与「是否已保存」。 |
| **模型池与 26 岗模型分配** | 预置 3 个内置模型位（`local-strata`、`api-main`、`api-flash-1017`），模型池合计最多 12 个（含内置与自定义）；为 26 个创作岗位分别设置主用模型与可选备用，另可填写只读参考方案。默认预填一套起手方案，**所有岗位都可自由修改或留空**。 |
| **更新计划（schedule）** | 为每本书保存写作与上传的更新计划：是否启用、每周哪几天、几点（默认时区 `Asia/Shanghai`）；上传支持「按计划时间」或「新章定稿后」两种模式。当前仅负责配置持久化与校验。 |
| **番茄通道（只读登录检测）** | 打开一个独立的可见 Chrome 登录窗口（专用 profile，不影响你日常的 Chrome），由你**亲自**登录；插件只通过本机 CDP 读取当前页 URL 与可见文本，判断是否已进入作家后台。不读取、不导出 Cookie / localStorage / 正文 / token。 |
| **自动发布新章节送审** | 读取所选定稿 Markdown，通过专用 Chrome 在已绑定作品下新建章节、填写序号与标题、粘贴正文、在发布设置中如实选择 AI 声明、确认提交，并只读回验是否进入「审核中」或「已发布」。带双重人工确认、同书同章防重、同稿防重、单任务串行、失败不自动重试。 |

### 它不做什么

- **不提供写作 / 改写 / 模型调用。** 模型池与 26 岗分配是配置中心，插件本身不调用任何模型，也不强制任何路由；实际调用由你的 DSH 会话或外部工作流完成。
- **没有内置定时器。** 更新计划只是保存在 `meta.json` 里的配置，当前版本**不会自动触发写作或上传**；需要自动执行时，请自行把它接入 DSH 的定时任务或外部调度器。
- **不新建平台新书、不存草稿、不管理封面/定时发布。** 自动发布只面向「作品已在番茄作者后台存在，且已在工坊绑定书号」的新章节送审场景。
- **不自动登录、不填写验证码/短信/扫码。** 验证码、风控、协议勾选、未知弹窗出现时流程会停止并如实报告，不会绕过。
- **不代写 / 不代填创作档案，也不自动同步平台字段。** 平台对齐信息与创作档案都是本地元数据，插件不会替你向平台后台提交这些字段，也不会自动生成档案内容；最终以后台审核与实际填写为准。

---

## 重要能力边界与免责声明

请在使用前完整阅读本节。

1. **没有找到可用的官方上传 API。** 发布能力基于浏览器自动化（本机 Chrome + CDP 驱动作者后台网页）实现，**强依赖番茄小说作者后台的页面结构与文案**。平台随时可能改版、灰度或调整风控，届时流程可能失效、停在 `blocked/failed`，需要更新选择器并重新实测。
2. **AI 生成内容必须如实声明。** 你应遵守《人工智能生成合成内容标识办法》等适用法律法规及平台规则，对 AI 参与程度如实声明，并对发布内容的合法性、原创性、版权与事实准确性负责。插件会在发布设置中选择 AI 声明，但不会替你判断声明是否充分，也不会隐藏 AI 参与。
3. **插件不绕过验证码、风控或任何访问控制。** 遇到验证码、二次验证、安全拦截、协议或未知弹窗，自动化会停止。请不要尝试用本项目绕过平台限制。
4. **仅限本人账号与授权内容。** 仅用于你本人拥有或已获明确授权的账号、作品与定稿。请勿用于代运营他人账号、批量注册、刷量、搬运或其他违反平台规则与法律的行为。
5. **凭据不导出。** 登录备忘只能写入、查看掩码/状态、清除；没有明文或密文导出接口。专用 Chrome 的登录 Cookie 由 Chrome 自己保存在专用 profile 中，插件不读取也不导出。请自行做好设备与系统账户安全。
6. **自动发布的「成功」以回读为准。** 只有回验页面显示相应状态时才标记为「已发布」或「已提交（审核中）」；无法确认时如实标记为未验证/失败，不代表平台一定受理。审核结果、发布结果以番茄作者后台为准。
7. **按现状提供。** 本项目以 MIT 许可「按现状」提供，不附带任何明示或默示担保；因平台改版、账号处罚、内容纠纷或数据损失产生的风险由使用者自行承担。

---

## 界面与使用流程

### 1. 作品从哪来

插件**不会凭空创建作品**，而是发现数据根目录下已存在的项目文件夹，并为缺少 `meta.json` 的目录按通用规则回填最小档案（只读取既有文件，不编造参考书、标签或平台绑定）。约定如下：

```text
<dataRoot>/projects/<项目ID>/
  proposals/original-pitch.md    # 可选：首行为 “# 原创立项书｜《书名》” 时可自动识别书名
  drafts*/chNNN*.md              # 可选：按章号去重统计已写字数/章数（同一章多版本只计一次）
  research/…                     # 可选：你自己的拆书/研究资料
  meta.json                      # 由插件首次回填，之后在界面中维护
```

- 项目 ID 只能是小写字母、数字、`-`、`_`，以字母或数字开头，最长 64 位（例如 `my-novel-01`）。
- 回填是幂等的：已存在的 `meta.json` 永不覆盖；损坏的 `meta.json` 不会被覆盖或展示，保存时会明确报错。
- 也可以不建任何项目文件夹，直接把作品资料填进 `projects/<id>/meta.json`（字段见 [架构说明](docs/ARCHITECTURE.md)）。

### 2. 维护作品档案

进入「作品书架」→ 选择作品，默认打开「作品信息」二级视图（另一个二级视图是「创作档案」）。

**基础信息与参考母本**：可编辑笔名、连载状态、写作进度、参考母本与上传平台计划。历史字段 `genreTags` 仍保留在存储模型中用于兼容旧数据，新界面不再提供旧题材标签输入，改用下面的平台对齐字段。

- 参考母本字段用于记录**你从公开简介、拆书笔记或阅读中提炼的抽象方法**；请自行确保原创隔离，不搬运他人正文、人物、桥段与对白。
- 上传平台计划里的 `bookId` 是后续自动发布绑定的依据：**只有 `platformId = fanqie` 且 `bookId` 非空的平台条目才会被视为已绑定作品**。书号请从你自己的作者后台获取。

#### 2.1 平台对齐信息（`meta.json` 字段）

「作品信息」里的「平台对齐信息」按番茄作家后台的字段口径整理元数据。它**只在本机保存、展示与校验**，不会自动同步到番茄后台；标签可自定义，具体以平台审核为准。

| 字段 | 类型 | 约束（保存时严格校验） |
| --- | --- | --- |
| `targetReader` | 字符串枚举 | `""`（未设置）/ `"男频"` / `"女频"` |
| `signMode` | 字符串枚举 | `""`（未设置）/ `"连载"` / `"半连载"` / `"完本"` |
| `protagonists` | 字符串数组 | 最多 **2** 位主角；每个名字 trim 后 **1–5** 个字符；按输入顺序去重；非数组、空项、非字符串、超长或去重后超过 2 个均拒绝 |
| `synopsis` | 字符串 | 最多 **500** 字符（旧版上限为 4000）。旧 `meta.json` 中超长简介读取时原样保留、不截断；再次保存该字段时按 500 校验 |
| `readingTags` | 对象 | `main`：主分类，可选字符串，trim 后 ≤30 字；`theme`（主题）≤2 项、`role`（角色）≤2 项、`plot`（情节）≤2 项。每项 trim 后 1–30 字、去重；省略的子键按默认空值补齐 |
| `contentTags` | 对象 | `plot`（情节）≤4 项、`emotion`（情感）≤2 项、`persona`（人设）≤4 项、`worldview`（世界观）≤1 项。每项 trim 后 1–30 字、去重；省略的子键按默认空值补齐 |

- 默认值：`targetReader=""`、`signMode=""`、`protagonists=[]`、`readingTags={main:"",theme:[],role:[],plot:[]}`、`contentTags={plot:[],emotion:[],persona:[],worldview:[]}`；旧档案回填与通用回填都会带上这些默认值。
- 校验失败返回 `400 INVALID_PLATFORM_FIELDS`（中文消息），整笔 patch 不落盘：`meta.json`、`.bak` 与 `updatedAt` 均不变。
- 读取旧 `meta.json`（缺新字段）时返回默认值且不改盘；单个已存字段损坏/类型不符时仅该字段回退默认，其余合法字段保留、整本书仍可读；下次保存时写回规范值。
- 保存时 `protagonists`、`readingTags`、`contentTags` 为整值替换（不是子键合并）；`title` 上限仍为 120 且只读，不因旧数据中的长书名而读崩，前端另有书名编辑提示。
- 界面在输入阶段给出行内错误提示（主角超 5 字、两位主角相同、简介超 500、标签超限或超 30 字等）并阻止保存；后端始终是最终校验方。

#### 2.2 创作档案 / 拆书档案（`archive.json`）

作品详情切换到「创作档案」二级视图（首次切换时懒加载）即可分节编辑。档案保存在与 `meta.json` 并列的 `projects/<id>/archive.json`，独立成文件以避免 `meta.json` 膨胀；**不进入 `GET /state`**，也不写入 `studio-data.json`。固定 8 个分区（顺序固定，全部为 Markdown / 纯文本字符串）：

| 顺序 | key | 中文标题 | 建议内容 |
| --- | --- | --- | --- |
| 1 | `worldview` | 世界观 | 世界规则、地理势力、历史、禁忌 |
| 2 | `systems` | 规则 / 力量·数值体系 | 等级、晋升、资源、经济或数值体系 |
| 3 | `characters` | 人物与关系 | 角色功能、欲望、弧光、关系网 |
| 4 | `outline` | 大纲 | 全书主线、分卷、章纲、关键节点 |
| 5 | `chapters` | 章节拆书卡 / 细纲卡 | 逐章事件、冲突、爽点、钩子、伏笔 |
| 6 | `style` | 文风与写作圣经 | 叙事视角、语言风格、节奏与禁忌 |
| 7 | `ledger` | 伏笔 / 事实 / 连续性账本 | 伏笔埋设与回收、既定事实、连续性检查 |
| 8 | `research` | 拆书与对标研究 | 母本题材引擎、节奏、卖点、原创红线 |

**大小与结构限制**：每节 ≤ **150,000** 字符；合并后的 8 节总长度 ≤ **220,000** 字符（UTF-16 字符数）；只允许上述 8 个键，值必须是字符串，超出或出现未知键返回 `400 INVALID_ARCHIVE`。界面显示 8 节与总字数计数、保存状态与 dirty 提示，档案草稿与作品信息草稿互相独立。

**HTTP API**（均位于 `/novel-studio/api`，沿用 DSH 默认认证；POST 还需写请求防伪头与 JSON）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/books/archive?id=<项目ID>` | 成功返回 `{ ok:true, archive:{ schemaVersion:1, id, updatedAt, sections }, seeded }`。`archive.json` 不存在时返回从既有项目文件只读汇编的初稿（`seeded:true`、`updatedAt:""`），**不写盘**；存在且有效时 `seeded:false`；存在但损坏/不合规 → `409 ARCHIVE_UNREADABLE`（绝不静默覆盖）。缺失/非法 `id` → `400 INVALID_ID`；项目不存在 → `404 BOOK_NOT_FOUND`。 |
| POST | `/books/archive/save` | 请求体 `{ id, sections:{ <8 个固定键的任意子集>: string } }`。允许部分保存：未提供的节保留当前内容（首次保存以 seed 初稿为底），首次保存即原子写出完整 8 节的 `archive.json` 并保留 `.bak`，更新 `updatedAt`；返回 `{ ok:true, archive, seeded:false }`。非法参数 `400 INVALID_ARCHIVE`（缺/非法 id 为 `400 INVALID_ID`，项目不存在 `404 BOOK_NOT_FOUND`）；既有 `archive.json` 损坏 → `409 ARCHIVE_UNREADABLE` 且不覆盖。 |

**旧项目只读 seed 汇编规则**（仅当 `archive.json` 尚不存在）：`worldview ← bible/world.md`；`characters ← bible/characters.md`；`outline ← outlines/vol01-outline.md`；`style ← 依次取首个存在且可读的 bible/style-v2.1.md → bible/style-v2.0.md → bible/style.md`；`research ← research/target-analysis.md`；`systems` / `chapters` / `ledger` 为空串。只读初稿不会落盘，首次保存后以 `archive.json` 内容为准；保存不会改动 `meta.json`、原始稿件或研究文件。没有删除档案的 API。

> 档案内容完全由你编辑与保存，插件不会自动生成 AI 内容；它属于个人创作资料，请勿把真实 `archive.json` 提交到公开仓库。

### 3. 番茄通道登录（只读检测）

进入「平台账号」→「番茄通道」：

1. 勾选页内确认后点击打开登录窗口；插件会启动一个使用**专用 profile** 的可见 Chrome（首次会创建目录）。
2. 在弹出的窗口里由你本人完成登录（扫码/验证码/短信均可）。
3. 点击检测，插件只通过本机 CDP 读取页面 URL 与可见文本并分类：`logged_in` / `not_logged_in` / `unknown` / `window_closed` 等；**任何失败或不确定都不会被当作已登录**。
4. 需要退出时关闭插件启动的窗口即可；「重置专用 profile」是破坏性操作，必须显式确认，且只删除 `<dataRoot>/channel/fanqie/profile`，不影响其它 Chrome 用户数据。

### 4. 自动发布新章节送审

前置条件：专用 Chrome 已打开并处于已登录状态；目标作品已绑定 `fanqie` 书号；定稿文件位于该作品目录下且可被识别为候选章节（如 `drafts-human/chNNN-v*.md`、`final/chNNN*.md`、`chapters/chNNN*.md`）。

在「平台账号」的发布区选择已绑定作品与候选定稿，填写序号（1–9999）与标题（5–30 字符），确认两项人工勾选并如实填写 AI 声明后提交。服务端会再次校验，然后异步执行：

`读取并校验定稿 → 复用或打开专用 Chrome 标签 → 新建章节并填写序号/标题 → 粘贴正文并比对 → 下一步 → 发布设置（如实选择 AI 声明）→ 提交 → 只读回验`

- 同一时间只允许一个运行中任务；同一平台书同一章号、或同一项目同一份定稿哈希已经成功提交过时，会拒绝重复提交并返回已有任务摘要。
- 失败或被拦截的任务**绝不自动重试**；确认原因并处理后可由你人工重新提交。
- 每次运行在 `<dataRoot>/channel/audit/<任务ID>/` 下留存截图/日志用于排查；其中可能包含页面内容，只保存在本机，请勿公开分享。
- 发布接口只针对已有作品的新章节；旧版占位路由 `POST /novel-studio/api/fanqie/upload` 固定返回 `409 CAPABILITY_DISABLED`。

---

## 安装

### 环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | **Windows 10/11**。DPAPI 加密与专用 Chrome 流程目前仅按 Windows 实现与验证；macOS / Linux 未适配（保险库不可用时插件会关闭保存入口，而不是降级明文保存）。 |
| DSH | 带有 `plugin_manager` 与 Client Slot 能力的 DSH 版本；`package.json` 声明 `engines.dsh: ^0.3.0-rc.4`。 |
| Node.js | **>= 22**（本项目在 Node v24.11 / Windows 上测试；运行时只使用 Node 内置模块）。 |
| PowerShell | Windows PowerShell 5.1（系统自带，用于调用 .NET DPAPI）。 |
| 浏览器 | 本机已安装 Google Chrome 或 Microsoft Edge（自动探测常见安装位置；也可用 `browserPath` 显式指定）。 |

本项目**没有第三方运行时依赖**，不需要 `npm install`，也不需要构建前端。

### 获取代码

```powershell
git clone <你的仓库地址> dsh-novel-studio
cd dsh-novel-studio
```

### 安装到 DSH profile

本插件是一个标准 DSH bundle（`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`），通过 DSH 自带的插件管理安装，**不要手工修改 profile 的 `package.json` 或 `cordis.patch.yml`**：

- **图形界面**：打开 DSH 的插件管理页（Plugins）→「添加插件 / Add plugin」→ 选择本目录（克隆后的绝对路径）。
- **或在 DSH 会话中让智能体调用**：`plugin_manager`，`action: "install_bundle"`，`target` 传本目录的绝对路径。

安装完成后，按 DSH 提示刷新页面或新开会话；左侧栏出现「小说工坊」入口即安装成功。

> 注意：
> - 本发行版包名为 `dsh-novel-studio`，`cordis.patch.yml` 中注册的插件行为 `id: novel-studio`。如果你的 profile 里仍装着旧的内测包（包名 `@dsh-local/novel-studio`），请先停用/移除旧包再安装，避免同一 row id 与路由冲突。
> - 本仓库是公开发行副本，默认数据根与旧内测版不同（见下节）。若你想沿用已有数据目录，请显式配置 `dataRoot` 或环境变量，而不是复制个人数据进仓库。

### 验证安装

```powershell
node --check index.js
node --check client.js
node --test tests/*.test.mjs
```

---

## 配置

所有配置均在 DSH profile 的插件配置层（`config`）或环境变量中完成，**不需要也不应该写入任何凭据**。发行版默认的 `cordis.patch.yml` 只保留官方登录入口：

```yaml
- insert:
    - id: novel-studio
      name: dsh-novel-studio
      config:
        openLoginUrl: 'https://fanqienovel.com/writer/zone/'
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `dataRoot` | 见下 | 数据根目录（作品、模型配置、保险库、通道状态与截图都在这里）。可用插件 `config.dataRoot`，或环境变量 `NOVEL_STUDIO_DATA_ROOT` 覆盖。**优先级：显式 `config.dataRoot` > `NOVEL_STUDIO_DATA_ROOT` > 默认值。** |
| `openLoginUrl` | `https://fanqienovel.com/writer/zone/` | 番茄作者专区入口；仅接受 http(s) 绝对地址，非法值回退默认。 |
| `browserPath` | 自动探测 | 可选；指定 Chrome/Edge 可执行文件路径（适合非标准安装位置）。 |

**默认数据根**：`~/.dsh/dsh-novel-studio`（即 `path.join(os.homedir(), '.dsh', 'dsh-novel-studio')`；Windows 下位于当前用户主目录下的 `.dsh\dsh-novel-studio`）。源码不写死任何用户名或个人路径。

专用 Chrome profile 默认位于 `<dataRoot>/channel/fanqie/profile`；`FANQIE_PROFILE_DIR` 环境变量可覆盖底层 CDP 模块的默认 profile 位置（一般不需要设置）。

### 环境变量速查

| 变量 | 作用 |
| --- | --- |
| `NOVEL_STUDIO_DATA_ROOT` | 当配置未显式给出 `dataRoot` 时，覆盖默认数据根目录。 |
| `NOVEL_STUDIO_SEED_DEMO` | 设为 `1` 时启用**可选的虚构演示 seed**：仅当 `<dataRoot>/projects/trial01/` 已存在且缺少 `meta.json` 时，写入一份全部虚构的示例档案（演示参考母本、标签与绑定入口）。**默认关闭**；关闭时包括 `trial01` 在内的所有目录都只按通用规则回填，不会出现任何演示数据。 |
| `FANQIE_PROFILE_DIR` | 底层 `lib/fanqie/cdp.mjs` 的默认专用 profile 目录（不设置时由 `dataRoot` 推导）。 |
| `FANQIE_LIVE_PROBE` | 仅测试用：设为 `1` 时额外运行一条可选的真实 Chrome headless 活体探针（默认跳过）。 |

### 试用可选演示工作区

仓库自带 `examples/trial01/`，内容全部为虚构占位。试玩方式：

```powershell
# 1) 把示例复制到你的数据根（按需替换 $env:USERPROFILE 下的路径）
New-Item -ItemType Directory -Force "$env:USERPROFILE\.dsh\dsh-novel-studio\projects" | Out-Null
Copy-Item -Recurse examples\trial01 "$env:USERPROFILE\.dsh\dsh-novel-studio\projects\trial01"
# 2) 在启动 DSH 的环境中开启演示 seed
$env:NOVEL_STUDIO_SEED_DEMO = "1"
```

再次提醒：若未设置 `NOVEL_STUDIO_SEED_DEMO=1` 就启动了插件，`trial01` 会按通用规则生成普通的最小 `meta.json`，之后再设置该变量也不会覆盖既有文件（回填永不覆盖）。演示数据可随时在界面中修改或删除。

---

## 数据与目录结构

### 仓库结构

```text
dsh-novel-studio/
├─ package.json               # 开源发行元数据、DSH bundle/client 声明、files 与 scripts.test
├─ cordis.patch.yml           # DSH bundle patch（仅注册插件行与默认 openLoginUrl）
├─ index.js                   # Host 入口：/novel-studio/api/* 路由、请求体校验、写请求防伪
├─ client.js                  # Client 入口：侧边栏插槽 + 单页面工作台（手写、零构建）
├─ icon.svg                   # 原创图标
├─ locale/
│  ├─ zh.json
│  └─ en.json
├─ lib/
│  ├─ store.js                # 数据根解析、原子写/串行队列、回填、作品/平台字段/模型/计划校验、安全状态视图
│  ├─ archive.js              # 每本书创作/拆书档案：8 节 schema、只读 seed 汇编、部分保存、archive.json 原子写
│  ├─ vault.js                # Windows DPAPI 保险库（Node ↔ PowerShell stdin/stdout）
│  ├─ fanqie-channel.js       # 专用 Chrome 登录窗口、只读登录检测、状态持久化、profile 重置
│  ├─ fanqie-publish.js       # 发布任务编排：候选发现、绑定校验、防重、串行、状态映射
│  └─ fanqie/
│     ├─ cdp.mjs              # 零依赖 CDP 原语（DevToolsActivePort、/json/list、WebSocket）
│     ├─ draft.mjs            # 定稿 Markdown 清洗、分段、统计、回环比对
│     └─ fanqie-flow.mjs      # 作者后台页面流程与停止条件（PilotStop）
├─ tests/                     # node:test 自动化测试（10 个文件；全部使用临时目录与合成夹具）
├─ examples/trial01/          # 可选的虚构演示工作区（不含任何真实作品或账号）
├─ docs/ARCHITECTURE.md       # 架构、API 路由、数据模型与发布状态说明
├─ README.md
├─ CHANGELOG.md
├─ SECURITY.md
├─ NOTICE
├─ LICENSE
└─ .gitignore
```

### 运行时数据根（默认 `~/.dsh/dsh-novel-studio`）

```text
<dataRoot>/
├─ projects/<id>/meta.json            # 每本书的作品信息：基础字段、参考母本、平台对齐字段、更新计划（+ .bak）
├─ projects/<id>/archive.json         # 每本书的创作/拆书档案：8 个固定 section（+ .bak；首次保存时才生成）
├─ studio-data.json                   # 账号元数据、界面设置、模型池与 26 岗分配（+ .bak）
├─ secrets.vault.json                 # 仅 DPAPI 密文与算法标识（+ .bak），绝不含明文
└─ channel/
   ├─ state.json                      # 番茄通道元状态（+ .bak）：状态、最近检测时间、同意版本
   ├─ publish-jobs.json               # 发布任务记录（+ .bak，最多 100 条；只存引用/哈希/状态/摘要）
   ├─ fanqie/profile/                 # 专用 Chrome profile（由 Chrome 自己维护；含登录态，请勿分享/提交）
   └─ audit/<jobId>/                  # 发布过程的截图/日志（可能含页面内容，仅本机留存）
```

> 数据根下的一切（尤其是 `projects/` 下的真实 `meta.json` / `archive.json`、`channel/`、`secrets.vault.json`、`studio-data.json`）都属于**个人运行数据**，不应提交到 Git 或公开分享。仓库的 `.gitignore` 已默认排除这些路径。

---

## 测试

```powershell
# 全部测试（Windows，Node >= 22；部分用例会调用真实 PowerShell DPAPI，通常 1 分钟内完成）
node --test tests/*.test.mjs
# 或
npm test
```

当前开源版（v0.2.0）共 **10 个测试文件、128 项测试**：**127 项通过，1 项跳过**（可选真实 Chrome 活体探针，默认跳过，`FANQIE_LIVE_PROBE=1` 时启用），**0 失败**。实际数量以你本机输出为准。

| 测试文件 | 覆盖范围 |
| --- | --- |
| `tests/backend.test.mjs` | 数据层、回填、作品保存/校验、模型设置、DPAPI 保险库、HTTP 路由与写防伪、错误形状（全部使用临时目录与合成 canary 字符串）。 |
| `tests/platform-fields.test.mjs` | v0.2.0 新增：平台对齐字段的默认值、旧 `meta.json` 兼容与逐字段容错、保存/去重/trim/整值替换、`400 INVALID_PLATFORM_FIELDS` 非法矩阵、HTTP 往返与不落盘保证。 |
| `tests/archive.test.mjs` | v0.2.0 新增：档案 8 节 schema/seed 汇编与优先级、首次/部分保存与 `.bak`、损坏存档 `409 ARCHIVE_UNREADABLE` 不覆盖、单节/总上限、删改不改原稿、HTTP 路由（认证要求、405/403/413/400/404/409）。 |
| `tests/schedule.test.mjs` | 每本书更新计划的默认值、读取、保存、合并、校验与 HTTP 往返。 |
| `tests/model-settings.test.mjs` | 模型池、26 岗分配、默认方案、第三台内置模型迁移、引用完整性、HTTP 保存与并发回归。 |
| `tests/fanqie-channel.test.mjs` | 登录分类、专用 Chrome 启动参数、只读探针与失败关闭、profile 重置、路由。含 1 条默认跳过的可选活体探针（`FANQIE_LIVE_PROBE=1`）。 |
| `tests/fanqie-publish.test.mjs` | 候选章节发现、绑定校验、防重、单任务串行、状态映射、失败不重试、任务持久化、HTTP 往返（注入假 runner，不触达真实平台）。 |
| `tests/ui-accounts-fanqie.test.mjs` | 用自写迷你渲染器在 `vm` 中加载真实 `client.js`，回归账号工作台结构、键盘走查、双确认、轮询、故障隔离与静态规范。 |
| `tests/ui-book-info-archive.test.mjs` | v0.2.0 新增：作品信息的平台对齐区与「创作档案」二级视图 UI 回归——默认值、输入交互与上限提示、保存 patch/回显、校验失败、还原/脏守卫、档案懒加载、8 节切换、部分保存、失败重试与旧后端 404 兼容提示。 |
| `tests/portability.test.mjs` | 开源版新增：默认数据根可移植性、环境变量优先级、默认不写入演示数据、演示 seed 仅显式启用、`archive.js` 遵循环境变量、CDP profile 默认路径、发行元数据与隐私静态卫生。 |

测试安全约定：所有测试的 `dataRoot` 均为系统临时目录；平台调用全部使用注入的 fake runner / 假 CDP；不访问真实账号、真实作品数据或真实发布接口。部分用例会在本机调用 PowerShell DPAPI 加解密**合成测试字符串**。

---

## 隐私与安全

- **本地优先**：作品、模型设置、更新计划与任务记录都只写入你的数据根；插件不向任何统计、遥测或云端服务上传数据（CDP 只连接本机回环地址上的专用 Chrome）。
- **凭据加密**：登录备忘中的口令/Token/会话密文经 Windows DPAPI（CurrentUser）保护；明文只经 Node 与 PowerShell 的 stdin/stdout 管道传递，不进命令行参数、环境变量、日志或错误消息。任何加密失败都会关闭保存（`503`），绝不降级为明文落盘。
- **接口最小暴露**：`/novel-studio/api/*` 沿用 DSH webServer 的默认认证；所有响应 `Cache-Control: no-store`、不发 CORS 头；状态与响应只含掩码、布尔值与白名单字段，不含明文/密文/正文。
- **写请求防伪**：所有写接口要求自定义头 `x-novel-studio: 1`、`Content-Type: application/json`、同源 `Origin`/`Sec-Fetch-Site` 校验，错误统一为 `{ ok:false, error:{ code, message } }`，不泄露堆栈、路径或请求体。
- **只读探针**：登录检测只读取本机 Chrome 的 `DevToolsActivePort`、`/json/list` 以及当前页面的 URL/可见文本分类结果，不落正文或 HTML；不读取 Cookie、localStorage、密码库。
- **最小留存**：发布任务记录只保存项目 ID、书号、章号/标题、源文件相对路径与 SHA-256、状态与结果摘要；不保存正文、HTML、Cookie 或 token。发布审计截图可能包含页面内容，仅保存在本机 `channel/audit/`。
- **第三方**：运行时零第三方依赖；项目自有代码以 MIT 发布。详见 [SECURITY.md](SECURITY.md) 与 [NOTICE](NOTICE)。

发现安全问题请勿在公开 issue 中粘贴凭据、Cookie、截图或真实作品内容，报告方式见 [SECURITY.md](SECURITY.md)。

---

## 已知限制

- **仅 Windows**：DPAPI 与专用 Chrome 流程只支持 Windows；其它系统未验证，保险库不可用时保存登录备忘会被关闭。
- **无官方上传 API**：发布依赖网页结构与文案，平台改版即可能失效；失败时如实停在 `blocked/failed`，需要人工确认后重新提交。
- **只支持番茄小说一个平台**：平台目录当前仅 `fanqie`；「上传平台」字段可记录计划，但自动发布只对番茄生效。
- **仅新章节送审**：不支持新建平台新书、另存草稿、封面、批量发布或定时自动发布；更新计划目前不驱动任何执行器。
- **模型设置只是配置**：插件不调用模型，也不校验某个岗位的主用/备用是否真的被外部工作流采用。
- **平台对齐信息不写回平台**：目标读者、签约模式、主角、阅读/内容标签与简介只是本机元数据，需要你在番茄作者后台自行填写；插件不会同步或校验平台是否接受。
- **创作档案是纯文本记录**：不做 Markdown 渲染预览、不做 AI 自动汇编/补全，也没有多版本历史（仅 `archive.json` 的最近一份 `.bak`）；单节/总长度有上限，超限会拒绝保存。
- **无内置撤销/版本历史**：每个数据文件只保留最近一份 `.bak`；重要内容请自行备份或用 Git 管理你的数据根。
- **界面文案可能与最新能力略有滞后**：例如部分历史提示仍写着「不会自动上传」，实际能力边界以本 README 与 [架构说明](docs/ARCHITECTURE.md) 为准。
- **测试覆盖边界**：自动化测试覆盖后端逻辑、UI 结构/交互与假浏览器流程；真实平台页面流程只能由你本人在授权账号上实测，本项目不保证其持续可用。

---

## 参与贡献

欢迎 Issue 与 Pull Request。提交前请：

1. 运行 `node --test tests/*.test.mjs`，确保全部通过（可选活体探针可跳过）；
2. 不提交任何真实书号、书名、账号、Cookie、token、截图、审计日志或个人数据目录；
3. 新增测试一律使用临时目录与合成/虚构夹具，并对平台写入保持显式确认、失败即停、不自动重试的约束。

## 许可证

[MIT](LICENSE) © 2026 Novel Studio contributors
