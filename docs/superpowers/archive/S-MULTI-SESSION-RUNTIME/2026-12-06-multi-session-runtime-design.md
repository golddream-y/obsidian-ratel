# 多会话并发运行与消息排队设计

> 2026-12-06。需求 `REQ-1-SESS-001` 的设计正文；范围以[需求正文](../../prd/multi-session-runtime.md)（5 项已裁定）与[架构提案](../../architecture/proposals/2026-11-19-multi-session-runtime.md)为准。本文是拟议设计，不代表已实现；实际交付以 Release 为准。交互以[原型 v4.2](../../prototype/chat-ui-mockup.html)（A 方案）为验收参照。

## 背景

一个会话正在生成时，切到其他会话会强制中断正在运行的生成：`ChatView.svelte` 的 `sendMessage()` 启动 agent-loop 后在组件内直接消费事件（`abortController`、`isRunning`、消息数组、助手气泡、`runStep` 等都是视图状态），`switchToSession()` 路径经 `confirmLeaveIfRunning()` → `abortActiveGeneration()` 即中断。单视图没有第二个渲染目标，运行中的事件无处可去——这是不能切走的结构性原因，也是本次设计的起点。

2026-11-25 用户已裁定 5 项（上限最多 4、超限提示「队列超限」、不做完成通知、草稿按会话保留、失败走正常流程）；2026-12-04 起以原型 v4.2 逐轮收敛交互，结论为 A 方案：无常驻会话列表的单视图下，后台入口融进会话 chip，下拉菜单分段，不点下拉靠条上计数 + hover 感知。

## 目标

- 会话运行与视图分离：切走不中断，切回可见与未离开时一致的实时进度。
- 同会话消息排队：FIFO、严格轮边界派发、可编辑删除；当前轮失败按正常失败处理，队列继续派发。
- 停止语义收敛：停止只作用于当前查看的会话，中断本轮并清空该会话队列；等待空位可被停止取消。
- 并发上限默认 4、最多 4（可配置 1–4）；超限提示「队列超限」，名额腾出自动开始。
- 后台感知可送达：当前正在看的会话静默（时间线即所见）；不在看的后台会话完成/失败走 Obsidian 系统提示（`UserNotice` 统一封装），成功收敛到会话排空终局一次，失败当轮即时一次。
- 草稿按会话保留；卸载/重启按保存点呈现「已中断」，不把半截内容当完成。

## 非目标

- 多窗口 / 多设备同步；应用关闭后的常驻执行。
- 运行中把新指令注入当前轮（Steer）；跨会话任务编排。
- 更换 `SessionFileStore` 存储格式、新增持久化依赖；agent-loop 接口不变。
- 当前会话内不做额外完成提示（时间线即所见）；后台送达见「后台完成与失败」节，不另起通知通道。
- 推送通知（OS / 邮件 / Slack）：不做。
- 本次不动索引与检索实现；并发对索引/检索资源的影响以实现期实测为准（见需求边界）。

## 详细设计

### 运行态归属：SessionRunRegistry

新增插件级 `SessionRunRegistry`（生命周期挂插件实例，不属于任何视图），按 `sessionId` 管理 `SessionRun`：

| 字段 | 职责 |
| --- | --- |
| `runId` / `sessionId` | 运行身份；事件与写入调用携带 runId（内存校验参数，非落盘字段） |
| `status` | `running` / `stopping` / `done` / `failed`（只描述存活 run） |
| `abortController` | 显式停止入口；切场不触发 |
| `queue` | 该会话排队消息，见下节 |
| `runState` | 运行步数、流式状态、目标轮次、工具授权、压缩状态等原视图运行状态 |
| 消息缓冲 | 该会话全量转录的运行时权威副本（含历史），切回重挂的直接来源；视图只读订阅 |

run 以一轮 agentLoop 为单位：每次派发创建新 `runId`，一轮正常或失败结束、被停止后转终态；registry 以 `sessionId` 为键持有「当前或最近 run + 队列」。`sendMessage()` 的事件消费循环迁到 run 层：事件先写消息缓冲并按保存点落盘，再发布给订阅者；视图订阅当前会话 run，切场即取消订阅；切回从消息缓冲重挂。

现状切场时无条件清空的 `clearToolSessionGrants()` 与 `resetComposerForNewSession()` 按归属拆分：清视图瞬态（菜单开合等），保留会话态（目标、工具授权、附件、上下文占用）；草稿与滚动位置按 `sessionId` 存取。

