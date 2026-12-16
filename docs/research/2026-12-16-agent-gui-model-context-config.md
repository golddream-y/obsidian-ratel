# 主流 Agent GUI 的模型与上下文配置调研

> 2026-12-16 · 只读调研与决策建议。覆盖 13 款工具的官方文档与公开源码，以及本仓库当前实现的静态核对。未安装、未运行这些工具，未改任何代码；本文不构成 spec、实施批准或版本范围。事实与推断分开标注，来源见文末与各表括注。

调研问题：上下文窗口是自动识别、预设还是手填；默认值怎么定；用户配置要几步；成本与用量是否可见；高级项怎么隐藏；切换模型时上下文与窗口怎么处理。

## 1. 结论

### 1.1 最值得注意的一条

13 款工具里 **没有一款把「填上下文窗口」放在能对话之前**。窗口永远是选模型的下游副产品：要么由产品内置表给出且用户看不见，要么由模型名单带出并可覆盖，要么退化成「消息条数」这种用户能直观理解的量。Ratel Vault 已经把主路径走成自动识别（见 §6），真正拖高配置成本的不是「要不要填」，而是**查不到时的兜底动作**——它会把用户拽回手填。

### 1.2 决策记录

| 编号 | 结论 | 依据 | 影响面 | 风险 | 回滚点 |
|---|---|---|---|---|---|
| D1 | 未知模型不再清空为 0 并要求用户填写，改为保守估算值 + 可改 + 说明「按估算」 | 现状 `custom+0` 只靠运行时回落 256k 撑住，用户会看到「已清空旧上限，请填写」的阻断式提示（`src/i18n/zh.ts:324`）；Cline / Roo Code 对未知模型统一回落 128k（§4.2） | `syncChatWindow` 未命中分支、`settings.notice.contextLengthUnknown` 文案、迁移 | 估算值与实际窗口不一致时占用率偏乐观或偏保守 | 一个常量与三条文案，回到 `custom+0` 即可 |
| D2 | 命中态也允许改大改小，并提供「恢复自动」，取消只能减半的单向卡口 | 现状命中后只有「改得更小」按钮（`src/ui/settings/chat-profiles-render.ts:1190-1200`），且写入大于表值会被静默钳回（`src/settings/settings-apply.ts:204-207`）；Zed / Cline / Roo Code 均为「自动带出 + 可覆盖」 | 设置页窗口行、`settings-apply` 的钳制规则 | 用户填了比真实窗口大的值 → 请求超限报错 | 保留 `windowUserSet` 语义，删除新增按钮即恢复 |
| D3 | 对话窗口只认 models.dev 单一来源；LiteLLM 映射表降级为「自定义端点补充」或下线，不再与对话窗口并存两套口径 | 现状对话窗口走 models.dev（`src/settings/model-catalog.ts:8`），而高级页仍保留 LiteLLM URL 设置（`src/ui/settings/model-registry-setting-page.ts`），用户会以为改那里能影响对话 | 高级页、ADR-007 表述、`modelRegistryUrl` 字段 | 企业镜像 / 自建端点没有 models.dev 条目时缺少补充手段 | 保留字段与页面但改文案，或恢复为 fallback 数据源 |
| D4 | 常驻只留上下文占用百分比；tokens 与费用进「模型信息」弹窗，无价格不显示费用 | models.dev 条目自带 `limit.context/input/output` 与 `cost{input,output,cache_read}`（§6.4 实测），而本仓库只解析了 `limit`；LibreChat 的费用默认隐藏、需显式开启（§4.2） | `/model` 弹窗、状态抽屉、`llm-openai-compat` 已捕获的 usage | 价格随名单变动，展示值可能过期；本地/自建端点无价 | 纯展示层，删掉一行即回滚 |

D3 涉及数据源与网络边界，按团队分级需架构角色确认后再进入实现；D1、D2、D4 属中等决策，可直接转 plan。

## 2. 证据口径

- 【事实】= 官方文档页面、官方仓库源码或本仓库代码直接可见，附路径或 URL。
- 【推断】= 由多个事实推出的判断、对上游语义的解读，或第三方实测。
- 【未证】= 官方文档与源码都没写清，只在社区 / 第三方出现。
- 调研网络可达；`jan.ai` 主站在调研期不可达，Jan 结论以 GitHub 源码为主、界面数值标注为第三方。

## 3. 模式分类

### 3.1 两条轴

窗口配置的设计空间可以用两条轴描述，而不是「自动 / 手填」二选一：

| 轴 | 取值 | 决定什么 |
|---|---|---|
| 数据来源（值从哪来） | 产品内置表 / 远程模型名单 / 端点元数据（`/v1/models`、Ollama `num_ctx`、LM Studio `max_context_length`）/ 用户手填 / 不设窗口只压历史 | 新模型跟得上吗、离线可用吗、会不会外发请求 |
| 暴露程度（用户能改吗） | 不可见不可改 / 自动带出可覆盖 / 只能手填 / 用别的量替代（消息条数） | 配置成本，以及「值错了怎么办」 |

### 3.2 归类

