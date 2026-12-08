# 模型单次输出长度可配置设计

> 2026-12-08。需求 `REQ-1-LLM-001` 的设计正文；以方案 A 落地（档案级可空值 + 省略默认 + 复用上下文窗口的设置/UI/解析全套模式）。本文是拟议设计，不代表已实现；实际交付以 Release 为准。

## 背景

2026-12-07 用户连通性测试中，模型对无意义输入进入复读死循环、输出长到只能手点停止。排查（见需求正文）确认三条：① agent-loop 的 `llm.chat` 调用（`src/core/agent-loop.ts:223`）一个输出控制字段都不传，`max_tokens` 完全没封顶；②思考/推理计入同一上限（DeepSeek/Anthropic/Gemini 皆如此），压上限可能先吃掉正文；③仓库里输出长度只有诊断页的临时输入框（`diag.llm.maxTokens`），正式设置无此项。复读熔断是独立 bugfix，不在本文范围。

## 目标

- 新增 `maxOutputTokens?: number`（全局 + 按档案，镜像同步），留空 = 不传 = 与现状完全一致（正确的默认，OpenAI 生态证实硬编码默认值会静默截断）。
- agent-loop 发起 LLM 请求时透传 `options.maxTokens`（只加透传，不改调用结构）。
- 设置页在「上下文窗口」同一区块加数字输入（复用 `addWindowNumberInput` 模式：整数、1–1000000、非法回退），双语 i18n。
- 触顶截断沿用 agent-loop 既有 length 截断提示链路，不新增提示形态。
- thinking 推理计入同一上限是供应商语义：只在 UI 描述与文档里如实说明，不拆独立额度（那是 C 方案范畴）。

## 非目标

- 复读熔断/重复检测（独立 bugfix，另行立项实施）。
- thinking 推理预算独立控制、工具输出截断（Codex 式双键）、按任务自动估算、花费统计与封顶。
- 用任何模型名单强制执法（models.dev `output` 以供应商自报为准、Ollama/自定义无数据，只做提示展示；LiteLLM 那条线是死代码，不复活不扩展，清理另行立项）。
- 不改 agent-loop 步数、重试、落盘、订阅等任何已有语义。

## 详细设计

### 数据模型与解析口径

与 `chatModelMaxTokens` 完全同构，不发明第二套：

- `RatelVaultSettings` 新增可选 `maxOutputTokens?: number`（`src/settings.ts`，`chatModelMaxTokens` 相邻行）；`ChatProfile` 新增同名字段（`src/settings/chat-profiles.ts`，`chatModelMaxTokens` 相邻行）；`DEFAULT_SETTINGS` 与各档案默认值均为 undefined（= 留空）。
- `applySettingValue`（`src/settings/settings-apply.ts`，与 `chatModelMaxTokens` 分支相邻）加镜像分支：全局改同步写活跃套。
- 解析函数（新建，与 `getEffectiveChatModelMaxTokens` 放同一模块风格）：`resolveMaxOutputTokens(settings): number | undefined`——活跃套值优先，其次全局值；任一合法（≥1 整数）即用，否则 undefined。非法值（0/负数/NaN/超上限）一律按未设置处理，不抛错。
- 上限约束：输入框层面 1–1000000；代码层不设除 1 以外的下限（供应商自行拒绝非法值并报错，由现有错误路径呈现）。

### 设置页 UI

位置在对话配置「上下文窗口」同一区块（`chat-profiles-render.ts`，紧随现有窗口行之后），复用 `addWindowNumberInput` 整套（数字框 + 当前套即时生效 + 非当前套写档案 + `persistSettings` 收尾 + 同款「改小」快捷按钮可省——输出上限无"改小"语义，不加）。

- 占位文案用诊断页同款思路：`默认(模型上限)` / `Default (model limit)`，留空即不限。
- desc 行如实说明两件事：① 推理模型下思考占用同一上限，设太小会先截断正文；② 触顶会被截断并提示，可调大或续写。
- i18n 键（zh/en/types 同增）：`settings.chatProfiles.maxOutputTokens.{label,hint,placeholder}`，命名避开既有 `output` 展示键。

### 输出上限的数据源：models.dev 名单（已有，无需新拉取）

