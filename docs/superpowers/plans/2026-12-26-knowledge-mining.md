# KM-04 知识发现实施计划

> 关联 [S-KM-04](../specs/2026-12-26-knowledge-mining-design.md) 与 [需求](../../prd/2.0/capabilities/knowledge-mining.md)。用户已要求开新分支实施。基线 `4f12836`，分支 `feat/knowledge-mining`，尚无正式 Issue。

**目标** 让用户在 Obsidian 主动发起本地知识梳理，找到有依据的关系，对照与纠正实践，选择是否交给模型分析或带入任务。只用预览库的获准材料和合成样本验证。

**架构** 索引会话控制只读页，独立分析 Worker 处理向量与候选。宿主负责权限、版本、模型授权、缓存和 Svelte 界面。文件变更先失效，按完成记录复用。失效来源禁止继续展示或发送。

**技术栈** TypeScript、现有 Vectra 分片、Blob Web Worker、Svelte 5、Vitest、esbuild。无新增服务和原生模块。

## 文件结构与任务清单

### 任务 1 · 接通从已提交索引到用户可核对发现的完整路径

- [x] **只读页。** 在 `tests/worker/knowledge-index.test.ts` 先断言同次提交恰好读一次、越权为零、换代或修改时旧页失效。执行 `npm test -- tests/worker/knowledge-index.test.ts` 先见失败。在 `src/adapters/vector-vectra.ts`、`vector-vectra-sharded.ts` 和 `src/worker/index-runtime-{session,client,protocol}.ts` 增加分片游标和 RPC，禁止为每个文件复制整个分片。重新运行获得通过。

```ts
const cursor = await client.openAnalysis(sources)
try {
  for (;;) {
    const page = await client.pageAnalysis(cursor)
    await consume(page.rows)
    if (page.done) break
  }
} finally {
  await client.closeAnalysis(cursor)
}
```

- [x] **主题和候选。** `tests/core/knowledge-mining.test.ts` 先用同源、双主题、异域核验、相反顺序四类反例验证。实现 `src/core/knowledge-mining.ts` 与 `src/worker/knowledge-worker.ts`，在 `esbuild.config.mjs` 内联 Worker。以 `expect(new Set(topic.paths).size).toBe(topic.paths.length)` 核对去重，`expect(links.some(link => link.kind === 'practice')).toBe(true)` 核对跨域路径。运行 `npm test -- tests/core/knowledge-mining.test.ts`。
- [x] **授权、缓存和证据。** 在 `tests/core/knowledge-session.test.ts` 覆盖过期、撤权、取消、模型拒答、片段伪造、重复与角色纠正。实现 `src/core/knowledge-session.ts` 及独立的模型和存储边界。每次使用证据须满足 `allowed(path) && currentHash === source.inputHash`。合成模型返回不含原句时 `expect(facts).toHaveLength(0)`。运行 `npm test -- tests/core/knowledge-session.test.ts`。
- [x] **宿主交互。** 在 `src/main.ts` 仅装配，`src/ui/knowledge/` 承载范围、进度、对照、核验、复制与复用。注册命令和侧栏入口。双语字符串分别置于 `src/i18n/zh.ts` 与 `en.ts`。用组件或装配测试确认默认不发请求、点击取消后旧回包不覆盖新状态、确认前不写文件。

### 任务 2 · 对照原文时分别复核每条判断

- [x] **定位与隔离。** 先在 `tests/core/knowledge-actions.test.ts` 覆盖同句多动作、调换对照顺序、重复返回与文件变更。运行 `npm test -- tests/core/knowledge-actions.test.ts` 观察失败，再在 `src/core/knowledge-session.ts` 和 `src/ui/knowledge/controller.ts` 用已复核的文件版本、位置、原句、动作与判断类型定位。仅持久化标识摘要和用户操作，不保存原句，保留整组判断的读取兼容性。
- [x] **逐项复核。** 在 `tests/ui/knowledge-panel.test.ts` 验证 `reviewFact(fact, review)` 的确认、纠正、拒绝和撤销，先看失败，再在 `src/ui/knowledge/` 和双语词表接通。只有明确点击才把自己写的纠正加入草稿。检查重新分析、撤权、清空、写入失败和取消，不自动发送、不改原笔记。
- [x] **回归。** 只用合成材料和临时目录，验证持久化、批量读取、撤权清理及没有新增模型请求。核对双语指南和未发布变更，执行规范与质量复核、类型检查、静态检查、全量测试和构建。

### 任务 3 · 对照不同笔记中的做法并复核关系