| 工具 | 数据来源 | 暴露程度 | 模式 |
|---|---|---|---|
| Cursor | 内置模型表（默认上下文 / Max 模式两列） | 不可见，只有全局 Max Mode 开关 | M1 内置表不可见 |
| Windsurf | 未文档化，产品内部管理 | 不可见，无任何字段 | M1 内置表不可见 |
| Obsidian Copilot | 云端走内部默认；Ollama 读模型自身 `num_ctx` / 支持的最长上下文 | 不可见 | M1 内置表不可见（本地例外读元数据） |
| Zed | 内置目录带窗口，`available_models[].max_tokens` 可覆盖 | 自动 + settings.json 覆盖 | M2 自动可覆盖 |
| Cline | 生成式模型目录 + 端点刷新 | 自动 + 「Model Configuration」折叠可改 | M2 自动可覆盖 |
| Roo Code | 每 provider 手写常量表 + 端点 fetcher | 自动 + 折叠可改 | M2 自动可覆盖 |
| Ratel Vault（现状） | models.dev 名单，按供应商 + 模型精确查 | 自动 + 锁定后可改（仅改小） | M2 自动可覆盖（半） |
| Jan | 本地 `ctx_size` + 硬件自动档 `fit` | 模型级滑块 | M2/M4 混合 |
| LM Studio | 模型元数据 + 加载参数 | GUI 滑块 / CLI / REST | M2/M4 混合 |
| LibreChat | 内置文件名映射表 + yaml `tokenConfig` | 配置文件 | M3 表 + 配置覆盖 |
| Continue | 无表 | 手填 `contextLength` | M4 纯手填 |
| Open WebUI | 端点元数据（OpenRouter 形态）；Ollama 只有 `num_ctx` | Advanced Params 手填 | M4 纯手填（无兜底） |
| Cherry Studio | 不用 token 窗口 | 消息条数 | M5 条数替代 |
| Chatbox | 不用 token 窗口 | 消息条数 | M5 条数替代 |

分布：M1 三款、M2 五款、M3 一款、M4 两款、M5 两款。**M2 是主流选择**，且没有一款把「手填窗口」做成首启必填项。

### 3.3 各模式取舍

| 模式 | 得到什么 | 付出什么 | 典型失效场景 |
|---|---|---|---|
| M1 内置表不可见 | 配置成本为零，产品可整体调优压缩策略 | 值错了用户无法纠正；自定义 / 自建端点无处安放；新模型上线靠发版 | 用户接了一个内部推理网关，窗口根本无从判断（Cursor 自定义模型无窗口字段） |
| M2 自动可覆盖 | 零配置起步 + 出错有出口，责任边界清楚 | 要维护数据源与「来源」文案，要处理「自动值 vs 用户值」的锁定语义 | 名单猜测匹配错模型（LibreChat 的最长键子串匹配会静默用错窗口） |
| M3 表 + 配置文件 | 值可精确校正，企业可下发 | 用户要会编辑 YAML/JSON；文档与代码表两套事实源 | 用户改错缩进导致整份配置不生效 |
| M4 纯手填 | 任何端点都能用，不猜 | 用户必须知道模型窗口；填错只有超限报错或静默截断 | 新手对着「contextLength」发呆，或填了输出上限当窗口 |
| M5 条数替代 | 用户能直观理解「记住几条」 | 与真实 token 窗口脱钩，长消息场景完全失准 | 一条超长粘贴把窗口打满，产品却认为只用了 3 条 |

## 4. 逐工具事实

### 4.1 编辑器与 IDE 系

| 工具 | 窗口来源 | 默认 / 兜底 | 用户可改路径 | 用量与成本 | 切模型与超限 |
|---|---|---|---|---|---|
| Cursor | 内置模型表分「默认上下文 / 最大模式」两列，如 Claude 4.6 Opus 200k/1M、GPT-5.4 272k/1M（cursor.com/docs/models） | 默认 Auto 自动选模型；长窗需开 Max Mode，且「stays on across conversations」（cursor.com/help/ai-features/max-mode） | 不可改；自定义模型无窗口字段，只能 `Override OpenAI Base URL` + `Add Model`（官方论坛，非官方文档） | 无 $/请求；额度在设置与 dashboard 的 Spending 页，含 request-level cost（cursor.com/help/models-and-usage/usage-limits） | 选择跨对话保持；是否截断未找到官方说明；长上下文单独计价（>256k 2 倍费率） |
| Windsurf | 未文档化 | 推荐路由器 Fusion（docs.windsurf.com/windsurf/models） | 无字段；BYOK 只加 key，仅限少数 Claude 模型 | 有 Context Window Indicator 显示「当前用了多少窗口」（docs.devin.ai/windsurf/plugins/changelog-next）；额度在客户端用量表 | 「Cascade already extends the window by occasionally summarizing messages and clearing history」，无需重启 |
| Zed | 内置目录带窗口（Claude Opus 4.5 200k、GPT-5.5 272k input/400k total），自定义模型**必须**手填 `max_tokens`（zed.dev/docs/ai/use-api-access） | 默认由 `agent.default_model` 决定 | 窗口与输出上限只在 `settings.json`（zed.dev/docs/ai/agent-settings） | 线程 token 用量显示在 profile 选择器旁；spend limit 在 dashboard（zed.dev/docs/ai/agent-panel） | `auto_compact` 默认开、90% 触发，阈值支持 `"90%"` / `100000` / `-20000` 三态；`compaction_model` 可单独指定 |
| Continue | 手填 `defaultCompletionOptions.contextLength`（docs.continue.dev/reference） | 旧 JSON 文档记 default 2048（docs.continue.dev/reference/json-reference）；无内置默认模型 | 全部走 `config.yaml`，无折叠项 | 未找到官方说明（只有 prompt logs 可核对） | 文档未描述自动压缩与超限告警；新会话「Clears all previous context」 |

