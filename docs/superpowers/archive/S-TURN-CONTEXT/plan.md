# 工具轮上下文修复实施计划

> 按 subagent-driven-development 执行，逐项回归并审查。

目标是恢复下一轮估值和单步请求的正确语义。沿用 TypeScript、Svelte 和 Vitest，以合成消息和模拟客户端验证，不改旧会话文件。

- [x] 协议和存储。给 agent-loop、tool-batches、llm-openai-compat 增加批次与旧记录测试，验证同一步推理仅出现一次且工具编号完整。
- [x] 预算。为 request-budget、context-manager 和 agent-loop 增加大参数、长思考和超限阻断测试，验证每次派发及只读历史投影。
- [x] 界面。给 ChatView 和 session-context-usage 增加切换、生成、停止及轮后压缩用例，确认即时值与计费值分离。
- [x] 交付。同步用户指南、双语日志和架构说明，运行 npm run typecheck、npm run lint、npm test、npm run build 和官网检查，核对 Sandbox 链接。

自审重点为旧记录兼容、多步工具顺序、已执行写入不可重试、临时证据清理和会话隔离。

## 审查及验证记录

2026-12-29 在 `feat/knowledge-mining` 完成实现和本地验证。审查补充了跨步骤复用工具编号、同批激活技能、目录约束随历史退出后重新加载、超限引用退回草稿、后台失败提示和压缩期间的并发保护。

- `npm test -- --maxWorkers=4` 通过 4,219 项，跳过 29 项。类型检查和 ESLint 无错误，Svelte 检查有 9 条警告。
- `npm run build` 成功，已核对 Sandbox 的三个插件文件。仅使用合成消息、模拟客户端和挂载测试，未在真实宿主中重载或调用模型。
- `npm --prefix site run check` 通过 36 项，本地预览核对 89 个公开文件。双语日志保留在未发布区。
