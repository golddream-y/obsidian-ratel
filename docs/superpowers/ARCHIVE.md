# 归档索引(ARCHIVE)

> 已实施完成 / 废弃的 spec / plan 索引。活跃项见 [STATUS.md](STATUS.md);归档流程见 AGENTS.md § 文档归档流程。
>
> - 归档目录:`archive/<id>/`,内含 spec / plan 原文件与 `execution-log.md`(完整执行历史:commit SHA / 测试数据 / plan 偏差)
> - 同一 spec 多个 plan 分多次归档的,记录分行列出(如 S-MEMORY、S-MCP-HOST、S-MD-PREVIEW)

---

## 统计

> **统计口径**:「条」= 下方按月索引表的**数据行数**(同一 spec 多次归档按多行计);「目录」= `archive/` 下的目录个数。两者分别统计,不相加。

**按月归档记录数**(共 108 条,98 个目录)

```mermaid
xychart-beta
    title "按月归档记录数"
    x-axis ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]
    y-axis "记录数" 0 --> 25
    bar [17, 23, 25, 19, 12, 1, 11]
```

**归档形态分布**

> 形态按索引表「备注」列的标注判定:含 `Superseded` 记为被取代,含 `Abandoned` 记为未实施/中途废弃,其余记为完成归档。三者之和等于总条数。

```mermaid
pie showData title 归档形态分布
    "完成归档" : 94
    "Abandoned(未实施/中途废弃)" : 3
    "Superseded(被取代)" : 11
```

---

## 2026-12