借鉴与缺点：

- Cursor：把窗口做成模型固有属性 + 一个全局 Max 开关，用户零配置。缺点是窗口既不可见也不可调，成本跳档只藏在价目表里。
- Windsurf：上下文由产品暗管，但用占用指示器把不确定感变成可感。缺点是第三方 / 自托管模型几乎没有位置。
- Zed：压缩阈值三态（百分比 / 绝对值 / 剩余）且能给压缩单独配模型，是本节最强的机制设计。缺点是窗口等核心项只进 JSON，无 UI 校验。
- Continue：把 `contextLength`（窗口）与 `maxTokens`（单次输出）并列，两个数分开配，概念干净。缺点是开源里配置门槛最高。

### 4.2 开源客户端

| 工具 | 窗口来源 | 默认 / 兜底 | 用户可改路径 | 用量与成本 | 切模型与超限 |
|---|---|---|---|---|---|
| Cline | `sdk/packages/llms/src/catalog/catalog.generated.ts`（脚本生成，`DO NOT EDIT`）按 provider → model 展开 `contextWindow / maxInputTokens / maxTokens / pricing`；运行时刷新 OpenRouter / Ollama / LM Studio 列表 | `openAiModelInfoSafeDefaults.contextWindow = 128_000`（`apps/vscode/src/shared/api.ts`） | 「Model Configuration」折叠面板：Context Window Size、Max Output Tokens、Supports Images、Input/Output Price | 任务头 `ContextWindow.tsx` 显示输入 / 输出 / 缓存 token 与对 `contextWindow` 的进度条 | 窗口随解析到的 ModelInfo 即时变化；手动 `/compact`（别名 `/smol`），`useAutoCondense` 开关 |
| Roo Code | `packages/types/src/providers/*.ts` 每 provider 手写常量表（如 anthropic `contextWindow: 200_000` 并带 1M tier），外加 `src/api/providers/fetchers/*` 拉端点元数据 | `openAiModelInfoSaneDefaults.contextWindow = 128_000` | 同上折叠项（Max Output Tokens / Context Window / Image Support / Prices） | `TaskHeader.tsx` 的 `ContextWindowProgress` 用 `contextWindow - contextTokens - reservedForOutput`；并显示 `API Cost $x.xx` | 「Intelligent Context Condensing」默认开，阈值滑块默认 100%，压缩后展示前后 token 数与本次压缩费用 |
| Open WebUI | **无内置模型→窗口表**，读 provider 元数据 `context_length` / `max_completion_tokens`；Ollama 只有 `num_ctx` | 未找到全局默认窗口；文档明确「Open WebUI doesn't auto-truncate for you」；Ollama `num_ctx` 初值 2048 | 「Advanced Params」拆开 `num_ctx / num_keep / num_batch` | `getContextUsage` 给 `estimated_tokens`、`percent`、`breakdown`、`source: 'estimated'`；无 $ 估算 | 可选 Context Compaction 默认**关**，阈值默认 80000，单模型可覆盖；否则由 provider 报错，官方另有 `The prompt is too long` 排查页 |
| LibreChat | `packages/api/src/utils/tokens.ts` 内置端点分组的文件名映射表，`findMatchingPattern` 取最长键子串匹配，值多为「最大窗口减预留」（`'gpt-4o': 127500, // -500 from max`） | 未命中走端点 `tokenConfig.system_default`，再无则 `undefined`；注释显示历史有 32K fallback | `librechat.yaml` 的 `tokenConfig` / `maxContextTokens` | context gauge（占用 / 窗口、分段、悬停看 token 与花费）；费用「hidden by default and must be enabled with `interface.contextCost`」 | 按新端点重查表；长会话 summarization，摘要基线之后才计入 gauge |

借鉴与缺点：

- Cline：生成目录 + 折叠「Model Configuration」+ 任务头进度条三件套，未知模型有明确 128k 兜底，是本报告最接近 Ratel 目标形态的实现。缺点是窗口与自动压缩阈值分散在代码与设置两处。
- Roo Code：压缩前后 token 与压缩花费都展示、阈值百分比可调。缺点是 provider 常量表靠人工维护，模型更新易滞后。
- Open WebUI：把窗口当 provider 元数据、不自己造表，压缩可选且可 per-model 覆盖。缺点是无表也无默认窗口，`num_ctx` 2048 对现代模型明显偏小。
- LibreChat：最长键子串匹配 + 预扣预留 + `system_default` 兜底 + 成本默认隐藏。缺点是表驱动靠猜模型版本，猜错就静默用错窗口。

### 4.3 桌面与插件客户端