### 消息队列语义

队列按会话归属（`sessionId → QueuedMessage[]`，每条含 id、正文、附件、入队时间；入队时间与派发时间分开记录）。用户动作只有两种：排队（发送）与停止（Stop）。

- 运行中发送即入队：条目只出现在输入框上方队列区，可编辑（点正文取回输入框）、可删除，顺序即入队顺序；派发前不进时间线。
- 停止：abort 当前轮并清空该会话队列；其他会话的运行与队列不动。

派发严格卡轮边界：一轮自然结束（含失败）后取队首执行；失败不冻结队列。两种待发状态区分开：

- 「排队」：本会话运行中的待发消息，进队列区。
- 「等待空位」：会话无活跃 run 但并发已满，发送创建等待占位的 run（不进队列区），名额腾出立即开跑；可被 Stop 取消；用户侧统一称「队列超限」。

### 并发与超限

上限默认 4、最多 4，可配置 1–4。超限发送进入等待空位并提示「队列超限 · 腾出空位自动开始」（一次性 toast + 常驻状态，下节）；名额腾出后 `pumpWaiting` 按等待顺序唤醒。

### 卸载与重启

插件卸载或 Obsidian 关闭时 abort 全部 run 并停止派发，不强求写完在途内容，落盘以既有保存点为准。重启只展示已保存内容，未完成的助手消息标记为已中断；「已中断」是回看呈现，由保存点推断，不新增存储字段。

### 落盘与单写者

运行中正文落盘沿用 agent-loop 经 `ContextManager.save`（`ctx.save()`）主干，归属改为 run 层持有 ContextManager 与消息缓冲；保存点（助手消息完成、工具结果、轮结束）仍由 agent-loop 触发，写前以 runId 校验归属。`flushCurrentSession` 职责逐项去向：正文与标题兜底并入 run 层收尾；`lastSessionId` 记录留切场流程（仍指视图最后停留的会话）；空场文件删除与附件清理移至 run 层结束与会话删除路径。

### 后台完成与失败：Obsidian 系统提示

理由：后台 run 完成时用户可能根本不在聊天视图（甚至在别的笔记里），时间线与 chip 都看不见；此时系统提示是送达，不是打扰。规则：

- 当前正在看的会话静默，时间线即所见，不再提示。
- 不在看的后台会话成功：在该会话排空（无活跃 run 且无排队）**且本排空周期内无失败**时发一次 `UserNotice.toast`（4s）：「{短标题} 后台运行完成」。连续多轮收敛为终局一次，不逐轮刷屏。
- 不在看的后台会话失败：失败当轮即时发一次 `UserNotice.toastError`（8s）：「{短标题} 后台运行失败，切回查看」，并锁存失败标记抑制本周期终局的完成提示（避免自相矛盾）；队列按正常流程继续；排空或停止时复位锁存。
- 名额腾出（等待→运行）不提示，chip 与下拉分段即呈现。
- 不直接 `new Notice`，一律走 `UserNotice` 封装（与索引、模型加载等后台长任务同一套：`toast` 普通确认 / `toastError` 可行动错误 / `toastProgress` 常驻进度）；点击直达不做（Obsidian Notice API 不保证点击透传），提示用户从会话 chip 菜单切回。

### 界面呈现（A 方案，原型 v4.2）

真机是单视图 + 下拉菜单，无常驻列表；一切呈现服从「一处一职」：

- 会话 chip 融合计数：chip 内标题后缀铜色 `后台 N`（标题截断让位，计数永不折行）；只数「别人」（其他会话的活跃 run），单会话自己跑时整段隐藏；有后台时时钟图标让位给呼吸点；悬停提示带详情（标题 · 后台 N（排队 M），点击查看）。点 chip 任何位置都是开菜单。
- 下拉分段：菜单分「进行中」（运行中 / 队列超限徽 + 排队数，置顶）与「历史」；终态（完成/失败/停止）不挂常驻徽标，看时间线。无墓碑。
- 队列区：只属于当前会话，输入框上方；每行序号圆点 + 正文摘要 + 状态字（运行中「本轮结束后」/ 等空位「等空位」）+ 删除；点正文取回修改。
- 等待态占位：时间线内静态虚线块（「队列超限 · 腾出空位自动开始，前面还有 N 场在跑」），禁用骨架屏/shimmer（那是「正在输出」的语言，只给真正 running）。
- 状态条只讲当前会话：运行中显示技术阶段，等待常驻超限文案，空闲显示就绪（+后台提示）；技术阶段复用现有 `run-status-line` 口径。
- 失败块：时间线尾部错误说明块；队列按正常流程继续，不冻结、不通知。

