# Ratel 笔记 Agent 能力决策记录

> 2026-12-18 · 决策范围：Ratel Vault 1.6.0 仓库工作副本（`trae/agent-73cfbcbddbf8b164`，HEAD `028314c`）· 只做决策分析，未改代码
> 输入：横向调研报告 `agent-capability-research.md`（下称〔报告〕）+ 本仓代码与 `docs/`
> 证据口径：〔报告 §x〕= 调研报告章节；〔代码〕= 本仓静态阅读（附路径与行号）；〔文档〕= 本仓 `docs/` 正文；〔外部〕= 2026-12-18 一手页面核对；〔推断〕= 由上述推导，未实测
> 边界：2.0 文档是草案，本记录不构成版本号、排期或发布承诺；涉及 UI/交互的下游实现仍需先出低保真原型给用户确认

---

## 0. 一页结论

**一句话：Ratel 下一阶段的真实瓶颈不是「缺 Agent 花活」，而是「写进去收不回来」和「真实材料读不进检索」。记忆治理是信任底线，不是差异化主线，不值得破例提前；Office 不进核心，但必须由内核给出派生文本契约。**

### 0.1 五个结论

| # | 结论 | 与报告的关系 |
|---|---|---|
| C1 | **写入侧先做「快照 + 撤销 + 写前 diff」，不进 Plan 模式。** 这是当前唯一会让用户「不敢授权」的硬阻塞 | 修正报告：报告把 Plan、审批、回滚打包成同一缺口（§0.1-2），实际审批能力已存在，只缺回滚 |
| C2 | **PDF 进核心（限定为文本 PDF 最小链路），Office 不进核心。** Office 由「内核派生文本契约 + 外部生产者（Skill/MCP）」承担 | 部分认同报告 M1，否决 §6 把 PDF/Office 合并为同一 P0 |
| C3 | **记忆治理不升级为 2.0 差异化主线**，只提前两件最小事：条目适用范围 + 「不冒充已核查」 | 否决报告 M4「必须有」，也否决「破例进当前批次」 |
| C4 | **现在三件事：评测基线、写入快照/撤销、PDF 文本切片。** 三者都不是「新功能」，是让后续每个决策可被证伪的基础设施 | 报告把评测放到 P2（§6），我认为应最先 |
| C5 | **不做：Office 内核解析器、Plan 独立模式、通用子代理、内置网页搜索、移动端、trace 平台。** 各给出替代方案，不让用户实际收益落空 | 否决报告 S1/S2/S8，认同 N1–N3 |

### 0.2 三批路线

