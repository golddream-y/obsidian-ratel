# Ratel Vault Agent 能力横向调研

> 调研日期：2026-12-18 · 范围：Ratel Vault 1.6.0（仓库工作副本）· 只做调研，未改动代码与仓库
> 证据口径：〔文档〕= 官方文档/README/产品页原文；〔代码〕= 本仓库静态阅读；〔推断〕= 由前两者推导，未实测；〔未验证〕= 未找到一手材料或本机无法验证
> 外部页面统一在 2026-12-18 访问；产品版本/日期以页面自述为准，未自述的只记访问日期

---

## 0. 一页结论

### 0.1 对比其他 Agent，Ratel 缺什么（Top 5 差距）

| # | 差距 | 外部参照（证据） | Ratel 现状（代码/文档） | 影响 |
|---|---|---|---|---|
| 1 | **多格式材料接入与统一检索**：PDF/Office 正文可读、可原词查、可回到页/幻灯片/单元格 | Gemini Notebook 支持 PDF/EPUB/YouTube 等 50+ 格式并给可点引用〔S20〕；Local GPT 可对 PDF 做 RAG〔S34〕；Notion AI 可读上传文件并产出表格/PDF/幻灯片〔S17〕 | `grep` 只遍历 Markdown；二进制被排除在索引外（`path-safety.ts` 明确 png/pdf 不当笔记处理）；PDF/Office 仅存在于 2.0 草案的 A/B/C 包，未交付 | 笔记库外的真实工作材料无法参与任务；"找到却用错"无法核查到页 |
| 2 | **计划—审批—回滚的执行闭环** | Cursor 有 Checkpoints 可逐点恢复〔S5〕；Cline 有 Plan/Act + checkpoints〔S10〕；Copilot for Obsidian 有 Safe/Plan/Auto 与权限卡〔S22〕；Windsurf 有命名检查点〔S35〕 | Agent Loop 只有单层 `maxSteps=50`、工具权限门与 pre/post hooks；`restore_backup` 只恢复插件生态备份，不覆盖笔记写入；无 Plan 模式、无会话级检查点 | 长任务一旦走偏只能人工逐条回退；用户不敢授权批量改写 |
| 3 | **长期记忆的自动沉淀与"效力"治理** | Claude Code 有 auto memory（`MEMORY.md`，200 行/25KB）与 `.claude/rules` 路径规则〔S2〕；Copilot 云端有 Copilot Memory（preview）〔S8〕；Cursor Projects 有跨会话共享上下文〔S7〕 | 已有 `.ratel/memory/global.md`（身份/偏好/当前项目/关键决策）+ `topics/*.md` 语义检索；但写入靠模型主动 `remember`，无自动提炼、无确认状态、无适用条件/替代关系/失效标记 | 记忆会"越记越像事实"；旧结论无法被识别为已失效，正是 PRD 自己列出的"旧条目不能自动视为已核查知识" |
| 4 | **外部信息入口与会话级检索**：网页检索、剪藏、历史会话搜索 | Cursor 有 Web/Browser 工具与会话搜索〔S5〕；Khoj 有 `/online`、`/research`〔S25〕；Copilot for Obsidian 可带 Web Viewer 页面〔S22〕；Readwise Reader 是剪藏/阅读入口〔S30〕 | 工具清单无 web search / fetch；无剪藏入口；聊天会话只能按列表打开，未见会话内容搜索 | 笔记 Agent 只能"向内看"，无法把当天读到的外部材料带进知识工作 |
| 5 | **可观测与评测**：步骤轨迹、成本、回归样本 | Cline 有 headless CLI + JSON 事件流，可接 CI〔S10〕；Claude Code 有 `/doctor`、用量建议与 skill evals〔S3〕；Copilot 云端有 PR 生命周期指标〔S8〕 | 有 `usage-stats`、token 估算与 API 用量校准、`devLogger` 与诊断页；无按任务的 trace 导出、无价格/成本、无 agent 评测集 | 改动只能靠"感觉变好"；无法证明"上下文命中/任务成功率"提升 |

### 0.2 作为笔记 Agent，哪些能力是应该有的（Top 5 必须有）

1. **来源锚定**：任何结论都能回到"哪篇笔记的哪一段/哪个块"，办公材料回到页/幻灯片/单元格；无法精确跳转时明确降级。
2. **混合检索 + 覆盖说明**：原词、语义、真实链接三路并用；回答必须说明"搜了哪些范围、哪些没处理、哪些被排除"。
3. **可确认、可失效的长期记忆**：用户画像、项目约定、关键决策分层保存；每条能标来源、确认状态与适用范围，原件变化时提示"可能影响"而不是自动改写。
4. **材料接入**：PDF/Office 正文可读可查，原件可打开；这是"笔记 Agent"与"聊天插件"的分水岭。
5. **可控写入**：改笔记前给 diff/影响范围，支持部分采用与撤销；批量改写必须能回滚。

> 这 5 条与 2.0 PRD 的 KC/KS/KE 方向一致，但**路线图仍是草案**，不能当作已承诺范围〔代码：`docs/roadmap/2.0.md` 开头自述"不构成日期排期、版本或实施承诺"〕。

### 0.3 Top 3 暂不做（以及为什么）

| 暂不做 | 理由 | 什么信号出现再做 |
|---|---|---|
| 多人实时协作 / 企业权限平台 | 与"本地优先、单机 Obsidian"定位冲突；Cursor/Copilot 云端靠多人协作变现，Ratel 无服务端 | 出现真实团队共用同一 vault 的付费需求，且有同步/权限后端 |
| 云端自主编码代理 / 多代理编排市场 | Claude Code/Devin/Copilot 的核心资产是云端沙箱、Git 托管与 CI；Ratel 无执行环境与仓库托管 | 产品边界扩到"代做项目交付"，而非"知识工作" |
| 生成式音视频（Audio/Video Overview、播客、图像创作） | Gemini Notebook/Notion 靠大模型与媒体管线；与笔记检索主线无关，成本与合规压力高 | 用户明确要"把材料变成课程/播客"，且愿意承担外发与费用 |

---

## 1. 方法与证据口径

### 1.1 三轮方法

| 轮次 | 做法 | 产出 |
|---|---|---|
| 第一轮 广泛扫描 | 覆盖 A/B/C 三类共 30+ 产品，优先官方文档、README、changelog、产品页；记录版本/日期/链接 | 第 2 节扫描表、第 4 节矩阵 |
| 第二轮 深挖 | 选 5 个最相关对象（Claude Code、Cursor Projects、Copilot for Obsidian V4、Gemini Notebook、Khoj），写具体用户工作流而非功能名 | 第 3 节工作流 |
| 第三轮 回到代码 | 读 `docs/prd/2.0`、`docs/roadmap/2.0.md`、`src/skills`、`src/tools`、`src/core`、`src/ui`，逐项标"已有/部分/缺失/不该做" | 第 5 节核对、第 6 节差距 |

