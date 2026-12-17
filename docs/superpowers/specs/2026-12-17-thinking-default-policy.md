# S-THINKING-DEFAULT — thinking 默认策略与端点兼容

- 状态：Active
- 日期：2026-12-17
- 关联代码：`src/adapters/thinking-policy.ts`、`src/adapters/llm-openai-compat.ts`

## 背景

DeepSeek V4 默认开启思考，`thinking: enabled` 是主循环想要的默认行为；但把该字段发给不认识的端点（OpenAI、Azure、本机 Ollama 等）会直接 400。此前适配器只做了「调用方给什么就发什么」，主循环不发、辅助任务显式 `disabled`，两端都不完整。

## 决策

1. **主循环默认 `enabled`**：适配器在调用方未指定时补 `thinking: { type: 'enabled' }`，调用方无需逐个传。
2. **辅助短任务默认 `disabled`**：标题、意图分类、查询改写、压缩、重排、连接探测显式传 `disabled`，避免推理 token 吃满 `max_tokens` 导致 content 为空。
3. **已知不支持的端点省略字段**，不发 `disabled` —— 对这类端点来说 `thinking` 本身就是未知参数。
4. **未知端点先按支持发送**；若返回 400 且错误与 `thinking`/未知字段相关，去掉字段重试一次，并在本次运行内记住该端点不支持，后续不再发送。
5. **不加设置项**：目前没有用户可覆盖的 thinking 开关，本次不扩大配置面。

## 能力判定

| 端点形态 | 判定 | 行为 |
|---|---|---|
| `api.deepseek.com` 或模型名含 `deepseek` | supported | 按调用方要求发送（缺省 enabled） |
| 本机 `localhost` / `127.0.0.1` | unsupported | 省略字段 |
| OpenAI / Azure OpenAI / Anthropic / Google 官方域名 | unsupported | 省略字段 |
| 其它自建网关、聚合服务 | unknown | 先发送，失败按第 4 条回退 |

会话记忆键为 `apiBase|model`：同一网关上的其它模型不受影响；应用重启后重新探测。

## 回退契约

- 只在收到 **400** 且响应体同时命中「thinking/reasoning」或「未知/不支持/无效字段」措辞时触发。
- 重试发生在读取响应头之后、`yield` 任何 delta 之前：**不会重复已产出的文本或工具调用**。
- 只重试一次；重试仍失败则按原错误抛出，不再循环。
- `requestUrl` 降级路径使用同一策略。

## 非目标

- 不做按模型名的细粒度能力表（如 `o3` 是否接受 `reasoning`），只区分官方域名、DeepSeek 与未知网关。
- 不提供 UI 开关；将来若加，遵循「尊重用户覆盖」优先于默认值。
