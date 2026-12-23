# 执行日志 — S-THINKING-DEFAULT（thinking 默认策略）

> 按时间倒序（最新在前）。实现由 `origin/develop` 的 `bdea4a0` 引入，经 `f07c1bf` 合入本地 develop；随 1.7.0 发布（tag `1.7.0`，commit `7674dfa`）。

## 2026-12-23 — 归档

- 对话主链路默认 `thinking: enabled`；标题、意图分类、查询改写、压缩、重排等辅助短任务显式 `thinking: disabled`。
- OpenAI、Azure、本机 Ollama 等已知不支持端点不再发送 `thinking` 字段；未知端点被 400 拒绝后去掉字段重试一次，并按 `apiBase|model` 在本次运行内记住。
- 不新增设置项；适配器与策略测试补齐（`tests/adapters/thinking-policy.test.ts`、`llm-thinking-retry.test.ts`、`tests/core/aux-thinking-disabled.test.ts`）。
- 实现提交：`bdea4a0`；合并提交 `f07c1bf`；发布提交 `7674dfa`。
- 验证：全量 368 文件 / 3488 测试通过（27 skipped），typecheck 0 错误，生产构建通过；1.7.0 Release 已发布。