### 1.2 证据等级

- **A 级（可直接引用）**：官方文档/README/产品页原文，或本仓库代码。
- **B 级（可用但需注意）**：第三方测评、聚合站；本报告只用于补充"用户实际体验"，不单独支撑结论。
- **C 级（推断）**：由功能组合推导的能力判断，文中标〔推断〕。

### 1.3 已知限制

- 未安装/未逐一试用所有产品；"有/无"以官方材料为准，**未验证 ≠ 不存在**。
- 价格、套餐、区域可用性未系统核对，不进入结论。
- Ratel 侧只做静态阅读，未跑运行验收；"已有"指代码存在，不等于该路径在真实库上验证通过。
- 2.0 文档是草案；本报告把"路线图里写了"与"已经能用"严格分开。

---

## 2. 第一轮：广泛扫描（30+ 产品）

### 2.1 A 类：通用/编码 Agent

| 产品 | 版本/日期 | 关键能力（原文要点） | 来源 |
|---|---|---|---|
| Claude Code | 文档，2026-12-18 访问 | 子代理独立上下文/工具/模型/持久记忆/后台/嵌套；`CLAUDE.md` + auto memory（200 行或 25KB）；skills 渐进加载、可预授权工具、可跑子代理与 eval；hooks 生命周期确定性拦截 | S1–S4 |
| Cursor | IDE 3.30（2026-11-12）、CLI v2026.11.17 | Agent 工具有 Web/Browser/图像生成/提问；Checkpoints 回滚；消息排队与"立即插入"；side chat；会话搜索；`/goal`；Skills 标准 + `paths` 限定；subagents；Projects 协调者并行派活、共享上下文、订阅 Slack/定时 | S5–S7 |
| GitHub Copilot（cloud agent / agent mode） | 文档，2026-12-18 访问 | 云端临时环境（GitHub Actions）研究→计划→改分支→PR；自定义 agents；Copilot Memory（preview）；IDE agent mode + MCP；按 Actions 分钟与 premium requests 计费 | S8–S9 |
| Cline | README（Apache 2.0 © 2026） | Plan/Act、checkpoints、终端实时观测、`.clinerules` + skills、MCP/插件、多代理团队、cron 定时代理、Slack/Telegram 接入、headless CLI + JSON | S10 |
| Roo Code | 文档最后更新 2026-05-15 | **2026-05-15 已关停**；历史卖点是 Modes/Orchestrator、Auto-Approve、MCP | S11 |
| Continue | 文档，2026-12-18 访问 | Agent/Chat/Edit/Autocomplete 四模式 + CLI，开源可自托管 | S12 |
| Aider | 文档，2026-12-18 访问 | 文件加入会话、repo map、每次改动自动 git commit、`/undo`、语音、图片/网页、lint/test | S13 |
| OpenHands | 文档，2026-12-18 访问 | SDK/CLI/Local GUI/Cloud/Enterprise；hooks、skills、MCP；云端 RBAC、预算、协作 | S14 |
| Devin | 产品页，2026-12-18 访问 | 云端或本机运行、自带浏览器测试、自主做到 PR 可合并；多 Bot（安全审查/设计） | S15 |
| Manus | 产品页（Manus 2.0），2026-12-18 访问 | 通用任务代理：幻灯片、网站、游戏、视频、设计 | S16 |

### 2.2 B 类：笔记/知识 Agent

| 产品 | 版本/日期 | 关键能力（原文要点） | 来源 |
|---|---|---|---|
| Notion AI | Help Center，2026-12-18 访问 | Notion Agent 可建/改页面与数据库；企业搜索连 Slack/Drive；会议记录；AI block；翻译；数据库公式/自动填充；读上传文件并产出可下载表格/PDF/幻灯片；执行前可审计划 | S17 |
| Mem | 2026-11-16 公告 | **关停**：2026-12-18 起只读，2027-01-15 停止访问；提供导出到 Obsidian 等 | S18 |
| Reflect | 产品页（Reflect Open） | 本地 Markdown、日记、双链、iCloud/Git 同步、Chrome 剪藏、音频备忘、BYO API key、回答带来源笔记链接、私密笔记排除 AI | S19 |
| Gemini Notebook（原 NotebookLM） | 产品页；2026-07 更名 | 来源锚定回答与可点引用；Audio/Video Overview、Slide Deck、Mind Map；50+ 格式；组织数据不训练 | S20 |
| Copilot for Obsidian | V4（README） | 把 OpenCode/Claude Code/Codex 装进 Obsidian；Projects、跨 agent Skills、Commands、Quick Ask、多聊天；Safe/Plan/Auto 权限；记忆文件；本地 Miyo 检索；移动端 Quick Chat | S21–S22 |
| Smart Connections | v4（README） | 本地嵌入零配置；Connections 视图、Lookup 语义搜索；Smart Context 一键复制上下文；移动端；Pro 插件扩展 | S23 |
| Smart Composer | v1.2.8（README） | `@` 精确选上下文、图片/网页/YouTube、Apply Edit 一键应用、Vault RAG、MCP、Prompt 模板、多provider；PDF/DOCX 仍在 roadmap；**单人维护、非活跃开发** | S24 |
| Khoj | 文档，2026-12-18 访问 | 笔记 RAG 聊天并显示引用笔记；在线/离线；`/notes` `/online` `/research` `/diagram` `/code`；bi-encoder 召回 + cross-encoder 重排；Obsidian/Emacs/桌面/Web 客户端 | S25–S26 |
| Reor | README（AGPL-3.0） | 本地优先 AI 笔记：自动连相关笔记、RAG 问答、语义搜索、Ollama、LanceDB、类 Obsidian 编辑器 | S27 |
| AnythingLLM | v1.20.0；文档 2026-12-09 | 工作区、`@agent` 工具（抓网页、总结文档、网页搜索、画图、存文件、记忆）、Memories、Model Router、转录、图像生成、多向量库、多用户 | S28 |
| Logseq | 文档/Weekly，2026-12-18 访问 | 大纲、任务、查询、模板、PDF 标注、闪卡、白板、插件生态；**未见第一方 AI**，AI 主要靠第三方 `logseq-copilot` | S29 |
| Readwise Reader | 产品页，2026-12-18 访问 | 阅读器：网页/PDF/EPUB/YouTube/Newsletter 剪藏与高亮；Ghostreader AI 问答/解释；离线全文搜索；TTS；导出 Obsidian | S30 |

### 2.3 C 类：Obsidian 原生插件/Agent