| 工具 | 窗口来源 | 默认 / 兜底 | 用户可改路径 | 用量与成本 | 切模型与超限 |
|---|---|---|---|---|---|
| Cherry Studio | 不用 token 窗口，「上下文数量 (Context Window)」= 保留的消息条数 | 显示「最大上下文数（∞ 表示无限）」，token 默认值未找到官方说明 | 助手「模型设置」里的条数 + 「开启消息长度限制 (MaxToken)」开关 | 输入框右下角四项：当前上下文数 / 最大上下文数 / 当前上下文 Token 数 / 预估 Token 数，并注明仅为预估值 | 助手级设置优先于全局；`@` 提及模型可临时换模型并保留上下文；「清除上下文」保留消息但让模型忘记 |
| Chatbox | 同样用「最大上下文消息数」，手填 | 未找到默认值，官方只给建议值（日常 10-20 条） | 一步：设置 → 上下文设置 → 条数 | 每条消息下显示 Token 消耗；Chatbox AI 显示剩余计算点数 | 全局设置；超限表现是「AI 忘记之前的话」，官方建议手动总结后开新对话 |
| Jan | 本地 llamacpp `ctx_size`；源码常量 `SEEDED_CTX_SIZE = 8192`，另有 `fit`（按硬件自动规划）默认开、macOS 被强制关闭 | 8192 | 模型齿轮面板的 Context Size 滑块 + GPU 层数 | 未找到官方说明 | 模型级持久，v0.8.0 起单 router 按需装载 / 卸载，切换即重载；超限报 ran out of context size（第三方） |
| LM Studio | 三层：模型元数据 `max_context_length`、加载参数 `context_length`（GUI / `lms load --context-length` / REST）、模型已存配置 | 官方默认值未找到明确说明；社区实测 4096 | 加载项：Context Length、GPU Offload、Flash Attention、Context Overflow Policy、TTL | 统计侧有 `stopReason: contextLengthReached`；费用 / 占用面板未找到官方说明 | 改 context 必须 reload；换模型 = 换 loaded instance（JIT 加载 / auto-evict）；超限按 policy `stopAtLimit` / `rollingWindow` / `truncateMiddle` |
| Obsidian Copilot | 云端走内部 generic default；Ollama 读模型 `num_ctx` 或模型支持的最长上下文，并按该上限调整对话 | generic default 数值未公开 | 无 Context Length / Max Tokens 字段；Settings「Advanced」只有调试与支持 | 未找到官方说明 | 模型选择是会话级「applies to that chat, it does not replace the saved Default model」；改 `num_ctx` 后需重新保存 provider 才生效 |

借鉴与缺点：

- Cherry Studio：四个数字摊在输入框旁，占用随时可见，是本节最省心的可见性设计。缺点是把「上下文」定义成消息条数，长消息场景估算失准。
- Chatbox：用 Token 科普与累积消耗表把「每轮重发全部上下文」讲清楚。缺点是没有 token 预算与超限提示。
- Jan：`fit` 自动档把「显存够不够」交给程序，默认值保守。缺点是文档站不稳、设置散在模型面板、超限无提示。
- LM Studio：把上下文长度定位成加载参数而非聊天参数，并配 overflow 策略。缺点是默认 4K 太保守、改值要重载。
- Obsidian Copilot：本地 Ollama 直接读模型自身 `num_ctx`，不猜不手填，是本地端点最正确的做法。缺点是云端自定义端点无兜底，用户也无法纠正。

## 5. 六个问题的横向答案

### 5.1 自动识别、预设还是手填

- 自动识别是默认答案，但「自动」的数据源分三档：内置表（Cursor / Windsurf / Cline / Roo Code / LibreChat / Zed）、远程模型名单（Cline 刷新 OpenRouter、Ratel 用 models.dev）、端点元数据（Open WebUI、LM Studio、Ollama `num_ctx`）。三档可靠性依次递减、覆盖依次递增。
- 「预设档位」几乎没有产品把它当主路径：Ratel 的 128k/200k/256k/1M 枚举是 ADR-007 的产物，当前 UI 已不再暴露下拉，只作为内部映射与运行时回落。
- 端点不会告诉你窗口：OpenAI `/v1/models` 不返回 context window，这是 Open WebUI / LibreChat 都必须自造表或依赖第三方元数据的根本原因（§9 社区帖）。

### 5.2 默认值怎么定

两种可辩护的做法：

1. **按名单命中，未命中给保守常量**。Cline / Roo Code 统一 128k；LibreChat 早期 32k。共同点是「宁可偏小」——偏小只会提前压缩，偏大会直接超限报错。
2. **按硬件或模型元数据自动规划**。Jan 的 `fit`、LM Studio 的模型元数据。只在本地推理场景成立。

不可辩护的做法是「未命中给 0 / 空」，它把判断责任推给最没有信息的一方。Ratel 现状正是这条路径（§6.3）。

### 5.3 用户配置需要几步

| 层级 | 代表 | 能对话所需动作 |
|---|---|---|
| 0 步 | Cursor 登录态、Windsurf 订阅 | 登录 → 选模型 |
| 2 步 | Cline / Roo Code / Zed / Ratel（默认 DeepSeek） | 选供应商 / 粘 key → 选模型；窗口自动 |
| 3-4 步 | Open WebUI、Cherry Studio | 端点 + key + 模型 + （可选）上下文参数 |
| 5 步以上 | Continue | 装扩展 → 选 provider → 写 config.yaml（name/version/schema + provider/model + apiBase/key）→ reload |