不需要动 LiteLLM 那条线——它是 legacy 死代码：`ModelContextRegistry` 在 `main.ts` 实例化后全仓库零调用（`ensureRegistry`/`lookupContextLengthInRegistry` 无任何生产调用点，仅剩 URL 常量被引用作占位）。**不要给它加 `max_output_tokens` 字段，不要复活它**（清理死代码另行立项，不在本文范围）。

输出上限的唯一来源是 models.dev 名单，本来就在手里：

- `ModelsDevCatalogCache`（24 小时 TTL，打开模型设置页时拉取，不在 onload；离线降级用过期缓存）→ `lookupCatalogLimits(providerId, modelId)` 返回 `{ context, output }`，`output` 缺省/非正数即为 0 = 未知（`src/settings/model-catalog.ts:61`）。
- 设置页同一区块已经在展示它（`settings.chatProfiles.window.output`："单次输出上限 X"）：新输入框的 hint/占位直接复用同一 lookup 结果，无新增网络请求、无新缓存。
- 名单外的供应商（Ollama `ollama` / 自定义 `custom` 在名单里被显式跳过）→ `output` 未知 → 走留空逻辑（omit），与"未知即不限"一致。
- 不做执法钳制同样适用这里：models.dev 数据以供应商自报为准，`output` 只做提示展示；用户显式值始终优先（钳制会误伤，见下条非目标）。

### 透传链

`main.ask` 解析有效值 → agent-loop 新增可选入参（随现有 `req`-外参数风格，或并入 `UserChatRequest`——以不破坏现有调用签名、改动最小为准，plan 定）→ `llm.chat({ ..., options: { maxTokens } })` 仅在有值时传（undefined 不传，保持诊断页 `if (maxTokens && maxTokens > 0)` 同款语义）。`llm-openai-compat` 已有透传（`body.max_tokens`），无需改动；thinking 开关不动。

### 截断复用

`finishReason === 'length'` 走 agent-loop 既有截断提示链路（`TRUNCATION_NOTICE` 一带），不新增提示形态；plan 期核对提示文案是否需要补"调大上限或续写"一句（只改文案，不断言新机制）。

## 影响面

- `src/settings.ts`（接口 + DEFAULTS）、`src/settings/chat-profiles.ts`（档案字段）、`src/settings/settings-apply.ts`（镜像分支）、`src/settings.ts` 系测试（如有快照需同步）。
- `src/ui/settings/chat-profiles-render.ts`（输入行 + desc）、`src/i18n/{zh,en,types}.ts`（新键）。
- `src/main.ts`（ask 内解析）、`src/core/agent-loop.ts`（入参 + `llm.chat` options）。
- 新增：`resolveMaxOutputTokens` 所在工具模块单测；i18n 双语一致性测试自动覆盖。
- 不碰：`ContextManager`、落盘格式、订阅/通知、压缩、索引、工具注册表。

## 参考

- [需求正文](../../prd/llm-output-limit.md)（`REQ-1-LLM-001`）
- 业界调研（2026-12-08）：OpenAI `max_completion_tokens` 可选语义、Anthropic 必填哲学、Codex 双键设计、诊断页 `maxTokens` 输入框先例；LiteLLM 注册表脏数据 issue #18779（结论：不动那条线，它已是死代码）。
- 现网锚点：`agent-loop.ts:223` 无 options 调用；`llm-openai-compat.ts:569-577` 透传；`chat-profiles-render.ts:1277` 输入框模式；models.dev 上限来源 `settings/model-catalog.ts:61`（`lookupCatalogLimits` → `output`，0 = 未知）+ 设置页展示 `chat-profiles-render.ts:1142-1247`。

## 自审

- **占位符**：无 TBD/TODO；默认值策略已定（留空=省略）；校验边界已定（1–1000000，非法按未设置）。
- **一致性**：数据模型、UI、解析、透传四处口径同一套 `chatModelMaxTokens` 模式；thinking 不拆与「推理计入同一上限」在目标/非目标/UI desc 三处一致；models.dev 只提示不执法、LiteLLM 线不动，全文无钳制逻辑、无新拉取。
- **范围**：单 spec 可装（设置 + 透传 + 文案）；熔断、thinking 拆分、工具截断、执法均明确排除且有去向。
- **歧义**：`resolveMaxOutputTokens` 优先级已写死（活跃套 > 全局 > 省略）；`queuedAttachments` 等无关字段不涉及；plan 期只需定 agent-loop 入参形态（独立参数 vs 并入 req）。