- [x] **发现做法。** 先在 `tests/core/knowledge-practice.test.ts` 验证同类动作、相反顺序、否定、预期、复制件与无关材料。将 `src/core/knowledge-mining.ts` 的规则提取到 `knowledge-practice.ts`，抽样和手工对照分别用 `practiceLinks` 和 `practicePairs`，共用原句匹配规则。只从用户选中的片段提取原句与位置，保留匹配所用的块定位。运行 `npm test -- tests/core/knowledge-mining.test.ts tests/core/knowledge-practice.test.ts`。
- [x] **关系版本。** 在 `tests/core/knowledge-relations.test.ts` 和 `tests/core/knowledge-storage.test.ts` 先测调换来源、不同对照组、原文更新、撤权、拒绝、撤销和支持原句被纠正。由 `src/core/knowledge-relations.ts`、`src/adapters/knowledge-storage.ts` 及 `src/ui/knowledge/controller.ts` 将关系判断与证据版本绑定，保存事实修订时在同一次替换中撤回依赖旧判断的关系。历史文字不自动带入新版本。
- [x] **核对与复用。** `tests/ui/knowledge-panel.test.ts` 用模拟交互先测无模型也可对照，逐条看两处依据，确认、纠正、拒绝、撤销和显式追加。接入 `src/ui/knowledge/` 与中英文词表。默认不外发，不自动填入复用内容。来源或权限失效时清空。
- [x] **回归与检查。** 运行定向测试、类型检查、静态检查、全量测试、构建和独立规范与质量审查。用合成资料核对命中与错配，仅记录可复现的测试结果。更新已有指南、架构说明和未发布记录。

### 任务 4 · 让不同主题的原文形成可核对、可保留的发现

修订基线 `7aea396`。沿用现有索引、单次模型授权和本地决定文件。下面各步按同一条端到端流程实施，先以虚构材料写失败测试，复现后实现并回归。

- [x] **选材。** 在 `tests/core/knowledge-mining.test.ts` 构造跨主题、冷门、重复和小库输入。在 `src/core/knowledge-mining.ts` 为每份起始笔记试验 4 个语义、2 个跨主题、2 个探索名额，保留片段偏移。检查总量、去重、换组与无新增模型调用。
- [x] **模型响应。** 在 `tests/core/knowledge-proposals.test.ts` 覆盖设计中的学习示例、无关系、旧响应、无效 ID、断流、重复证据和反向依赖。在 `src/core/knowledge-evidence.ts` 与 `src/core/knowledge-proposals.ts` 共用一次请求，规范化事实和关系。单条定位失败只隐藏相关判断。
- [x] **保留与撤回。** 在 `tests/core/knowledge-discoveries.test.ts` 中用临时目录复现重开、撤权、修订、同义改写及方向变化。通过 `src/core/knowledge-discoveries.ts`、`src/adapters/knowledge-storage.ts` 和 `src/ui/knowledge/controller.ts` 绑定来源摘要、证据、方向和主张。拒绝不因改写失效，确认不跨主张继承。只在用户保留后写入发现。
- [x] **用户操作。** `src/ui/knowledge/actions.ts` 和 `KnowledgeModal.ts` 注入读写。用 `tests/ui/knowledge-panel.test.ts` 验证 `KnowledgePanel.svelte` 与双语词表中的知识全景、发现、知识模型、来源和逐条复核。未经用户选择不自动写入笔记或对话。
- [x] **检查。** 运行 `npm test -- tests/core/knowledge- tests/worker/knowledge- tests/ui/knowledge-panel.test.ts`，再执行独立规范、质量复核和全量检查。核对中英文指南、未发布记录与索引架构。区分合成回归、独立盲测和实机测量。

```ts
// 以设计第 4.1 节的两份材料为例，用户选择前后各检查一次。
const [proposal] = actions.discoveries();
expect(await actions.knowledge()).toHaveLength(0);
await actions.reviewDiscovery(proposal!, {kind:'confirmed'});
expect(await actions.knowledge()).toHaveLength(1);
```

### 验证与自审

- [x] 独立按规范、代码质量两轮审查。执行 `npm run typecheck` 对比基线、`npm run lint`、`npm test`、`npm run build`，检查构建只交付原三件套。
- [x] 用预览库 Markdown 本地运行。只报告汇总计数，不把原文、路径、衍生内容写入仓库。确认可用数量、真实模型或现有向量、单文件变化、无新增模型网络开销。保留独立盲测、大库性能与宿主交互实测的真实状态。
- [x] 复查 `git diff --check`、文档与项目进度。禁止操作日常库、公开发布、自动合并。

### 实施记录与待验收项