共同规律：**必填的只有「地址、密钥、模型」三件，窗口从不进必填集**。Open WebUI 的 `num_ctx` 与 Continue 的 `contextLength` 都在「高级」里，且有默认值。

### 5.4 成本与用量是否可见

- 占比可见是标配：Cursor（社区截图 23.6K/300K）、Windsurf（Context Window Indicator）、Cline（进度条）、Roo Code（可用空间 = 窗口 − 已用 − 预留输出）、LibreChat（gauge + 分段 + 分类明细）、Cherry Studio（四个数字）、Open WebUI（estimated + breakdown）。
- 金额可见是少数：Roo Code 任务头 `API Cost $x.xx` 与压缩花费、LibreChat 的 `interface.contextCost`（默认关）、Cursor 的 Spending 页。共同做法是**默认不常驻**。
- 注水点：Open WebUI 显式标注 `source: 'estimated'`，Cherry Studio 注明「仅为预估值…实际计费以模型提供商为准」。这一点值得照抄——估算值必须自证是估算。

### 5.5 高级项怎么隐藏

四种手段，按侵入性递增：

1. 折叠面板：Cline / Roo Code 的「Model Configuration」、Open WebUI 的「Advanced Params」。
2. 配置文件：Zed `settings.json`、Continue `config.yaml`、LibreChat `librechat.yaml`、Hermes 式的「UI 只读、JSON 才可改」。
3. 开关 + 条件显示：Cherry Studio 必须先开「消息长度限制」才出现 MaxToken 输入框；Ratel 的「自定义」档位同理。
4. 干脆不提供：Cursor / Windsurf / Obsidian Copilot。

规律：**「默认值 + 折叠」覆盖率最高，而且折叠项里通常允许留空表示「用默认」**（Cline 空白即回落目录值）。Zed 的纯 JSON 路线功能最全但用户门槛最高，且无 UI 校验。

### 5.6 切换模型时上下文与窗口怎么处理

- 窗口：全部即时按新模型重算（Cline 解析 ModelInfo、LibreChat 按端点重查表、Ratel `syncChatWindow`）。不重算的只有本地推理场景，因为要 reload（LM Studio、Jan）。
- 历史：三种处理并存——不处理（Cursor、Continue，靠新一轮上下文自然丢弃）、自动摘要（Windsurf 清历史 + 摘要、Roo Code 默认 100% 阈值压缩、Zed 90% 压缩、Ratel 85% 压缩）、显式失败（Open WebUI 关压缩后由 provider 报错）。
- 会话绑定：Cherry Studio 与 Obsidian Copilot 的模型选择是会话级 / 助手级，切换不污染全局默认；Ratel 是「多套配置 + 当前套写回全局字段」。
- 最值得注意的差异：**切换模型后没人会给「历史会怎样」的提示**。唯一接近的是 Zed 在窗口 < 80000 时弹 banner 建议开新线程或从摘要新建。

## 6. 与 Ratel Vault 现状对比

### 6.1 现状事实

| 维度 | 当前实现 | 位置 |
|---|---|---|
| 默认值 | `chatModel: deepseek-v4-flash`、`chatApiBase: https://api.deepseek.com`、`contextLengthPreset: '256k'`、`chatModelMaxTokens: 256_000`、`autoCompactEnabled: true` | `src/settings.ts:239-250` |
| 数据来源 | models.dev `https://models.dev/api.json`，按 `providerId + modelId` 精确查 `limit.context` / `limit.output`，不做模糊匹配 | `src/settings/model-catalog.ts:8,55-68` |
| 模型下拉 | 只列 `limit.context > 0 && tool_call === true` 的模型，另设「手填」项；供应商按 18 个短名单 + 中文别名检索 | `src/settings/model-catalog.ts:77-83,114-194` |
| 窗口写入 | 命中 → 同时写 `contextLengthPreset` 与 `chatModelMaxTokens`；未命中且 `clearOnMiss` → 写 `custom / 0` | `src/settings/chat-profiles.ts:279-319` |
| 用户锁定 | `windowUserSet: true` 时同模型不再被查表覆盖；改模型或换供应商清掉重查 | `src/settings/chat-profiles.ts:360-363,388-396` |
| 设置页表单 | 每套配置一页：名称 → 供应商（二级选择页）→ 地址 / 密钥 / 模型 → 连接测试 → 窗口 → 复制 | `src/ui/settings/chat-profiles-render.ts:438-594` |
| 窗口行文案 | 命中：「这个模型的窗口是 {tokens}」+「数字来自 models.dev」+ 按钮「改得更小」；未命中：「名单中没有 {model}，请按供应商文档填写」+ 数字框；离线：单独文案 + 数字框 | `src/ui/settings/chat-profiles-render.ts:1110-1213`；文案 `src/i18n/zh.ts:140-149` |
| 命中后只能改小 | 「改得更小」按钮写入 `found / 2`；数字框提交时若大于表值会被钳回且不标 `windowUserSet` | `chat-profiles-render.ts:1192-1197`；`settings-apply.ts:196-216` |
| 未命中提示 | 「未查到 {model} 的上下文窗口，已清空旧上限，请在「对话模型」页填写」 | `src/i18n/zh.ts:324` |
| 运行时回落 | `chatModelMaxTokens < 4096` 时按默认档 256k 计算占用率 | `src/utils/context-window.ts:19-25` |
| 占用与压缩 | 占用率 = 估算 × API usage 校准比；状态栏 / 抽屉订阅；85% 自动压缩、连续失败 3 次断路 | `src/core/context-manager.ts:811-844`；`src/core/compact-project.ts:17-21,344` |
| 费用 | 无任何费用展示；`llm-openai-compat` 只捕获 `prompt_tokens / completion_tokens` | `src/adapters/llm-openai-compat.ts:252-334` |
| 配置迁移 | 无 `contextLengthPreset` → 由旧 token 数反推档位；`custom + 0` 被视为合法状态不静默回填；旧库无 `chatProfiles` → 用当前四字段合成一套 | `src/settings.ts:476-493`；`src/settings/chat-profiles.ts:83-117` |
| 模型信息弹窗 | 只显示 `chatModelMaxTokens` 数值，无来源、无占比 | `src/ui/chat/model-info-modal.ts:69-71` |

