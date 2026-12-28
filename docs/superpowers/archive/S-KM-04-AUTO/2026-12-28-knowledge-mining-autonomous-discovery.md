# P-KM-04-AUTO 全库自主发现实施计划

> 采用 subagent-driven-development 分工执行。[S-KM-04-AUTO](2026-12-28-knowledge-mining-autonomous-discovery-design.md) · [KM-04](../../../prd/2.0/capabilities/knowledge-mining.md) · 分支 `feat/knowledge-mining`，已按 ADR-025 接入普通对话，待客户端与独立盲测，尚未合并或发布。

**目标**　从对话看清整个获准库的分布和变化，再用原文解释重要现象，谨慎区分归因与假设。

**架构**　[ADR-025](../../../adr/2026-12-28-skill-tools-and-conversation.md) 确定复用普通对话和工具权限。插件只提供受限向量查询、核对和 HTML 链接，分析过程由 Skill 与当前聊天模型组织。下方旧记录仅用于追溯试验过程。

**技术栈**　TypeScript、Svelte 5、Web Worker、现有 ChatRequest、Vitest、esbuild。

## 文件与执行步骤

### A. 全量统计

- [x] 在 `tests/core/knowledge-census*.test.ts` 先断言容量不足时仍守恒、日期标题降权、边界时刻只计一次。运行 `npx vitest run tests/core/knowledge-census` 确认旧路径失败。
- [x] 在 `src/core/knowledge-mining.ts`、`knowledge-session.ts`、`knowledge-census.ts` 和 Worker 两端实现 `scan({census:true})` 与 `buildCensus(overview,modified,now)`。稳定抽样只拟合中心，按页归类与释放。核对未归类、缺失、重复、统计数和两期分母。
- [x] 运行 `npx vitest run tests/core/knowledge-session tests/core/knowledge-census tests/worker/knowledge`，核对取消和游标。

### B. 受限模型循环

- [x] 在 `tests/core/knowledge-explore*.test.ts` 先模拟模型申请尚未发出的标识和越权工具，验证旧流程无法通过。
- [x] 在 `src/core/knowledge-explore*.ts` 与 `knowledge-budget.ts` 实现 `exploreVault(input)`。先给概览工具，再给关系、候选和按标识取证工具。每次请求复核来源和路由，含合成预留与未知用量。
- [x] 运行 `npx vitest run tests/core/knowledge-explore tests/core/knowledge-budget`，核对拒绝、撤销、无工具、重复与超限。

### C. 报告

- [x] 在 `tests/ui/atlas-*.test.ts` 断言未精读领域仍可见，证据与趋势分母可回查，脚本和路径无法注入。
- [x] 在 `src/ui/knowledge/atlas-report.ts` 等模块实现 `renderAtlas(report)` 与 `atlasSummary(report)`，新增中英文词条。用同一结果绘制全库图、时间对照、解释和反例。
- [x] 运行 `npx vitest run tests/ui/atlas` 并检查窄屏、主题和锚点。

### D. 宿主边界和接入