- [x] 接入命令、侧栏、独立分析线程、分片只读协议和手工对照。模型按次授权，用户可保留判断、预览出处、创建笔记或带入草稿。已补中英文用户指南、未发布记录和索引架构说明，README 不变。
- [x] 以独立索引副本进行本地验证。108 份来源，按内容去重后 107 份，共 1,107 块，读取 13 页，产生 8 个主题、512 条语义候选。抽样读取 64 篇、核对 108 个片段，定位不符 0 次，做法候选 0 条。此次结果不能证明实践发现的有效性。重启分析线程复用 107 份，合成更改单篇后复用 106 份。没有使用远程模型。
- [x] 规范和质量审查后补上跨次授权范围校验、损坏判断记录的隔离、范围外修改的处理和多篇中文对照预算。完成组件、协议和工作线程的合成用例验证。
- [x] 完成逐条复核。用合成原句复现同句多动作、跨组误用、撤销、临时文件写入期间撤权等情况。独立规范与质量复核后，纠正文字按对照组版本分别保存，在正式替换前复查磁盘规则。整组判断和单项决定保留独立的清除方式。
- [x] 单独测量分析引擎。在 Node 中按每页 128 块输入 3,000 份合成来源的 62,000 个 512 维向量，单次得到 9,000 个代表、64 个主题和 512 对候选。取样与分析合计约 3.87 秒，进程峰值常驻内存相对起始值增加约 76.6 MiB。同一引擎再次准备时没有缺项，改动一个来源后仅缺该来源。结果未计入宿主、索引枚举、跨线程传输和磁盘缓存，不能据此认定达到整机预算。
- [x] 在本地对照两处原句的先后顺序。核验、备份和试点配合定日期、发布、升级、迁移或推广等节点生成候选。合并同一来源对的多种理由。只有用户主动追加才复用顺序说明或纠正。对照组和逐条关系都按全文版本读取，旧版整组文字仅供手动展开查看。
- [x] 使用[既有实验的 16 条虚构正文](../../research/2.0/2026-12-26-knowledge-mining-embedding-probe.md)，按字母作为路径、正文作为唯一片段、起点设为 0 调用 `practiceLinks`。得到 4 对同序（A/B、A/H、B/E、E/H）和 3 对反序（D/E、A/D、B/D），未选中否定句 C。先让未展示的来源参与配对后，入驻记录 H 不再被前四篇占满名额。样本参与过规则设计，不能据此估算真实准确率。
- [x] 规范与质量复查后，补测片段外的正文变化、排除规则读取失败、快速重开时清理与保存并发、词内的“前后”和重复句掩盖冲突。只在合成材料与临时目录中验证，未打开已有库。知识梳理定向测试 146 项通过。默认测试 3,636 项通过、27 项跳过，类型检查、静态检查和生产构建通过。Svelte 检查与构建分别保留 9 条和 7 条既有警告。
- [x] 使用本地 BGE 模型复测 24 篇虚构笔记。沿用上述 16 篇，另加阅读、面试、试读、产品试用及 4 篇干扰材料，每篇取一个带标题的块。共得到 5 个主题、192 对候选。阅读与面试、试读与产品试用分别排在各自起始笔记的向量近邻第 3 和第 4 位，都进入候选。上线与门店筹备（A/E）未配对。面试练习最相似的笔记只讲面试地点。候选包含误配，这一批测试不能证明跨主题选材优于纯向量。
- [x] 使用虚构资料、临时目录和模拟对话服务串联面板、控制器与本地存储。确认一条关系，重新打开面板，回查原文、预览两处引用并移除关系。全程只有首次分析调用一次模拟服务。复核后补测同句不同动作、方向反转、条件与结果互换、无索引时回查非首段、单篇超限与暂时不可读。
- [x] 任务 4 通过独立规范与质量复核。知识梳理定向测试 181 项通过，默认测试 3,671 项通过、27 项跳过。类型检查、静态检查和生产构建通过，Svelte 检查与构建分别保留 9 条和 7 条既有警告。本轮没有打开用户库或调用远端对话模型。
- [ ] 仍需独立盲测、实机交互、大库整机资源预算与不同对话模型的证据质量验证。知识模型目前展示用户已确认或已纠正的直接联系。跨事件归并和多步推断的依赖管理仍待实现。本计划保持执行中。

**预览安全要求** 访问已有预览库前先核实目录和可恢复的独立副本。帮助菜单的「打开沙盒仓库」可能重置原路径，不可用于进入已有库。此次操作曾造成原预览库重置，已停止在原库验证。后续交互验证只使用可丢弃的独立测试数据，不能把自动测试通过视为宿主验收通过。