### 6.2 已经领先的地方

- **数据源选得比多数同类新**：models.dev 精确 `provider/model` 查表，比 LibreChat 的最长键子串、Continue 的手填都更可靠，也比 LiteLLM 全量 1.5 MB 映射表轻。
- **配置步数已在第一梯队**：默认 DeepSeek 只需钥匙串密钥；换供应商是「供应商 → 密钥 → 模型」三步，与 Cline / Zed 同级。
- **未命中与离线已分开处理**：`catalog === null`（断网）与「名单无此模型」是两套文案、都保留数字框，这一点比 Open WebUI（直接报错）和 Obsidian Copilot（无兜底）都好。
- **锁定语义清楚**：`windowUserSet` 表达「用户改小过，别再覆盖」，比 Cline 的「空白即用目录值」更显式。
- **占用率有校准**：估算 × API usage 校准比，比 Cherry Studio / Chatbox 的纯估算更接近真值。

### 6.3 差距清单

| 差距 | 现状 | 主流做法 | 后果 |
|---|---|---|---|
| 未命中把用户拽回手填 | 清空为 0 + 阻断式 Notice，用户必须知道文档值 | Cline / Roo Code 回落 128k 并允许覆盖 | 换一个不在名单的模型就要查文档；配置成本从 3 步跳到 4 步且需要外部知识 |
| 命中后只能减半，不能改大 | 按钮只写 `found / 2`；手填大于表值被静默钳回 | Zed / Cline / Roo Code 都能自由覆盖 | 用户想留安全余量（如 200k 模型只用 150k）无法表达；想恢复也没入口 |
| 两套上下文数据源并存 | 对话窗口用 models.dev，高级页仍有 LiteLLM URL | 单一来源 + 明确的补充手段 | 用户改映射表 URL 后对话窗口毫无变化，属预期落空 |
| 费用完全不可见 | 只捕获 tokens，无价格表 | Roo Code / LibreChat 有金额，且默认收起 | 知识库长会话场景用户无法判断成本，只能去厂商后台 |
| 模型信息弹窗信息量太少 | 只有一个数字 | Cherry Studio 四个数字、LibreChat 分段明细 | 用户看不到「已用多少 / 输出预留多少」 |
| 迁移里「默认落值」与「用户值」不可区分 | 老用户 `256000 + preset 256k` 与「用户明确要 256k」同形 | Cline 用「空白 = 未设置」区分 | 名单升级后老用户不会被校正到真值（不算错，但放弃了自动收益） |

### 6.4 关于费用数据的可行性（新增事实）

`https://models.dev/api.json` 的每个模型条目除 `limit.context / input / output` 外还带 `cost { input, output, cache_read }`，例如：

```json
"gpt-6-sol": { "limit": { "context": 1050000, "input": 922000, "output": 128000 },
               "cost": { "input": 0.6, "output": 3, "cache_read": 0.12 } }
```

本仓库的 `ModelsDevModel` 类型只声明了 `limit` 与 `tool_call`（`src/settings/model-catalog.ts:30-35`），尚未解析 `cost`。这意味**费用展示不需要新增网络请求，也不需要引入价格表**，只是多读一个字段。

同时注意 `limit.context` 与 `limit.input` 不等（上例 1,050,000 vs 922,000）。【推断】两者语义应是「含输出的总窗口」与「输入上限」，用 `context` 当占用率分母会系统性高估可输入量。此推断需在实现前用 3-5 个模型的官方文档核对，未核对前不建议直接改。

## 7. 对 Ratel Vault 的建议

排序原则：先去掉阻断（P0），再补齐可见性（P1），最后是可选增强（P2）。每项都给出可执行改动点。

### 7.1 默认值

