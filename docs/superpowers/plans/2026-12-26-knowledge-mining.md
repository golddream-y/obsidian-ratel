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
- [ ] 实机交互、大库整机资源预算、独立盲测及不同对话模型的证据质量仍待验证。跨记录的关系版本、纠正后的关联推断撤回和跨事件领域模型仍待实现。本计划保持执行中。

**预览安全要求** 访问已有预览库前先核实目录和可恢复的独立副本。帮助菜单的「打开沙盒仓库」可能重置原路径，不可用于进入已有库。此次操作曾造成原预览库重置，已停止在原库验证。后续交互验证只使用可丢弃的独立测试数据，不能把自动测试通过视为宿主验收通过。
