# 多会话运行时与消息排队架构设计（提案）

适用对象：负责聊天运行时与会话管理实现的维护者，读完可判断机制是否成立，并作为 spec 的直接输入。基线为 1.5.6（`e0365c6`）；本文描述拟议架构，不代表现役实现或验证通过。

关联需求：`REQ-1-SESS-001`，见[需求正文](../../prd/multi-session-runtime.md)。需求范围与未决事项已由用户裁定（见需求正文「已裁定事项」）：据此写 spec，不在本提案内启动实现。

## 背景

### 现状：运行态绑定视图

`src/ui/chat/ChatView.svelte` 的 `sendMessage()` 启动 agent-loop 后在组件内直接消费事件：`abortController`、`isRunning`、消息数组、当前助手气泡、`runStep`、`streamingUsed`、`sessionDirty` 等都是视图状态。`switchToSession()` 的路径是 `confirmLeaveIfRunning()` → `abortActiveGeneration()` → `flushCurrentSession()` → `clearToolSessionGrants()` → `resetComposerForNewSession()`：切换即强制中断。单视图没有第二个渲染目标，运行中的事件无处可去，这是不能切走的结构性原因。

会话边界的状态分散多处：目标按 sessionId 绑定（`goalStore.getBoundActive`），工具授权、附件、上下文占用挂在当前视图并在切场时无条件清空；`SessionFileStore` 对 `sessions/<id>.json` 整文件覆写，无版本与锁；`lastSessionId` 是单值。

### 业界做法对照

