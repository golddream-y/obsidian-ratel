# Ratel 笔记 Agent 能力决策记录（v2）

> **文档性质（2026-12-19 标注）：分析稿。** 三批路线与各项结论**未获用户批准**，不作为设计依据；不改变 2.0 草案 / roadmap / PRD / 整体设计，也不作为对外表述的依据。
>
> 2026-12-19 修订 · 决策范围：Ratel Vault 1.6.0 仓库工作副本（`trae/agent-73cfbcbddbf8b164`，HEAD `028314c`）· 只做决策分析，未改代码与文档
> v1：2026-12-18（Office 进「派生文本契约 + 外部生产者」路线）；v2 依据用户 challenge 修订范围口径，变更点见 §0.3 与附录 A
> 输入：横向调研报告 `agent-capability-research.md`（下称〔报告〕）+ 本仓代码与 `docs/`
> 证据口径：〔报告 §x〕= 调研报告章节；〔代码〕= 本仓静态阅读（附路径与行号）；〔文档〕= 本仓 `docs/` 正文；〔外部〕= 一手页面核对；〔推断〕= 由上述推导，未实测
> 边界：2.0 文档是草案，本记录不构成版本号、排期或发布承诺；涉及 UI/交互的下游实现仍需先出低保真原型给用户确认

---

## 0. 一页结论

**一句话：Ratel 只对宿主能打开、能定位的材料负责——Markdown（块级）、PDF（页/选区）、图片与 Canvas。Office 不进内核、不进索引、不做派生文本契约，只保留「导入时转成 Markdown/PDF」和「交给系统应用打开」两个边界。下一阶段的硬阻塞仍是「写进去收不回来」，其次是「PDF 真实材料读不进检索」。**

### 0.1 五个结论

| # | 结论 | 与 v1 / 报告的关系 |
|---|---|---|
| C1 | **写入侧先做「快照 + 撤销 + 写前 diff」，不进 Plan 模式。** 这是当前唯一会让用户「不敢授权」的硬阻塞 | 与 v1 一致；仍修正报告把 Plan/审批/回滚打包为同一缺口（§0.1-2） |
| C2 | **材料侧只做「宿主原生材料可用性」：Markdown 块级 + 文本 PDF + 图片/Canvas 打开与引用。Office 不做内核解析、不做索引、不做派生文本契约** | **v1 → v2 实质变更**：v1 让内核提供通用派生文本契约并接 PPTX 外部生产者，v2 全部撤回 |
| C3 | **记忆治理不升级为 2.0 差异化主线**，只提前两件最小事：条目适用范围 + 「不冒充已核查」 | 与 v1 一致；叙事从「材料可用」收窄为「宿主原生材料可用」 |
| C4 | **现在三件事：评测基线、写入快照/撤销、PDF 文本切片**（与 v1 相同，不变） | 与 v1 一致 |
| C5 | **不做：Office 内核解析与索引、通用派生文本契约、Plan 独立模式、通用子代理、内置网页搜索、移动端、trace 平台** | v2 新增「不做派生文本契约」「不承诺装上就能读 Office」 |

### 0.2 三批路线（未获用户批准，不作为设计依据）

> 以下批次顺序、范围与取舍均为分析建议，**未获用户批准**。不得据此拆 spec、排期、对外表述或修改任何设计文档；范围决定仍以用户确认为准。

