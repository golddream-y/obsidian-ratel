# P-KM-04-SKILL · 官方技能拆包和知识挖掘接入

> 2026-12-27 · [S-KM-04-SKILL](../specs/2026-12-27-knowledge-mining-skill-design.md) · [KM-04](../../prd/2.0/capabilities/knowledge-mining.md) · [项目草稿](https://github.com/users/golddream-y/projects/1?pane=issue&itemId=357469102) · 尚无正式 Issue。沿用 `feat/knowledge-mining`，基线 `ccfb56d`。

## 目标、架构和技术栈

让三个官方技能可以分别打包、在隔离目录中安装。用户单装知识挖掘后可以在本地选材、预览一组问题和证据，按授权分析、核对并带回草稿。用 TypeScript、Svelte 5、Node.js、现有安装器、分析线程和 Vitest。复用原索引、面板与单次模型请求。

保留日记内置副本。真实上架、并存期结束和移除内置版本按[分发方案](../../prd/2.0/capabilities/skill-ecosystem.md)分别验收。原 [P-KM-04](2026-12-26-knowledge-mining.md) 的盲测、真机及多模型结论独立记录。第二层向量、批处理和项目级月度额度方案沿用原设计的评审边界。

## 文件结构与任务清单

A、B、C 可以并行，D 使用三者的接口，E、F 在临时环境验证全过程。各项先写失败用例并执行，再实现最小变更、复跑和审查。并行工作按文件隔离，集成后按逻辑提交。

### A · 三份独立技能包

- [x] `tests/skills/official-packages.test.ts` 先验证仅安装知识挖掘即可读取对照问题、两个日记包各自独立。缺包时失败。
- [x] 在 `official-skills/` 和 `scripts/pack-official-skills.mjs` 组织官方包，复用日记原件，校验 `SKILL.md` 与 `references/analysis.md`，不发布。用 `npm test -- tests/skills/official-packages` 验证真实压缩包、模拟下载和落盘。

### B · 有效来源与回滚

- [x] 在 `tests/skills/analysis-entry.test.ts`、商店测试中覆盖来源覆盖、禁用、元数据缺失、版本不足、文件改动和离线回滚。
- [x] `src/skills/analysis-entry.ts` 提供 `resolveKnowledgeEntry(registry, installer, appVersion)`。在 `src/skills/store/` 保持原始摘要和版本绑定。用 `npm test -- tests/skills` 验证仅有效安装可取得 `identity` 和 `questions`。

### C · 聊天本地交接

- [x] 在 `tests/core/` 用同一批次前后夹带工具、重复激活、普通技能及无回调的对照用例验证 `src/core/agent-loop.ts`。
- [x] 在工具派发前匹配宿主回调，逐项记录未执行，结束当前轮，不轮询面板。用 `npm test -- tests/core/agent-loop` 核实无额外模型调用或工具副作用。

### D · 本地入口、预览和费用

- [x] 在 `tests/core/knowledge-*.test.ts`、`tests/ui/knowledge-panel.test.ts` 验证失效入口、改版、预算和无额外调用。
- [x] 接入 `src/main.ts`、`src/ui/chat/ChatView.svelte`、`src/ui/knowledge/` 和 `src/core/knowledge-evidence.ts`。本地命令在聊天派发前分流。对照问题计入请求，发送前重新核对授权和额度，语言键进入 `src/i18n/{zh,en}.ts`。

### E · 证据与复用

- [x] 验证来源变化和会话切换后草稿不越界，复用 `src/core/session-run-registry.ts` 与现有来源检查。不把无关用户文字和可撤回的证据混成同一个字符串。
- [ ] 用独立样本核对跨主题候选、原句、纠正与计数。分开记录当前单组能力、事件级关系图及跨场景复用的实际覆盖。运行 `npm test -- tests/core/knowledge tests/ui/knowledge`。

### F · 验证与自审

- [x] 检查规格覆盖，再独立检查代码质量，发现失败用例先补测。运行 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`，核对本地包、构建结果和变更文件。
- [x] 对照官方商店空清单、缺模型、旧插件以及用户停用情形。禁止把模拟下载当作上架、把手选当作自动发现、把本地回归当作独立盲测。测试不操作用户库或已有 Obsidian 数据。

## 2026-12-27 实施记录和自审

### 本地验证

- `npm test -- --maxWorkers=5` 通过 3,780 项，按配置跳过 28 项。另启用真实本地向量模型，与聊天、限流和引用回归合跑 75 项全部通过，部分与默认套件重叠。未连接真实聊天服务。
- `npm run lint`、`npm run typecheck` 和 `npm run build` 均通过。类型检查保留 9 条既有 Svelte 警告，构建报告 7 条警告。已核对变更中的相对链接与空商店清单。
- **分发。** [打包说明](../../../official-skills/README.md)和[脚本](../../../scripts/pack-official-skills.mjs)从唯一原件打出三个独立的 `1.0.0-beta.1` 包。两次打包逐字节相同，已核对 SHA-512、正文、模板、问题、许可及无脚本、无运行依赖。宿主版本 `2.0.0-test.1` 只用于隔离测试。仓库当前插件为 1.7.0，商店清单为空。两个日记技能继续内置，配置技能留在插件内。
- **安装到复核。** [单包测试](../../../tests/skills/official-packages.test.ts)使用真实压缩包、模拟注册表和独立临时目录。仅安装知识挖掘后手选官网两段材料，通过模拟聊天接口分析一次，按原句确认关系并在重开后回查。停用后再次派发被拦截。[入口测试](../../../tests/skills/analysis-entry.test.ts)覆盖版本、同名覆盖、停启、升级和回滚，回滚不得把改过的文件重新认作官方原件。
- **自动选材。** 运行 `RATEL_ONNX=1 npm test -- tests/adapters/knowledge-discovery-offline.test.ts`。用[24 篇合成材料](../../../tests/adapters/knowledge-discovery-offline.test.ts)在本地切块和推理，得到 192 对候选。产品上线复盘与门店筹备纪要在整份列表中排第 74。选定上线复盘后，[合并两个方向的候选](../../../src/core/knowledge-neighbors.ts)使门店纪要排第 4。回归只要求出现在首批 8 项内。起点由用户选定，未预选另一篇。这一组样例不能推算一般召回率或替代盲测。
- **模型与费用。** [单组控制器](../../../src/ui/knowledge/controller.ts)核对实际片段、问题、模型路由、上下文和[面板额度](../../../src/core/knowledge-budget.ts)。模拟请求验证超限拦截、用量不明时保留预留量、撤权及迟到回复。金额来自用户输入的单价，关闭面板即重置。
- **关系权重。** [关系图](../../../src/core/knowledge-graph.ts)把已核对实施事件中的概念覆盖与关系的支持、反例、冲突、未提及分开显示。五次实践样例覆盖同一事件的副本和矛盾证据。事件身份与实施状态由用户核对。实践统计只在当前视图保留，逐条证据和关系的本地保存另行处理。

### 并行审查后的修正

- 复现了二进制下载时误读 JSON、文件头脚本解析、回滚原件摘要变化等问题。安装和读取共用声明与文件校验。
- 本地命令先于聊天压缩和排队处理。自然语言交接先检查整批工具，阻止同批读写和后续追问。普通同名技能仍走通常的激活流程。
- 首次派发前撤权时，正文和图片曾随下一轮历史发出。现使用临时出站副本，失败时保留待核对原稿。空会话的排队条目可以切回。已派发后仅阻止后续请求，保留已发历史。携带引用的调用关闭自动重试、通道回退和溢出重发。见[两轮对话回归](../../../tests/core/agent-loop.test.ts)、[会话调度](../../../tests/core/session-run-registry.test.ts)及[限流测试](../../../tests/settings-adapter.test.ts)。
- 已同步[用户指南](../../user-guide.md)、[未发布记录](../../../CHANGELOG.md)与[索引架构](../../architecture/rag/vector-index.md)。官网和主 README 保持规划中状态。

### 未完成的验收

- 仍需在独立测试环境中验证 Obsidian 宿主、真实端点和实际商店下载。正式上架前需确定首个兼容版本，并核对根目录 LICENSE 的 Apache-2.0 与 package.json 的 MIT 声明差异。未改版本、公开清单或内置日记。
- 独立盲测、跨月复用同一实践及角色纠正尚未验收。当前没有跨场景共享的事件台账、项目月度额度或第二层向量。上述能力分别沿用 S-KM-04 及其原计划的评审边界。