| 机制 | 业界语义 | 参考 |
| --- | --- | --- |
| 队列（Queue） | 当前轮不打断，消息 FIFO 在轮结束后执行；Codex `Tab`、Copilot `enqueue` 模式 | [Codex Tab/Enter/Esc 对照](https://gist.github.com/YoraiLevi/f7c454a0e3a1e206124004241940f972) |
| 改向（Steer） | 在当前轮的自然边界注入新指令；Codex `Enter` | [Codex Steer 模式](https://blog.devgenius.io/codex-clis-busy-week-steer-mode-fork-and-7-releases-in-3-days-ece5c742923e) |
| 中断（Interrupt） | 停当前轮并处理新消息；`Esc` 清队列不中断、`Ctrl+C` 中断并清队 | 同上与 [Claude Code 队列技巧](https://wmedia.es/en/tips/claude-code-queue-messages-while-working) |
| 冲刷时机教训 | Claude Code 队列名义 FIFO，实际在轮中途停顿点冲刷，用户感知为被打断；冲刷必须严格卡轮边界 | 同上，另见 [jan 问题记录](https://github.com/janhq/jan/issues/8485) |
| 排队条目呈现 | 条目只在队列 UI，不进聊天时间线，派发时才落位；入队时间与派发时间分开记录，否则排序错位 | [t3code 讨论](https://github.com/pingdotgg/t3code/discussions/6684) |
| 运行句柄与视图分离 | 生成流可脱离 UI 存在，断开重连不丢进度；消息队列是一等能力 | [LangChain Frontend 概览](https://docs.langchain.com/oss/python/langchain/frontend/overview) |
| 会话内串行 | 每个运行单元同一时刻只处理一条消息（mailbox），无锁无竞态 | [Actor 模型](https://github.com/Tochemey/nodeakt) |

结论：排队与中断两种意图都要，改向不做；派发严格卡轮边界；队列条目派发前不进时间线。

## 目标与非目标

- 会话运行与视图分离：切走不中断，切回可见实时进度。
- 同会话消息排队：FIFO、轮边界派发、可编辑删除；Stop 中断当前轮并清队。
- 运行中会话的落盘不依赖视图在场，后台运行照常保存。
- 后台运行状态在会话列表与界面可见、可停止、可回看。

不承诺多窗口或多设备同步、应用关闭后的常驻执行、Steer 中途注入、跨会话任务编排。不更换 `SessionFileStore` 存储格式，不新增持久化依赖；agent-loop 接口不变。

## 设计

### SessionRunRegistry：运行态的唯一所有者

新增插件级 `SessionRunRegistry`（生命周期挂在插件实例，不属于任何视图），按 `sessionId` 管理 `SessionRun`：

| 字段 | 职责 |
| --- | --- |
| `runId` / `sessionId` | 运行身份；事件与写入调用携带 runId（内存校验参数，非落盘字段），旧运行残留不能写进新运行 |
| `status` | `running` / `stopping` / `done` / `failed` |
| `abortController` | 显式停止入口；切场不触发 |
| `queue` | 该会话的排队消息，见下节 |
| `runState` | 运行步数、流式状态、目标轮次、工具授权、压缩状态等原视图运行状态 |
| 消息缓冲 | 该会话全量转录的运行时权威副本（含历史），切回重挂的直接来源；与落盘同源，视图只读订阅 |

run 以一轮 agentLoop 为单位：每次派发创建新 `runId`，一轮正常或失败结束、或被停止后转终态；registry 以 `sessionId` 为键持有「当前或最近 run + 队列」。

`sendMessage()` 的事件消费循环整体迁到 run 层：agent-loop 事件先写 run 的消息缓冲并按保存点落盘，再发布给订阅者。视图订阅当前会话的 run；切场即取消订阅，run 不受影响。切回时从消息缓冲重挂视图，不需要接管或恢复逻辑。

### 消息队列语义

队列按会话归属（`sessionId → QueuedMessage[]`），每条含 id、正文、附件、入队时间；队列只收「本会话运行中」的发送。用户动作只有两种：

- **排队**（发送）：运行中发送即入队。条目只显示在输入框上方的队列区（可编辑、可删除，顺序即入队顺序），派发时才写入聊天时间线；入队时间与派发时间分开记录。
- **停止**（Stop）：abort 当前轮并清空该会话队列。其他会话的运行与队列不动。

派发时机严格卡轮边界：agent-loop 一轮自然结束后取队首执行。不在工具间隙、压缩、失败重试点派发（业界对照称冲刷 flush）。当前轮失败按正常失败处理：本轮报错，队列消息按正常流程继续派发（已裁定，不特殊冻结）。

「排队」与「等待空位」是两个状态：前者是本会话运行中的待发消息（进队列区）；后者是会话无活跃 run 但并发已满时，发送直接创建「等待空位」的 run 占位，不进队列区，名额腾出后立即开跑。等待空位可被 Stop 取消；超限提示「队列超限」，提示口径见「界面呈现」。

### 切换与停止语义

- 切场只做视图重挂：退订旧 run、收起菜单等瞬态渲染，草稿与滚动位置按 `sessionId` 存取；不再调用 `abortActiveGeneration`，不清会话绑定的授权与目标。
- 停止按钮作用于当前视图会话的 run：中断该轮并清该会话队列。
- 并发上限内的会话同时运行；超出上限时发送进入「等待空位」状态（语义见上节），提示「队列超限」，名额腾出后自动开始。上限默认 4、最多 4（可配置 1–4），已裁定。

### 卸载与重启

插件卸载或 Obsidian 关闭时 abort 全部 run 并停止派发，不强求写完在途内容，落盘以既有保存点为准。重启后只展示已保存内容，未完成的助手消息标记为已中断，不把半截内容当作完成。`status` 枚举只描述存活 run；重启后的「已中断」是回看呈现，由保存点推断，不新增存储字段。

### 状态归属

| 状态 | 归属 | 切场行为 |
| --- | --- | --- |
| 消息、生成进度、工具调用、压缩 | 会话 run | 后台继续 |
| abortController、排队消息 | 会话 run | 后台继续 |
| 目标、工具授权、附件、上下文占用 | 会话（按 sessionId） | 保留，不随切场清空 |
| 输入草稿、滚动位置 | 视图（按 sessionId 存） | 各会话独立保留（草稿保留已裁定） |
| 菜单开合 | 视图瞬态 | 切场收起，不保留 |
| Stop 按钮、流式光标 | 视图渲染当前会话 | 指向当前会话的 run |

现状的 `clearToolSessionGrants()` 与 `resetComposerForNewSession()` 在切场时无条件清空，按上表拆分：清视图态，保留会话态。

### 落盘与单写者

现状的运行中正文落盘由 agent-loop 经 `ContextManager.save`（`ctx.save()`）承担，视图 `flushCurrentSession` 只兜底脏标题等；拟议架构不改这条主干，改的是归属：run 层持有 ContextManager 与消息缓冲，保存点（助手消息完成、工具结果、轮结束）仍由 agent-loop 触发 `ctx.save`，写入前以 runId 校验归属，旧运行残留不能写进新运行；runId 是内存校验参数，不进入 `SessionFileStore`，存储格式不变。视图从此退出写路径，落盘不依赖视图在场。同一会话同一时刻只有一个 run（新发送进队列而非并行开第二轮），无并发写同一文件。

`flushCurrentSession` 的职责逐项去向：正文与标题落盘兜底并入 run 层收尾；`lastSessionId` 记录留在切场流程（仍指视图最后停留的会话，与后台运行无关）；空场文件删除与附件清理移至 run 层结束与会话删除路径。

### 与压缩、索引的关系

压缩按会话归 run 管理，切走继续、显式停止才中断，延续 1.5.6 的可停止能力。并发运行增加的是 LLM 流，不新增本地模型加载；对索引与检索资源的影响以实现期实测为准。

### 后台完成与失败：Obsidian 系统提示

当前正在看的会话静默（时间线即所见，不再提示）。不在看的后台会话按以下规则送达，均走 `UserNotice` 统一封装（不直接 `new Notice`），文案进 i18n：

- 成功：该会话排空（无活跃 run 且无排队）时发一次 `toast`（4s）：「{短标题} 后台运行完成」。连续多轮收敛为终局一次，不逐轮刷屏。
- 失败：失败当轮即时发一次 `toastError`（8s）：「{短标题} 后台运行失败，切回查看」，并锁存失败标记抑制本周期终局的完成提示（避免自相矛盾）。队列按正常流程继续；排空或停止时复位锁存。
- 名额腾出（等待→运行）不提示，chip 与下拉分段即呈现。

点击跳转非目标：Obsidian Notice API 不保证点击透传，实现期不做点击直达，提示用户从会话 chip 菜单切回。

### 界面呈现（A 方案，原型 v4.2）

状态靠界面自身呈现，一处一职：

- 会话 chip 融合计数：标题后 `后台 N`（只数别人，单会话隐藏；时钟图标让位；悬停提示带排队数与查看入口），点 chip 开菜单。
- 下拉分段：「进行中」（运行中 / 队列超限徽 + 排队数，置顶）与「历史」；终态不挂常驻徽标。
- 当前会话输入框上方队列区：序号圆点 + 正文摘要 + 状态字（本轮结束后 / 等空位），可编辑、可删除。
- 等待态占位：时间线内静态虚线块，禁用骨架屏；状态条只讲当前会话。
- 失败时错误说明存入 run 终态（`failed` 附错误摘要），切回时在时间线尾部以错误说明块呈现；队列不因此冻结，按正常流程继续派发；后台失败另按上节发 Notice。
- 当前会话只渲染当前会话的 run 事件，后台事件不写入当前视图；隔离由订阅边界保证，而非逐处补丁。

## 影响面

- `src/ui/chat/ChatView.svelte`：事件消费迁出、切场流程改造、队列 UI。
- 新增 `SessionRunRegistry` 与 run 层模块；agent-loop 调用方从视图换为 run 层，接口不变。
- `src/ports/persistence.ts` 与 `src/adapters/session-file-store.ts`：写入路径收敛到 run 层，存储格式不变。
- `src/ui/chat/compact-session.ts` 与 `src/ui/chat/compact-auto.ts`：压缩接入 run 生命周期，自动压缩同样归 run 管理。
- i18n：队列、状态角标、通知文案新增键，按双语表补全。

## 已裁定事项

并发上限（默认 4、最多 4，可配置 1–4）、超限提示「队列超限」、草稿按会话保留、失败走正常流程由用户于 2026-11-25 裁定；完成/失败通知于 2026-12-06 追裁为「当前会话静默，后台会话完成/失败走 Obsidian 系统提示」。见[需求正文](../../prd/multi-session-runtime.md)「已裁定事项」。正文按裁定执行，不再是候选。

## 参考

- [需求正文](../../prd/multi-session-runtime.md)（`REQ-1-SESS-001`）
- 业界对照链接见「业界做法对照」表，调研时间 2026-11-19。