| 场景 | 建议值 | 理由 |
|---|---|---|
| 名单命中 | 用 `limit.context`（若 §6.4 的 `limit.input` 核对成立则改用 `limit.input ?? limit.context`） | 现状已如此，保持 |
| 名单未命中 | `128_000`，并标 `windowUserSet = false` | Cline / Roo Code 的共同兜底；偏小只会提前压缩，偏大会超限报错 |
| 完全离线且无缓存 | `128_000`（同上），文案说明「联网后会自动校正」 | 现状保留数字框但值为空，用户面对空白输入框 |
| 新建配置未选模型 | 保持 `custom + 4096` 最小占位 | 现状合理，不必改 |
| 运行时回落 | 由 256k 改为「取当前值，取不到用 128k」 | 现在 `< 4096` 一律按 256k 算占用，对 128k 模型会低估占用率到 50%，压缩来得太晚 |

### 7.2 自动识别

- **保留精确匹配，不引入模糊匹配**。models.dev 按 `provider/model` 精确查，比 LibreChat 的最长键子串安全；宁可未命中走兜底，也不要猜错窗口。
- **Ollama 读 `num_ctx` 作为 P2**：Obsidian Copilot 已验证这条路可行且体验最好，但需要额外请求 `GET {base}/api/show`，属新增网络目的地，必须单独说明（团队规范要求网络边界如实披露）。
- **供应商切换时重查**：现状 `assignStoredProfileProvider` 会清 `windowUserSet` 并交给 `syncChatWindow`，逻辑已对，无需改。
- **单源化（D3）**：建议把高级页的 LiteLLM 映射表 URL 从「模型映射表」改名为「自定义端点补充表」，并在描述里写明「只用于 models.dev 名单里没有的模型；对话窗口优先按名单」。若工时紧张，最低限度是把现有描述「留空使用内置默认；自定义 URL 需返回 JSON」（`src/i18n/zh.ts:161-162`）补一句作用范围，避免用户误以为改它会影响对话窗口。

### 7.3 提示文案

原则：**每条窗口文案都要回答「这个数从哪来」和「错了怎么改」**。建议替换如下：

| 位置 | 现状 | 建议 |
|---|---|---|
| 命中 | 「这个模型的窗口是 {tokens}」+「数字来自 models.dev，按供应商和模型一起查。」 | 「本模型上下文窗口 {tokens} tokens · 来自 models.dev 模型名单」+ 数字输入框 + 「恢复自动」 |
| 未命中 | 「名单中没有 {model}，请按供应商文档填写上下文长度。」 | 「名单里没有 {model}，暂按 128,000 估算。可改成厂商文档值，改了按你的值算。」 |
| 离线 | 「暂时没获取到模型名单。可先填上下文长度（如 128000）；手填的值会保留…」 | 「模型名单暂时拿不到，暂按 128,000 估算；联网后改一次供应商或模型会自动校正。」（保留「会保留手填值」这句） |
| 切套未命中 | 「未查到 {model} 的上下文窗口，已清空旧上限，请在「对话模型」页填写」 | 「未查到 {model} 的窗口，暂按 128,000 估算。可在「对话模型」页改成文档值。」（去掉「已清空」这种破坏性表述） |
| 状态栏 tooltip | 无 | 「已用 ≈{used} / {max} tokens（估算，按 API 回报校准）」 |
| `/model` 弹窗 | 只有 `{tokens} tokens` | 增加来源与占比：「窗口 {max} tokens · 来自 models.dev · 本次会话已用 ≈{pct}%」；未知模型写「按 128,000 估算」 |

另外两处措辞建议：窗口行标题「上下文长度」改为「上下文窗口」，与「单次输出上限」区分（现状两个「长度 / 上限」容易混）。

### 7.4 成本与用量可见性

- **常驻只留百分比**（现状即如此），不要加常驻金额。
- **新增「用量」详情**，入口复用 `/model` 模型信息弹窗（`src/ui/chat/model-info-modal.ts`）：输入 / 输出 tokens、按名单价格的估算金额、数据来源标注。金额用「估算」二字，与 Open WebUI / Cherry Studio 的做法一致。
- **无价不显示**：本地端点、自建端点、名单缺价时为整行不出现，而不是显示 `$0`。
- **不做跨会话累计与账单**：那是厂商后台的事，做进来会牵扯持久化与统计口径，超出降低配置成本的目标。

### 7.5 旧配置迁移

| 旧状态 | 识别方式 | 迁移动作 |
|---|---|---|
| 无 `contextLengthPreset`（ADR-007 之前） | `raw.contextLengthPreset == null` | 现状已反推档位，保持 |
| `custom + 0`（查表未命中遗留） | `chatModelMaxTokens === 0` | 改为 `128000`、`windowUserSet = false`，下次联网按名单校正 |
| 默认落值被当成用户值 | `contextLengthPreset === '256k' && chatModelMaxTokens === 256000 && windowUserSet !== true` | 视为「未显式设置」，允许名单校正；只在首次加载执行一次，避免反复覆盖 |
| 用户明确改小 | `windowUserSet === true` | 一律不动（现状已如此） |
| 旧库无 `chatProfiles` | `raw.chatProfiles` 不存在 | 现状用四字段合成一套，保持；合成时同步设置 `windowUserSet = false` |
| 旧 multi-profile 数据 | `providerId` 缺失 | 现状按地址推断，保持 |

