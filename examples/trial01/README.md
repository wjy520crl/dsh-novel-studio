# 可选演示工作区：trial01（全部虚构）

本目录是一份**完全虚构**的演示作品，用于体验 Novel Studio 的界面与通用回填发现逻辑。所有书名、作者名、章节名与正文均为占位内容，不对应任何真实作品、作者或平台账号。

## 包含的文件

- `proposals/original-pitch.md`：虚构立项书，首行格式可被插件识别为书名《星灯照夜》。
- `drafts/ch001-v1.md`、`drafts/ch002-v1.md`、`drafts/ch003-v1.md`：三章合成示例草稿，用于演示「按章号去重统计草稿」。

## 试用方式

1. 把整个 `trial01` 目录复制到你的数据根 `projects/` 下：

   ```powershell
   New-Item -ItemType Directory -Force "$env:USERPROFILE\.dsh\dsh-novel-studio\projects" | Out-Null
   Copy-Item -Recurse . "$env:USERPROFILE\.dsh\dsh-novel-studio\projects\trial01"
   ```

2. 启动 DSH 前设置环境变量 `NOVEL_STUDIO_SEED_DEMO=1`（仅当 `projects/trial01` 缺少 `meta.json` 时才会写入虚构演示档案）。

   不设置该变量时，插件仍会发现本示例：按通用规则读取立项书与草稿，只生成最小档案（书名为《星灯照夜》，参考母本、标签与平台绑定均为空）。两种情况都不会写入任何真实数据。

3. 演示档案包含一份虚构参考母本「长夜观星录（虚构示例）」与一个未填书号的 `fanqie` 上传平台计划。由于书号为空，它不会被当作已绑定作品，不能用于自动发布。

## 说明

- 本目录不会被 `npm pack` 随发行包分发，也不属于运行时数据根；它只是可选的体验素材。
- 建议仅在你自己的机器上试用；不要把演示文件或你的真实 `meta.json` 提交到公开仓库。