| 插件 | 版本/状态 | 关键能力 | 来源 |
|---|---|---|---|
| Copilot for Obsidian | V4 | 见 2.2；Vault QA 已并入 Copilot Plus 的自动检索，不再是独立模式 | S21–S22 |
| Smart Connections | v4 | 见 2.2；核心免费，进阶在 Pro | S23 |
| Smart Composer | v1.2.8，维护模式 | 见 2.2；外部文件 PDF/DOCX 未交付 | S24 |
| Text Generator | README | 模板引擎 + 社区模板、Frontmatter 配置多provider、按上下文生成标题/摘要/大纲 | S31 |
| BMO Chatbot | README | Profiles、按当前笔记对话、`/save` `/load` 聊天记录、多provider；作者自述"太忙，更新少" | S32 |
| Ollama（Obsidian Ollama） | README | 预置改写/总结/解释/扩写提示，结果插入光标处；仅本地 Ollama | S33 |
| Local GPT | README | 选中文本右键动作 + Action Palette；图片；对链接/反链/PDF 做 RAG；社区动作；推理模式；provider 由 AI Providers 插件统一 | S34 |
| Vault QA | 已并入 Copilot Plus | 原"对全库提问"模式，现由 Copilot Plus 的本地检索承担 | S22 |

**扫描层结论**：外部产品已经把"Agent 循环 + 扩展机制 + 回滚/审批 + 多格式输入"做成基线；笔记类产品的差异化集中在"来源锚定 + 本地/隐私 + 与笔记结构（双链/日记/PDF 标注）结合"，而不是模型本身。

---

## 3. 第二轮：5 个最相关对象的深挖（用户工作流）

### 3.1 Claude Code：把"上下文预算"当成一等公民

**工作流 A：调研一个陌生仓库**
1. 用户提出"找出鉴权入口并给出改动方案"。
2. 主对话只做调度；`Explore` 子代理在**独立上下文**里读大量文件，只回摘要〔S1〕。
3. 需要规范时，skill 正文按需加载，脚本/参考资料留在 skill 目录；`/skill-name` 也可手动触发〔S3〕。
4. 写文件前由 PreToolUse hook 做确定性拦截（保护文件、格式化、审计）〔S4〕。
5. 会话结束，纠正与偏好进入 auto memory，下次自动带上；`/memory` 可审计、可编辑〔S2〕。

**对 Ratel 的含义**：Ratel 的 `agentLoop` 是单上下文串行，工具结果全进同一 transcript；遇到"读 30 篇笔记做对比"会迅速吃满预算。外部用子代理隔离高体量读取，是本报告认为最值得借鉴的机制之一〔推断〕。

### 3.2 Cursor Projects：从"一次对话"到"持续项目"

**工作流 B：跨多天完成一次迁移**
1. 建 Project，选仓库与协调者模型；协调者**不写代码**，只拆任务、派给多个 agent 并行〔S7〕。
2. Project 有一份跨机器同步的共享上下文（研究、产物、偏好、测试方法），后来者直接复用〔S7〕。
3. 可订阅 Slack 频道/PR/CI/定时，事件到达即派活；人不在也能推进〔S7〕。
4. 每个改动有 Checkpoint，可回到任意一步；消息可排队，也可"立即插入"纠偏〔S5〕。

**对 Ratel 的含义**：Ratel 已有 `goal`（目标、轮次、预算、完成谓词），本质是"持续目标"的轻量版；缺的是**并行派活**与**共享项目上下文**。`goal` 目前是单会话串行推进，没有子任务并行与产物归档〔代码：`src/core/goal-runner.ts`、`goal-store.ts`〕。

### 3.3 Copilot for Obsidian V4：把外部 Agent 装进 Obsidian

**工作流 C：研究一个主题并写成一节笔记**
1. 用户在 Copilot Chat 里 @ 笔记/文件夹/PDF 选区/Canvas/Excalidraw/Web Viewer 页面作为上下文〔S22〕。
2. 选择 agent（OpenCode/Claude/Codex）与权限：Safe 逐次批准、Plan 先出计划、Auto 按规则放行〔S22〕。
3. 工具卡逐步展示"读了哪些文件、改了什么"，权限卡可一次性/永久允许，并可编辑已批准规则〔S22〕。
4. 结果可 Insert/Replace 到光标处；聊天自动存成 Markdown 会话笔记，可复制 `obsidian://` 链接〔S22〕。
5. Projects 给长期工作独立指令、可复用上下文与历史；Skills 一次编写、跨 agent 启用〔S21〕。

**对 Ratel 的含义**：这是与 Ratel 重叠度最高的竞品。它用"宿主 Agent + 权限模式 + 会话笔记"补齐了 Obsidian 插件最难的执行闭环；Ratel 的优势在**内置检索/索引与 goal/记忆的一体化**，劣势在**没有 Plan 模式、没有权限卡式的逐次审批 UI、没有把会话变成可复用项目**〔代码 + 推断〕。

### 3.4 Gemini Notebook：来源锚定做到"可点开核对"

**工作流 D：把一批材料变成可讲的报告**
1. 上传 PDF/网页/YouTube/EPUB 等来源（官方称 50+ 格式）〔S20〕。
2. 提问时回答**严格基于来源**，并给可点引用；官方把"减少幻觉"归因于 source-grounded〔S20〕。
3. 同一组来源可生成 Audio Overview、Video Overview、Slide Deck、Mind Map〔S20〕。
4. 组织/学校数据不用于训练；个人数据除非反馈否则不训练〔S20〕。

**对 Ratel 的含义**：Ratel 的 citation 已经能把 `[n]` 变成可点按钮并打开笔记〔代码：`src/ui/chat/cite-enhance.ts`〕，但只覆盖 Markdown 的搜索结果；没有"页/幻灯片/单元格"级锚点，也没有把来源集合变成多种产物。**"可核查"是笔记 Agent 的信任基础，优先级应高于生成花活**。

### 3.5 Khoj：本地/在线双轨的知识检索

**工作流 E：在 Obsidian 里问自己的库，必要时连网**
1. 在 Obsidian 命令面板打开 `Khoj: Chat`，或 `Khoj: Search` 做语义搜索〔S25–S26〕。
2. 默认混合"笔记 + 通用知识"；`/notes` 强制只用笔记，`/general` 只用世界知识，`/online` 引入在线信息，`/research` 深入〔S25〕。
3. 回答附"用到了哪些参考笔记"；检索是 bi-encoder 召回 + cross-encoder 重排〔S26〕。
4. 可自托管，模型/嵌入可换本地或 OpenAI 兼容端点〔S26〕。

**对 Ratel 的含义**：Ratel 的检索底座（多查询改写 + RRF + 可选精排）与 Khoj 同源思路，甚至更完整〔代码：`src/main.ts` 596–629〕；差的是**范围开关的产品化**（只用笔记/允许联网/深入研究）与**引用展示的稳定性**。Khoj 把"这次回答用了什么"显式化，值得直接对标。