| 批次 | 内容 | 为什么是这一批 |
|---|---|---|
| **现在**（本批次） | ① 笔记任务评测基线（20–30 样本）② 写入快照 + 会话内撤销 + 写前 diff ③ PDF 文本最小链路（读/原词/按页回原件/变更失效） | ①②是「敢用」的前提，③是 2.0 已确认 A 包的最小可验证切片〔文档：[roadmap 2.0](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L21)〕。三项互不抢同一模块（评测=工程侧、快照=写入侧、PDF=提取/索引侧），可并行 |
| **下一步** | ④ 派生文本契约 + 一个外部生产者验证（PPTX）⑤ 记忆条目 scope + 不冒充已核查 ⑥ 会话内容搜索 ⑦ Skill 中文发现（E1）⑧ 回答层「覆盖与盲区」说明 ⑨ 选中文本→聊天的轻量行内入口 | ④依赖③确立的派生文本形状；⑤⑥⑦⑧是低成本高感知；⑨只做复用输入框的最小形态 |
| **暂不做** | Office 内核解析器、Plan 独立模式、通用子代理、内置网页搜索、移动端、音视频/播客/图像生成、多人协作与企业权限、云端自主代理、完整记忆四维治理、trace/评测平台、成本金额面板 | 与本地优先、无服务端、单机 Obsidian、`isDesktopOnly` 一致〔代码：[manifest.json](file:///workspace/obsidian-ratel-tgzsev18/manifest.json)〕；替代方案见 §4 |

---

## 1. 事实抽查（先砍掉错的，再决策）

### 1.1 四项关停/更名事实

| 事实 | 一手核对结果（2026-12-18） | 判定 | 对决策的影响 |
|---|---|---|---|
| Mem 2026-12-18 起只读 | 官网公告页明列：2026-11-16 宣布；**2026-12-18 笔记变只读**（可读可导出，不可新建/编辑）；**2027-01-15 停止访问**；提供导出到 Apple Notes / Notion / Google Docs / Obsidian〔外部：[get.mem.ai](https://get.mem.ai/)〕 | **属实** | 今天是只读生效首日，迁移窗口实际只剩到 2027-01-15。这不是能力决策依据，但是"本地 Markdown 资产保全"叙事的最强外部证据〔报告 §8 用它支撑该结论，成立〕 |
| Roo Code 2026-05-15 关停 | 文档首页横幅："The Roo Code Extension was shut down on May 15th"，并指向社区 fork ZooCode 与 Cline；页面 "Last updated on May 15, 2026"〔外部：[docs.roocode.com](https://docs.roocode.com/)〕 | **属实**（横幅未写年份，年份由页面更新日期推断〔推断〕） | 结论不变：不要把关键能力押在单一第三方插件〔报告 §8〕。但注意这是 **VS Code 扩展**，与 Obsidian 插件生态不是同一风险面，不宜直接类比 |
| NotebookLM 更名 Gemini Notebook | Google 官方博客 2026-07-16 公告更名；产品页 FAQ 确认"2026 年 7 月起 NotebookLM 更名为 Gemini Notebook，既有笔记本权限不受影响"〔外部：[blog.google](https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/)、[notebooklm.google](https://notebooklm.google/)〕 | **属实**，报告写"2026-07 更名"正确 | 报告 §9 的来源 URL 用 `notebook.google`，实际索引页是 `notebooklm.google`（旧链接重定向）。属引用瑕疵，不影响结论 |
| Copilot for Obsidian V4 | README 明示 "Copilot V4 brings OpenCode, Claude Code, and Codex into Obsidian"；FAQ 明示 "Agent is a desktop feature because its backends run local processes. Quick Chat, custom Commands, and Quick Ask remain available on mobile"；BYOK 密钥存 Obsidian Keychain 而非 `data.json`〔外部：[README](https://github.com/logancyang/obsidian-copilot)〕 | **属实** | 成立，且它是最强竞品这一判断成立 |

**需要修正报告的两处竞品表述**（影响 Plan 决策）：

1. 报告 §3.3 说 Copilot V4 有 "Safe 逐次批准、Plan 先出计划、Auto 按规则放行"。一手文档更精确：权限档**按后端能力裁剪**——OpenCode（官方推荐默认）只支持 Safe/Auto，**Plan 只有 Claude 支持**，Codex 经适配器提供；"Allow always" 仅在宿主 CLI 能落规则时出现〔外部：[agent-mode-and-tools.md](https://github.com/logancyang/obsidian-copilot/blob/master/docs/agent-mode-and-tools.md)〕。
2. 因此「Plan 是行业基线」不成立，更准确的判断是：**Plan 是宿主 CLI 的能力，不是可移植的产品能力**；而"写入可回滚"才是所有后端都得自己做的事。这直接支撑 C1。

### 1.2 报告对 Ratel 自身的三处偏差（必须修正，否则优先级会算错）

| 报告断言 | 本仓事实 | 判定 | 影响 |
|---|---|---|---|
| 「审批 ◐：工具权限门 + trust/confirm；**无 Safe/Plan/Auto 三档与规则编辑**」〔报告 §4.3〕 | 已有三档 `'safe' \| 'auto' \| 'danger'`（[tool-permissions.ts#L14](file:///workspace/obsidian-ratel-tgzsev18/src/core/tool-permissions.ts#L14)）、破坏性工具白名单（#L24）、确认结果含"仅本次/本会话/拒绝"（#L46）、设置页有逐工具 allow/ask/deny 规则页（[tool-permissions-setting-page.ts](file:///workspace/obsidian-ratel-tgzsev18/src/ui/settings/tool-permissions-setting-page.ts)） | **报告错误**（把已有能力记为缺失） | 审批不是缺口，**只有 Plan 档与回滚缺口**。"审批 + 回滚 + Plan"打包成 P0 会误导排期 |
| 「来源锚点 ◐：`[n]` 可点、可打开笔记；**无块级定位**」〔报告 §4.3〕 | 检索结果**已带块偏移** `chunkIndex` / `startOffset`，且仅在新鲜度 `verified` 时才下发（[search-vault.ts#L17-L18](file:///workspace/obsidian-ratel-tgzsev18/src/tools/search-vault.ts#L17-L18)、#L90）；但引用点击只做 `onOpenPath`（[MarkdownView.svelte#L96-L99](file:///workspace/obsidian-ratel-tgzsev18/src/ui/components/MarkdownView.svelte#L96-L99)） | **半错**：有块级数据，无块级跳转 | 块级锚点的成本被报告高估（不是重建索引，是补跳转与降级）；真正的缺口在办公材料的页/区域锚点 |
| 「回滚 ○：仅 `restore_backup` 恢复插件生态，笔记写入无检查点」〔报告 §4.3〕 | 属实：`restore_backup` 依赖生态变更日志（[restore-backup.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/restore-backup.ts)、[ecosystem-backup.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/ecosystem-backup.ts)），写入工具无快照 | **属实，且是本轮最重要缺口** | 支撑 C1 |

另外两项报告未提、但会改变方案的既存能力：

- **笔记级 AGENTS.md 约束链已存在**：库根与目录的 `AGENTS.md` 按目录链注入、单文件 8 KiB、链上限 16 KiB（[note-agents.ts#L12-L14](file:///workspace/obsidian-ratel-tgzsev18/src/tools/note-agents.ts#L12-L14)），写/删 AGENTS.md 单独确认（[tool-permissions.ts#L106](file:///workspace/obsidian-ratel-tgzsev18/src/core/tool-permissions.ts#L106)）。这是"用户显式确认、带作用域"的既有约定通道——记忆治理不应另造一套。
- **goal 已有作用域授权**：`write_note/edit_note/append_note` × 路径 glob 的 grant（[goal-grant.ts#L16](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-grant.ts#L16)）与完成谓词、轮次、预算、阻塞原因（[goal-store.ts#L25-L44](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-store.ts#L25-L44)）。这说明"授权"已产品化，"回退"没有——正是 C1 的判断依据。

---

## 2. 逐项挑战报告结论

### 2.1 Office 是否进核心？PDF 怎么判？

**结论：PDF 进核心；Office 不进核心，但内核必须提供「派生文本契约」。用户此前"用 Skill 格式契约解决 Office"的倾向方向对，但不能只靠 Skill 落地。**

按格式拆开判：

| 格式 | 判据 | 决定 |
|---|---|---|
| 文本 PDF | ①用户真实材料的主载体；②宿主自带渲染与解析入口，可复用而不新增引擎（[technology-options.md#L13](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L13)）；③位置锚点天然是"页"，可核查性最高；④Skill 做不到（脚本是受控 JS、无法读二进制、无法写索引） | **进核心**，限"读 + 原词 + 语义 + 按页打开 + 变更失效 + 覆盖说明"，明确不做 OCR/扫描件/复杂表格 |
| PPTX / DOCX / XLSX | ①解析器不轻：`officeParser` 的包声明含 PDF.js、Tesseract.js，标准浏览器用法还会从 CDN 取 PDF Worker（[technology-options.md#L77](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L77)）；②主包已 9,659,493 B≈9.21 MiB，且**已超 Sync Standard 单文件 5 MB**（[release-evidence-2026-11-10.md#L19](file:///workspace/obsidian-ratel-tgzsev18/docs/contributing/release-evidence-2026-11-10.md#L19)、#L26）；③2.0 已明确"不承诺替代完整 Office / 任意格式完整理解"（[PRD 2.0 §7](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L151)） | **不进核心**，走外部生产者 |

**但对用户既有倾向的一处纠正（重要）**：产品底线要求"Office 正文原词可查"（[material-access.md「检索能力分层」](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/material-access.md)）。而 Skill 脚本运行在一次性受控沙箱、无 Python、无通用命令执行，**也不能写索引**——「安装 Python Skill ≠ 获得 Python 能力」〔文档：[technology-options.md#L31](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L31)〕。所以"纯 Skill 方案"只能做**转换**，不能做**可检索**。

因此内核需要的最小物不是解析器，而是一份**派生文本契约**：统一表达「原件身份 + 原件版本 + 派生文本 + 位置（页/幻灯片/工作表区域/段落）+ 覆盖与盲区状态」，任何 Skill/MCP 生产者按契约投递，由内核落盘、入索引、写状态。这样：内核不背解析器体积与保真承诺，用户仍得到"可查、可看、可回溯"。

**成本提示（报告低估的部分）**：真正的成本不在解析，而在**派生内容与索引的一致性**——原件变更、派生重建、旧文本不得冒充当前内容、范围收回要同时作用于派生内容与在途任务。这是 2.0 明确要求"契约先于实现"的固化边界〔文档：[roadmap 2.0 §「阶段固化」](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L76)〕。一次性把契约定错，PPTX/Word/Excel 三个包都要返工。

### 2.2 Plan 模式 vs 写入 diff/undo：哪个先做？

**结论：diff/undo 先做，且现在就做；Plan 不立项。**

四条依据，前两条是否决报告、后两条是本仓事实：

1. **Plan 不是可移植基线**（见 §1.1 修正）：最贴近的竞品把 Plan 交给宿主 CLI，官方推荐的 OpenCode 后端根本没有 Plan。把它当作"笔记 Agent 必须有"的能力，会为一个"自家模型未必遵守"的交互付全额成本。
2. **Plan 降概率，undo 降损失**：走偏是概率问题，写坏是不可逆问题。对"授权批量改写"这个决策而言，用户卡的是后者。报告自己在 M3 也写了"没有回滚，用户不会授权批量改写"〔报告 §7.1-M3〕。
3. **Ratel 的授权已产品化，回退没有**：goal grant 已能按工具 × glob 授权（[goal-grant.ts#L16](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-grant.ts#L16)），但四个写工具（`write_note` / `edit_note` / `append_note` / `apply_patch`）无快照。授权与回退不对称，是当前最尖锐的结构问题。
4. **Plan 与 goal 语义重叠**：goal 已有完成谓词、轮次、预算、阻塞原因、进度（[goal-store.ts#L25-L44](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-store.ts#L25-L44)）。再造一个 Plan 状态会产生"两套计划"，且必然要回答"Plan 完成但 goal 未完成算谁"——这是自找的复杂度。

**Plan 的正确落点是 goal 的步骤清单**，不是新模式：把 completionCriteria 展开成可勾选步骤，配写前 diff，用户确认后按 grant 执行。等 diff/undo 与 goal 都稳定后再评估是否值得显式化。

**最小可做（避免做成 checkpoint 平台）**：写前把目标文件快照到插件目录（会话隔离）、仅文件级、只保留最近 N 次、带总大小上限；撤销即写回并触发一次索引核验；开关可关，关掉等于当前行为。

### 2.3 记忆治理是否应提前，成为 2.0 差异化主线？

**结论：不应成为主线，也不值得破例进当前批次。但必须提前两件最小事，否则会持续损害信任。**

先把"差异化"和"信任底线"分开：

| 判断 | 依据 |
|---|---|
| 记忆治理**不是**竞争差异点 | 外部普遍做得更浅：Claude Code 的 auto memory 只是"记住 + 可审计"，Copilot Memory 仍是 preview〔报告 §2.1/§4.1〕。没有一家把"确认状态/失效图谱"做成卖点，说明它不构成选择理由 |
| 但它**是**信任底线 | 2.0 自己写明"旧条目不能自动视为已核查知识"〔文档：[PRD 2.0 §9](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L182)〕；当前记忆只有 `memory_type` / `updated`（[memory-store.ts#L447-L448](file:///workspace/obsidian-ratel-tgzsev18/src/core/memory-store.ts#L447-L448)）与条目的 `source: user\|model`（[remember.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/remember.ts)），无确认、无适用范围、无失效 |
| 全量四维治理的成本接近一个交付包 | 需要新数据模型（来源/确认/适用/替代/失效）+ 迁移（旧条目必须保留"未知"而不是批量补成"已确认"）+ UI（确认入口、失效提示）+ 与 AGENTS.md、goal、索引变更的边界划分。2.0 路线也把它排除在当前批次之外〔文档：[roadmap 2.0 §1](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L11)〕 |
| Ratel 已有两条"显式约定"通道，可先复用 | 目录级 `AGENTS.md` 约束链（作用域天然明确、作者是用户、写入需确认）〔代码：[note-agents.ts#L12-L14](file:///workspace/obsidian-ratel-tgzsev18/src/tools/note-agents.ts#L12-L14)〕；goal 的完成谓词与授权 glob。这两者已经是"有来源、有范围、有确认"的知识形态 |

**决定（下一步，不现在）**：
- 记忆条目增加**适用范围**（全局 / 目录 / 项目），注入时按当前任务路径裁剪——复用 AGENTS.md 的作用域语义，不新造概念；
- 注入时**如实标注来源与时间**，模型来源条目不得被表述为"用户已确认"；原件变更只提示"可能影响"，不自动改写或自动失效〔与 2.0 REQ-2-KE-001 一致〕。

**破例条件（写清楚，避免将来靠感觉争）**：A 包（PDF + 派生文本）落地并建立评测基线后，若"引用了旧材料/已否定结论"进入失败类型 Top 2，或用户明确提出"我确认过的结论不能被后续对话悄悄改掉"，则把治理升级为独立主线并单列 spec。**在此之前不破例。**

### 2.4 外部网页检索、会话搜索、子代理、移动端、可观测/评测

| 能力 | 判定 | 最小可做 | 理由（关键证据） |
|---|---|---|---|
| 外部网页检索 | **不做内置** | 替代：剪藏到 Markdown（Web Clipper）+ 已配置 MCP 搜索服务器 | 无服务端 + BYO 模型 + 无遥测，任何内置搜索都要新增外发目的地并如实说明；MCP 已能承担〔代码：[mcp-host.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/mcp-host.ts)；文档：[trust.md「最小披露」](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/trust.md)〕。内置抓取还会引入站点抓取、正文抽取与引用可信度三个新问题，收益/成本不划算 |
| 会话内容搜索 | **做（下一步）** | 对本地会话文件做标题 + 全文的子串搜索，不做向量 | 会话是本地 JSON 文件（[session-file-store.ts](file:///workspace/obsidian-ratel-tgzsev18/src/adapters/session-file-store.ts)），零依赖、零外发、纯前端；当前只能按列表打开〔报告 §0.1-4〕。成本低、感知强 |
| 通用子代理 | **不做** | 替代：多查询检索 + 上下文预算/压缩 + topK 调节 | 已有 85% 压缩、PTL 重试、上下文预算与 microcompact〔报告 §5.1；代码：[context-manager.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/context-manager.ts)、[compact-overflow-retry.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/compact-overflow-retry.ts)〕；只读检索子代理要新增执行路径、事件流、权限继承与可见性（[trust.md「Skill、MCP 与 Subagent 继承当前会话数据范围」](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/trust.md)），在压缩机制尚未被证明不够用之前不立项 |
| 移动端 | **不做** | 替代：桌面完成重任务；移动端只读浏览（Obsidian 原生） | `isDesktopOnly: true`〔代码：[manifest.json](file:///workspace/obsidian-ratel-tgzsev18/manifest.json)〕，依赖 Node `fs`、Worker/ONNX 与本地索引；且主包 9.21 MiB **已超 Sync Standard 5 MB**，即便只为「同步到移动端只读」也不成立（[release-evidence-2026-11-10.md#L26](file:///workspace/obsidian-ratel-tgzsev18/docs/contributing/release-evidence-2026-11-10.md#L26)）。对外不得宣称"已适配 Sync" |
| 可观测/评测 | **拆开：评测做最小，trace 平台不做** | 20–30 个虚构/脱敏任务 + 4 个指标（依据正确率、引用可打开率、平均步数、失败类型分布），跑在 Sandbox | 2.0 验收原则已要求"用样本比较体验"〔文档：[PRD 2.0 §8](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L160)〕，路线也要求"从 A 起记录基线与性能"〔文档：[roadmap 2.0](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L56)〕。这不是新需求，是把已写下的验收落地。trace 导出/成本金额属于工程平台，当前没人用它做决策 |

---

## 3. 能力决策表

> 决定：**做（现在）** / **做（下一步）** / **不做** / **不做，给替代**。证据列只放能复核的锚点。

| 能力 | 决定 | 理由 | 证据 | 成本 / 风险 | 依赖 | 成功信号 |
|---|---|---|---|---|---|---|
| 笔记任务评测基线 | 做（现在） | 没有基线，PDF 与撤销都无法证明"变好" | 〔文档〕PRD 2.0 §8；roadmap L56 | 低（样本 + 脚本，不进 CI 门禁）／样本过拟合、维护惰性 | 无 | 20 问中"依据正确"可复现；失败类型可归因 |
| 写入快照 + 会话内撤销 | 做（现在） | 授权已产品化、回退缺失，是最尖锐的不对称 | 〔代码〕goal-grant L16、restore-backup 仅生态 | 中（写入路径横切 4 个工具 + 索引核验）／磁盘增长、撤销后索引不一致、与 Sync 的目录冲突需确认 | 写入工具接口统一 | 3 文件改写一次撤销后正文与检索一致；grant 使用率上升 |
| 写前 diff 预览（含部分采用） | 做（现在，第二步） | `apply_patch` 已是 hunk 级，预览成本低；先预览后部分采用，直接降低误改 | 〔代码〕[apply-patch.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/apply-patch.ts) | 中低（UI 为主）／diff 渲染与长文性能 | 快照可回退作为兜底 | 用户在多文件改写时选择"部分采用"而非全拒 |
| PDF 文本最小链路 | 做（现在） | 真实材料主载体；宿主可复用解析；Skill 无法替代 | 〔文档〕roadmap A 包；technology-options L13；〔报告〕§6 P0 | 高（派生文本层是最大架构成本）／拖累索引可靠性、页定位不准 | 二进制只读端口（[vault.ts#L54](file:///workspace/obsidian-ratel-tgzsev18/src/ports/vault.ts#L54) 目前仅字符串读） | 3 份 PDF：原词命中、按页打开、变更后状态正确 |
| 派生文本契约 | 做（下一步，先于 B/C 包） | 内核不背解析器，但必须定义身份/版本/位置/覆盖 | 〔文档〕roadmap「契约先于实现」；material-access 检索分层 | 中高（契约一旦错，三格式返工）／外部生产者质量不可控 | PDF 切片确立位置模型 | 一个外部转换器产出的 PPTX 文本可被原词命中并回原件 |
| 记忆条目 scope + 不冒充已核查 | 做（下一步） | 信任底线，非差异点；复用 AGENTS.md 作用域而非另造 | 〔代码〕memory-store L447、remember、note-agents L12；〔文档〕PRD §9 | 中（模型 + 注入裁剪 + 迁移保留未知）／迁移误标为"已确认" | AGENTS.md 作用域语义 | 注入时可见来源与时间；原件变更只提示不改写 |
| 会话内容搜索 | 做（下一步） | 本地文件、零依赖、零外发 | 〔代码〕session-file-store | 低／大量会话的性能 | 无 | 能在 50+ 会话中按内容定位并跳回 |
| Skill 中文发现（E1） | 做（下一步） | 现存实现自述空格分词、中文整句命中率低 | 〔代码〕[skill-activator.ts#L54-L56](file:///workspace/obsidian-ratel-tgzsev18/src/skills/skill-activator.ts#L54-L56) | 低中／改了排序可能影响既有偏好 | E1 已排期 | 50+ Skill 下中文任务命中正确 Skill 的样本通过 |
| 回答层覆盖与盲区说明 | 做（下一步） | "没搜到"必须可解释，否则来源可信度受损 | 〔文档〕knowledge-discovery §2；〔报告〕§5.2 | 低（提示与状态拼装）／措辞负担 | 索引覆盖状态已有 | 排除目录/未处理文件在回答中可见 |
| 选中文本→聊天（轻量行内） | 做（下一步，最小形态） | 笔记场景高频入口，但先复用输入框，不做独立行内编辑器 | 〔报告〕§7.2 S5 | 低／与聊天上下文边界 | 无 | 命令面板可把选区带入对话并被使用 |
| Office 内核解析器 | **不做**（给替代） | 解析器重、主包已超 5 MB、保真承诺无法兑现 | 〔文档〕technology-options L77、PRD §7 L151 | 若做：包体 + 三格式保真 + 维护 | 派生文本契约 | —（以契约成功信号替代） |
| Plan 独立模式 | **不做**（给替代） | 竞品靠宿主 CLI 且非全后端可用；与 goal 双轨 | 〔外部〕agent-mode-and-tools.md；〔代码〕goal-store | 若做：新状态机 + 双轨解释成本 | diff/undo、goal 稳定 | —（goal 步骤清单验收替代） |
| 通用子代理 | **不做**（给替代） | 压缩与预算已覆盖当前痛点；新增权限与可见性面 | 〔代码〕context-manager、compact-overflow-retry；〔文档〕trust.md | 若做：执行路径 + 事件流 + 权限继承 | 上下文失败证据 | — |
| 内置网页搜索 | **不做**（给替代） | 新增外发目的地与抓取质量问题；MCP 已可承担 | 〔代码〕mcp-host；〔文档〕trust.md | 若做：外发申报、robots、引用可信 | 网络边界裁定 | — |
| 移动端 | **不做**（给替代） | 桌面依赖 + 已超 Sync 5 MB | 〔代码〕manifest.json；〔文档〕release-evidence L26 | 若做：架构级重写 | Obsidian 移动 API 与索引方案 | — |
| 完整记忆四维治理 | **不做（暂缓）**，给破例条件 | 非差异点；成本接近交付包；先复用显式约定 | 〔文档〕roadmap L11；PRD §9 | 若提前：模型 + UI + 迁移 | 评测基线的失败分布 | 破例条件见 §2.3 |
| trace/评测平台、成本金额 | **不做** | 当前无决策消费者；token 用量已可见 | 〔报告〕§5.3 | 低优先，可后补 | 无 | — |
| 音视频/播客/图像、协作、云端代理 | **不做** | 与本地优先、无服务端、单机 Obsidian 冲突 | 〔报告〕§0.3 N1–N3 | — | 出现付费团队共库需求 | — |

---

## 4. 不做的替代方案（保证用户收益不落空）

| 不做 | 替代方案 | 用户实际得到什么 | 代价 / 诚实说明 |
|---|---|---|---|
| Office 解析器进核心 | 内核「派生文本契约」+ 外部生产者（Skill / MarkItDown MCP 等）+ 生态预览插件看原件 | PPTX/DOCX/XLSX 正文可原词查、可语义召回、可回原件 | 首次需要配置一次转换来源；"装上就能读"不成立，必须如实说明；转换质量由所选生产者决定，内核只保证身份/版本/覆盖如实 |
| Plan 模式 | goal 的完成谓词展开为步骤清单 + 写前 diff + grant 授权 | 长任务先对齐步骤、可逐步确认 | 计划由模型写在目标里，不是强制的独立阶段；不保证模型每步严格遵守 |
| 通用子代理 | 多查询检索 + 上下文预算 + 压缩/PTL 重试 + topK | 读多篇笔记对比时不撑爆上下文 | 主 transcript 仍会变大；超出预算时依赖压缩，极端长任务仍可能截断 |
| 内置网页搜索 | 剪藏到 Markdown（Web Clipper 生态）+ 用户自配搜索 MCP | 当天读到的材料能进库、能检索、能引用 | 多一步剪藏动作；MCP 搜索是用户显式授权的第三方外发，需在界面说明目的地 |
| 移动端 | 桌面完成重任务；移动端只读用 Obsidian 原生 | 移动端仍能读笔记与已生成成果 | 插件本身不可移动使用；主包超 Sync 5 MB，不能宣称同步链路可用 |
| 完整记忆治理 | 记忆 scope 标注 + 来源/时间可见 + AGENTS.md 约定 + 原件变更提示 | 不会把模型猜测当用户确认；旧结论不会被静默改写 | 没有"确认/失效"图谱，用户仍需自己判断旧结论是否适用 |
| trace 平台 / 成本金额 | token 用量 + 诊断页 + 一次性评测样本表 | 能看到每轮消耗与失败类型 | 没有按任务回放与金额折算 |

---

## 5. 风险、回滚点与重新评估信号

### 5.1 风险与回滚点

| # | 风险 | 触发迹象 | 回滚点 |
|---|---|---|---|
| R1 | 派生文本层拖累已有索引可靠性（当前是团队最硬的工程资产） | 索引失败率上升、增量变慢、旧文本冒充当前内容 | 派生内容独立命名空间 + 单一开关；关闭即退回 Markdown-only，不迁移历史数据 |
| R2 | 快照占磁盘 / 与同步冲突 | 大库频繁写入后插件目录膨胀、Sync 报冲突 | 仅保留会话内最近 N 次 + 总大小上限 + 开关；目录排除同步 |
| R3 | 撤销后索引与正文不一致 | 撤销成功但检索仍返回旧内容 | 撤销即触发一次增量核验；失败时把状态标为"待核对"，不静默成功 |
| R4 | 主包继续增大，Sync 安装彻底不可用 | 构建产物增量超预期 | 新增依赖前先测增量与是否可外部化；文档继续如实写"超 5 MB" |
| R5 | 2.0 草案被读者当成承诺 | 对外材料出现版本/日期承诺 | 本记录与任何下游 spec 必须沿用"草案、不构成承诺"表述 |
| R6 | Office 外部生产者装不上/装不对 | 用户按推荐配置后仍不可检索 | 首装失败保护 + 明确降级（"未处理/部分覆盖"），不把失败显示为成功 |
| R7 | 评测集变成形式 | 样本长期不更新、指标无人看 | 样本与实现分离存放；每个交付包必须引用基线对比 |

### 5.2 重新评估信号（出现才改变结论）

| 决策 | 重新评估信号 |
|---|---|
| 记忆治理降级（C3） | "引用旧材料/已否定结论"进入失败类型 Top 2；或用户明确要求"确认过的结论不能被悄悄改掉" |
| Plan 不立项（C1） | 评测显示长任务失败主要来自"方向走偏"而非"写坏"；且 goal 步骤清单已被实际使用 |
| 子代理不做 | 上下文截断成为失败主因（评测可见"依据在库内但未进入上下文"） |
| Office 不进核心（C2） | 用户明确要求"不装任何东西就能读 Office"并接受包体与保真代价；或宿主角提供多格式提取 API |
| 内置网页检索不做 | 大量任务因"材料在库外"失败，且 MCP 配置门槛被证明是主要障碍 |
| 移动端不做 | 出现付费的移动端重度使用诉求，且 Obsidian 移动端开放所需 API |

---

## 6. 需要用户拍板的三个问题

**Q1（Office 交付形态）** 接受"Office 由外部生产者转换、首次需配置一次"的路径，还是要求"装上就能读 PPTX/DOCX/XLSX"？
- 选前者：内核只做派生文本契约，包体与保真压力可控（本记录推荐）。
- 选后者：必须接受主包继续增大、三格式保真承诺与维护成本，并重估 2.0 B/C 包。
- 这直接决定 §3 中"派生文本契约"与"Office 内核解析器"哪一行进入路线。

**Q2（撤销范围）** 写入回滚只做"会话内最近 N 次、文件级"，还是要"跨会话持久检查点 / 命名快照"？
- 只有前者：成本可控，覆盖"刚刚改坏了"这一最高频场景（本记录推荐）。
- 要后者：磁盘、同步、清理策略与 UI 都要重算，接近一个独立交付包。

**Q3（记忆治理边界）** 允许只做"适用范围 + 不冒充已核查"，把"确认状态/失效图谱"推到 2.0 之后吗？
- 允许：2.0 的差异化叙事应改为"来源可信 + 材料可用 + 写入可回退"（本记录推荐）。
- 不允许：需单列治理 spec，并明确它挤占 A 包资源；同时要回答"旧条目如何迁移而不被误标为已确认"。

---

## 7. 证据索引

**报告**：`/trae/shared/agv2_e2e086255327e9d59630e29ccb9838aefc0f9302/agent-capability-research/agent-capability-research.md`（§0.1 差距、§3.3 竞品、§4.3 Ratel 矩阵、§6 差距清单、§7 建议、§8 风险）

**代码**（工作副本 `/workspace/obsidian-ratel-tgzsev18`）
- [tool-permissions.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/tool-permissions.ts#L14)（三档 + 破坏性白名单 + 会话授权）
- [tool-permissions-setting-page.ts](file:///workspace/obsidian-ratel-tgzsev18/src/ui/settings/tool-permissions-setting-page.ts)（规则页）
- [goal-grant.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-grant.ts#L16)、[goal-store.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-store.ts#L25)
- [search-vault.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/search-vault.ts#L17)、[MarkdownView.svelte](file:///workspace/obsidian-ratel-tgzsev18/src/ui/components/MarkdownView.svelte#L96)
- [memory-store.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/memory-store.ts#L447)、[remember.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/remember.ts)、[note-agents.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/note-agents.ts#L12)
- [skill-activator.ts](file:///workspace/obsidian-ratel-tgzsev18/src/skills/skill-activator.ts#L54)、[vault.ts](file:///workspace/obsidian-ratel-tgzsev18/src/ports/vault.ts#L54)、[manifest.json](file:///workspace/obsidian-ratel-tgzsev18/manifest.json)
- 写入路径：[write-note.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/write-note.ts)、[edit-note.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/edit-note.ts)、[apply-patch.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/apply-patch.ts)、[restore-backup.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/restore-backup.ts)

**文档**
- [roadmap/2.0.md](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L11)（当前批次排除项、A 包、阶段固化、基线记录）
- [prd/2.0/README.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L136)（§6 未分册目标、§7 范围取舍、§9 缺口）
- [prd/2.0/capabilities/material-access.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/material-access.md)（检索能力分层、原件查看）
- [prd/2.0/capabilities/knowledge-discovery.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/knowledge-discovery.md)（来源核查、覆盖说明）
- [research/2.0/technology-options.md](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L13)（PDF 宿主复用、officeParser 包重、Python Skill 边界）
- [contributing/release-evidence-2026-11-10.md](file:///workspace/obsidian-ratel-tgzsev18/docs/contributing/release-evidence-2026-11-10.md#L11)（包体裁定、9.21 MiB、Sync 5 MB 表述）
- [prd/trust.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/trust.md)（最小披露、子代理继承范围）

**外部（2026-12-18 访问）**
- Mem 关停公告：https://get.mem.ai/
- Roo Code 文档：https://docs.roocode.com/
- Gemini Notebook 更名公告：https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/
- Copilot for Obsidian README：https://github.com/logancyang/obsidian-copilot
- Copilot 权限档与 Plan 后端差异：https://github.com/logancyang/obsidian-copilot/blob/master/docs/agent-mode-and-tools.md