迁移需要一次性开关。现状没有设置代数（`toolPermissionDefaultsVersion` 有，窗口没有），建议沿用同一模式加一个 `chatWindowMigrationVersion`，避免每次启动重算。

### 7.6 建议不做的事

- **不把窗口做成首启必填**。13 款工具无一如此，Ratel 现状也不要求，别退回去。
- **不恢复「预设下拉」到主路径**。档位枚举留着做内部映射与迁移即可；主界面一个可编辑数字比四个档位更省事（Zed / Cline 都是数字）。
- **不做自动探测（故意超长输入解析 `context_length_exceeded`）**。贵、慢、依赖厂商文案，ADR-007 已否决，保持。
- **不在 UI 里展示「Max Mode / 1M 长上下文」这类档位概念**。那是 Cursor 的计费模型，Ratel 按 token 计费不存在这个分层。

## 8. 未验证项与风险

- 【未证】Cursor 面板上的上下文百分比、Cursor 自定义模型是否真的没有窗口字段、LM Studio 与 Jan 的界面默认数值，均来自社区或第三方实测，未在官方文档确认。
- 【未证】Windsurf 的窗口数值未文档化，只有占用指示器的描述。
- 【推断】`limit.input` 与 `limit.context` 的语义（§6.4），建议实现前抽查 3-5 个模型对照官方文档。
- 【推断】D1 建议的 128k 兜底对「实际窗口 32k 的自建模型」仍会超限，只能靠超限报错后提示用户改小；如需更保守可给 64k，但没有同类产品先例。
- 风险：models.dev 是不可控外部名单，条目缺失或价格调整会导致窗口与费用静默变化；建议在 UI 保留「来自 models.dev」的来源标注（§7.3 已含），并保留手改出口。
- 风险：D3 单源化若直接下线 LiteLLM 页面，可能影响已在用企业镜像的用户；需先看是否有实际使用（`modelRegistryUrl` 非空即视为使用），再决定「改名」还是「下线」。

## 9. 来源

官方文档与源码：

- Cursor：cursor.com/docs/models · cursor.com/help/ai-features/max-mode · cursor.com/help/models-and-usage/available-models · cursor.com/help/models-and-usage/usage-limits · cursor.com/help/models-and-usage/api-keys
- Windsurf：docs.windsurf.com/windsurf/models · docs.devin.ai/windsurf/plugins/changelog-next · docs.devin.ai/desktop/accounts/quota
- Zed：zed.dev/docs/ai/models · zed.dev/docs/ai/use-api-access · zed.dev/docs/ai/agent-settings · zed.dev/docs/ai/agent-panel · zed.dev/docs/ai/agent-profiles
- Continue：docs.continue.dev/reference · docs.continue.dev/reference/json-reference · docs.continue.dev/customize/overview · docs.continue.dev/ide-extensions/chat/how-it-works
- Cline：`sdk/packages/llms/src/catalog/catalog.generated.ts` · `sdk/packages/shared/src/llms/model-info.ts` · `apps/vscode/src/shared/api.ts` · 任务头 `task-header/ContextWindow.tsx`
- Roo Code：`packages/types/src/providers/*.ts` · `src/api/providers/fetchers/*` · `webview-ui/src/components/chat/TaskHeader.tsx`
- Open WebUI：`src/lib/components/workspace/Models/ProviderDetails.svelte` · `src/lib/components/chat/Settings/Advanced/AdvancedParams.svelte` · `backend/open_webui/config.py`
- LibreChat：`packages/api/src/utils/tokens.ts` · token_usage 文档与 `interface.contextCost`
- Cherry Studio：docs.cherry-ai.com/cherry-studio/preview/chat.md
- Chatbox：chatboxai.app/zh/guide/concepts/context · /tokens
- Jan：`extensions/llamacpp-extension/src/index.ts`（`SEEDED_CTX_SIZE = 8192`）· `fit-default.ts`
- LM Studio：lmstudio.ai/docs/cli/local-models/load · /docs/developer/rest/load · /docs/developer/rest/list · /docs/typescript/api-reference/llm-prediction-config-input
- Obsidian Copilot：docs.obsidiancopilot.com/llm-providers/ · /models-and-parameters/ · /settings/

社区与第三方（已标注为未证）：

- OpenAI 社区：`/v1/models` 不返回 context window — community.openai.com/t/easy-way-to-get-a-context-window-for-a-model/552099
- Jan / LM Studio 界面默认值、Cursor 占用百分比：第三方实测文章

本仓库：

- `src/settings.ts`（默认值、迁移）· `src/settings/model-catalog.ts`（models.dev 查表）· `src/settings/chat-profiles.ts`（窗口同步与锁定）· `src/settings/settings-apply.ts`（写入与钳制）· `src/ui/settings/chat-profiles-render.ts`（设置页表单）· `src/ui/tokens/context-length-presets.ts`（档位枚举）· `src/utils/context-window.ts`（运行时回落）· `src/core/context-manager.ts`、`src/core/compact-project.ts`（占用与压缩）· `src/ui/chat/model-info-modal.ts` · `docs/adr/2026-06-28-model-context-window-registry.md`
