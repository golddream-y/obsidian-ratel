# Ratel 定位差距分析

> **文档性质（2026-12-19 标注）：独立分析稿。** 不构成设计变更或需求，不改变 2.0 草案 / roadmap / PRD / 整体设计；不作为实施依据，也不作为对外表述的依据。
>
> 2026-12-19 · 范围：只回答「Ratel 应该占住哪个 job、怎么说」，不做功能清单、不改代码与仓库文档
> 挂起项：撤销范围、记忆边界、2.0 文档同步（见决策记录 v2 §7）——本文不裁决它们，只说明定位结论对它们的约束
> 证据口径：〔一手〕= 竞品官方页面/README 或本仓代码与文档；〔报告 §x〕= 横向调研报告；〔推断〕= 由前两者推导，未实测
> 访问日期：竞品页面 2026-12-18/19；本仓 HEAD `028314c`

---

## 0. 一页结论

**Ratel 现在被当成「能力很多的 Obsidian AI 聊天插件」，而不是任何一个 job 的默认选择。**
原因不是功能少，而是它同时对外讲三个不同的自己：README 讲「找笔记 + 完成任务 + 搭工作流」〔一手：[README](file:///workspace/obsidian-ratel-tgzsev18/README.md#L9-L13)〕，产品总纲讲「主动智能的知识与环境管理 Agent」〔一手：[overview.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/overview.md#L6)〕，2.0 PRD 讲「有持续任务的知识工作者的沉淀—消费—生产」〔一手：[2.0 README](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L13)〕。三者对应不同用户、不同 job、不同 proof，用户无法复述「它是干什么的」。

| 判断 | 结论 |
|---|---|
| Ratel 是否占住某个 job | **没有**。检索被 Smart Connections/Khoj 占住、写作被 Smart Composer/Smart Chat 占住、库内多步执行被 Copilot V4 占住、材料产出被 Gemini Notebook/Notion 占住、数据所有权被 Obsidian 宿主占住 |
| 唯一空着的两个 job | 「知识效力治理」（Mem 退场后无人接）与「环境维护」（Ratel 有雏形但只有自己讲） |
| 与最强竞品的正面差异 | Copilot V4 卖「把最强的外部 Agent 装进 Obsidian」〔一手〕；与它比 Agent 能力、比后端数量必输。Ratel 的可比维度只有「改动是否可核可撤、是否只在你库里发生」 |
| 推荐定位 | **A：本地、可核查、可撤销的「写入型」笔记 Agent**（C 中文/本地作为差异修饰，B 作为后续升级，见 §5） |
| 一句话 | *Ratel 是 Obsidian 里的笔记 Agent：用你自己库里的材料写出能核查的稿子，动你的笔记之前先给你看改动，改完能撤回。* |
| 最大风险 | 把「撤销/写前 diff」当成路线图项而非定位 proof，导致对外先说「AI 助手」，最后仍回到功能清单竞争 |

**必须先说清的一件事**：推荐定位的三个 proof 中，只有「笔记是普通 Markdown + 本地索引 + 无遥测」已交付；「写入可撤销」「块级/页级回原处」尚未交付（块偏移数据已有、跳转 UI 未做）〔一手：[search-vault.ts#L17-L18](file:///workspace/obsidian-ratel-tgzsev18/src/tools/search-vault.ts#L17-L18)、[MarkdownView.svelte#L96-L99](file:///workspace/obsidian-ratel-tgzsev18/src/ui/components/MarkdownView.svelte#L96-L99)〕。**定位可以先定，但「可撤销」这类词必须在 proof 交付后才能对外说**，否则是过度承诺。

---

## 1. 竞品定位卡（7 个，全部一手核对）

### 1.1 Copilot for Obsidian（V4）——最强对手，卖的是「接入最强 Agent」

| 项 | 内容 |
|---|---|
| 一句话定位 | 「Agents for your Obsidian vault」：把 OpenCode / Claude Code / Codex 装进 Obsidian，用于研究、写作与知识工作〔一手：[README](https://github.com/logancyang/obsidian-copilot)〕 |
| 目标用户 | 已订阅 Claude/ChatGPT 或已有 API Key、想在自己库里用最强 Agent 的人（README 直接写「Already pay for Claude or ChatGPT? Bring that access to Copilot」） |
| 核心 job | 在库内跑多步 Agent 任务（研究 → 写作 → 改文件），并且用你已有的模型账号 |
| 证明点 | 三种后端可选；Projects 给长期工作独立指令与历史；Skills 一次编写跨 agent 启用；Quick Ask 选中即问；权限卡可逐次/永久允许并可编辑已批准规则〔一手：README + [agent-mode-and-tools.md](https://github.com/logancyang/obsidian-copilot/blob/master/docs/agent-mode-and-tools.md)〕 |
| 短板 | Agent 是桌面能力、依赖本地进程（FAQ 明说移动端只有 Quick Chat/Commands/Quick Ask）；Plan 档只有 Claude 支持、推荐的 OpenCode 没有 Plan；权限档随后端裁剪，行为不完全一致；核心执行质量取决于外部 CLI，不是自家资产；托管后端闭源〔一手：同上〕 |

### 1.2 Smart Connections（含 Smart Chat 分拆）——卖「不用管就能连起来」

| 项 | 内容 |
|---|---|
| 一句话定位 | 「Save time linking, tagging, and organizing」：本地嵌入自动找出与你当前工作语义相关的笔记〔一手：[README](https://github.com/brianpetro/obsidian-smart-connections)〕 |
| 目标用户 | 有几百到几千篇笔记的 Obsidian 重度用户、研究者、写作者、终身学习者（README 自述「Is this you?」） |
| 核心 job | 找回与当前内容相关的旧笔记、发现该连的笔记 |
| 证明点 | 零配置内置本地嵌入模型；Connections 视图 + Lookup 语义搜索；Smart Context 一键把相关笔记打包成上下文；移动端可用；核心源码可见、本地优先〔一手：同上〕 |
| 短板 | 明确不是全文搜索替代（README 提醒语义查询与字面搜索不同）；聊天已拆成独立插件 Smart Chat，能力边界被切碎；高级能力进 Pro（付费/赞助），核心与 Pro 的界线对用户是认知成本；不做写入安全、不做任务闭环〔一手：同上；〔推断〕边界判断〕 |

### 1.3 Smart Composer——卖「像 Cursor 一样写笔记」

| 项 | 内容 |
|---|---|
| 一句话定位 | 「helps you write efficiently with AI by easily referencing your vault content」，灵感来自 Cursor 与 ChatGPT Canvas〔一手：[README](https://github.com/glowingjade/obsidian-smart-composer)〕 |
| 目标用户 | 想边写边用 AI、习惯 `@` 引用上下文的写作者 |
| 核心 job | 在写作过程中引用库内材料、按建议改稿 |
| 证明点 | `@文件/文件夹` 精确选上下文；Apply Edit 一键应用建议；Vault Search（RAG）；MCP；Prompt 模板；多 provider〔一手：同上〕 |
| 短板 | **单人维护、明确「not under active development」**；PDF/DOCX 仍在 roadmap；订阅式登录有封号风险（README 自述 2026-01 起 Anthropic 限制第三方 OAuth）；无回滚、无权限卡式审批〔一手：同上〕 |

### 1.4 Notion AI——卖「工作区里的队友」

| 项 | 内容 |
|---|---|
| 一句话定位 | 「integrated into your Notion workspace so that you can unlock knowledge and complete tasks with one click」，内置的 personalized teammate〔一手：[Notion Help](https://www.notion.com/help/notion-ai-faqs)〕 |
| 目标用户 | 已在 Notion 里放项目、任务、文档的团队与个人（Business/Enterprise 为主，Free/Plus 只有少量试用） |
| 核心 job | 在同一个工作区里完成任务：建库、改页面、跨应用检索、会议记录 |
| 证明点 | Notion Agent 可建改页面与数据库；Enterprise Search 连 Slack/Drive；Notetaker 转写会议；AI block；执行前可审计划〔一手：同上〕 |
| 短板 | 闭源云、数据在工作区而非本地文件；高消耗模型按 credits 计费且需管理员开启；与 Obsidian/本地 Markdown 用户不重叠；「任务与数据库」是它的地基，不是笔记结构〔一手：同上〕 |

### 1.5 Gemini Notebook（原 NotebookLM）——卖「只基于你的来源回答」

| 项 | 内容 |
|---|---|
| 一句话定位 | 「Your AI-powered research partner / Understand anything」，回答始终 grounded 在你提供的材料上〔一手：[notebook.google](https://notebook.google/)〕 |
| 目标用户 | 学生、研究者、需要把一批资料变成可讲/可学材料的人（公开 notebook 有 267 个来源的案例） |
| 核心 job | 把一堆来源变成理解与产物：问答、摘要、幻灯片、思维导图、音频/视频概览、闪卡、测验 |
| 证明点 | source-grounded 明确减少幻觉（官方 FAQ 自述）；产物类型多且成品化；组织/学校数据不用于训练；网页与移动端可用〔一手：同上〕 |
| 短板 | 云端产品，材料要上传；没有本地文件所有权；删除的 notebook 无恢复；产物是「学习/汇报材料」而非你的笔记；与 Obsidian 工作流不互通〔一手：同上〕 |

### 1.6 Mem（关停背景）——「AI 笔记 SaaS」这一类的生命周期证据

| 项 | 内容 |
|---|---|
| 一句话定位 | 曾以 AI 笔记/记忆工作区著称（用户把「想法、会议记录、想记住的事」托付给它）〔一手：[关停页](https://get.mem.ai/) 的措辞〕 |
| 目标用户 | 想要「自动组织 + 记忆」的个人知识工作者 |
| 核心 job | 记下来、之后能被找回来 |
| 证明点（历史） | 自动整理与语义找回是这一类产品的核心承诺〔〔报告 §2.2〕；本页只保留关停事实〕 |
| 短板 / 事实 | 2026-11-16 宣布关停；2026-12-18 起只读；2027-01-15 停止访问；官方提供导出到 Obsidian 等〔一手：同上〕。**教训：托管型「第二大脑」的用户资产与产品寿命绑定；本地 Markdown 是资产保全手段**〔推断，与报告 §8 一致〕 |

### 1.7 通用 Agent 参照（Claude Code / Cursor）与 Obsidian 宿主

| 对象 | 一句话定位 | 目标用户 / 核心 job | 证明点 | 对 Ratel 的意义（短板即边界） |
|---|---|---|---|---|
| Claude Code | 「agentic coding tool that reads your codebase, edits files, runs commands」，终端/IDE/桌面/浏览器均可〔一手：[overview](https://code.claude.com/docs/en/overview)〕 | 开发者；把改代码这件事交给 Agent | 读全库、改文件、跑命令、接开发工具；子代理与记忆（〔报告 §2.1〕） | 它的 job 是「交付代码」，不是「维护你的笔记」；把它当标杆会得出错误的「Plan/子代理必须有」结论 |
| Cursor | 「Agent is Cursor's assistant that can complete complex coding tasks independently」，Projects 由协调者派活〔一手：[Agent 文档](https://cursor.com/docs/agent/overview)〕 | 开发者/团队；从需求到可合并改动 | Checkpoints 可回到任意点；会话搜索；`/goal`；steering；工具无调用上限 | 它把「回滚」做成了默认体验——这恰是 Ratel 缺的，也是可迁移的 proof，而不是去抄它的多代理 |
| Obsidian 宿主 | 「Sharpen your thinking. The free and flexible app for your private thoughts」；笔记私有存本地、开放格式、上千插件、Sync 端到端加密、Publish〔一手：[obsidian.md](https://obsidian.md/)〕 | 所有本地知识工作者；长期拥有并连接自己的笔记 | 本地文件所有权、双链/图谱/Canvas、插件生态、同步与发布 | 「隐私/本地/数据所有权」已被宿主占住——Ratel 说这句不是差异，只是继承；宿主的短板是**不会替你动手**（不改写、不维护、不判断） |

### 1.8 一句话看格局

- 「找回」和「写作」是红海，「材料变产物」是云端产品的强项，「库内执行」被 Copilot 用外部 Agent 占住，「数据所有权」是宿主的。
- 唯一没有被占住、且与笔记强相关的是：**改动的可信度**（改前可看、改后可撤、改完索引一致）和**知识的效力**（哪条还有效、依据是什么）。
- Mem 退场说明「托管型记忆」有生命周期风险，但也说明这个 job 真实存在——只是没人用本地方式接住。

---

## 2. Ratel 当前定位：它现在被当成什么

### 2.1 三套并存的自我叙述（这是问题的根）

| 来源 | 它说自己是 | 承诺的 job | 是否已交付 |
|---|---|---|---|
| README 首屏 | 「AI assistant that can read notes and take action inside Obsidian」+ 三个并列场景：找笔记 / 把材料变成文档 / 装好日记工作流〔一手：[README#L9-L13](file:///workspace/obsidian-ratel-tgzsev18/README.md#L9-L13)〕 | 三个 job 同时承诺 | 部分（检索、写入、生态安装可用） |
| 插件描述（manifest） | 「Make your vault simpler to use. Set up a scene in chat, remember how you work, and keep cited search and goals.」〔一手：[manifest.json](file:///workspace/obsidian-ratel-tgzsev18/manifest.json)〕 | 让库更好用 + 记忆 + 引用检索 + goal | 是（但仍是并列名词） |
| 产品总纲 | 「主动智能的 Obsidian 知识与环境管理 Agent」，支柱 A 主动简报 / B 图知识管理 / C 生态管理〔一手：[overview.md#L6-L14](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/overview.md#L6-L14)〕 | 主动提醒 + 知识治理 + 环境维护 | **支柱 A 未交付**（Heartbeat/洞察收件箱仍是后续），C 部分交付 |
| 2.0 PRD | 「面向有持续任务和长期积累的个人知识工作者」的沉淀—消费—生产闭环〔一手：[2.0 README#L13](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L13)〕 | 知识工作全流程 | 草案，非承诺 |

Ratel 自己的定位文档在 0.6.1 时期就写下过同一诊断：「**它仍以功能清单对外叙事**：图谱、检索、扩展、模型与隐私并列，用户难以快速理解为什么值得长期使用」〔一手：[positioning.md#L7](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/positioning.md#L7)〕。这条诊断今天仍成立，只是清单更长了。

### 2.2 用户实际把它当成什么〔推断，证据如下〕

| 用户心智 | 支持证据 | 反证（说明它本可以不是） |
|---|---|---|
| 「又一个 Obsidian AI 聊天插件」 | 入口是 ribbon + 侧栏聊天；README 首句自称 assistant；与 Copilot/Smart Chat 同一形态 | goal、记忆、AGENTS.md 约定、生态回滚都不是聊天插件该有的东西 |
| 「检索/问答工具」 | 引用可点、检索质量是主要宣传点；用户指南前几节围绕「问库」 | 它能改笔记、装插件、跑多步任务，但被放在第三、四节 |
| 「装插件/配环境的助手」 | 日记 Skill 安装 Templater/Dataview/Day Planner 是 README 第一个大标题场景 | 这是最独特的能力，却没有成为定位句 |
| 「中文用户的本地方案」 | 中文文档齐全、DeepSeek/Ollama 首选、本地嵌入 | 对外没有把「中文」说成定位，只是配置选项 |

结论：**Ratel 的用户心智落后于它的能力**——它已经在做「写入 + 约定 + 回滚 + 目标」这类 Agent 该做的事，但对外仍在用「助手 + 功能」的语言，于是被归到最拥挤的那一类里。

---

## 3. 定位差距（job 与叙事，不是功能）

### 3.1 六个 job 的占位情况

| Job | 谁占住 | Ratel 现状 | 差距性质 |
|---|---|---|---|
| J1 找回旧笔记 | Smart Connections / Khoj / 宿主搜索 | 有能力、质量不弱 | **红海，不做主打** |
| J2 材料变产物（报告/幻灯片/播客） | Gemini Notebook / Notion AI | 能做文档草稿，不做幻灯片/音视频 | **不该在这里比**（且已决定不做音视频/Office） |
| J3 边写边改 | Smart Composer / Smart Chat / Copilot Quick Ask | 有写入工具，没有行内入口 | **入口之争，不是定位之争** |
| J4 库内多步执行 | Copilot V4（外部 CLI） | 有 goal + 工具 + 权限，但无 Plan/无回滚 | **正面对撞会输**（它的后端更强、更全） |
| J5 知识效力（哪条还有效、依据是什么） | 无人（Mem 退场；Claude memory 只做「记住」） | 有 memory + AGENTS.md 约定，但无确认/失效 | **空位，且只有 Ratel 有地基** |
| J6 环境维护（插件/模板/目录） | 无人 | 有安装/配置/回滚/变更日志 | **空位，但卖点窄且敏感** |

### 3.2 与 Copilot for Obsidian 的差异（该比什么、不该比什么）

| 维度 | Copilot V4 | Ratel | 判断 |
|---|---|---|---|
| 执行能力 | 借 OpenCode/Claude/Codex，后端强、更新快 | 自家 agent loop + 50 步上限 + 工具权限 | **不比**。比不过，且比了就把自己定义成「更弱的 Copilot」 |
| 模型策略 | 可带自己的 Claude/ChatGPT 订阅 | BYO 端点（DeepSeek/Ollama/OpenAI 兼容） | 不比「谁支持更多」；只说「不绑订阅」 |
| 库内语义 | 通用文件工具 + 宿主上下文 | 中文检索、混合检索、块偏移、链接工具、AGENTS.md 约定 | **可比**：它是「通用 Agent 进库」，Ratel 是「为这个库调过的 Agent」 |
| 改动可控性 | 宿主 CLI 的权限卡 + diff，规则可编辑 | 三档权限 + 逐工具规则 + 会话授权（已有）；**无 diff 预览、无撤销** | **这是决胜点，但 Ratel 现在是落后的** |
| 环境维护 | 不涉及 | 插件安装/配置/回滚 + 变更日志 | **独有**，可作 proof，不宜作主定位 |
| 平台 | Agent 桌面限定，移动端只 Quick Chat | 桌面限定，无移动 | 平手，不要拿来说事 |

一句话：**Copilot 卖「把最强的 Agent 借给你」，Ratel 只能卖「这个 Agent 只为你的库负责，且它动过的东西你能查、能撤」。**

### 3.3 能力的三类归属（定位支撑 / 中性 / 噪音）

| 类别 | 能力 | 理由 |
|---|---|---|
| **定位支撑** | 引用可打开、块偏移、混合检索、中文检索质量 | 「可核查」的物理基础 |
| | 写入工具（write/edit/append/apply_patch 原子补丁）、三档权限、逐工具规则、goal grant | 「可控写入」的物理基础 |
| | 目录级 AGENTS.md 约定、记忆、goal 完成谓词 | 「按你的约定干活」的证据 |
| | 本地嵌入、无遥测、普通 Markdown、BYO 模型 | 「东西还在你手里」的证据 |
| **中性**（可讲但不撑定位） | Skill/MCP/子代理、生态安装与回滚、多会话、模型注册表 | 是能力深度，不是选择理由；放在「为什么可信」而不是首屏 |
| **噪音**（与定位冲突或抢首屏） | 「支持最多模型/工具/协议」 | 定位文档已明确不以它为叙事〔一手：[positioning.md#L83](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/positioning.md#L83)〕 |
| | 多格式材料/Office | 已决定不做核心（决策记录 v2），继续提就是承诺漂移 |
| | 主动智能/简报/洞察收件箱 | 未交付，且与「写入可信」是两种人格，同时讲会互相削弱 |
| | 音视频/播客/图像 | 不做，且会把 Ratel 拉进 Gemini Notebook 的战场 |
| | 工具数量（50+）、界面动效 | 不构成 job，容易强化「玩具/插件」心智〔推断〕 |

---

## 4. 三个可选定位

### 4.1 A：本地、可核查、可撤销的「写入型」笔记 Agent

| 项 | 内容 |
|---|---|
| 目标用户 | 已经在 Obsidian 里长期积累、需要「把材料变成可交付笔记」的人：研究分析、方案/汇报、培训备课、内容初稿（与 2.0 首批用户一致〔一手：[2.0 README#L13](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L13)〕） |
| 核心 job | 「把我库里的材料变成一篇能用的稿子，并且安全地写回去」 |
| Proof points | ① 结论可点回原文（块级/页级，跳不动就说明）；② 写入前给 diff、可撤销、撤销后索引一致；③ 改动受权限与目录约定约束，笔记仍是普通 Markdown |
| 要放弃什么 | 放弃「通用 AI 助手」叙事；放弃与 Copilot 比 Agent 能力/后端数量；放弃首屏讲模型与协议；放弃音视频与 Office |
| 风险 | ①②尚未交付，定位先于 proof 会变成空话；「可撤销」若只做会话内 N 次，用户可能理解为「永久版本树」（需在文案里限定）；写入型 Agent 对信任要求最高，一次静默失败就毁掉定位 |
| 证据支撑 | 竞品普遍弱在这里：Copilot 有权限卡但 diff/回滚依赖宿主 CLI 且不一致〔一手〕；Smart Composer 有 Apply Edit 无回滚〔一手〕；Cursor 的 Checkpoint 证明「可回滚」是可感知卖点〔一手〕 |
| 反证/待验证 | 用户是否愿意让 Agent 直接写笔记（还是只要草稿）未有数据；需用评测样本测「写入任务占比」 |

### 4.2 B：知识生命周期 Agent（确认、失效、演进）

| 项 | 内容 |
|---|---|
| 目标用户 | 长期维护同一批结论的人：研究者、咨询/产品、需要「上次的结论还算不算数」的人 |
| 核心 job | 「告诉我哪条结论还有效、依据是什么、什么时候该改」 |
| Proof points | ① 记忆条目带来源/时间/适用范围；② 原件变更时提示「可能影响」而不自动改写；③ 冲突或旧版本可辨认，用户可确认/拒绝 |
| 要放弃什么 | 放弃「快速问答」的即时满足；放弃把记忆当自动摘要（会退化成 Mem 式黑箱）；放弃「全库治理」的宏大承诺 |
| 风险 | **需求未被验证**：报告与决策记录都判断它不构成选择理由（外部无人以此获客）；成本接近一个交付包；做浅了是标签，做深了是数据库，容易两头不讨好；Mem 的失败说明「托管记忆」的模式风险，但不证明本地治理有人买 |
| 证据支撑 | 2.0 把它列为核心循环但排除在当前批次〔一手：[roadmap#L11](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L11)〕；Ratel 已有 memory + AGENTS.md 约定作为地基 |
| 反证/待验证 | 无付费/使用证据；破例条件已写在决策记录（失败 Top2 才升级） |

### 4.3 C：中文优先的本地知识 Agent

| 项 | 内容 |
|---|---|
| 目标用户 | 中文笔记为主、对数据外发敏感、常用 DeepSeek/Ollama 的用户 |
| 核心 job | 「中文库能查准、中文任务能听懂、内容不出本机」 |
| Proof points | ① 中文检索与中文任务命中（含 Skill 发现）；② 本地嵌入 + 本地模型可全离线（除模型下载）；③ 中文文档与中文错误提示完整 |
| 要放弃什么 | 放弃英文市场优先的叙事；放弃「全球最流行插件」的规模目标 |
| 风险 | 中文是**修饰**不是 job——只讲中文会把自己做成区域版工具；且中文检索质量目前没有公开基线（Skill 发现自述中文整句命中低〔一手：[skill-activator.ts#L54-L56](file:///workspace/obsidian-ratel-tgzsev18/src/skills/skill-activator.ts#L54-L56)〕）；「本地」已被宿主占住，单独讲没有差异 |
| 证据支撑 | 产品默认首选 DeepSeek/Ollama、中文文档齐全〔一手：README/manifest〕 |
| 反证/待验证 | 中文优势无法被非中文用户感知，无法支撑增长；作为 proof 而非定位更安全 |

---

## 5. 推荐：A 为主，C 作修饰，B 作升级路径

**为什么是 A，不是 B：** A 的 proof 可以在一到两个批次内被真实交付（写入快照、diff、块级跳转），且竞品在此处最弱；B 的 proof 需要新数据模型与迁移，且需求未被验证——把定位押在未验证的 job 上，会重演「功能很多但说不清」的问题。
**为什么不是 C 单独：** 中文是「服务谁」的修饰，不是 job；写进定位句会缩窄到区域市场。
**为什么 B 仍要留：** 它是最有可能在 A 之后自然长出的第二层（写了、改了，才谈得上「哪条还有效」），但必须以 A 的 proof 成立为前提。

### 5.1 Positioning statement

> **中文**：Ratel 是 Obsidian 里的笔记 Agent——用你自己库里的材料写出能核查的稿子；动你的笔记之前先给你看改动，改完能撤回。
>
> **English**: Ratel is the note agent for your Obsidian vault. It drafts from your own notes with sources you can open, and every change it makes to your notes is shown first, reversible, and still just Markdown.

（对外英文可再短：*Drafts from your notes. Changes you can see and undo.*）

### 5.2 三个 proof points（按可验证性排序）

| # | Proof | 现在是否成立 | 验收方式 |
|---|---|---|---|
| 1 | **东西还在你手里**：笔记是普通 Markdown，索引在本地，无遥测，模型自选（含 Ollama 全本地） | **已成立** | 断网 + 关插件后笔记仍可读；网络面板无遥测请求 |
| 2 | **结论能回到原处**：每个引用可打开原笔记；块级/页级跳转，跳不动明说 | 部分（引用可点开笔记；块偏移已有、跳转未做；PDF 页未做） | 20 条引用逐条核对：打开位置与引用一致或明确降级 |
| 3 | **改动可看可撤**：写前 diff、一次撤销、撤销后检索一致 | **未成立**（无快照、无 diff 预览） | 3 文件改写 → 预览 → 撤销 → 正文与检索结果一致 |

使用规则：**proof 2 完成前不说「精确到块/页」；proof 3 完成前不说「可撤销」「安全写入」**。在此之前，对外只能说 proof 1 + 「会把改动列出来」（现状是工具卡片展示，不是 diff 预览）。

### 5.3 不要再这样说

| 不要再说 | 原因 |
|---|---|
| 「主动智能 / 主动简报 / 洞察收件箱」 | 未交付，且是另一种产品人格；先讲会让用户等一个不存在的东西 |
| 「多格式材料接入 / Office 支持」 | 已决定不做核心（决策记录 v2），继续提即承诺漂移 |
| 「支持最多模型/工具/协议」「50+ 工具」 | 定位文档已明确不作为首要叙事；这类比较把用户推向功能军备竞赛 |
| 「第二大脑 / 知识管理平台」 | 被宿主与 Notion 占住，且暗示要迁移工作流 |
| 「让 Obsidian 更好用」 | 无 proof 的空承诺，也与「笔记 Agent」不是一回事 |
| 「把 Claude Code / Codex 装进 Obsidian」 | 这是 Copilot 的句子，跟着说必输 |
| 「AI 助手 / AI 聊天」 | 所有同类插件都这么说，等于没有定位 |
| 「替代 ChatGPT/Notion 做研究」 | 把战场让给云端产品，且输在产物形态（幻灯片/音视频） |

---

## 6. 与决策记录 v2 的关系（不裁决挂起项）

- 本文不改变任何范围决定；撤销范围、记忆边界、2.0 文档同步仍挂起。
- 但定位结论对它们有**约束**（不是新功能）：
  - 若采纳 A，**撤销是 proof point 而非路线图选项**——它的「最小可做」边界（会话内 N 次 vs 跨会话）直接影响对外能说什么，因此 Q1 不能无限期挂起。
  - 若采纳 A，**块级/页级跳转从「下一步的可选项」变成对外承诺的前置条件**（proof 2）。
  - 若采纳 A，记忆治理（B）应保持「不提前」，因为提前会把定位拉回「知识生命周期」。
- 若最终不采纳 A（例如选择 B），则 proof 顺序与对外文案需整体重写，撤销的优先级会下降。

---

## 7. 证据与未验证项

**一手页面（2026-12-18/19 访问）**
- Copilot for Obsidian README：https://github.com/logancyang/obsidian-copilot
- Copilot 权限档/Plan 后端差异：https://github.com/logancyang/obsidian-copilot/blob/master/docs/agent-mode-and-tools.md
- Smart Connections README：https://github.com/brianpetro/obsidian-smart-connections
- Smart Composer README：https://github.com/glowingjade/obsidian-smart-composer
- Notion AI Help：https://www.notion.com/help/notion-ai-faqs
- Gemini Notebook 产品页：https://notebook.google/ ；更名公告：https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/
- Mem 关停页：https://get.mem.ai/
- Claude Code Overview：https://code.claude.com/docs/en/overview
- Cursor Agent：https://cursor.com/docs/agent/overview
- Obsidian 官网：https://obsidian.md/

**本仓**
- [README.md](file:///workspace/obsidian-ratel-tgzsev18/README.md#L9)、[manifest.json](file:///workspace/obsidian-ratel-tgzsev18/manifest.json)、[prd/overview.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/overview.md#L6)、[prd/positioning.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/positioning.md#L7)、[prd/2.0/README.md](file:///workspace/obsidian-ratel-tgzsev18/docs/prd/2.0/README.md#L13)、[roadmap/2.0.md](file:///workspace/obsidian-ratel-tgzsev18/docs/roadmap/2.0.md#L11)
- [search-vault.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/search-vault.ts#L17)、[MarkdownView.svelte](file:///workspace/obsidian-ratel-tgzsev18/src/ui/components/MarkdownView.svelte#L96)、[tool-permissions.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/tool-permissions.ts#L14)、[goal-grant.ts](file:///workspace/obsidian-ratel-tgzsev18/src/core/goal-grant.ts#L16)、[note-agents.ts](file:///workspace/obsidian-ratel-tgzsev18/src/tools/note-agents.ts#L12)、[skill-activator.ts](file:///workspace/obsidian-ratel-tgzsev18/src/skills/skill-activator.ts#L54)

**未验证 / 需要补的数据**
| 项 | 状态 |
|---|---|
| Copilot 的实际下载量与留存（README 自述「most-downloaded AI plugin」，未第三方核实） | 自述，未核实 |
| Gemini Notebook「50+ 格式」 | 产品页未直接写；〔报告 §2.2〕口径，未在一手页面确认 |
| Notion AI 的 credits 价格与团队渗透 | 只确认「按 credits 计费且需管理员开启」，未核实价格 |
| 用户是否愿意让 Agent 直接写笔记（A 的核心假设） | **未验证**；需评测样本统计「改写/生成」任务占比与接受率 |
| 中文检索相对英文的质量差 | 无公开基线；Skill 发现已有自述短板 |
| 「撤销」是否被用户感知为价值 | 未验证；可参考 Cursor Checkpoint 的公开叙事，但不能当 Ratel 的证据 |
