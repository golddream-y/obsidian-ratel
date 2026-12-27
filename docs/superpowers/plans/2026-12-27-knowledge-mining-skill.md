# P-KM-04-SKILL · 官方技能拆包和知识挖掘接入

> 2026-12-27 · [S-KM-04-SKILL](../specs/2026-12-27-knowledge-mining-skill-design.md) · [KM-04](../../prd/2.0/capabilities/knowledge-mining.md) · [项目草稿](https://github.com/users/golddream-y/projects/1?pane=issue&itemId=357469102) · 尚无正式 Issue。沿用 `feat/knowledge-mining`，基线 `ccfb56d`。

## 目标、架构和技术栈

让三个官方技能可以分别打包、在隔离目录中安装。用户单装知识挖掘后可以在本地选材、预览一组问题和证据，按授权分析、核对并带回草稿。用 TypeScript、Svelte 5、Node.js、现有安装器、分析线程和 Vitest。复用原索引、面板与单次模型请求。

保留日记内置副本。真实上架、并存期结束和移除内置版本按[分发方案](../../prd/2.0/capabilities/skill-ecosystem.md)分别验收。原 [P-KM-04](2026-12-26-knowledge-mining.md) 的盲测、真机及多模型结论独立记录。第二层向量、批处理和项目级月度额度方案沿用原设计的评审边界。

## 文件结构与任务清单

A、B、C 可以并行，D 使用三者的接口，E、F 在临时环境验证全过程。各项先写失败用例并执行，再实现最小变更、复跑和审查。并行工作按文件隔离，集成后按逻辑提交。

### A · 三份独立技能包

- [ ] `tests/skills/official-packages.test.ts` 先验证仅安装知识挖掘即可读取对照问题、两个日记包各自独立。缺包时失败。
- [ ] 在 `official-skills/` 和 `scripts/pack-official-skills.mjs` 组织官方包，复用日记原件，校验 `SKILL.md` 与 `references/analysis.md`，不发布。用 `npm test -- tests/skills/official-packages` 验证真实压缩包、模拟下载和落盘。

### B · 有效来源与回滚

- [ ] 在 `tests/skills/analysis-entry.test.ts`、商店测试中覆盖来源覆盖、禁用、元数据缺失、版本不足、文件改动和离线回滚。
- [ ] `src/skills/analysis-entry.ts` 提供 `resolveKnowledgeEntry(registry, installer, appVersion)`。在 `src/skills/store/` 保持原始摘要和版本绑定。用 `npm test -- tests/skills` 验证仅有效安装可取得 `identity` 和 `questions`。

### C · 聊天本地交接

- [ ] 在 `tests/core/` 用同一批次前后夹带工具、重复激活、普通技能及无回调的对照用例验证 `src/core/agent-loop.ts`。
- [ ] 在工具派发前匹配宿主回调，逐项记录未执行，结束当前轮，不轮询面板。用 `npm test -- tests/core/agent-loop` 核实无额外模型调用或工具副作用。

### D · 本地入口、预览和费用

- [ ] 在 `tests/core/knowledge-*.test.ts`、`tests/ui/knowledge-panel.test.ts` 验证失效入口、改版、预算和无额外调用。
- [ ] 接入 `src/main.ts`、`src/ui/chat/ChatView.svelte`、`src/ui/knowledge/` 和 `src/core/knowledge-evidence.ts`。本地命令在聊天派发前分流。对照问题计入请求，发送前重新核对授权和额度，语言键进入 `src/i18n/{zh,en}.ts`。

### E · 证据与复用

- [ ] 验证来源变化和会话切换后草稿不越界，复用 `src/core/session-run-registry.ts` 与现有来源检查。不把无关用户文字和可撤回的证据混成同一个字符串。
- [ ] 用独立样本核对跨主题候选、原句、纠正与计数。分开记录当前单组能力、事件级关系图及跨场景复用的实际覆盖。运行 `npm test -- tests/core/knowledge tests/ui/knowledge`。

### F · 验证与自审

- [ ] 检查规格覆盖，再独立检查代码质量，发现失败用例先补测。运行 `npm run typecheck`、`npm run lint`、`npm test`、`npm run build`，核对本地包、构建结果和变更文件。
- [ ] 对照官方商店空清单、缺模型、旧插件以及用户停用情形。禁止把模拟下载当作上架、把手选当作自动发现、把本地回归当作独立盲测。测试不操作用户库或已有 Obsidian 数据。
