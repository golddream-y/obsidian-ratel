![Ratel — 让知识积累，让创造发生。知识工作区创意示意图。](assets/readme/hero-zh-CN-rounded.webp)

[English](README.md) · **简体中文**

[![License](https://img.shields.io/github/license/golddream-y/obsidian-ratel?style=flat-square)](https://github.com/golddream-y/obsidian-ratel/blob/main/LICENSE)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.13.1%2B-7c3aed?style=flat-square)](https://obsidian.md)
[![仅桌面](https://img.shields.io/badge/平台-桌面-0ea5e9?style=flat-square)](https://obsidian.md)

**面向 AI 时代的知识沉淀、消费与生产**

一个人的知识积累，如何持续提升他解决问题的能力？

Ratel 是 Obsidian 里的 AI 助手。它能从整个知识库里找到反复出现的问题，帮你查证过去试过的办法，再把有用的经验带进下一份方案。你可以点开原文核对判断，也可以把自己的判断方法写成 Skill，让 AI 下次照着做。

笔记仍是原来的 Markdown 文件。Ratel 默认在本机建立索引，你可以选择 DeepSeek、Ollama 或 OpenAI 兼容的聊天模型，控制 AI 能读取和修改哪些笔记。

[开始使用](docs/user-guide.md#1-安装并完成第一次提问) · [使用手册](docs/user-guide.md) · [更新日志](CHANGELOG.md)

需要 **Obsidian 1.13.1+**，**仅桌面端**。

## 从不同项目里找出反复用到的经验

> 哪些交付问题在不同项目里反复出现？我们试过什么办法，什么时候没奏效？

安装[知识挖掘技能](https://golddream-y.github.io/obsidian-ratel/skills/knowledge-mining/)，在聊天里发送 `/knowledge-mining`。Ratel 复用已有索引统计主要领域和近期变化，模型沿线索选读原文、查找反例。打开 HTML 报告可以核对数据和出处。

使用远端聊天模型时，统计结果、获准的关键词和原文片段会发给服务商。[范围和权限](docs/user-guide.md#查看全库的领域分布和重要关系)

## 把判断方法写成 Skill

假设三份复盘都建议「下次要测断网恢复」。如果三份都沿用同一份模板，这句话出现了三次，也不能证明有人做过一次测试。

你可以把核对方法交给 AI。

> 每次评审时，先从历次复盘里找相似的故障。再查验收记录，分开列出提过的建议、做过的测试和实际结果。缺少验证的，写成这次能执行的测试用例，附上原始记录。

把这段话和[开发指南](https://golddream-y.github.io/obsidian-ratel/api/authoring.md)一起发给 AI，就可以起草自己的 `SKILL.md`。你来定评审标准，模型按你的授权搜索复盘、沿反链核对验收记录，确认后把测试用例写入评审清单。想让团队沿用这套方法，在库里验证后分享技能文件夹即可。

## 把一套工作方式装好、配好

> 装好日记和月度复盘环境。

日记工作流常常需要多个插件配合：模板负责创建笔记，时间轴展示当天安排，月度台账记录目标进展。目录和设置没对齐，装完插件也用不起来。

Ratel 只内置配置助手。请从[官方技能商店](https://golddream-y.github.io/obsidian-ratel/skills/)按需下载「搭建日记环境」和「日记与月度复盘」。前者可安装 Templater、Dataview 和 Day Planner，配置日记目录与模板。执行前会说明改动并询问目录约定，已有模板不会直接覆盖。

配好以后，可以继续说：

- **“安排今天的工作。”** 从月目标和昨日遗留任务起草今天的工作时段。
- **“同步今天的台账。”** 从日记提取工作记录，更新月度目标进展。
- **“做本月复盘。”** 汇总日记和台账，起草复盘与下月目标。

[日记安装与使用步骤](docs/user-guide.md#3-安装和维护插件环境)

这套做法可以写成一个 **Skill**：哪些插件、哪些设置、哪些模板，以及后续怎样工作。分享技能文件夹，其他人就能在自己的库里运行它。[开发者中心](https://golddream-y.github.io/obsidian-ratel/developers/) · [编写场景技能](docs/contributing/scene-skill.md) · [发包与申请收录](docs/contributing/publish-skill.md)

## 从积累的笔记中找到答案，整理成可用文档

> 把我关于这个项目的笔记整理成一份背景文档，保留来源，先给我看草稿。

记不清标题也能找。Ratel 结合语义、关键词和链接关系检索笔记，按需阅读原文，再把分散的信息组织成回答或文档。回答中的引用可以点开原笔记，方便核对结论。

你也可以让它总结当前笔记、按标签或属性筛选、查看反链，或打开某篇笔记的指定标题。需要写回时，明确目标文件和修改范围，操作按工具权限执行。局部修改使用原文片段精确替换；也可以直接移动或复制已有笔记，无需重新生成正文。

[查找、理解与整理笔记](docs/user-guide.md#2-查找理解和整理笔记)

## 记住工作约定，让整理任务接着做

> 记住：项目资料放在 Projects，综述先给草稿，确认后再写入。

偏好和目录约定可以成为跨对话的记忆。记忆保存在本机的 Markdown 文件中，可以查看、修改或删除。

需要多轮处理的任务，可以用 `/goal` 明确完成标准。目标会保留在库里；换一场对话后可以接管继续，暂停或回合用尽时会显示状态。它适合持续整理，不承诺 Obsidian 关闭后后台执行。

[记忆与长期目标](docs/user-guide.md#5-记住工作约定继续长期任务)

## 开始使用

1. 在 Obsidian **设置 → 第三方插件 → 浏览**中搜索 [**Ratel**](https://community.obsidian.md/plugins/ratel-vault)，安装并启用。
   Ratel 的主文件约 9.2 MiB。Obsidian Sync Standard 的单文件上限是 5 MB，`main.js` 不会通过 Sync 同步；请通过社区商店、BRAT 或手动复制安装与更新。
2. 在 **设置 → Ratel → 对话模型**在“已保存的配置”中打开当前配置，选择提供商和模型。远端模型的 API Key 直接在该配置的模型设置界面填写，系统会自动同步到 Obsidian 钥匙串加密保存；本地 Ollama 通常无需密钥。
3. 等待首次索引完成，点击侧栏 🦡 打开聊天，问：**“找出库里关于某个主题的笔记，列出来源。”**

首次使用本地嵌入需要下载模型与运行资源。回答后点开来源，确认它找到的是你要的笔记，再尝试整理或配置任务。

**首次使用前请检查工具权限。内置工具默认允许，包括笔记写入、删除和插件变更；安全档也会放行设为“允许”的工具。** 如果希望逐项确认，在 **设置 → Ratel → 记忆与权限**中把相应工具改为“询问”，并使用安全档。[权限说明](docs/user-guide.md#7-控制权限与数据外发)

**更新 Ratel。** 官网发布的正式版高于本机版本时，聊天顶栏会显示向上箭头和版本号。点击版本号前往 Obsidian **设置 → 第三方插件**，点「检查更新」。如果 Ratel 旁出现「更新」，可自行选择安装。Ratel 不会自动安装更新。

## 数据与操作由你控制

- **本地存储**：索引、会话和记忆保存在本机；无遥测。默认本地嵌入，远端对话仍会发送任务需要的内容。
- **模型调用**：对话及上下文发给你配置的对话端点；启用远端嵌入或重排时，相关文本也会发给对应端点。
- **新版本提醒。** 首次打开聊天 3 秒后，Ratel 通过 GET 读取[官网版本清单](https://golddream-y.github.io/obsidian-ratel/api/manifest.json)。检查不调用模型，也不发送笔记、会话、库名、本机版本或设备标识。检查成功（包括已是最新版）后，连续失败次数归零，6 小时后再查。首次失败后等 30 分钟再试，连续第二次失败后等 2 小时，第三次及以后每次等 6 小时。关闭所有聊天窗口后暂停检查，重开时只需等剩余时间。重启 Obsidian 后可重新检查。
- **可选联网**：首次下载本地模型与运行资源；调用已启用的 MCP 工具时连接其服务器；安装或更新插件时访问官方清单和所选插件的 GitHub release。技能商店读取 `raw.githubusercontent.com` 上的公开技能索引，只有在安装或更新技能时才从 `registry.npmjs.org` 拉取包信息与压缩包；没有后台刷新。
- **可追溯变更**：插件安装、更新、卸载与配置修改留有变更记录及恢复备份。可以让 Ratel 查看记录并恢复某次变更。
- **库外访问**：文件读取、导入和本机命令默认关闭。必须手动打开后才能使用，仍受工具权限控制；危险档会跳过询问，单工具“拒绝”始终有效。

[完整权限与隐私说明](docs/user-guide.md#7-控制权限与数据外发)

## 扩展你的工作流

对话、嵌入和重排模型可以分别配置。Skill 用 Markdown 保存可复用做法，可附参考资料与受限 vm 上下文的 JavaScript 脚本（不是强安全边界）；MCP 可接入网页搜索等外部工具；Subagent 可分担检索、审查与整理。图片会交给当前对话模型，需要它支持视觉输入。

[扩展使用方法](docs/user-guide.md#6-管理会话与使用扩展) · [产品方向与尚未交付的能力](docs/prd/overview.md) · [技术架构](docs/architecture/overview.md)

## 支持与参与

遇到问题请查看[排障与速查](docs/user-guide.md#8-排障与速查)，或提交 [GitHub Issue](https://github.com/golddream-y/obsidian-ratel/issues)。分享一套你已经验证过的场景技能，也能帮助更多人用好 Obsidian。

自愿赞助：[爱发电](https://afdian.com/a/golddream) · [Ko-fi](https://ko-fi.com/golddream_y)。赞助不影响任何功能。[赞助说明](SPONSOR.zh-CN.md)

许可证：[Apache-2.0](LICENSE)