### 压缩与索引的关系

压缩（含自动压缩）按会话归 run 管理，切走继续、显式停止才中断，延续既有可停止能力。并发增加的只是 LLM 流，不新增本地模型加载；索引/检索资源影响以实现期实测为准，超预期回用户裁定。

### 文案（i18n 新增键，待实现时按双语表补全）

| 键（拟） | 用途 |
| --- | --- |
| `chat.session.bgCount` | chip 融合计数 `后台 {n}` |
| `chat.session.bgTitle` | chip 悬停 `… · 后台 {n}（排队 {m}），点击查看后台会话` |
| `chat.session.sectionActive` / `sectionHistory` | 下拉「进行中」/「历史」分段头 |
| `chat.session.badgeRunning` / `badgeOverloaded` / `badgeQueued` | 行徽 `运行中` / `队列超限` / `排队 {n}` |
| `chat.session.waitingStatic` | 等待占位与状态条 `队列超限 · 腾出空位自动开始` |
| `chat.session.queueStateRound` / `queueStateSlot` | 队列行 `本轮结束后` / `等空位` |
| `chat.session.bgDone` | 后台成功 Notice `后台运行完成`（`UserNotice.toast`，4s，仅非当前会话排空终局） |
| `chat.session.bgFailed` | 后台失败 Notice `后台运行失败，切回查看`（`UserNotice.toastError`，8s，仅非当前会话） |

现有键复用不改：`menuRecent`（最近）、`ariaChip`、`ariaHistory`；时钟图标的 loading 转圈语义保留，`is-loading` 覆盖优先于后台呼吸点。

## 影响面

- `src/ui/chat/ChatView.svelte`：事件消费迁出、切场流程改造（切场不再经 `confirmLeaveIfRunning` → `abortActiveGeneration` 中断路径，清空函数按归属拆分）、chip 融合计数、状态条口径、队列区 UI。
- `src/ui/chat/session/SessionMenu.svelte`：分段头、行徽（运行中/队列超限/排队数）、终态无徽。
- 新增 `SessionRunRegistry` 与 run 层模块；agent-loop 调用方从视图换为 run 层，接口不变。
- `src/ports/persistence.ts` 与 `src/adapters/session-file-store.ts`：写入路径收敛到 run 层，存储格式不变。
- `src/ui/chat/compact-session.ts` 与 `src/ui/chat/compact-auto.ts`：压缩接入 run 生命周期。
- i18n：上表新增键按双语表补全；Notice 一律走 `UserNotice`（`src/user-feedback/user-notice.ts`），不直接 `new Notice`。
- 测试：run 生命周期与派发顺序单测、并发上限与唤醒单测、chip/菜单/队列区展示用例、卸载与重启呈现用例；原型烟测脚本仅放 `.tmp/`，不进仓。

## 参考

- [需求正文](../../prd/multi-session-runtime.md)（`REQ-1-SESS-001`，5 项已裁定）
- [架构提案](../../architecture/proposals/2026-11-19-multi-session-runtime.md)
- [原型 v4.2](../../prototype/chat-ui-mockup.html)（A 方案交互验收参照）
- 现网锚点：`ChatView.svelte` 会话 chip（`ratel-session-chip`，`is-loading` 转圈）、`SessionMenu.svelte`（`menuRecent`「最近」）、切场 `confirmLeaveIfRunning` → `abortActiveGeneration` 路径、`SessionFileStore` 整文件覆写。

## 自审

- **占位符**：无 TBD/TODO；并发默认值 4 与「队列超限」文案为已裁定，非候选。
- **一致性**：「等待空位」只作内部状态名，用户侧统一「队列超限」；chip 只数别人、状态条只讲当前、队列区只属当前，三处不重播同一数；终态无徽与「`status` 只描述存活 run」一致。
- **范围**：单 spec 覆盖运行机制 + 界面呈现 + 落盘归属 + 后台 Notice 送达；不含推送通知通道、不含索引改造、不含存储格式变更；plan 可按 registry/队列/界面三块拆任务。
- **歧义**：「名额腾出自动开始」指按等待顺序唤醒；「切回可见与未离开时一致」指从消息缓冲重挂同一进度，不做接管恢复；已在正文写明。