| 批次 | 内容 | 为什么是这一批 |
|---|---|---|
| **现在**（本批次，与 v1 相同） | ① 笔记任务评测基线（20–30 样本，覆盖范围 = Markdown + PDF）② 写入快照 + 会话内撤销 + 写前 diff ③ PDF 文本最小链路（读/原词/按页回原件/变更失效） | ①②是「敢用」的前提，③是 2.0 已确认 A 包的最小可验证切片〔文档：[roadmap 2.0](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L21)〕。三项分属工程侧、写入侧、提取/索引侧，互不抢同一模块，可并行 |
| **下一步**（已按 challenge 调整） | ④ 记忆条目 scope + 不冒充已核查 ⑤ 会话内容搜索 ⑥ Skill 中文发现（E1）⑦ 回答层「覆盖与盲区」说明 + Markdown 块级引用跳转（数据已有，补跳转与降级）⑧ 选中文本→聊天的轻量行内入口 ⑨ **（可选）Office 导入转换 Skill 验证** | ⑨替代 v1 的「派生文本契约 + PPTX 外部生产者」：只在导入时把 Office 转成 Markdown/PDF，产物进入宿主原生链路；**不承诺装上就能读**，验证不通过即维持「不支持」 |
| **暂不做** | Office 内核解析/索引/派生文本契约、Office 原文检索、Plan 独立模式、通用子代理、内置网页搜索、移动端、音视频/播客/图像生成、多人协作与企业权限、云端自主代理、完整记忆四维治理、trace/评测平台、成本金额面板 | 与本地优先、无服务端、单机 Obsidian、`isDesktopOnly`〔代码：[manifest.json](file:///workspace/obsidian-ratel-tgzsev18/manifest.json)〕一致；替代方案见 §5 |

### 0.3 相对 v1 的变更点

| ID | 变更 | 类型 | 原因 | 影响章节 |
|---|---|---|---|---|
| D-01 | 材料口径从「多格式材料接入」降级为「宿主原生材料的可用性」 | 范围修正 | 宿主不能原生渲染 Office 时，插件内解析只能做到「文本可搜、位置不可核」，与产品「不编造精确位置、跳转不支持时如实降级」的主张冲突〔文档：[material-access.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/material-access.md)〕 | §1、§3.1 |
| D-02 | Office：删去内核解析、索引、派生文本契约 | 删除 | 同上；且解析器重、主包已 9.21 MiB 超 Sync 5 MB〔文档：[release-evidence](file:///workspace/obsidian-ratel-tgzsev18/docs/contributing/release-evidence-2026-11-10.md#L19)〕 | §1.3、§4 |
| D-03 | Office 只保留两个边界：导入时转 Markdown/PDF；交系统应用打开 | 新增约束 | 把格式问题前置到入库阶段，检索链路只处理宿主原生格式 | §1.3、§5 |
| D-04 | 删除「派生文本契约」这一通用抽象；PDF 文本缓存降为 PDF 专属内部实现，不外化为公共契约 | 删除 + 收敛 | 不为单一格式抽通用契约；v1 的契约会把 2.0 的固化边界押在宿主不支持的格式上 | §3.1、§4 |
| D-05 | 下一步拿掉「派生文本契约 + PPTX 外部生产者验证」，改为「（可选）Office 导入转换 Skill 验证」 | 替换 | 保留用户「材料能参与工作」的收益路径，但不承诺覆盖 | §0.2、§4 |
| D-06 | Q1「Office 交付形态」结案：默认不做核心，转为重新评估信号 | 决策关闭 | 用户裁定 | §7 |
| D-07 | 风险 R1 由「派生文本层」改为「PDF 文本缓存」；新增 R8「文档承诺漂移」 | 修订 | 2.0 草案仍写 PPTX/Excel/Word 接入，需同步收窄，否则形成事实上承诺 | §6.1 |
| D-08 | 评测基线的覆盖口径明确为 Markdown + PDF，Office 不计入「未覆盖」失败 | 补充 | 避免用新口径之外的格式判失败，污染基线 | §4、§6 |

**明确不变（用户要求整批保留）**：评测基线、写入快照/会话内撤销/写前 diff、PDF 文本最小链路；以及 v1 的 Plan 不立项、记忆治理不升级、会话搜索/Skill 中文发现/覆盖说明/轻量行内入口、网页检索/子代理/移动端/trace 不做。

---

## 1. 范围口径修正：只对宿主能打开、能定位的格式负责

### 1.1 责任边界

| 格式 | 宿主能原生打开 | 宿主能定位到段/页 | Ratel 负责什么 | Ratel 明确不负责 |
|---|---|---|---|---|
| Markdown | 是 | 是（检索结果已带 `chunkIndex` / `startOffset`，仅在新鲜度 `verified` 时下发〔代码：[search-vault.ts#L17-L18](file:///workspace/obsidian-ratel-tgzsev18/src/tools/search-vault.ts#L17-L18)、#L90〕） | 原词 + 语义检索、块级引用、回写与撤销 | 图谱分析、结构重写、自动重组全库 |
| PDF（文本型） | 是（宿主内置 PDF 查看，优先复用〔文档：[technology-options.md#L138](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L138)〕） | 页可打开；**程序化页定位需实测**，宿主入口返回 `any`，不能假定版本与能力〔文档：[technology-options.md#L24](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L24)〕 | 文本可读、原词可查、按页回原件（不可跳转时如实降级为「打开文件 + 页号」）、变更失效 | OCR、扫描件、图表理解、可靠区域坐标、PDF 编辑 |
| 图片 | 是 | 否 | 作为附件参与对话（vision 能力已有〔代码：[attachment-store.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/attachment-store.ts)〕）、可打开 | 图像内容检索、OCR |
| Canvas | 是 | 否 | 可打开、可引用 | 解析节点/布局、Canvas 内容检索 |
| Office（PPTX/DOCX/XLSX） | **否**（需第三方预览插件或系统应用） | 否 | 仅两个边界，见 §1.3 | 内核解析、索引、派生文本契约、保真定位、单元格/幻灯片级引用 |

二进制不参与索引是既有事实，不是新增限制：库内 png/pdf 等若被当笔记 chunk+embed 会长期卡在排队〔代码：[path-safety.ts#L181](file:///workspace/obsidian-ratel-tgzsev18/src/utils/path-safety.ts#L181)〕。

### 1.2 为什么这是对调研的修正，不是新增范围

报告把「多格式材料接入与统一检索」列为差距第 1 位，并把「PDF/Office」合并为 P0〔报告 §0.1-1、§6 第一行〕。按宿主能力口径，这条判断有三处不成立：

1. **前提不成立**：报告的前提是「用户必须在 Ratel 内检索 Office」。但宿主不能原生渲染 Office，插件内解析只能给「文本命中 + 路径」，给不了可核查的页/幻灯片/单元格跳转。2.0 自己写明「不编造精确位置；跳转不支持时明确降级」〔文档：[material-access.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/material-access.md)〕——内建 Office 解析换来的是**半可核查**，与「来源可信」这条主线相反。
2. **收益可由前置转换覆盖**：用户在导入时把 Office 转成 Markdown/PDF，产物是宿主原生格式，块级/页级定位、索引、引用、撤销全部复用现有链路。同样解决「材料能参与工作」，但不在检索期承担不可核查的格式。
3. **成本与承诺不匹配**：`officeParser` 的包声明含 PDF.js、Tesseract.js，标准浏览器用法还会从 CDN 取 PDF Worker〔文档：[technology-options.md#L77](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L77)〕；主包已 9,659,493 B（≈9.21 MiB）且已超 Sync Standard 单文件 5 MB〔文档：[release-evidence-2026-11-10.md#L19](file:///workspace/obsidian-ratel-tgzsev18/docs/contributing/release-evidence-2026-11-10.md#L19)、#L26〕。为三种宿主打不开的格式扩包体、背保真承诺，收益与代价倒挂。

因此本记录不是「少做功能」，而是**把不可核查的格式挡在主路径外**，并把调研的「多格式接入」改判为「宿主原生材料可用性」。同时修正报告 §7.1-M1 的合并写法：PDF 保留（文本 PDF 最小链路），Office 删除。

### 1.3 Office 的两个边界（其余一律不做）

| 边界 | 触发 | 谁来做 | 产物 | 明确不承诺 |
|---|---|---|---|---|
| B1 导入时转换 | 用户主动导入 Office 文件 | Skill / 外部工具（如 MarkItDown 类转换器、Office 转 PDF 的本地工具） | **Markdown 或 PDF**，落在库内，此后走宿主原生链路 | 不保证格式保真；不保证图表/公式/批注；失败要显式报「未转换」，不得显示成功 |
| B2 交给系统应用打开 | 用户在结果里点原件 | 宿主 + 操作系统 | 外部应用打开 | 无页/区域回跳；不进入检索与引用 |

不做的清单（同样重要）：内核 Office 解析器、Office 正文索引、派生文本契约、幻灯片/单元格级引用、Office 内容摘要与问答、"Ratel 支持 Office" 这类表述。

### 1.4 与 2.0 草案文档的冲突（文档待办，不在本记录实施）

本口径与 2.0 草案正文存在直接冲突，必须记录，否则会变成事实上的对外承诺：

| 待办 | 冲突位置 | 需要改成 | 影响 |
|---|---|---|---|
| T1 | [roadmap 2.0 交付包 B/C](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L21)（PPTX 接入、Excel 与 Word 接入） | 降为「导入转换可选项验证」，不再作为接入交付包 | 四阶段推进顺序需重排；A 之后的阶段出口重写 |
| T2 | [material-access.md「检索能力分层」](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/material-access.md)（「文字可提取：笔记、文本 PDF、**Office 正文**」） | 删除 Office 正文，改为「Office 仅在导入转换为 Markdown/PDF 后可查」 | 能力分册的底线表述 |
| T3 | [PRD 2.0 §6 分册覆盖](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L136) | 同步收窄覆盖与故事映射 | 26 个故事中 **US-2-003（PPTX）、US-2-009（Excel）、US-2-010（Word）退出当前候选**；US-2-001/002 与共用故事 004–008 保留 |

以上均为草案，修订需用户确认后由文档负责人执行（见 §7-Q3）。

---

## 2. 事实抽查（v1 结论复核，未变）

### 2.1 四项关停/更名事实

| 事实 | 一手核对结果（2026-12-18 访问） | 判定 | 对决策的影响 |
|---|---|---|---|
| Mem 2026-12-18 起只读 | 官网明列：2026-11-16 宣布；2026-12-18 笔记只读（可读可导出）；2027-01-15 停止访问；可导出到 Obsidian 等〔外部：[get.mem.ai](https://get.mem.ai/)〕 | **属实** | 迁移窗口只剩到 2027-01-15，是「本地 Markdown 资产保全」叙事的最强外部证据〔报告 §8〕 |
| Roo Code 2026-05-15 关停 | 文档横幅：「The Roo Code Extension was shut down on May 15th」，指向 ZooCode 与 Cline；页面更新日 2026-05-15〔外部：[docs.roocode.com](https://docs.roocode.com/)〕 | **属实**（横幅未写年份，年份由更新日推断〔推断〕） | 不要把关键能力押在单一第三方插件；但它是 VS Code 扩展，与 Obsidian 插件不是同一风险面 |
| NotebookLM 更名 Gemini Notebook | 官方博客 2026-07-16 公告；产品页 FAQ 确认 2026 年 7 月起更名、既有笔记本权限不受影响〔外部：[blog.google](https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/)、[notebooklm.google](https://notebooklm.google/)〕 | **属实** | 报告 §9 的来源 URL 应为 `notebooklm.google`（旧链接重定向）；属引用瑕疵 |
| Copilot for Obsidian V4 | README：V4 把 OpenCode / Claude Code / Codex 装进 Obsidian；FAQ：Agent 为桌面能力、移动端仅 Quick Chat/Commands/Quick Ask；BYOK 密钥存 Keychain 而非 `data.json`〔外部：[README](https://github.com/logancyang/obsidian-copilot)〕 | **属实** | 最强竞品判断成立 |

**修正报告的两处竞品表述**：权限档按后端裁剪——官方推荐的 OpenCode 只支持 Safe/Auto，**Plan 仅 Claude 支持**，Codex 经适配器提供；「Allow always」仅在宿主 CLI 能落规则时出现〔外部：[agent-mode-and-tools.md](https://github.com/logancyang/obsidian-copilot/blob/master/docs/agent-mode-and-tools.md)〕。所以 Plan 是**宿主 CLI 的能力**，不是可移植的产品能力；而「写入可回滚」是每个后端都得自己做的事。

### 2.2 报告对 Ratel 自身的三处偏差

| 报告断言 | 本仓事实 | 判定 | 影响 |
|---|---|---|---|
| 「审批 ◐：无 Safe/Plan/Auto 三档与规则编辑」〔报告 §4.3〕 | 已有三档 `safe/auto/danger`（[tool-permissions.ts#L14](file:///workspace/obsidian-ratel-tgzsev18/src/core/tool-permissions.ts#L14)）、破坏性工具白名单（#L24）、确认含「仅本次/本会话/拒绝」（#L46）、设置页有逐工具规则页（[tool-permissions-setting-page.ts](file:///workspace/obsidian-ratel-tgzsev18/src/ui/settings/tool-permissions-setting-page.ts)） | **报告错误** | 审批不是缺口，**只有 Plan 档与回滚缺口** |
| 「来源锚点 ◐：无块级定位」〔报告 §4.3〕 | 检索结果已带块偏移，`verified` 才下发；但引用点击只 `onOpenPath`（[MarkdownView.svelte#L96-L99](file:///workspace/obsidian-ratel-tgzsev18/src/ui/components/MarkdownView.svelte#L96-L99)） | **半错**：有块数据，无块级跳转 | 块级锚点成本被高估；跳转 UI 列入下一步（§0.2-⑦） |
| 「回滚 ○：笔记写入无检查点」〔报告 §4.3〕 | 属实：`restore_backup` 只覆盖插件生态〔代码：[restore-backup.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/restore-backup.ts)、[ecosystem-backup.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/ecosystem-backup.ts)〕 | **属实，本轮最重要缺口** | 支撑 C1 |

两项报告未提、但改变方案的既存能力：目录级 `AGENTS.md` 约束链（8 KiB/文件、16 KiB/链，写入单独确认）〔代码：[note-agents.ts#L12-L14](file:///workspace/obsidian-ratel-tgzsev18/src/tools/note-agents.ts#L12-L14)、[tool-permissions.ts#L106](file:///workspace/obsidian-ratel-tgzsev18/src/core/tool-permissions.ts#L106)〕；goal 的工具 × glob 授权与完成谓词〔代码：[goal-grant.ts#L16](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-grant.ts#L16)、[goal-store.ts#L25-L44](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-store.ts#L25-L44)〕——授权已产品化、回退没有，正是 C1 的依据。

---

## 3. 逐项挑战（v2）

### 3.1 PDF 与 Office：一个进核心，一个只留边界

| 判断 | PDF | Office |
|---|---|---|
| 宿主能否打开 | 能（内置查看，优先复用，不新增引擎） | 不能（需第三方预览插件或系统应用） |
| 能否给可核查位置 | 页；程序化页跳转待实测，失败则降级 | 幻灯片/单元格/段落级位置无法保证 |
| 进检索 | 进（文本 PDF：原词 + 语义） | **不进** |
| 决定 | **进核心**，限「读 + 原词 + 语义 + 按页回原件 + 变更失效 + 覆盖说明」 | **不进核心**，只保留 §1.3 两个边界 |
| 明确不做 | OCR、扫描件、图表、可靠区域坐标、PDF 编辑 | 内核解析、索引、派生文本契约、格式保真、Office 内容问答 |

**对 v1 的自我修正**：v1 认为「内核不背解析器，但要给通用派生文本契约」。这个折中仍然错在两点——（a）为一个宿主打不开的格式新增一条长期维护的产物契约，会把 2.0 的固化边界（「契约先于实现」〔文档：[roadmap 2.0](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L76)〕）押在非主线格式上；（b）即使契约成立，用户在结果里仍跳不回幻灯片/单元格，可核查性没有提升。v2 撤回该路线。

**PDF 文本缓存的性质**：它是 PDF 适配的内部实现（页 → 文本 → 位置），**不对外构成「派生文本契约」**，也不接受第三方生产者投递。这条边界写清，防止后续以「反正已经有缓存」为由重新引入通用契约。

### 3.2 Plan 模式 vs 写入 diff/undo（不变）

**结论：diff/undo 先做，现在就做；Plan 不立项。**

1. Plan 不是可移植基线（§2.1 修正）：最贴近的竞品把 Plan 交给宿主 CLI，推荐后端 OpenCode 没有 Plan。
2. Plan 降概率，undo 降损失：走偏是概率问题，写坏是不可逆问题；用户卡的是后者〔报告 §7.1-M3〕。
3. Ratel 的授权已产品化（goal grant，工具 × glob），但四个写工具（`write_note`/`edit_note`/`append_note`/`apply_patch`）无快照——授权与回退不对称。
4. Plan 与 goal 语义重叠（完成谓词、轮次、预算、阻塞原因），再造状态会产生「两套计划」。

Plan 的正确落点是 **goal 的步骤清单**（completionCriteria 展开 + 写前 diff + grant 执行），待 diff/undo 与 goal 稳定后再评估。最小可做：写前快照到插件目录（会话隔离）、文件级、最近 N 次、总大小上限；撤销写回并触发一次索引核验；开关可关。

### 3.3 记忆治理是否应提前，成为 2.0 差异化主线（不变）

**结论：不成为主线，也不破例；但提前两件最小事。**

| 判断 | 依据 |
|---|---|
| 不是竞争差异点 | 外部普遍更浅：Claude Code auto memory 只是「记住 + 可审计」，Copilot Memory 仍 preview〔报告 §2.1/§4.1〕 |
| 是信任底线 | 2.0 自己写「旧条目不能自动视为已核查知识」〔文档：[PRD 2.0 §9](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L182)〕；当前记忆只有 `memory_type`/`updated`〔代码：[memory-store.ts#L447-L448](file:///workspace/obsidian-ratel-tgzsev18/src/core/memory-store.ts#L447-L448)〕与条目 `source: user\|model`〔代码：[remember.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/remember.ts)〕 |
| 全量四维成本接近交付包 | 新数据模型 + 迁移（旧条目保留「未知」，不得批量补成「已确认」）+ UI + 与 AGENTS.md/goal/索引的边界划分；2.0 路线已排除在当前批次〔文档：[roadmap 2.0 §1](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L11)〕 |
| 已有两条显式约定通道 | 目录级 `AGENTS.md`（作用域明确、作者是用户、写入需确认）；goal 完成谓词与授权 glob |

**决定（下一步）**：① 记忆条目增加适用范围（全局/目录/项目），注入时按当前任务路径裁剪——复用 AGENTS.md 的作用域语义；② 注入时如实标注来源与时间，模型来源不得表述为「用户已确认」；原件变更只提示「可能影响」，不自动改写、不自动失效（对齐 REQ-2-KE-001）。

**破例条件**：PDF 切片落地并建立基线后，若「引用旧材料/已否定结论」进入失败类型 Top 2，或用户明确要求「我确认过的结论不能被后续对话悄悄改掉」，则升级为独立主线并单列 spec。

### 3.4 其他 should / 不做（Office 行已按 v2 口径更新）

| 能力 | 判定 | 最小可做 | 理由（关键证据） |
|---|---|---|---|
| 外部网页检索 | **不做内置** | 剪藏到 Markdown + 用户自配 MCP 搜索 | 新增外发目的地与抓取质量问题；MCP 已能承担〔代码：[mcp-host.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/mcp-host.ts)；文档：[trust.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/trust.md)〕 |
| 会话内容搜索 | **做（下一步）** | 本地会话文件标题 + 全文子串搜索 | 会话是本地 JSON〔代码：[session-file-store.ts](file:///workspace/obsidian-ratel-tgzsev18/src/adapters/session-file-store.ts)〕，零依赖零外发；当前只能按列表打开 |
| 通用子代理 | **不做** | 多查询 + 上下文预算/压缩 + topK | 已有 85% 压缩、PTL 重试〔代码：[context-manager.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/context-manager.ts)、[compact-overflow-retry.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/compact-overflow-retry.ts)〕；子代理要新增权限继承与可见性〔文档：trust.md〕 |
| 移动端 | **不做** | 桌面做重任务；移动端只读 | `isDesktopOnly` + Node/Worker/ONNX 依赖 + 主包超 Sync 5 MB（不得宣称已适配 Sync） |
| 可观测/评测 | **评测做最小，trace 平台不做** | 20–30 任务 + 4 指标，Sandbox 跑 | 2.0 验收原则与「从 A 起记录基线」已要求〔文档：[PRD §8](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L160)、[roadmap L56](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L56)〕 |
| Office 原文检索/内建解析 | **不做**（v2） | 导入转换（B1）或系统应用打开（B2） | 宿主不能原生渲染 → 无法给可核查位置；包体与保真代价不匹配（§1.2） |

---

## 4. 能力决策表（↻ = 相对 v1 有变更）

> 决定：**做（现在）** / **做（下一步）** / **不做** / **不做，给替代**。

| 能力 | 决定 | 理由 | 证据 | 成本 / 风险 | 依赖 | 成功信号 |
|---|---|---|---|---|---|---|
| 笔记任务评测基线 | 做（现在） | 没有基线，PDF 与撤销无法证明「变好」 | 〔文档〕PRD §8；roadmap L56 | 低（样本 + 脚本）／样本过拟合 | 无 | 20 问中「依据正确」可复现；失败类型可归因；**覆盖口径 = Markdown + PDF** ↻ |
| 写入快照 + 会话内撤销 | 做（现在） | 授权已产品化、回退缺失 | 〔代码〕goal-grant L16、restore-backup 仅生态 | 中（横切 4 个写工具 + 索引核验）／磁盘、撤销后索引不一致 | 写入工具接口统一 | 3 文件改写一次撤销后正文与检索一致 |
| 写前 diff 预览（含部分采用） | 做（现在，第二步） | `apply_patch` 已是 hunk 级 | 〔代码〕[apply-patch.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/apply-patch.ts) | 中低（UI 为主）／长文渲染 | 快照兜底 | 多文件改写时选择「部分采用」而非全拒 |
| PDF 文本最小链路 | 做（现在） | 宿主可打开、有页级锚点、真实材料主载体 | 〔文档〕roadmap A 包；technology-options L13/L24/L138 | 中高（PDF 专属文本缓存 + 页定位实测）／拖累索引可靠性、页跳转可能不可用 | 二进制只读端口（[vault.ts#L54](file:///workspace/obsidian-ratel-tgzsev18/src/ports/vault.ts#L54) 目前仅字符串读） | 3 份文本 PDF：原词命中；按页打开或如实降级；变更后状态正确 ↻（风险表述收敛） |
| ~~派生文本契约 + PPTX 外部生产者~~ | **删除**（v2） | 为宿主打不开的格式新增长期契约；可核查性不提升 | 〔文档〕roadmap「契约先于实现」；§1.2 | — | — | — |
| （可选）Office 导入转换 Skill 验证 | 做（下一步，可选，验证不满即放弃） | 覆盖「材料能参与工作」的收益，但不承诺格式覆盖 | 〔文档〕PRD §7 不承诺完整 Office；technology-options L85/L153 | 低（一次验证，不进内核）／转换质量与依赖不可控 | E2/E1 的 Skill 能力，或用户手动放入 Skill | 一份 PPTX 经转换产出的 Markdown 能原词命中并引用；失败时界面明确「不支持」 ↻ |
| 记忆条目 scope + 不冒充已核查 | 做（下一步） | 信任底线，非差异点 | 〔代码〕memory-store L447、remember、note-agents L12 | 中（模型 + 注入裁剪 + 迁移保留未知）／误标「已确认」 | AGENTS.md 作用域语义 | 注入时可见来源与时间；原件变更只提示不改写 |
| 会话内容搜索 | 做（下一步） | 本地文件、零依赖、零外发 | 〔代码〕session-file-store | 低／大量会话性能 | 无 | 50+ 会话中按内容定位并跳回 |
| Skill 中文发现（E1） | 做（下一步） | 实现自述空格分词、中文整句命中低 | 〔代码〕[skill-activator.ts#L54-L56](file:///workspace/obsidian-ratel-tgzsev18/src/skills/skill-activator.ts#L54-L56) | 低中／排序影响既有偏好 | E1 已排期 | 50+ Skill 下中文任务命中正确 Skill |
| 覆盖与盲区说明（含 Markdown 块级跳转） | 做（下一步） | 「没搜到」必须可解释；块数据已有、跳转未做 | 〔文档〕knowledge-discovery §2；〔代码〕search-vault L90、MarkdownView L96 | 低（提示拼装 + 引用 UI）／措辞负担 | 索引覆盖状态已有 | 排除目录/未处理文件可见；`[n]` 能跳到块或如实降级 ↻ |
| 选中文本→聊天（轻量行内） | 做（下一步，最小形态） | 高频入口，但先复用输入框 | 〔报告〕§7.2 S5 | 低／上下文边界 | 无 | 命令面板可把选区带入对话并被使用 |
| Office 内核解析器 / Office 正文索引 | **不做**（v2） | 宿主不能原生渲染，位置不可核；包体代价大 | 〔文档〕technology-options L77、release-evidence L19/L26、PRD §7 | 若做：包体 + 三格式保真 + 维护 | — | —（以「导入转换后可用」替代） ↻ |
| Plan 独立模式 | **不做**（给替代） | 竞品靠宿主 CLI 且非全后端可用；与 goal 双轨 | 〔外部〕agent-mode-and-tools.md；〔代码〕goal-store | 若做：新状态机 + 双轨解释成本 | diff/undo、goal 稳定 | —（goal 步骤清单替代） |
| 通用子代理 | **不做**（给替代） | 压缩与预算已覆盖痛点；新增权限面 | 〔代码〕context-manager；〔文档〕trust.md | 若做：执行路径 + 事件流 | 上下文失败证据 | — |
| 内置网页搜索 | **不做**（给替代） | 新增外发目的地；MCP 已可承担 | 〔代码〕mcp-host；〔文档〕trust.md | 若做：外发申报、robots、引用可信 | 网络边界裁定 | — |
| 移动端 | **不做**（给替代） | 桌面依赖 + 超 Sync 5 MB | 〔代码〕manifest.json；〔文档〕release-evidence L26 | 若做：架构级重写 | 移动 API 与索引方案 | — |
| 完整记忆四维治理 | **不做（暂缓）** | 非差异点；成本接近交付包 | 〔文档〕roadmap L11；PRD §9 | 若提前：模型 + UI + 迁移 | 评测失败分布 | 破例条件见 §3.3 |
| trace/评测平台、成本金额 | **不做** | 当前无决策消费者 | 〔报告〕§5.3 | 低优先可后补 | 无 | — |
| 音视频/播客/图像、协作、云端代理 | **不做** | 与本地优先、无服务端、单机 Obsidian 冲突 | 〔报告〕§0.3 N1–N3 | — | 出现付费团队共库需求 | — |

---

## 5. 不做的替代方案（↻ Office 行已改）

| 不做 | 替代方案 | 用户实际得到什么 | 代价 / 诚实说明 |
|---|---|---|---|
| Office 内核解析与索引 | **B1 导入时转换**（Skill/外部工具 → Markdown/PDF）+ **B2 系统应用打开** | 转换后的材料可读、可搜、可引用；原件随时能打开 | 需要用户主动转换一次；转换质量与保真由工具决定；**不承诺「装上就能读」**；未转换的文件必须显示「不支持」，不得静默跳过 ↻ |
| 通用派生文本契约 | 不设通用层；PDF 文本缓存仅作 PDF 适配内部实现 | PDF 可查可回原件 | 未来若要接新格式，必须重新论证，不允许「沿用契约」自动扩范围 ↻ |
| Plan 模式 | goal 完成谓词展开为步骤清单 + 写前 diff + grant | 长任务先对齐步骤、可逐步确认 | 计划由模型写在目标里，不是强制阶段 |
| 通用子代理 | 多查询 + 上下文预算 + 压缩/PTL 重试 + topK | 读多篇对比不撑爆上下文 | 主 transcript 仍会变大，极端长任务仍可能截断 |
| 内置网页搜索 | 剪藏到 Markdown + 用户自配搜索 MCP | 当天读到的材料能进库、能检索、能引用 | 多一步剪藏；MCP 外发需在界面说明目的地 |
| 移动端 | 桌面做重任务；移动端只读用 Obsidian 原生 | 移动端仍能读笔记与成果 | 插件不可移动使用；超 Sync 5 MB，不能宣称同步可用 |
| 完整记忆治理 | scope 标注 + 来源/时间可见 + AGENTS.md 约定 + 变更提示 | 不把模型猜测当用户确认 | 没有确认/失效图谱，旧结论是否适用仍需用户判断 |
| trace 平台 / 成本金额 | token 用量 + 诊断页 + 一次性评测样本表 | 能看到消耗与失败类型 | 没有按任务回放与金额折算 |

---

## 6. 风险、回滚与重新评估信号

### 6.1 风险与回滚点

| # | 风险 | 触发迹象 | 回滚点 |
|---|---|---|---|
| R1 ↻ | **PDF 文本缓存**拖累索引可靠性（v1 为「派生文本层」；范围已收窄到 PDF） | 索引失败率上升、增量变慢、旧文本冒充当前内容 | PDF 文本独立命名空间 + 单一开关；关闭即退回 Markdown-only，不迁移历史数据 |
| R2 | 快照占磁盘 / 与同步冲突 | 插件目录膨胀、Sync 报冲突 | 仅会话内最近 N 次 + 总大小上限 + 开关；目录排除同步 |
| R3 | 撤销后索引与正文不一致 | 撤销成功但检索仍返回旧内容 | 撤销即触发增量核验；失败标「待核对」，不静默成功 |
| R4 | 主包继续增大，Sync 安装彻底不可用 | 构建产物增量超预期 | 新增依赖前先测增量与可外部化；文档继续如实写「超 5 MB」 |
| R5 | 2.0 草案被读者当成承诺 | 对外材料出现版本/日期承诺 | 本记录与下游 spec 沿用「草案、不构成承诺」表述 |
| R6 ↻ | Office 导入转换失败或质量差 | 用户转换后仍不可检索、版式错乱 | 明确报「未转换/部分转换」；不把失败显示为成功；验证不满即放弃该可选项 |
| R7 | 评测集变成形式 | 样本长期不更新 | 样本与实现分离；每个交付包引用基线对比 |
| R8 🆕 | **文档承诺漂移**：2.0 草案仍写 PPTX/Excel/Word 接入 | 用户/外部按草案理解「Ratel 支持 Office」 | 执行 §1.4 的 T1–T3；在文档修订前，对外只按本记录口径表述 |

### 6.2 重新评估信号（出现才改变结论）

| 决策 | 重新评估信号 |
|---|---|
| Office 不做核心（v2 结案） | **真实用户明确要求「必须搜 Office 原文，且接受跳出去看」** → 作为导入转换可选项重开；否则维持不做 ↻ |
| Office 导入转换可选项（下一步） | 验证通过（转换产物可查可引用）→ 保留为可选推荐；连续两次验证失败 → 从路线移除 |
| PDF 页定位 | 宿主程序化页跳转不可用 → 降级为「打开文件 + 页号提示」，不影响 PDF 进核心的结论 |
| 记忆治理降级（C3） | 「引用旧材料/已否定结论」进入失败 Top 2；或用户要求「确认过的结论不能被悄悄改掉」 |
| Plan 不立项（C1） | 评测显示失败主要来自「方向走偏」而非「写坏」，且 goal 步骤清单已在使用 |
| 子代理不做 | 上下文截断成为失败主因（依据在库内但进不了上下文） |
| 内置网页检索不做 | 大量任务因「材料在库外」失败，且 MCP 配置门槛是主要障碍 |
| 移动端不做 | 出现付费移动端重度使用诉求，且宿主开放所需 API |

---

## 7. 需要用户拍板的问题（v2 只剩三个，Office 已结案）

**已结案（无需再议）**：Office 默认不做核心——不做内核解析、不做索引、不做派生文本契约，只保留导入转换与系统应用打开；重开条件见 §6.2 首行。

**Q1（撤销范围）** 写入回滚只做「会话内最近 N 次、文件级」，还是要「跨会话持久检查点 / 命名快照」？
- 只有前者：成本可控，覆盖「刚刚改坏了」这一最高频场景（本记录推荐）。
- 要后者：磁盘、同步、清理策略与 UI 都要重算，接近一个独立交付包。

**Q2（记忆治理边界）** 允许只做「适用范围 + 不冒充已核查」，把「确认状态/失效图谱」推到 2.0 之后吗？
- 允许：2.0 差异化叙事改为「来源可信 + 宿主原生材料可用 + 写入可回退」（本记录推荐）。
- 不允许：需单列治理 spec，并明确它挤占 PDF 切片资源；同时回答「旧条目如何迁移而不被误标为已确认」。

**Q3（2.0 草案是否现在同步收窄）** 是否现在执行 §1.4 的 T1–T3（roadmap B/C 包、material-access 检索分层、PRD §6 故事映射），还是等 2.0 定稿一并处理？
- 现在改：文档与决策一致，避免 R8；代价是动三处草案并需更新 Project。
- 以后改：短期可能被按旧草案理解，需在对外表述上明确「Office 不在当前范围」。

---

## 8. 证据索引

**报告**：`/trae/shared/agv2_e2e086255327e9d59630e29ccb9838aefc0f9302/agent-capability-research/agent-capability-research.md`（§0.1 差距、§0.2 必须有、§3.3 竞品、§4.3 Ratel 矩阵、§5 Ratel 核对、§6 差距清单、§7 建议、§8 风险）

**代码**（工作副本 `/workspace/obsidian-ratel-tgzsev18`）
- [search-vault.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/search-vault.ts#L17)（块偏移与新鲜度门）、[MarkdownView.svelte](file:///workspace/obsidian-ratel-tgzsev18/src/ui/components/MarkdownView.svelte#L96)（引用点击只开笔记）
- [tool-permissions.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/tool-permissions.ts#L14)、[tool-permissions-setting-page.ts](file:///workspace/obsidian-ratel-tgzsev18/src/ui/settings/tool-permissions-setting-page.ts)
- [goal-grant.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-grant.ts#L16)、[goal-store.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-store.ts#L25)
- [memory-store.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/memory-store.ts#L447)、[remember.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/remember.ts)、[note-agents.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/note-agents.ts#L12)
- [skill-activator.ts](file:///workspace/obsidian-ratel-tgzsev18/src/skills/skill-activator.ts#L54)、[vault.ts](file:///workspace/obsidian-ratel-tgzsev18/src/ports/vault.ts#L54)、[path-safety.ts](file:///workspace/obsidian-ratel-tgzsev18/src/utils/path-safety.ts#L181)、[manifest.json](file:///workspace/obsidian-ratel-tgzsev18/manifest.json)
- 写入路径：[write-note.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/write-note.ts)、[edit-note.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/edit-note.ts)、[apply-patch.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/apply-patch.ts)、[restore-backup.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/restore-backup.ts)

**文档**
- [roadmap/2.0.md](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L11)（当前批次排除项、A 包、B/C 包、阶段固化、基线记录）
- [prd/2.0/README.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L136)（§6 分册覆盖、§7 范围取舍、§9 缺口）
- [material-access.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/material-access.md)（检索能力分层含 Office 正文——待收窄）
- [knowledge-discovery.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/capabilities/knowledge-discovery.md)（来源核查、覆盖说明）
- [technology-options.md](file:///workspace/obsidian-ratel-tgzsev18/docs/research/2.0/technology-options.md#L13)（PDF 宿主复用 L13/L24、officeParser 包重 L77、外部转换与预览 L85/L138/L153）
- [release-evidence-2026-11-10.md](file:///workspace/obsidian-ratel-tgzsev18/docs/contributing/release-evidence-2026-11-10.md#L11)（包体裁定、9.21 MiB、Sync 5 MB）
- [trust.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/trust.md)（最小披露、子代理继承范围）

**外部（2026-12-18 访问）**
- Mem 关停公告：https://get.mem.ai/
- Roo Code 文档：https://docs.roocode.com/
- Gemini Notebook 更名公告：https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/
- Copilot for Obsidian README：https://github.com/logancyang/obsidian-copilot
- Copilot 权限档与 Plan 后端差异：https://github.com/logancyang/obsidian-copilot/blob/master/docs/agent-mode-and-tools.md

---

## 附录 A：v1 → v2 条目级 diff

**删除**

| v1 条目（位置） | 删除原因 |
|---|---|
| 能力决策表「派生文本契约（做，下一步，先于 B/C 包）」整行（v1 §4） | 见 D-01/D-04：通用契约会把 2.0 固化边界押在宿主不支持的格式上，且不提升可核查性 |
| 「PPTX 外部生产者验证」作为下一步必做项（v1 §0.2-④） | 被「（可选）Office 导入转换 Skill 验证」替代（D-05） |
| 能力表「Office 内核解析器」的依赖项「派生文本契约」（v1 §4） | 依赖已不存在，改为无依赖、纯不做 |
| 替代方案表「Office 解析器进核心 → 派生文本契约 + 外部生产者」（v1 §5 首行） | 改为 B1/B2 两个边界 |
| Q1「Office 交付形态」（v1 §7） | 已由用户结案，转为重新评估信号（D-06） |
| 风险 R1「派生文本层拖累索引可靠性」（v1 §6.1） | 收窄为「PDF 文本缓存」（D-07） |
| 风险 R6「Office 外部生产者装不上/装不对」（v1 §6.1） | 改为「Office 导入转换失败或质量差」（D-07） |

**新增**

| v2 条目 | 位置 | 说明 |
|---|---|---|
| §1 范围口径修正（责任边界表、三条论证、与 2.0 冲突的 T1–T3） | §1 | 用户 challenge 的核心，标明是对调研的修正不是新增范围 |
| §1.3 Office 两个边界（B1 导入转换 / B2 系统应用打开） | §1.3 | 明确「不承诺装上就能读」 |
| 能力表「（可选）Office 导入转换 Skill 验证」 | §4 | 依赖 E2/E1 或用户手动放入 Skill；验证不满即放弃 |
| 能力表「覆盖与盲区说明（含 Markdown 块级跳转）」 | §4 | 块数据已有、跳转 UI 未做，归入下一步（不新增批次项） |
| 风险 R8「文档承诺漂移」 | §6.1 | 2.0 草案仍写 PPTX/Excel/Word，需同步收窄 |
| Q3「2.0 草案是否现在同步收窄」 | §7 | 由 D-07/R8 引出 |
| 附录 A | 本文末 | 便于评审逐条对照 |

**修改**

| v1 | v2 | 位置 |
|---|---|---|
| C2「PDF 进核心，Office 不进核心，但内核必须提供派生文本契约」 | 「只做宿主原生材料可用性；Office 不做解析/索引/契约」 | §0.1 |
| 三批路线「下一步」含 ④派生文本契约 + PPTX 外部生产者 | ④ 记忆 scope ⑤ 会话搜索 ⑥ Skill 中文发现 ⑦ 覆盖说明 + 块级跳转 ⑧ 轻量行内 ⑨（可选）Office 导入转换验证 | §0.2 |
| 「现在」批次不变 | 不变；仅补充评测覆盖口径 = Markdown + PDF | §0.2、§4 |
| 「多格式材料接入」措辞 | 「宿主原生材料的可用性」 | 全文 |
| Q 列表 3 条（Office/撤销/记忆） | 3 条（撤销/记忆/文档同步） | §7 |
| 重新评估信号「Office 不进核心：用户要求不装就能读」 | 「真实用户明确要求必须搜 Office 原文且接受跳出去看」 | §6.2 |