### 3.6 五个对象的横向启示

| 机制 | 外部做法 | Ratel 可借鉴的最小形态 |
|---|---|---|
| 上下文隔离 | 子代理独立窗口，只回摘要 | 先做"只读检索子代理"：读多篇→回摘要，不进主 transcript |
| 计划审批 | Plan 模式先出计划再执行 | `/plan` 生成步骤清单，用户确认后才允许写工具 |
| 回滚 | Checkpoint/逐点恢复 | 写前快照（文件级），会话内可撤销最近 N 次写入 |
| 来源锚定 | 页/段引用可点开 | 笔记到块级、PDF 到页级；跳转失败显式降级 |
| 权限产品化 | Safe/Plan/Auto + 权限卡 | 现有工具权限门加"本次/本会话/始终"三档与可见规则 |

---

## 4. 能力矩阵（产品 × 能力 × 证据）

图例：● 有明确文档/代码 · ◐ 部分或需插件/付费 · ○ 未见 · ? 未验证
产品列：CC=Claude Code，Cur=Cursor，Cop=GitHub Copilot，Cln=Cline，OH=OpenHands/Devin，Not=Notion AI，GN=Gemini Notebook，OC=Copilot for Obsidian，SC=Smart Connections/Composer，K/A=Khoj/AnythingLLM，**R=Ratel**

### 4.1 A 类矩阵

| 能力 | CC | Cur | Cop | Cln | OH | 证据要点 |
|---|---|---|---|---|---|---|
| 短期上下文管理 | ● | ● | ● | ● | ● | 子代理隔离/自动压缩（S1）；会话搜索（S5）；云端会话（S8） |
| 长期记忆 | ● | ◐ | ◐ | ◐ | ◐ | auto memory（S2）；Copilot Memory preview（S8）；rules（S10） |
| 用户画像 | ◐ | ◐ | ◐ | ◐ | ○ | 偏好写入记忆/规则，非结构化画像（S2/S10） |
| 项目记忆 | ● | ● | ◐ | ◐ | ◐ | CLAUDE.md 分层（S2）；Project 共享上下文（S7） |
| 混合检索 | ● | ● | ◐ | ◐ | ◐ | 代码库搜索+网页（S5）；企业搜索（S8） |
| 来源锚点 | ◐ | ◐ | ◐ | ◐ | ◐ | 代码行引用/PR diff，非知识来源锚定 |
| 变更影响 | ◐ | ● | ● | ● | ● | Checkpoint/CI/PR diff（S5/S8/S10） |
| 规划 | ● | ● | ● | ● | ● | Plan 模式/协调者（S5/S7/S10） |
| 工具 | ● | ● | ● | ● | ● | 文件/终端/浏览器（S5/S10） |
| MCP | ● | ● | ● | ● | ● | S1/S8/S10/S14 |
| Skill/命令 | ● | ● | ◐ | ● | ● | SKILL.md 标准（S3/S6）；`.clinerules`（S10） |
| 子代理/并行 | ● | ● | ◐ | ● | ● | 子代理（S1）；多 agent 并行（S5/S7）；团队（S10） |
| 审批 | ● | ● | ● | ● | ● | 权限规则/逐次批准（S1/S10/S22） |
| 沙箱 | ● | ● | ● | ◐ | ● | 云端 Actions（S8）；容器（S14） |
| 回滚 | ◐ | ● | ● | ● | ● | Checkpoints（S5/S10）；git（S13） |
| 可观测/评测 | ● | ◐ | ● | ● | ◐ | `/doctor`+evals（S3）；JSON 事件（S10）；PR 指标（S8） |
| 图片/PDF/Office/音频 | ◐ | ● | ◐ | ◐ | ◐ | 图片（S5）；PDF 需 MCP/工具（推断） |
| 产物/导出 | ◐ | ◐ | ● | ◐ | ◐ | PR/分支（S8）；代码 diff |
| 知识工作（双链/日记等） | ○ | ○ | ○ | ○ | ○ | 非目标场景 |
| 本地优先/隐私 | ◐ | ◐ | ○ | ● | ◐ | 本地模型（S10）；云端为主（S7/S8） |
| BYO 模型/路由 | ◐ | ◐ | ◐ | ● | ● | 多provider（S10/S14） |
| 成本可见 | ● | ◐ | ● | ◐ | ◐ | 用量/额度（S1/S8） |
| 同步/协作 | ○ | ● | ● | ◐ | ● | Multiplayer（S7）；团队（S14） |
| 插件生态 | ● | ● | ● | ● | ● | 插件/扩展市场（S1/S10） |
| 引导 | ● | ● | ● | ● | ◐ | `/init`、`/doctor`（S2/S3） |
| 聊天/行内/命令面板 | ● | ● | ● | ● | ● | 行内与面板（S5/S10） |
| 移动端 | ○ | ○ | ◐ | ○ | ○ | Copilot 移动端能力以网页/客户端为主（S8） |

### 4.2 B 类矩阵

| 能力 | Not | GN | OC | SC | K/A | 证据要点 |
|---|---|---|---|---|---|---|
| 短期上下文管理 | ● | ● | ● | ◐ | ● | 会话/项目（S17/S21/S25） |
| 长期记忆 | ◐ | ○ | ● | ○ | ◐ | Claude 记忆文件、Projects（S21/S22）；Memories（S28） |
| 用户画像 | ◐ | ○ | ◐ | ○ | ◐ | 工作区指令/Project 指令（S17/S21） |
| 项目记忆 | ● | ◐ | ● | ◐ | ◐ | Projects（S21）；笔记本（S20） |
| 混合检索 | ● | ● | ● | ● | ● | 企业搜索（S17）；语义+关键词（S22/S23/S26） |
| 来源锚点 | ● | ● | ◐ | ◐ | ● | 可点引用（S20）；参考笔记（S25） |
| 变更影响 | ◐ | ○ | ◐ | ◐ | ◐ | 数据库/页面引用（S17）；索引更新（S23） |
| 规划 | ● | ◐ | ● | ◐ | ◐ | Agent 计划审批（S17）；Plan 模式（S22） |
| 工具 | ● | ◐ | ● | ◐ | ● | 页面/数据库（S17）；文件工具（S22）；`@agent`（S28） |
| MCP | ◐ | ○ | ● | ● | ◐ | MCP（S22/S24） |
| Skill/命令 | ◐ | ○ | ● | ◐ | ◐ | Skills/Commands（S21）；模板（S24/S31） |
| 子代理/并行 | ◐ | ○ | ● | ○ | ◐ | 多 agent 后端（S21/S22） |
| 审批 | ● | ○ | ● | ◐ | ◐ | Plan/Permission card（S17/S22） |
| 沙箱 | ◐ | ○ | ◐ | ○ | ◐ | 云端/本地进程（S21） |
| 回滚 | ◐ | ○ | ◐ | ◐ | ◐ | 变更审阅/接受拒绝（S17/S22） |
| 可观测/评测 | ◐ | ○ | ◐ | ○ | ◐ | 步骤卡（S22）；日志（S28） |
| 图片/PDF/Office/音频 | ● | ● | ● | ● | ● | 文件读/产出（S17）；50+ 格式（S20）；PDF 选区（S22）；图片（S24）；转录（S28） |
| 产物/导出 | ● | ● | ◐ | ◐ | ◐ | 表格/PDF/幻灯片（S17）；音视频/幻灯片（S20） |
| 知识工作 | ● | ◐ | ● | ● | ◐ | 数据库/任务（S17）；双链/日记（S19/S23）；PDF 标注（S29） |
| 本地优先/隐私 | ○ | ◐ | ◐ | ● | ● | 本地嵌入（S23）；自托管（S26/S28） |
| BYO 模型/路由 | ◐ | ○ | ● | ● | ● | BYOK/本地（S21/S24）；Model Router（S28） |
| 成本可见 | ◐ | ○ | ◐ | ○ | ◐ | 额度/套餐（S17/S21） |
| 同步/协作 | ● | ◐ | ○ | ◐ | ● | 云同步（S17）；多用户（S28） |
| 插件生态 | ◐ | ○ | ● | ● | ◐ | Obsidian 插件（S21/S23） |
| 引导 | ● | ● | ● | ● | ● | 上手向导/示例（S20/S21） |
| 聊天/行内/命令面板 | ● | ● | ● | ● | ● | 行内/面板（S17/S21/S23） |
| 移动端 | ● | ● | ● | ● | ● | Quick Chat（S22）；移动端（S23）；App（S20/S30） |

