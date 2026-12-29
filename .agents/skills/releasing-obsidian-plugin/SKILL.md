---
name: releasing-obsidian-plugin
description: >-
  Prepares and publishes a Ratel Obsidian plugin GitHub Release (manifest version, changelog vs last tag, lint, tag without v prefix, CI three-file assets). Use when the user asks to 发版, 出包, cut a release, bump manifest version, git tag, or create a GitHub Release for this plugin. For CHANGELOG or 更新日志 edits alone, use A2 only to sync Markdown and website.
---

# 发版 Ratel（Obsidian 插件）

只维护更新日志时执行 A2 即可，不改版本、打标签或部署。

发版分为准备和发布两阶段。文档核对由本 Skill 接管，不重复执行开发工作流的文档确认，也不使用 finishing-a-development-branch 代替发布流程。

## 硬闸

阶段 A 完成后，按 A6 原样贴出 `CHANGELOG.md` 本版段落，说明版本、文档同步范围、检查结果和计划执行的 Git 操作。收到文案确认和明确发布指令后才进入阶段 B。

**用户明确说「发」之前：不 commit、不合 `develop`/`main`、不打 tag、不 push。**

禁止本地 `gh release create` 传 `dist/`（会毁掉 CI attestation）。发版只靠推 tag 触发 `.github/workflows/release.yml`。

## 阶段 A — 准备

### A0. 基线

- 上一正式 tag（`git tag --sort=-v:refname` 或最新 SemVer tag）为**已发布产品**。
- 读 `git log <last-tag>..HEAD` 与未提交 diff。脏工作区先说明会不会进发版提交。
- tag 名 = `manifest.json` 的 `version`，**不带 `v`**。

### A1. STATUS / 归档

涉及 spec/plan 登记或归档时加载 [项目管理](../ratel-project-management/SKILL.md) 及其登记参考；阶段 B 完成实际发布后同步已交付状态，不把代码合并或归档当成发布。

- 本版已落地的 plan 标 Completed，不要带着 In Progress 发。
- **不自动归档**；问一句要不要归档。
- 未实现 spec 可以进仓库，changelog **不许写成已发能力**。

### A2. Changelog（相对上一 tag，禁止按 commit 类型机械映射）

**每次更新日志都要同步 Markdown 和官网，包括未发布改动。**

1. 编辑仓库根 `CHANGELOG.md`。官网直接读取这份文件生成中文日志 `/obsidian-ratel/zh/changelog/`。同步更新 `site/views/releases.en.md` 中的英文摘要，生成默认英文日志 `/obsidian-ratel/changelog/`。两份 Markdown 同步新增或转正 `## [Unreleased]`，已发布版本的标题和日期一致。不要手改 `site/dist`。若官网转换后丢失信息，同步调整渲染逻辑和回归测试。
2. 在仓库根运行 `npm --prefix site run check`（首次先运行 `npm ci --prefix site --ignore-scripts`）。核对 `site/dist/changelog/index.html` 和 `site/dist/zh/changelog/index.html` 中最新条目的标题、分类、内容与顺序。官网只在更新日志展示产品版本号。未发布内容标为「尚未发布」。发布后核对目录和正文的版本号与 Markdown 一致，正文同时显示发布日期，同日发布的版本各自保留。首页、手册、技能商店、开发者中心和分享指南不写产品版本号。保留兼容锚点和机器接口所需版本字段。
3. 正式 API 按已发布标签重放，见阶段 B。启动 `node site/preview.mjs` 后运行 `node site/smoke.mjs http://127.0.0.1:4173/obsidian-ratel/`，检查更新日志与商店下载。若将内置技能改为下载，发布插件前还须核实线上 `skills/downloads/*.zip` 链接可用，未就绪时明确提示阻塞。区分本地预览与线上发布，常规插件发布包含官网同步部署。

参照物是**上一 tag 里用户已经拿到的能力**，不是本分支开发时间线。

对每条用户能感知的变化问：上一版用户会不会碰到？

| 相对上一 tag | 写入 |
|---|---|
| 上一版没有的能力 | **Added**。本周期内该能力上的实现 bug、改交互、补文案全部并入这一条，**不进 Fixed** |
| 上一版就有、这次修好 | **Fixed** |
| 上一版就有、行为改了但不是修 bug | **Changed** |

- `feat` ≠ 一定 Added，`fix` ≠ 一定 Fixed。
- 未发布特性上的修 bug **不能**写成 Fixed（用户会以为旧版也有这个坑）。
- 同一新特性多笔提交合并成**一条**用户语言，不按 commit 堆条目。
- 说清用户能感知的变化即可，不要把「以前怎样 / 现在怎样」三段全铺开。禁止模块名、路径、commit 哈希、含糊标题。
- 发版当天顶部就是 `[x.y.z] - 日期`。**不要加空的 `[Unreleased]`。**
- 写完用「外行只读标题」试读；说不清就重写。
- 篇幅与文案尺度（不写版本导语、每条一句加粗引导语加一句白话、不堆实现细节）见 [文档同步参考](../ratel-development-workflow/references/document-sync.md) 的 CHANGELOG 小节。

例（0.7.0 vs 0.6.1）：`/goal` 整包 Added（含创建确认、满轮加轮）；贴图不再要视觉开关 → Changed；绝对路径不当成 `@` → Fixed（0.6.1 就会踩）。

### A3. 其它文档（按触发勾，不是全改）

| 文档 | 何时动 |
|---|---|
| README + README.zh-CN | 新能力 / 新斜杠 / 安装 / 隐私 |
| user-guide | 斜杠、secret ID、状态条 / 设置 / FAQ |
| architecture / adr | 端口、数据模型、Worker 协议、产物、新硬约束。**改前先问** |
| `docs/prd/overview.md` | 只在产品能力发生可见变化时改「现在有什么」那一句，不写版本对照表 |