- [x] 用 `tests/core/knowledge-atlas*.test.ts` 和 `tests/ui/knowledge-discovery*.test.ts` 验证无凭据不发、旧包拒绝、删改后撤下报告、证据不足不推断原因。
- [x] `src/core/knowledge-atlas.ts` 定义契约，`knowledge-atlas-result.ts` 校验结果。调整 `official-skills/knowledge-mining/`、`src/skills/analysis-*.ts` 与打包测试，声明 v2。
- [x] 在 `src/ui/chat/ChatView.svelte`、`src/ui/knowledge/launch.ts`、`task-host.ts` 和会话组件接入新路径。无目标也可运行，按次确认用途、范围、端点和预算。聊天结果保存在原会话内存，导出前重新验证。
- [x] 执行 `npx vitest run tests/core/knowledge tests/ui/knowledge tests/skills`，独立审查规范和代码，最后运行 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`。

## 自审

统计守恒与精读质量分开验收。已知风险包括大库峰值、旧包授权扩大、清理后迟到回调、把两期差异误判为因果、正文泄露到普通上下文。用合成数据和假模型验证协议，真实模型盲测、Obsidian 实机效果、合并与上架分别记账。

## 2026-12-28 首轮实施记录（试用修正前）

| 验证对象 | 结果 |
|---|---|
| 来源与趋势 | 合成 20,000 篇均进入统计分母。合并领域按每篇的有效块数、平均中心距离和固定编号重新判定主归属。模拟的带教资料从 22/200 变为 46/200，表中显示增加 12 个百分点 |
| 受限探索 | 64 簇、2,016 对候选、20 字区分词和两段各 480 字符的压力用例完成综合。先缩页，最紧时标记省略词列，保留全目录及分母。单独发送命令才可启动，带正文的命令保留草稿 |
| 现象与归因 | [端到端合成测试](../../../../tests/core/knowledge-end-to-end.test.ts)串联真实归类、模拟模型工具选择、逐字引文、报告和撤权。伪造引文被剔除，缺少独立来源不构成跨领域关系。截去否定词的片语不能作记录者解释 |
| 对话与留存 | 对已识别的追问只查本轮引文。显式保留出处后，以新会话存储实例验证读回。技能安装身份与任务授权代次分别校验。没有向远程模型发送测试资料 |
| 检查结果 | 50 个定向测试文件共 653 项通过。全量 409 个文件通过、7 个跳过，4,027 项通过、29 项跳过。类型检查 0 错误、9 条 Svelte 警告。Lint 通过。生产构建通过，7 条 Svelte 警告。构建依赖含新会话消息与报告，未引用旧选材组件 |
| 文档 | 用户指南中英文版、未发布变更记录、索引架构和官方技能说明已同步。README 与官网维持原状态 |

### 尚待验证

- 实际模型在相同预算下与固定配对方法盲测。核对小主题遗漏、关键关系误报和同一事件的转述。向量聚类、模板判断和事件识别都有误差，32 个单例槽轮换时可能错过间隔很远的重复信号。
- 在独立测试环境验证 Obsidian 中的真实响应时间、内存、停止和恢复体验。本轮使用合成数据、模拟模型和组件测试，没有访问实际笔记库。尚未合并、部署、上架或发布。

## 试用修正 · 对话和 HTML

- [x] 模型写作。先在 knowledge-explore、knowledge-atlas-result 和 atlas-report 测试验证不同材料能产生不同结构，模型伪造的引用与脚本不能进入可信输出。调整同名模块和官方技能，沿用预算及原句校验。以 `npx vitest run tests/core/knowledge-explore tests/core/knowledge-atlas-result tests/ui/atlas-report` 验证。
- [x] 消息顺序。先复现新会话按钮缺失与消息倒序。调整 ChatView、MessageList、SlashMenu 与气泡，让授权和结果占据发起时的位置。以 `npx vitest run tests/ui/chat tests/ui/knowledge-discovery` 验证。
- [x] 预览。为只读报告标签页先测按需打开、正文隔离和失效撤回，在 main 注册预览视图，DiscoveryMessage 只发出打开意图。以 `npx vitest run tests/ui/knowledge` 验证。
- [x] 聊天追问。去除关键词拼接，先测授权过期、跨会话、未选择不附带，再接入对话引用。复核前述边界，运行全量测试、类型检查、lint 和构建。

### 试用修正验证

- 在 JSDOM 中挂载聊天视图，验证技能选择只填入、授权前不发模型请求、自然语言保留原提问、同名普通技能隔离、新会话切换及消息顺序。关闭或撤权立即撤下待发报告引用，保留手写内容。
- 通过合成数据与模拟模型验证按需预览、HTML 导出、整句校验、缺少证据时退回统计。追问使用可见正文与报告序号，排除隐藏链接目标。数字与原句匹配只能初筛，不能证明语义、因果或实际收益成立。
- 全量测试 411 个文件通过、7 个跳过，4,088 项通过、29 项跳过。另启本地 ONNX 测试 2 项通过。类型检查 0 错误、9 条既有警告，lint 通过，构建通过并有 7 条警告。临时构建副本位于 Git 忽略的暂存目录，已从 lint 排除。
- 真实模型盲测、Obsidian 实机对照仍待验证。此次仅制作本地测试包，没有安装到日常库或发布。

## ADR-025 重构 · 分析方法与用量

- [x] 普通技能。先在聊天挂载测试和主循环测试复现命令拦截与激活中断，移除 ChatView、main、agent-loop 的专用转交和面板。核对自然语言、附件、禁用、会话和旧引用。
- [x] 通用工具。用合成数据测试 vector-tools 与 ToolRegistry 的快照、按需调用、分页、额度、取消和越权。主会话按轮绑定权限、当前索引和排除规则，复核原文，避免临时材料落入会话历史。
- [x] 输出。验证 knowledge-atlas-result 的 Markdown、数字、反例和引文核验。绑定本轮报告与原会话，点击链接后经 discovery-report-view 隔离显示。检查过期、伪造链接和并发使用。
- [x] 作者体验。官方包改成普通 SKILL.md 和方法参考。通过同一套通用工具验证其他名字的 Skill，更新用户指南、架构和未发布记录。
- [x] 自审和独立复核。检查实际调用链、隐私、预算及失效路径，运行 mock 测试、类型、lint 和构建。不要用真实库或本机推理验证。独立盲测与客户端试用另记。

### 验证记录

- 用合成数据和模拟模型串起另一项普通技能 `lesson-review`，检查概览、选样、跨簇近邻、原文、报告与链接。工具请求和问答指引共用一份清单。复核期间撤权会中止派发，异常参数和接口错误回显不进入诊断与历史。
- 用两份远端模型生成的合成材料分析稿回放引文和数字核验。改变一条记录后，模型区分了复制和有依据的借鉴，两稿各四处引文均可核对。这项回放只验证交付环节，不代表完整技能的发现质量。
- 排除集成测试和本机推理后，回归通过 4,126 项，跳过 27 项。清理旧任务入口后又跑了 108 项相关测试，均通过。类型检查 0 错误、9 条警告，lint 通过，生产构建通过并有 7 条警告。检查构建清单，7 项工具均在，旧面板、计价组件和独立任务未打入插件。离线验证官方技能测试包通过。
- 待验收项包括客户端实机操作和同等条件下的独立盲测。本轮没有安装到用户库、上架或发布。

## 2026-12-29 · 补齐覆盖与取证

大分片按窗口扫描并逐页读取，验证跨窗、乱序、文件变化与中止。模型可获得主要领域建议、按篇去重的标题词频和跨领域线索。报告核验区分引用、数字单位和图关系错误，接受合法千位分组。官方 Skill 保留分析方法，结果由对话模型组织。

插件回归、类型、lint 与构建通过。跳过本机模型推理。仍需在客户端验收下载后的技能与真实对话效果，尚未发布。

### 本地交付核对

本轮交付知识挖掘首版、普通对话工具、独立下载与报告链接。插件回归通过 4,149 项，跳过 30 项，未运行本机模型推理。类型检查、lint、生产构建与三件套检查通过。客户端实测和独立样本多模型盲测仍待验证，不计为已通过。
