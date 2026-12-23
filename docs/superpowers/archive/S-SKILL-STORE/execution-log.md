# 执行日志 — S-SKILL-STORE（技能分发 V1 / 技能商店）

> 按时间倒序（最新在前）。实现由远端分支 `feat/skill-store-v1`（含 `spec/skill-store-v1` 与 `fix/skill-store-ui-parity`）完成，经多次合并进入本地 develop；随 1.7.0 发布（tag `1.7.0`，commit `7674dfa`）。

## 2026-12-23 — 归档

- 技能面板新增「商店」：官方/推荐技能列表、安装确认、已安装列表检查更新、卸载、回滚、脚本授权；安装到 `~/.ratel/skills/<name>`，由托管清单记录版本/hash/来源。
- 完整性：索引固定版本 + sha512 校验，不执行 npm 生命周期脚本；推荐技能标注「未审核、未签名」；断网使用磁盘缓存并标注日期，无缓存显示离线/空态。
- 托管清单损坏提供「修复清单」（先备份 `state.json.corrupt-<时间戳>`，不删技能目录）；存储/下载失败回滚。
- 内置日记技能迁移准备：`install-diary-plugins`、`diary-month-ledger` 迁官方商店（本版重叠保留内置旧版，退役清理例程跳过仍内置者；下一版移除内置前需先发布 npm 包并补索引）。
- 实现提交：spec `3b350d1`；实现 `5781882..4d2a5e6`、UI/样式修复 `8492da9`、`cdeee9b` 等；合并 `95f7627`、`71fc3ff`、`0acea4f`、`b60e33e`、`0106084`；发布 `7674dfa`。
- 发版确认：索引暂为空（`docs/skill-index.json` 的 `skills: []`），按用户决定先以空索引发行、后续逐步上架；`Skill index` 工作流初始失败（空索引校验要求显式 `--allow-empty`），已在 `e8f8a24` 修正并重跑通过。
- 验证：全量 368 文件 / 3488 测试通过（27 skipped），typecheck 0 错误，生产构建通过；1.7.0 Release 已发布（三附件）。