### 4.3 Ratel 现状矩阵（对照）

| 能力 | 状态 | 证据（代码/文档） |
|---|---|---|
| 短期上下文管理 | ● | `context-manager.ts` 分层注入 env→memory→skills；token 预算截断、microcompact、`/compact` 摘要 |
| 长期记忆 | ◐ | 两层记忆（global 全量注入 + topics 语义检索），但靠模型 `remember` 主动写 |
| 用户画像 | ◐ | `global.md` 有"用户身份/偏好/当前项目/关键决策"固定区块，无确认与时效 |
| 项目记忆 | ◐ | `goal` 有目标/轮次/预算；无项目级共享上下文文件 |
| 混合检索 | ● | 多查询改写 + RRF + 可选 rerank；`search_vault` + `grep` + 链接工具 |
| 来源锚点 | ◐ | `[n]` 可点、可打开笔记；无块级/页级定位，办公材料无锚点 |
| 变更影响 | ◐ | 索引增量/失效状态有；结论级"可能受影响"未实现（PRD 待细化） |
| 规划 | ◐ | `goal` 有完成谓词与轮次；无 Plan 模式/步骤审批 |
| 工具 | ● | 50+ 工具：读写/移动/删除/补丁/搜索/链接/日记/生态/宿主访问 |
| MCP | ● | `mcp-host.ts` 多 Server、熔断、stdio 确认、工具前缀 |
| Skill/命令 | ● | 三源加载、`activate_skill`、脚本沙箱与信任门、`/` 菜单 |
| 子代理/并行 | ○ | 仅 `subagents/indexer.ts`（内部索引封装），非 Agent 子代理 |
| 审批 | ◐ | 工具权限门 + trust/confirm；无 Safe/Plan/Auto 三档与规则编辑 |
| 沙箱 | ◐ | Skill 脚本在 Worker 一次性执行；无文件系统级沙箱 |
| 回滚 | ○ | 仅 `restore_backup` 恢复插件生态；笔记写入无检查点 |
| 可观测/评测 | ◐ | `usage-stats`、token 校准、诊断页；无 trace/成本/评测集 |
| 图片/PDF/Office/音频 | ◐ | 图片输入（vision）；PDF/Office/音频未见；二进制被排除索引 |
| 产物/导出 | ○ | 未见导出/分享/生成文件能力 |
| 知识工作 | ◐ | 双链读取、日记、最近笔记、大纲、标签/属性查询；无任务/日历/复盘/翻译专用 |
| 本地优先/隐私 | ● | 本地嵌入、无遥测；模型请求/MCP/资源下载有网络边界说明 |
| BYO 模型/路由 | ● | 模型注册表、对话配置、embedding/rerank 可选来源 |
| 成本可见 | ◐ | token 用量与估算；无价格/费用 |
| 同步/协作 | ○ | 依赖 Obsidian 自身同步；无协作 |
| 插件生态 | ● | 搜索/安装/更新/卸载/配置/备份恢复 |
| 引导 | ◐ | 设置页、诊断页、Release Notes；无首次任务引导 |
| 聊天/行内/命令面板 | ◐ | 侧栏聊天 + 命令面板 + 斜杠命令；无编辑器行内/右键动作 |
| 移动端 | ○ | `manifest.json` `isDesktopOnly: true` |

---

## 5. 第三轮：Ratel 代码与文档逐项核对

**本节引用的代码入口**（绝对路径，便于复核）：

