---
name: releasing-obsidian-plugin
description: >-
  Prepares and publishes a Ratel Obsidian plugin GitHub Release (manifest version, changelog vs last tag, lint, tag without v prefix, CI three-file assets). Use when the user asks to 发版, 出包, cut a release, bump manifest version, git tag, or create a GitHub Release for this plugin.
---

# 发版 Ratel（Obsidian 插件）

两阶段：**准备 → 硬停等人审发版说明（CHANGELOG + 升级弹窗原文，A6）→ 口头「发」之后才 git。** 不要和 finishing-a-development-branch 混用；那条管合分支选项。

用户说发版时，文档确认由本 skill 接管，不要再走一遍开发工作流 Skill 的文档勾选。

## 硬闸

阶段 A 结束必须停，摊出：建议版本、CHANGELOG 全文、**升级后用户实际看到的弹窗全文**（两者即「发版说明」）、文档勾选、lint/构建/测试结论、即将执行的 git，并执行 A6「发版说明确认」。

**发版说明必须原封不动贴给用户确认，不能只说「已重写」或给摘要。** 更新完 CHANGELOG 与升级弹窗文案后，按 A6 原样输出渲染结果并等用户明确确认；用户确认后才进入阶段 B。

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
- 篇幅与文案尺度（不写版本导语、每条一句加粗引导语加一句白话、不堆实现细节）见 [文档同步参考](../ratel-development-workflow/references/document-sync.md) 的 CHANGELOG 小节；CHANGELOG 与升级弹窗同样适用。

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

### A6. 发版说明确认（硬闸）

「发版说明」= CHANGELOG 本版段落 + 升级弹窗正文（`buildReleaseNotesMarkdown(version, minAppVersion)` 渲染出的中英文全文）。**更新完发版说明后，必须原封不动输出给用户确认**：

- 在对话里贴出渲染后的中英文全文（按原文，不改写、不概括、不省略、不替换成「同上」）；CHANGELOG 本版段落同样贴原文。不能只说「已重写」「文案已更新」。
- 同时给出自动检查结果并注明仅供参考：本版条目互不重复、不含上一版版本号、不含槽位 key。
- 停下等用户对**贴出的这段文字**明确确认。用户要求改文案 → 改完重新渲染、重新原样贴出，直到确认；后续任何对说明文字的改动都要重新确认。
- 用户对文字确认 ≠ 授权发布；进入阶段 B 仍需用户明确说「发」。未经 A6 确认不得进入阶段 B。

## 阶段 B — 用户说「发」之后

1. 提交：`release: X.Y.Z — <changelog 那句用户能看懂的话>`
2. fast-forward `develop` 和 `main`
3. `git tag X.Y.Z`
4. `git push origin main develop <feat-branch> X.Y.Z`
5. 等 workflow `Release Obsidian plugin` 绿
6. 核对 Release：非 draft；附件只有 `main.js`、`manifest.json`、`styles.css`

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
| 说「发版说明已重写」而不贴原文 | 必须原样贴出中英文全文让用户确认（A6） |
| 发版说明确认完就直接 tag/push | 文字确认 ≠ 发布授权；仍等用户明确说「发」 |