本版新用户可见字符串必须已有 zh/en。缺了算准备失败。

### A4. 版本

同步：`package.json`、`manifest.json`、`versions.json`（当前 `minAppVersion`）、`package-lock.json` 根 version。

0.x：feat → minor，fix → patch；用户口头覆盖优先。

**1.x 判断标准（Added 不等于 minor）：**

- 看用户**会不会因此改变使用方式**，不看段落里有没有 Added。
- 给 minor：新增工具 / 斜杠命令 / 工作流；几项改动构成一个能一句话讲清的主题；需要用户迁移设置、重建索引或换模型。
- 留在 patch：兼容口与配置项、只影响小众端点的适配、单条小特性；以及「修一批坑顺带补一个开关」这类版本。
- 以已发布历史为先例（1.5.3 带 Added 仍为 patch）。不为单条小特性抬 minor，也不靠 minor 掩盖没有可讲主题的版本。

### A5. 质量

- `npm run lint`：error 必须清零（含 `eslint-plugin-obsidianmd`，如 `prefer-window-timers`）。
- `node esbuild.config.mjs production`。门禁与 CI 相同：产物不能有 `this.display()`；不能是空 stub `getSettingDefinitions(){return[]}`。
- `npm test` 全跑。只卡**能对上本版 diff** 的失败。sandbox / ONNX 等已知 flake 记一笔不挡。对不上 diff 又不是已知 flake → 停下问用户。
- 隐私：`git grep` 本机路径 / 密钥。changelog 里 `/Users/…` 占位可以。
- 预览可选：只链 Obsidian Sandbox，禁止动日常主库。

- 联合检查：先完成插件生产构建和官网 check，再运行 `npm run check:release -- --online`。核对插件、锁文件、最低宿主版本、内置 ratel-config、双语日志、官网快照和技能索引。在线模式校验 npm 固定版本、完整性和实际安装文件与官网 ZIP、源码是否一致。
- 官方技能独立发版。内容未变就保留原版本及已验证的最低 Ratel 版本。内容有变时核对新包版本、npm 发布结果和索引后再上线，不覆盖已发布版本。检查命令只读远端，不替代发布。

### A6. 发版说明确认（硬闸）

以仓库根 `CHANGELOG.md` 的本版段落为唯一发版文案。GitHub Release 只使用对应标签的本版原文，完整版本历史保留在仓库和官网。

1. 核对标签、清单版本和本版标题一致。运行 `node scripts/release-changelog.mjs X.Y.Z` 提取本版段落，检查正文非空、无重复条目、无误入的历史章节。提取失败或版本不一致时停止发布。
2. 在对话中原样贴出本版标题、日期、分类和条目。说明官网与 Markdown 的核对结果，分别标明本地构建和线上状态。自动检查结果仅供参考。
3. 等待用户确认本版文案。若用户修改文字，重新执行 A2 和本节核对，再次原样贴出修订版。
4. 确认文案和授权发布是两个决定。进入阶段 B 仍需用户明确说「发」。用户确认发布即包含官网、双语日志、开发者中心和技能目录同步，不再另问是否一起发。用户明确限制范围时按其指令执行。

## 阶段 B — 用户说「发」之后

1. 提交：`release: X.Y.Z — <changelog 那句用户能看懂的话>`
2. fast-forward `develop` 和 `main`
3. **如本次升级依赖新增的官网下载包**，先按[站点维护说明](../../../site/README.md)在未打标签时推送获准的分支，完成官网部署。用同一提交执行线上 smoke，并验证下载包能解压、加载。站点未就绪时，保留插件标签待发。若线上已具备本次需要的全部资源，只需核验。
4. 核对发布提交后执行 `git tag X.Y.Z` 和 `git push origin main develop <feat-branch> X.Y.Z`。已推送分支时只推标签。
5. 等 workflow `Release Obsidian plugin` 绿
6. 核对 Release：非 draft；核对正文与本版更新日志相同；附件只有 `main.js`、`manifest.json`、`styles.css`

7. 即使工具定义未变也更新官网机器接口。以正式标签的提交新增 `site/reference/api/<版本>/`，同步清单、latestStable、来源提交、验证链接和 `site/reference/verify.mjs` 的审核记录。保留历史目录。运行 `node site/reference/replay.mjs` 重放该标签，核实新版本的工具定义和示例后再提交。
8. 运行 `npm --prefix site run check` 和 `npm run check:release -- --published --online`。快进发布分支，等官网部署完成，运行 `node site/smoke.mjs https://golddream-y.github.io/obsidian-ratel/`。检查实际部署的标签、日志、技能索引和附件。插件和官网分别记录成功或失败，重试官网不得改动已发标签。

不包含社区商店 PR。CI 绿了 BRAT 就能拉该 tag。

## 红旗 — 停下

| 借口 | 实际 |
|---|---|
| 先打 tag 再补 changelog | 商店/BRAT 已在拉这个 tag |
| 本地上传 dist 更快 | 签名对不上 |
| 加空 Unreleased 比较规范 | 发版顶部就该是本版 |
| 测试有红就不能发 | 只卡本版能对上的失败 |
| 未发布特性的 fix 写成 Fixed | 相对上一 tag 它是 Added 的一部分 |
| 按 conventional commit 填 changelog | 相对已发布产品分桶 |
| 架构文档顺手改 | 先问 |
| 日常库画面没变去 link | 只动 Sandbox |
| 说「发版说明已重写」而不贴原文 | 按 A6 原样贴出本版更新日志并等待确认 |
| 发版说明确认完就直接 tag/push | 文字确认 ≠ 发布授权；仍等用户明确说「发」 |