| 模块 | 文件 |
|---|---|
| Agent 主循环 | [src/core/agent-loop.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/agent-loop.ts) |
| 工具注册 | [src/core/tool-registry.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/tool-registry.ts) |
| 上下文/压缩 | [src/core/context-manager.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/context-manager.ts) |
| 记忆存储 | [src/core/memory-store.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/memory-store.ts) |
| Goal 收口 | [src/core/goal-runner.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/goal-runner.ts) |
| MCP 编排 | [src/core/mcp-host.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/mcp-host.ts) |
| 工具权限 | [src/core/tool-permissions.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/tool-permissions.ts) |
| Hooks | [src/core/hooks.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/hooks.ts) |
| 工具装配 | [src/main.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/main.ts#L588-L981) |
| 斜杠命令 | [src/ui/chat/input/slash-commands.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/ui/chat/input/slash-commands.ts) |
| 引用增强 | [src/ui/chat/cite-enhance.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/ui/chat/cite-enhance.ts) |
| 图片附件 | [src/core/attachment-store.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/core/attachment-store.ts) |
| 二进制排除 | [src/utils/path-safety.ts](file:///workspace/obsidian-ratel-ksn12dd3/src/utils/path-safety.ts#L181) |
| 插件清单 | [manifest.json](file:///workspace/obsidian-ratel-ksn12dd3/manifest.json) |
| 2.0 PRD | [docs/prd/2.0/README.md](file:///workspace/obsidian-ratel-ksn12dd3/docs/prd/2.0/README.md) |
| 2.0 路线 | [docs/roadmap/2.0.md](file:///workspace/obsidian-ratel-ksn12dd3/docs/roadmap/2.0.md) |

### 5.1 上下文与记忆

| 项 | 判断 | 依据 |
|---|---|---|
| 会话持久化与恢复 | 已有 | `context-manager.ts` load/save；`session-file-store.ts` |
| 分层 system 注入（env/memory/skills/goal） | 已有 | `context-manager.ts` 的 `PromptInjector`，顺序 env→memory→skills |
| 长上下文压缩 | 已有 | 85% 自动压缩、PTL 重试、`/compact` 摘要、tool 结果裁剪 |
| 用户画像 | 部分 | `global.md` 固定区块 + `[pinned]` 分层；无字段化、无确认 |
| 主题记忆 | 已有 | `topics/*.md` + 独立 vectra 索引 + `search_memory` |
| 自动沉淀 | 缺失 | 仅模型调用 `remember`；无对话后提炼、无候选待确认 |
| 记忆效力（来源/适用/替代/失效） | 缺失 | 存储只有 frontmatter `memory_type/updated`；PRD 自述这是待补缺口 |
| 项目记忆 | 部分 | `goal` 记录目标与预算；无项目上下文文件/产物归档 |

### 5.2 检索与引用

| 项 | 判断 | 依据 |
|---|---|---|
| 原词检索 | 部分 | `grep` 仅 Markdown（PRD 已列为缺口） |
| 语义检索 | 已有 | 本地 ONNX 嵌入 + 分片 vectra + Worker 索引 |
| 混合/多查询/重排 | 已有 | 查询改写 + 多查询 + RRF + 可选 LLM/Bailian rerank |
| 链接与反链 | 已有 | `get_links` 复用 metadataCache |
| 来源锚点 | 部分 | `cite-enhance.ts` 把 `[n]` 变可点；跳转到笔记，无块/页定位 |
| 覆盖与盲区说明 | 部分 | 索引状态/失败有；回答层未强制说明"未覆盖/被排除" |
| 变更影响 | 部分 | 索引增量与失效状态；结论级影响未实现 |

### 5.3 Agent 循环

| 项 | 判断 | 依据 |
|---|---|---|
| 主循环/多工具/取消/超时 | 已有 | `agent-loop.ts`；工具 50 步上限、单工具 deadline、AbortSignal |
| 工具权限 | 部分 | `tool-permissions.ts` + trust/confirm；无三档模式与规则管理 UI |
| Hooks | 部分 | 仅 `pre-tool-use` / `post-tool-use` / `post-tool-failure`；无会话/压缩/通知等生命周期钩子 |
| MCP | 已有 | `mcp-host.ts`：差分同步、stdio 确认、熔断、超时 |
| Skill | 已有 | 三源加载、发现排序、激活正文、参考文件、脚本沙箱、信任门、停用 |
| 子代理 | 缺失 | 只有索引子代理封装，不是任务子代理 |
| 规划/计划审批 | 部分 | `goal` 有完成谓词、轮次、预算；无 Plan 模式 |
| 检查点/回滚 | 缺失 | 无笔记级快照；`restore_backup` 仅插件生态 |
| 沙箱 | 部分 | 脚本 Worker 隔离；文件/命令仍走宿主权限 |
| 可观测 | 部分 | 事件流、`devLogger`、诊断页、usage；无 trace 导出 |
| 评测 | 缺失 | 有单测/索引可靠性测试；无 agent 任务评测集 |

### 5.4 输入输出

| 项 | 判断 | 依据 |
|---|---|---|
| 图片输入 | 已有 | `attachment-store.ts`、vision 出站解析、`VISION_UNSUPPORTED` 降级 |
| PDF/Office 输入 | 缺失 | 无解析器；`path-safety.ts` 排除二进制索引；2.0 A/B/C 包仅草案 |
| 音频/转录 | 缺失 | 未见相关代码 |
| 网页/剪藏 | 缺失 | 无 web fetch/clip 工具 |
| 产物/导出 | 缺失 | 未见导出、分享、生成 docx/pdf/pptx |
| 模板 | 部分 | Skill 内有模板与脚本；无通用"笔记模板"入口 |
| 导入 | 部分 | `import_host_file` 可把库外文件复制入库；不解析内容 |

### 5.5 知识工作

| 项 | 判断 | 依据 |
|---|---|---|
| 双链/图谱 | 部分 | 读链接、反链；无图谱分析/社区发现 |
| 日记 | 已有 | `get_daily_note`、`apply_diary_host`、内置 `diary-month-ledger` |
| 任务/日历 | 部分 | 日记 Skill 写时段并接 Day Planner；无任务模型/日历集成 |
| 复盘 | 部分 | 内置"月末复盘"Skill；无结构化复盘产物 |
| 写作/翻译/摘要 | 部分 | 通用对话可做；无专用动作/模板/行内入口 |
| 组织 | 部分 | 目录/标签/属性查询、移动、入口笔记可由 Skill 编排；无内置组织 Skill |

### 5.6 产品能力

| 项 | 判断 | 依据 |
|---|---|---|
| 本地优先/隐私 | 已有 | 本地嵌入、无遥测；网络边界在文档中说明 |
| BYO 模型 | 已有 | 模型注册表、对话配置、OpenAI 兼容端点 |
| 模型路由 | 部分 | 每对话配置 + embedding/rerank 来源；无按任务自动路由 |
| 成本 | 部分 | token 用量/估算；无金额 |
| 同步/协作 | 缺失 | 交给 Obsidian 同步；无协作 |
| 插件生态 | 已有 | 搜索/安装/更新/卸载/配置/备份恢复 |
| 引导 | 部分 | 设置/诊断/Release Notes；无任务式 onboarding |
| 聊天/行内/命令面板 | 部分 | 侧栏 + 命令面板 + 斜杠；无编辑器行内 |
| 移动端 | 缺失 | `isDesktopOnly: true` |

### 5.7 文档与路线图核对（防止把 2.0 当已承诺）

- `docs/prd/2.0/README.md` 明确"不构成 2.0.0 发布范围或实施授权"；`docs/roadmap/2.0.md` 明确"不构成日期排期、版本或实施承诺"。
- 已细化的四本分册：材料接入、知识检索、知识组织、Skill 生态；**认识澄清、确认沉淀、知识效力、阶段上下文、成果生产接续、结论演进**仍只在总体目标里，未形成故事。
- 26 个故事是"验收身份"，不对应 26 份 spec；A/B/C/D/E/F 是交付包，不是版本号。
- 结论：**PDF/Office、Skill 在线安装、局部组织都还是"候选"，不能写进对外能力表**；本报告把它们标为"缺失/部分"而非"已有"。

---

## 6. Ratel 差距清单（按影响排序）

| 优先级 | 差距 | 类型 | 现状 | 外部对标 | 建议归属 |
|---|---|---|---|---|---|
| P0 | PDF/Office 文本接入 + 统一检索 + 页/区域定位 | 能力 | 缺失 | Gemini Notebook、Local GPT、Notion | 2.0 A/B/C 包（先 A） |
| P0 | 写入前 diff/影响范围 + 会话内撤销 | 交互/能力 | 缺失 | Cursor Checkpoint、Cline、Copilot Plan | 横切，先做文件级快照 |
| P0 | 来源锚点（块级/页级）与降级 | 能力 | 部分 | Gemini Notebook、Khoj | 检索分册 |
| P1 | 记忆的确认/来源/适用/失效 | 数据/交互 | 缺失 | Claude auto memory（仅"记住"，也无治理） | KS/KE 待细化 |
| P1 | 只读检索子代理（上下文隔离） | 架构 | 缺失 | Claude Code、Cursor | Agent 循环增强 |
| P1 | Plan 模式（先计划后执行） | 交互 | 缺失 | Cursor、Cline、Copilot | Agent 循环增强 |
| P1 | 回答层覆盖说明（搜了什么/没搜什么） | 交互 | 部分 | Khoj `/notes`、Gemini Notebook 引用 | 检索分册 |
| P1 | 外部网页检索/抓取（可选、显式授权） | 能力 | 缺失 | Khoj `/online`、Cursor Web | 需先定网络边界 |
| P2 | 会话内容搜索 | 交互 | 缺失 | Cursor conversation search | UI |
| P2 | 编辑器行内动作（选中文本→改写/解释） | 交互 | 缺失 | Copilot Quick Ask、Local GPT | UI |
| P2 | 成本（金额）与按任务用量 | 产品 | 部分 | Copilot/Claude 用量 | 设置/诊断 |
| P2 | Agent 评测集与回归 | 工程 | 缺失 | Claude skill evals、Cline JSON | 工程化 |
| P3 | 移动端 | 产品 | 缺失 | Copilot Quick Chat、Smart Connections | 需架构评估 |
| P3 | 任务/日历/复盘的结构化模型 | 知识工作 | 部分 | Notion 数据库、Logseq 任务 | 先 Skill 验证 |
| 不该做 | 多人实时协作、企业权限 | 产品 | — | Cursor Multiplayer | 不做 |
| 不该做 | 云端自主编码代理/多代理市场 | 产品 | — | Devin、Copilot cloud agent | 不做 |
| 不该做 | 生成式音视频/播客/图像创作 | 产品 | — | Gemini Notebook、Notion | 不做 |

---

## 7. 建议（必须有 / 应该有 / 暂不做）

### 7.1 必须有（不做就不能称为"笔记 Agent"）

| # | 建议 | 理由 | 最小验证 |
|---|---|---|---|
| M1 | **文本 PDF 先跑通"读—查—回原件"** | 用户真实材料大量在 PDF；没有它，检索只在 Markdown 里自嗨 | 选 3 份文本 PDF：原词命中、语义召回、按页打开、变更后失效，各留证据 |
| M2 | **来源锚点 + 覆盖说明** | 信任来自可核查；"没搜到"必须能解释 | 每条回答标引用；对排除目录/未处理文件给可见说明 |
| M3 | **写入 diff + 撤销** | 没有回滚，用户不会授权批量改写 | 一次多文件改写：先预览 diff，可部分采用，撤销后内容与索引一致 |
| M4 | **记忆的确认与失效** | 现有记忆会"旧条目冒充有效知识" | 记忆条目带来源/确认/适用范围；原件变化时提示"可能影响" |
| M5 | **Skill 发现的可用性（中文/大量 Skill）** | 已有机制但发现弱；这是"能力扩展"的入口 | 50+ Skill 下用中文任务描述命中正确 Skill 的样本 |

### 7.2 应该有（显著提升，但不阻塞主线）

| # | 建议 | 理由 | 备注 |
|---|---|---|---|
| S1 | 只读检索子代理 | 控制上下文、提升多文件对比质量 | 先只读，避免权限复杂化 |
| S2 | Plan 模式 | 长任务先对齐步骤，减少走偏 | 与 goal 结合：计划即 goal 的步骤 |
| S3 | 权限三档（本次/会话/始终）+ 规则可见 | 现有权限门已存在，缺产品化 | 复用 `tool-permissions.ts` |
| S4 | 会话搜索与"会话笔记" | 把聊天变成可复用资产 | 参考 Copilot 自动存 Markdown |
| S5 | 编辑器行内动作 | 笔记场景最高频入口 | 选中文本→改写/解释/摘要 |
| S6 | 成本与用量面板 | 用户要知道"这次花了多少" | 先 token，后金额 |
| S7 | Agent 评测集（20–30 个任务） | 没有基线就无法证明提升 | 任务成功率/引用正确率/平均步数 |
| S8 | 可选网页检索（显式开关） | 补外部信息入口 | 必须写明外发目的地 |

### 7.3 暂不做（本轮明确不投入）

| # | 不做 | 理由 | 重新评估条件 |
|---|---|---|---|
| N1 | 多人实时协作/企业权限 | 与本地优先定位冲突，需服务端 | 有团队共用 vault 的真实付费需求 |
| N2 | 云端自主代理/多代理编排市场 | 需要云端沙箱、Git 托管、CI，非本产品资产 | 产品边界改为"代做交付" |
| N3 | 音视频/播客/图像生成 | 与知识检索主线弱相关，成本/合规高 | 用户明确要"材料→课程/播客" |

> 说明：3.0 的 UI、产品方向属于复杂决策，按团队规范需用户确认；本报告只给调研结论，不代替决策。

---

## 8. 反例与风险（避免只看向成功案例）

| 事实 | 含义 | 来源 |
|---|---|---|
| Mem 2026-11-16 宣布关停，2026-12-18 只读，2027-01-15 停止访问 | "AI 笔记 SaaS"生命周期风险真实存在；本地 Markdown 是资产保全 | S18 |
| Roo Code 2026-05-15 关停，社区 fork 到 ZooCode | 插件/扩展生态会消失；不要把关键能力押在单一第三方插件 | S11 |
| Smart Composer 自述"单人维护、非活跃开发" | 同上；Ratel 内置能力比"推荐装插件"更可靠 | S24 |
| Smart Composer 提示第三方 OAuth 接 Claude 订阅可能被封号（2026-01） | "借用订阅登录"不是稳定集成方式；BYOK 更可控 | S24 |
| Copilot for Obsidian 的 Agent 依赖本地 OpenCode/Claude/Codex 进程，移动端不可用 | "把外部 Agent 装进 Obsidian"有平台限制；Ratel 桌面限定并非独有 | S22 |
| Obsidian Sync 单文件 5 MB 限制、`main.js` 已约 9.2 MiB（团队知识） | 功能扩张会撞产物体积上限；不能靠堆依赖解决 | 团队知识 |
| Notion AI 的高消耗模型按 credits 计费、需管理员开启 | 能力与成本绑定；Ratel 若做多模型路由需把费用说清 | S17 |
| Gemini Notebook 明确"组织数据不训练、个人除非反馈不训练" | 隐私叙事需要明确边界，不能笼统说"本地=安全" | S20 |

---

## 9. 来源清单

> 访问日期均为 2026-12-18；版本/日期为页面自述。

| ID | 来源 | URL | 版本/日期 |
|---|---|---|---|
| S1 | Claude Code Docs — Create custom subagents | https://code.claude.com/docs/en/sub-agents | 文档，访问 2026-12-18 |
| S2 | Claude Code Docs — How Claude remembers your project | https://code.claude.com/docs/en/memory | 文档，访问 2026-12-18 |
| S3 | Claude Code Docs — Extend Claude with skills | https://code.claude.com/docs/en/skills | 文档，访问 2026-12-18 |
| S4 | Claude Code Docs — Automate actions with hooks | https://code.claude.com/docs/en/hooks-guide | 文档，访问 2026-12-18 |
| S5 | Cursor Docs — Agent | https://cursor.com/docs/agent/overview | 文档，访问 2026-12-18 |
| S6 | Cursor Docs — Agent Skills | https://cursor.com/docs/skills | 文档，访问 2026-12-18 |
| S7 | Cursor Docs — Projects | https://cursor.com/docs/agent/projects | 文档，访问 2026-12-18 |
| S8 | GitHub Docs — About Copilot cloud agent | https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent | 文档，访问 2026-12-18 |
| S9 | Microsoft Learn — Use MCP servers with Copilot | https://learn.microsoft.com/visualstudio/ide/mcp-servers | 文档，访问 2026-12-18 |
| S10 | Cline README | https://github.com/cline/cline | Apache 2.0 © 2026 |
| S11 | Roo Code Docs | https://docs.roocode.com/ | 最后更新 2026-05-15；同日关停 |
| S12 | Continue Docs | https://docs.continue.dev/ | 文档，访问 2026-12-18 |
| S13 | Aider Docs — Usage | https://aider.chat/docs/usage.html | 文档，访问 2026-12-18 |
| S14 | OpenHands Docs — Introduction | https://docs.openhands.dev/overview/introduction | 文档，访问 2026-12-18 |
| S15 | Devin 产品页 | https://devin.ai/ | 产品页，访问 2026-12-18 |
| S16 | Manus 产品页 | https://manus.im/ | Manus 2.0，访问 2026-12-18 |
| S17 | Notion Help — What is Notion AI? | https://www.notion.com/help/notion-ai-faqs | 文档，访问 2026-12-18 |
| S18 | Mem 关停公告页 | https://get.mem.ai/ | 2026-11-16 公告；2027-01-15 关停 |
| S19 | Reflect 产品页 | https://reflect.app/ | Reflect Open，访问 2026-12-18 |
| S20 | Gemini Notebook（原 NotebookLM）产品页 | https://notebook.google/ | 2026-07 更名；访问 2026-12-18 |
| S21 | Copilot for Obsidian README | https://github.com/logancyang/obsidian-copilot | V4，访问 2026-12-18 |
| S22 | Copilot for Obsidian — Copilot Chat / Quick Chat 文档 | https://github.com/logancyang/obsidian-copilot/blob/master/docs/agent-mode-and-tools.md | V4 文档，访问 2026-12-18 |
| S23 | Smart Connections README | https://github.com/brianpetro/obsidian-smart-connections | v4，访问 2026-12-18 |
| S24 | Smart Composer README | https://github.com/glowingjade/obsidian-smart-composer | v1.2.8，维护模式 |
| S25 | Khoj Docs — Chat | https://docs.khoj.dev/features/chat | 文档，访问 2026-12-18 |
| S26 | Khoj Docs — Search | https://docs.khoj.dev/features/search | 文档，访问 2026-12-18 |
| S27 | Reor README | https://github.com/reorproject/reor | AGPL-3.0，访问 2026-12-18 |
| S28 | AnythingLLM Docs | https://docs.anythingllm.com/features/ai-agents | v1.20.0；文档 2026-12-09 |
| S29 | Logseq Docs | https://docs.logseq.com/ | 文档，访问 2026-12-18 |
| S30 | Readwise Reader | https://readwise.io/read | 产品页，访问 2026-12-18 |
| S31 | Text Generator README | https://github.com/nhaouari/obsidian-textgenerator-plugin | README，访问 2026-12-18 |
| S32 | BMO Chatbot README | https://github.com/longy2k/obsidian-bmo-chatbot | README，访问 2026-12-18 |
| S33 | Obsidian Ollama README | https://github.com/hinterdupfinger/obsidian-ollama | README，访问 2026-12-18 |
| S34 | Local GPT README | https://github.com/pfrankov/obsidian-local-gpt | README，访问 2026-12-18 |
| S35 | Windsurf Docs — Cascade | https://docs.windsurf.com/windsurf/cascade/cascade | 文档，访问 2026-12-18 |
| S36 | Ratel 2.0 PRD | `docs/prd/2.0/README.md` | v0.7 草案，2026-10-23 |
| S37 | Ratel 2.0 路线 | `docs/roadmap/2.0.md` | 草案，2026-10-23 |
| S38 | Ratel CHANGELOG | `CHANGELOG.md` | 1.6.0，2026-12-07 |

> 第三方聚合站（taskade、datacamp、aiwiki、promptquorum 等）只用于交叉核对，不作为结论唯一依据；未列入上表。

---

## 10. 未覆盖项与下一步

| 未覆盖 | 原因 | 建议 |
|---|---|---|
| 逐一试用 30+ 产品 | 环境与账号成本 | 选 5 个深挖对象做 2 小时实操，记录截图与步骤 |
| 价格/套餐/区域可用性 | 变化快，且非本次问题 | 单独做商业调研 |
| 移动端实测 | 无设备 | 只按官方文档标记 |
| Ratel 运行验收 | 本次只做静态阅读 | 用 Sandbox 预览库按 M1–M5 各跑 1 个代表任务 |
| 评测基线 | 无现成评测集 | 先建 20–30 个"笔记任务"样本，再谈提升 |
| 2.0 技术选型 | PRD 明确待定 | 不在本报告给选型结论 |

---

### 附：一句话总结

**外部 Agent 已经把"计划—执行—审批—回滚—可观测"做成产品基线；笔记 Agent 的差异化不在模型，而在"来源可核查 + 记忆可治理 + 材料真可用"。Ratel 的检索与 Skill 底座不弱，最短的木板是材料接入、写入回滚与来源锚点；把这三块补上，比追多代理/音视频更能提升真实任务成功率。**
