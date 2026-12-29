# Ratel 新版本提醒

## 2026-12-29 — P-UPDATE-NOTICE

[REQ-2-UPD-001](../../../prd/2.0/plugin-update-notice.md) 的[设计](spec.md)和[实施计划](plan.md)在 `feat/quiet-plugin-updates` 完成。发布提交 [`f089d95`](https://github.com/golddream-y/obsidian-ratel/commit/f089d956d5a0da2a08773974559c194587e16023) 已合入远端 main 和 develop，随 [2.1.2](https://github.com/golddream-y/obsidian-ratel/releases/tag/2.1.2) 发布。

- `2c496a7` 补充连续失败重试。首次失败等待 30 分钟，第二次等待 2 小时，之后每次等待 6 小时。模拟两个聊天窗口连续断网 24 小时，含首次检查共请求 6 次。
- `9e2f0bf` 同步隐私说明、双语更新日志和本地验收记录。
- `aca16c7` 实现聊天顶栏提醒。多个视图共享官网版本清单请求，点击提醒进入第三方插件设置，由用户自行更新。
- `cdf4730` 记录交互设计、联网范围和验证计划。

发版前插件全量测试通过 4,256 项，跳过 29 项。类型检查无错误，保留 9 条既有 Svelte 警告。ESLint 和生产构建通过，官网测试通过 36 项。

[发布工作流](https://github.com/golddream-y/obsidian-ratel/actions/runs/52469468213)通过。正式版正文与更新日志一致，三个附件已下载并核对摘要。官网按正式标签重放搜索、读取、技能加载及向量工具示例，新版 API 快照通过校验。本地预览核对了 113 个文件，三项官方技能的 npm 包与官网构建的 ZIP 内容一致。

设置跳转使用模拟宿主验证，尚未在真实 Obsidian 中验证关闭设置后返回原会话。设计和计划原文件同名，归档时分别保存为 `spec.md` 和 `plan.md`。工作树和分支保留复用。