| ID | 归档目录 | 日期 | 备注 |
|---|---|---|---|
| S-MULTI-SESSION-RUNTIME | [archive/S-MULTI-SESSION-RUNTIME/](archive/S-MULTI-SESSION-RUNTIME/) | 12-08 | REQ-1-SESS-001：运行与视图分离（切走不打断）、同会话 FIFO 排队轮边界派发、并发上限 4 + 队列超限等待空位、当前静默 + 后台 Notice 送达；A 方案交互（chip 融合计数、下拉分段、队列区）。7 Task 双评审，351 文件 / 3249 测试通过；随 1.6.0 发布（`028314c`，tag `1.6.0`） |
| S-CHAT-PROFILE-DELETE | [archive/S-CHAT-PROFILE-DELETE/](archive/S-CHAT-PROFILE-DELETE/) | 12-23 | 对话配置删除：列表行「⋯」菜单 + 详情页危险区、确认弹窗、删当前套自动切相邻、密钥序号高水位；同步修复详情页返回/空白页/窗口覆盖/模型价格。随 1.7.0 发布（`7674dfa`，tag `1.7.0`） |
| S-THINKING-DEFAULT | [archive/S-THINKING-DEFAULT/](archive/S-THINKING-DEFAULT/) | 12-23 | thinking 默认策略：主循环默认 enabled、辅助短任务 disabled、已知不支持端点省略、未知端点 400 去掉字段重试一次并按 `apiBase/model` 记住；不加设置项。随 1.7.0 发布（`7674dfa`，tag `1.7.0`） |
| S-SKILL-STORE | [archive/S-SKILL-STORE/](archive/S-SKILL-STORE/) | 12-23 | 技能分发 V1：技能商店、安装/更新/卸载/回滚、索引固定版本与 sha512 校验、不跑 npm 安装脚本、托管清单与修复清单；索引暂为空（后续上架）。随 1.7.0 发布（`7674dfa`，tag `1.7.0`） |
| S-KM-04 | [archive/S-KM-04/](archive/S-KM-04/) | 12-29 | Superseded。独立面板和逐条纠正流程由[对话方案](archive/S-KM-04-AUTO/)取代。 |
| S-KM-04-SKILL | [archive/S-KM-04-SKILL/](archive/S-KM-04-SKILL/) | 12-29 | Superseded。保留独立分发，专用授权与单组预算由[通用工具](archive/S-KM-04-AUTO/)取代。 |
| S-KM-04-AUTO | [archive/S-KM-04-AUTO/](archive/S-KM-04-AUTO/) | 12-29 | 对话工具随 [2.0.0](https://github.com/golddream-y/obsidian-ratel/releases/tag/2.0.0) 发布。[知识挖掘](https://golddream-y.github.io/obsidian-ratel/skills/knowledge-mining/)已独立上架。 |
| S-WEB-01 | [archive/S-WEB-01/](archive/S-WEB-01/) | 12-29 | [官网](https://golddream-y.github.io/obsidian-ratel/)已部署，已核对使用指南、版本历史、开发者中心和三份官方技能下载。 |
| S-EXTENSIONS | [archive/S-EXTENSIONS/](archive/S-EXTENSIONS/) | 12-29 | 技能与连接器、双语官网、运行中会话恢复。随 2.1.0 发布（`eaf3580`） |
| S-TURN-CONTEXT | [archive/S-TURN-CONTEXT/](archive/S-TURN-CONTEXT/) | 12-29 | 长对话上下文估算、多工具调用、自动压缩与超限保护。随 [2.1.1](https://github.com/golddream-y/obsidian-ratel/releases/tag/2.1.1) 发布（`88ea477`） |
| S-UPDATE-NOTICE | [archive/S-UPDATE-NOTICE/](archive/S-UPDATE-NOTICE/) | 12-29 | 聊天顶栏提醒新版本，连续检查失败时逐步延长重试间隔。随 [2.1.2](https://github.com/golddream-y/obsidian-ratel/releases/tag/2.1.2) 发布（`f089d95`） |

## 2026-11

| ID | 归档目录 | 日期 | 备注 |
|---|---|---|---|
| S-WEBGPU-EMBEDDING | [archive/S-WEBGPU-EMBEDDING/](archive/S-WEBGPU-EMBEDDING/) | 11-08 | 本地向量推理改用 WebGPU，失败回退 WASM；两份 Worker 产物、独立 ORT 实例、胶水 vendor 固化 + 哈希守卫；四条根因逐层收口。同期收敛下载为多源重试 + 原子落盘，并补索引恢复提示。随 1.5.0 交付 |

## 2026-10

| ID | 归档目录 | 日期 | 备注 |
|---|---|---|---|
| S-INDEX-RESTART | [archive/S-INDEX-RESTART/](archive/S-INDEX-RESTART/) | 10-29 | 索引任务串行、活动超时、持久化与失败恢复；ccd63bc，2152 测试通过；先归档 ec6e587，再随 [1.2.1](https://github.com/golddream-y/obsidian-ratel/releases/tag/1.2.1) 发布（16708e7） |
| S-CHAT-PROFILES | [archive/S-CHAT-PROFILES/](archive/S-CHAT-PROFILES/) | 10-11 | 多套对话模型配置、复制与顶栏切换菜单；收尾「设为当前」共用函数。三 plan 全交付，随 1.1.0；merge `a0c0a09`、`29069b9`、`2de1bc2` |
| P-PROVIDER-OFFLINE | [archive/P-PROVIDER-OFFLINE/](archive/P-PROVIDER-OFFLINE/) | 10-11 | 断网可新建/编辑配置、供应商离线锁定、窗口两态文案；同分支计划外小档追加连接测试。随 1.1.0；`f405473`、`2def3d8`、`399dcd4` |
| S-AGENTS-SESSION | [archive/S-AGENTS-SESSION/](archive/S-AGENTS-SESSION/) | 10-11 | 子目录约束整场会话挂在工具结果上，压缩后重读。随 1.0.3；`cb6dae3` 等 5 commit |
| S-CATALOG-FRESH | [archive/S-CATALOG-FRESH/](archive/S-CATALOG-FRESH/) | 10-11 | 模型名单缓存超 24 小时重拉，失败用旧文件。随 1.0.2；`4cd9475` |
| S-TOOL-CONTRACT | [archive/S-TOOL-CONTRACT/](archive/S-TOOL-CONTRACT/) | 10-11 | 工具 JSON 契约、失败分类与历史投影。随 1.0.0；`a8a4360` 等 3 commit；补丁经实测恢复启用 |
| S-APPLY-PATCH | [archive/S-APPLY-PATCH/](archive/S-APPLY-PATCH/) | 10-11 | apply_patch 原子补丁，非法格式给行号诊断。随 1.0.0；`08c4a78` |
| S-AGENTS-INJECT | [archive/S-AGENTS-INJECT/](archive/S-AGENTS-INJECT/) | 10-11 | 第一次修改就执行，失败只报真实路径。随 1.0.0；`63a4019`。留存与注入位置后由 S-AGENTS-SESSION 重定 |
| S-NOTE-MOVE | [archive/S-NOTE-MOVE/](archive/S-NOTE-MOVE/) | 10-11 | 移动走 renameFile、复制走 adapter.copy，残缺参数不执行。随 1.0.0；`08c4a78` |
| S-MODEL-CATALOG | [archive/S-MODEL-CATALOG/](archive/S-MODEL-CATALOG/) | 10-11 | 供应商名单；按供应商+模型 id 查窗口与单次输出。随 1.0.0；`4521c02`。缓存 TTL 后归 S-CATALOG-FRESH |
| S-AGENTS-GATE | [archive/S-AGENTS-GATE/](archive/S-AGENTS-GATE/) | 10-11 | **Superseded**：未实施即被 S-AGENTS-INJECT 取代（「先拦住返回 Error」改「第一次就执行」）；补录归档 |
| S-RUN-STATUS-PHASES | [archive/S-RUN-STATUS-PHASES/](archive/S-RUN-STATUS-PHASES/) | 10-15 | 忙态行拆为本地准备/在途/撰写三阶段诗意文案；新增 `message.request` 事件标记请求出站。随 1.1.1；`d3b0d87` |

## 2026-09

| ID | 归档目录 | 日期 | 备注 |
|---|---|---|---|
| S-LOOP-STABILITY | [archive/S-LOOP-STABILITY/](archive/S-LOOP-STABILITY/) | 09-29 | 收束、空步一次、工具 60 秒。合入 develop `2571096` |
| S-RUN-STATUS | [archive/S-RUN-STATUS/](archive/S-RUN-STATUS/) | 09-29 | 状态行。合入 develop `3cdc842` |
| S-CONTEXT-ACCURACY | [archive/S-CONTEXT-ACCURACY/](archive/S-CONTEXT-ACCURACY/) | 09-29 | 窗口占用看最后一步。合入 develop `7205e07` |
| S-CHAT-SETUP | [archive/S-CHAT-SETUP/](archive/S-CHAT-SETUP/) | 09-29 | 当前套编辑与长设置二级页。合入 develop `1bb9317` |
| S-TURN-CARRY | [archive/S-TURN-CARRY/](archive/S-TURN-CARRY/) | 09-27 | 收笔护栏合入 develop `76e0d86`。短正文再请求一次；85% 压缩未改 |
| S-NOTE-AGENTS | [archive/S-NOTE-AGENTS/](archive/S-NOTE-AGENTS/) | 09-27 | 库内 AGENTS.md。链、强制确认、读/写闸门与库根注入，合入 develop `199e5ff` |
| S-HOST-ACCESS | [archive/S-HOST-ACCESS/](archive/S-HOST-ACCESS/) | 09-24 | 库外访问随 0.10.0 发布。总闸默认关，开后走现有权限确认 |
| S-PLUGIN-PROFILE | [archive/S-PLUGIN-PROFILE/](archive/S-PLUGIN-PROFILE/) | 09-24 | **Superseded**：档案匹配和草稿不做。用法写在技能里 |
| S-LLM-RETRY | [archive/S-LLM-RETRY/](archive/S-LLM-RETRY/) | 09-24 | 重试策略随 0.7.1 发版 |
| S-LLM-RETRY-UI | [archive/S-LLM-RETRY-UI/](archive/S-LLM-RETRY-UI/) | 09-24 | 打字行 connecting 与三条文案已合入 develop |
| P-ECOSYSTEM-1 | [archive/S-ECOSYSTEM/](archive/S-ECOSYSTEM/) | 09-24 | 第一刀已合入 v9。母 spec 仍活跃，P-ECOSYSTEM-2 未收口 |
| S-ECOSYSTEM-CUT1 | [archive/S-ECOSYSTEM-CUT1/](archive/S-ECOSYSTEM-CUT1/) | 09-21 | **Superseded** by S-ECOSYSTEM + S-PLUGIN-PROFILE 2026-09-21「装+配」一次交付;v9 骨架并入母 spec |
| S-CHAT-TIME | [archive/S-CHAT-TIME/](archive/S-CHAT-TIME/) | 09-17 | P-CHAT-TIME;随 0.8.0 发版；日分割线 + 列表日历 + env 距上一轮 |
| S-RENDER-STABILITY | [archive/S-RENDER-STABILITY/](archive/S-RENDER-STABILITY/) | 09-16 | A `446c70f` + B `fe52523` 合入 develop;分期 C(vectra/窗口/动效)另开 spec |
| S-GOAL | [archive/S-GOAL/](archive/S-GOAL/) | 09-16 | P-GOAL-1/CHROME/CONFIRM;随 0.7.0 发版;架构正文仍在 architecture/agent/goal-mode.md |
| S-READ-PRESERVE | [archive/S-READ-PRESERVE/](archive/S-READ-PRESERVE/) | 09-05 | microcompact 不折 `read_note`;图切片保持不折;随 0.6.1 发版 |
| S-MASCOT-3 | [archive/S-MASCOT/](archive/S-MASCOT/) | 09-05 | 眼形+眼动;不读回复;plan 文件名为 `*.plan.md` |
| S-MASCOT-2 | [archive/S-MASCOT/](archive/S-MASCOT/) | 09-05 | 闲着连眨/单击轻弹/忙态;吸附无开关 8px |
| S-MASCOT | [archive/S-MASCOT/](archive/S-MASCOT/) | 09-05 | 可拖捣蛋鬼 v1(设置文案「捣蛋鬼」/ Imp);squash `14c6ee4` 合入 develop,随 0.6.0 发版 |

## 2026-08

| ID | 归档目录 | 日期 | 备注 |
|---|---|---|---|
| S-VISION | [archive/S-VISION/](archive/S-VISION/) | 08-30 | 贴图真正发给视觉模型;远端视觉开关+image_url;squash `99a2bce` 合入 develop,CHANGELOG 0.5.1 |
| S-TASK (spec) | [archive/S-TASK/](archive/S-TASK/) | 08-22 | **Superseded by [S-GOAL](archive/S-GOAL/2026-08-22-agent-goal-mode.md)**:静态步骤清单被动态工作流取代——goal 只存意图+完成标准+进度游标,每轮从库重推导;未实施即被替代,无代码产出,单活/GC/onload 提示等内核继承进 S-GOAL |
| S-SKILL (spec) | [archive/S-SKILL/](archive/S-SKILL/) | 08-20 | spec 使命完成归档:机制(P-SKILL-1)+执行层(P-SKILL-2)+超时(P-SKILL-2-TIMEOUT)三 plan 交付,UI 由 S-SKILL-UX 0.3.0 承接;执行层随 0.5.0 发版 |
| S-SKILL (P-SKILL-2-TIMEOUT) | [archive/S-SKILL/](archive/S-SKILL/) | 08-19 | ADR-017 v1.1 超时心跳分类:慢→LLM continueRun/killRun,死→自动杀,10min 上限;补设置控件;squash `377d842`;1288 tests |
| S-SKILL (P-SKILL-2-EXECUTION) | [archive/S-SKILL/](archive/S-SKILL/) | 08-19 | 技能脚本执行层:Worker+vm 沙箱/信任门/熔断/JS-only;8 Task 四波次;squash `fb871f5`;1269 tests |
| S-EVOLUTION (spec 终止) | [archive/S-EVOLUTION/](archive/S-EVOLUTION/) | 08-19 | **部分完成后终止**:Phase A 读侧 + open_note + 回收站已发版;task 摘出 S-TASK、子代理移出;写侧(update_frontmatter/Write Gate/append_to_daily)未实施,重启开新 spec |
| S-SKILL-UX (P-SKILL-UX-V2) | [archive/S-SKILL-UX/](archive/S-SKILL-UX/) | 08-19 | 装了就生效+抽屉管理+术语隐形化;squash `764411c` 随 0.3.0 发版;spec 使命完成同日归档 |
| S-SR-LAYERING | [archive/S-SR-LAYERING/](archive/S-SR-LAYERING/) | 08-19 | PromptInjector+记忆 pinned/topics+Skill 相关性+使用统计;squash `1942ece` 随 0.4.0 发版 |
| S-GRAPH-EXPAND | [archive/S-GRAPH-EXPAND/](archive/S-GRAPH-EXPAND/) | 08-19 | **Abandoned 未实施**;挂起一月无进展+与 S-EVOLUTION 方向重叠;ADR-013 结论仍有效 |
| S-MD-PREVIEW (P-MD-PREVIEW-2) | [archive/S-MD-PREVIEW/](archive/S-MD-PREVIEW/) | 08-19 | v1 富块已发版;overlay/灯箱 plan **Abandoned**(旧管线作废,S-CHAT-PERF 已重构);spec 同日归档 |
| S-MCP-HOST | [archive/S-MCP-HOST/](archive/S-MCP-HOST/) | 08-19 | Core+UI+DOCS 三 plan 全完成;host/mcp.md 架构页补齐,AGENTS.md/S-EVOLUTION 网络边界表述与 ADR-014 对齐;spec 归档 |
| S-CTX-TRIM | [archive/S-CTX-TRIM/](archive/S-CTX-TRIM/) | 08-17 | 上送截断对齐模型窗口;预算随窗口推导 + 32k 码点裁 + 保当前 user;spec+plan 归档;squash → develop `6e3b692`;1191 tests |
| S-CHAT-PERF | [archive/S-CHAT-PERF/](archive/S-CHAT-PERF/) | 08-16 | 三阶段聊天渲染性能(流式轻渲染/稳定块冻结/虚拟滚动);spec+3 plan 归档;随 0.2.4 发版 |
| S-CFG | [archive/S-CFG/](archive/S-CFG/) | 08-16 | PRD CFG-01/02:open_note + 配置 3 工具 + ratel-config 内置 Skill + settings-apply;spec+plan 归档;合并回 main(见 git log) |
| S-CHAT-MOTION | [archive/S-CHAT-MOTION/](archive/S-CHAT-MOTION/) | 08-15 | Bits 动效;spec+plan 归档 |
| S-CHAT-MOTION-v2 | [archive/S-CHAT-MOTION-v2/](archive/S-CHAT-MOTION-v2/) | 08-15 | 动效增强;spec+plan 归档 |
| S-CHAT-PROTO | [archive/S-CHAT-PROTO/](archive/S-CHAT-PROTO/) | 08-15 | 原型对齐;0.1.18;spec+plan 归档 |
| S-SETTINGS-SYNC | [archive/S-SETTINGS-SYNC/](archive/S-SETTINGS-SYNC/) | 08-15 | settings$ 统一;spec+plan 归档 |
| S-MEMORY-MODAL | [archive/S-MEMORY-MODAL/](archive/S-MEMORY-MODAL/) | 08-15 | 记忆 Modal 统一壳;spec+plan 归档 |
| S-CITE | [archive/S-CITE/](archive/S-CITE/) | 08-15 | 引用双通道;0.1.14;spec+plan 归档 |
| S-MCP-HOST (P-MCP-HOST-CORE/UI) | [archive/S-MCP-HOST/](archive/S-MCP-HOST/) | 08-15 | 0.1.16;Core/UI plan 归档(DOCS 后于 08-19 补齐,spec 已归档) |
| S-EVOLUTION (P-EVO-A-READ) | [archive/S-EVOLUTION/](archive/S-EVOLUTION/) | 08-15 | 4 读工具+enrich;spec 后于 08-19 终止归档 |
| S-MD-PREVIEW (P-MD-PREVIEW-1) | [archive/S-MD-PREVIEW/](archive/S-MD-PREVIEW/) | 08-14 | 统一富块+复制+表格;spec 后于 08-19 归档 |
| S-COMPACT-V2 | [archive/S-COMPACT-V2/](archive/S-COMPACT-V2/) | 08-13 | squash → develop `9fbe73c`;投影压缩不删聊天 |
| S-CHAT-NAV | [archive/S-CHAT-NAV/](archive/S-CHAT-NAV/) | 08-11 | DeepSeek 式点列+悬停摘要;squash → develop |

## 2026-07

| ID | 归档目录 | 日期 | 备注 |
|---|---|---|---|
| S-SESSION | [archive/S-SESSION/](archive/S-SESSION/) | 07-25 | 发版 0.1.13 |
| S-CHAT-UI-V3 | [archive/S-CHAT-UI-V3/](archive/S-CHAT-UI-V3/) | 07-25 | 发版 0.1.8 |
| S-CHAT-TRACE | [archive/S-CHAT-TRACE/](archive/S-CHAT-TRACE/) | 07-25 | 发版 0.1.9 |
| S-UI-APPEARANCE | [archive/S-UI-APPEARANCE/](archive/S-UI-APPEARANCE/) | 07-25 | 发版 0.1.10 |
| S-SETTINGS-TAB | [archive/S-SETTINGS-TAB/](archive/S-SETTINGS-TAB/) | 07-15 | 四 Tab + chatPreset + README;Tab 门控改 visible |
| S-INDEX-MANIFEST-FIX | [archive/S-INDEX-MANIFEST-FIX/](archive/S-INDEX-MANIFEST-FIX/) | 07-15 | 清单迁 `.index/ratel-manifest.json`;缺清单不全量 embed |
| S-CHAT-INPUT-MENTIONS | [archive/S-CHAT-INPUT-MENTIONS/](archive/S-CHAT-INPUT-MENTIONS/) | 07-15 | `/`+`@`+file-menu;策略 A |
| S-TOOL-HISTORY-400 | [archive/S-TOOL-HISTORY-400/](archive/S-TOOL-HISTORY-400/) | 07-15 | compact/上送孤立 tool 对齐 |
| S-BASIC-ENV | [archive/S-BASIC-ENV/](archive/S-BASIC-ENV/) | 07-15 | Phase1+2 已随 0.1.5 发版;Phase3 非目标另开 |
| S-I18N | [archive/S-I18N/](archive/S-I18N/) | 07-15 | Superseded by S-I18N-V2;v1 未落地 |
| S-CHAT-UI-V2 (P-CHAT-UI-1) | [archive/S-CHAT-UI-V2/](archive/S-CHAT-UI-V2/) | 07-07 | Chat UI 打磨;9 Task + user-guide 同步;10 commit squash 为 1 (`d93328d`);662 tests |
| S-I18N-V2 | [archive/S-I18N-V2/](archive/S-I18N-V2/) | 07-06 | i18n V2 全量实现;14 namespace ~340 key;12 commit squash 为 2 |
| S-MEMORY (P-MEMORY-LOGIC) | [archive/S-MEMORY/](archive/S-MEMORY/) | 07-06 | 用户记忆核心逻辑;8 Task + 2 Critical/4 Important 修复;spec 已归档(P-MEMORY-UI 也完成) |
| S-MEMORY (P-MEMORY-UI) | [archive/S-MEMORY/](archive/S-MEMORY/) | 07-06 | 记忆管理面板 + 6 设置项;5 Task + 1 Critical/2 Important/1 Minor 修复;33 i18n key |
| S-SKILL (P-SKILL-1-CORE) | [archive/S-SKILL/](archive/S-SKILL/) | 07-06 | Skill 机制基础层;7 Task + 31 测试;7 commits squash 为 1 (`d9dc98d`);ADR-009;spec 仍 Active(P-SKILL-2 未实施) |
| S-CLEANUP-1 | [archive/S-CLEANUP-1/](archive/S-CLEANUP-1/) | 07-05 | 杂项缺失修复与技术债清理;24 Task(1-16 前序会话,17-24 本会话);squash 合并 commit `3590b23` |
| S-SETTINGS-DECLARATIVE | [archive/S-SETTINGS-DECLARATIVE/](archive/S-SETTINGS-DECLARATIVE/) | 07-05 | 设置面板声明式迁移;4 commits;release 0.1.2 已上架 |
| S-RAG-ARCH | [archive/S-RAG-ARCH/](archive/S-RAG-ARCH/) | 07-05 | 最终 RAG 架构设计文档;实施通过 W3/W4 等多个 plan 完成 |
| S-MSG-STREAM | [archive/S-MSG-STREAM/](archive/S-MSG-STREAM/) | 07-04 | Chat 消息流重构;17 commits 合并,453 tests |
| S-DOCS-V1 | [archive/S-DOCS-V1/](archive/S-DOCS-V1/) | 07-04 | 文档体系 v1;7 Task,中英双语 README |
| S-CONTEXT-WINDOW | [archive/S-CONTEXT-WINDOW/](archive/S-CONTEXT-WINDOW/) | 07-04 | LiteLLM 映射 + Context Length 预设;7 Task;⚠️ 实施代码仍在 `feat/s-context-window` 分支待合并 |
| S-INDEX-STARTUP | [archive/S-INDEX-STARTUP/](archive/S-INDEX-STARTUP/) | 07-04 | smart reindex 启动路径;8 Task + 6 缺口修复 |
| S-PROMPTS | [archive/S-PROMPTS/](archive/S-PROMPTS/) | 07-04 | Prompt Registry + 全中文默认值 + section 覆盖 + 热替换;10 Task;12 commits squash 为 1;ADR-008 |

## 2026-06

| ID | 归档目录 | 日期 | 备注 |
|---|---|---|---|
| S-KEYCHAIN | [archive/S-KEYCHAIN/](archive/S-KEYCHAIN/) | 06-26 | — |
| S-INIT-INDEX | [archive/S-INIT-INDEX/](archive/S-INIT-INDEX/) | 06-26 | — |
| S-DIAG | [archive/S-DIAG/](archive/S-DIAG/) | 06-26 | — |
| S-FEEDBACK | [archive/S-FEEDBACK/](archive/S-FEEDBACK/) | 06-26 | — |
| S-RAG-ROADMAP | [archive/S-RAG-ARCH/](archive/S-RAG-ARCH/) | 06-27 | Superseded,归入 S-RAG-ARCH |
| S-W3-HYBRID | [archive/S-W3-HYBRID/](archive/S-W3-HYBRID/) | 06-27 | 含 P-W3-IMPL(Superseded) |
| S-W4-RAG-ENHANCEMENT | [archive/S-W4-RAG-ENHANCEMENT/](archive/S-W4-RAG-ENHANCEMENT/) | 06-27 | 含 P-W4-IMPL(Superseded) |
| S-VAULT-TOOLS | [archive/S-VAULT-TOOLS/](archive/S-VAULT-TOOLS/) | 06-27 | — |
| S-CHAT-UI | [archive/S-CHAT-UI/](archive/S-CHAT-UI/) | 06-27 | — |
| S-MD-MERMAID | [archive/S-MD-MERMAID/](archive/S-MD-MERMAID/) | 06-27 | — |
| S-INDEX-BLOCK | [archive/S-INDEX-BLOCK/](archive/S-INDEX-BLOCK/) | 06-27 | — |
| S-DEFENSIVE | [archive/S-DEFENSIVE/](archive/S-DEFENSIVE/) | 06-27 | Abandoned,未实施;G3 svelte-check 串 build 已独立落地 |
| S-RAG-LOOP | [archive/S-RAG-LOOP/](archive/S-RAG-LOOP/) | 06-17 | — |
| S-ARCH-001 | [archive/S-ARCH-001/](archive/S-ARCH-001/) | 06-14 | — |
| S-MODEL-001 | [archive/S-MODEL-001/](archive/S-MODEL-001/) | 06-14 | — |
| S-TEST-ARCH | [archive/S-TEST-ARCH/](archive/S-TEST-ARCH/) | 06-14 | 含 P-W3-TEST / P-W4-TEST(Superseded) |
| P-DOCS-CN | [archive/P-DOCS-CN/](archive/P-DOCS-CN/) | 06-14 | — |
