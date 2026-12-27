# Ratel 官网调研 · 让用户、技能作者和 Agent 找到同一份参考

**建议保留现有 GitHub Pages 地址，先补首页，再用独立工作流构建开发者站点。** 首页用一个项目展示怎样积累经验、核对依据、写出新方案。技能作者进入开发者中心后，可以自己读文档，也可以把同一版本的链接发给 AI。

2026-12-27 核对。本文记录线上现状、选型建议与迁移条件。尚未更改 Pages 配置、发布内容或承诺对外运行时服务。

## 1. 官网已经开通，为什么首页打不开

通过 [GitHub Pages API](https://docs.github.com/en/rest/pages/pages) 查到仓库启用了公开 Pages，发布源为 `main:/docs`，状态为 `built`，强制 HTTPS，未配置自定义域名。Pages 构建与当时的 `main` 同为 [4f12836](https://github.com/golddream-y/obsidian-ratel/tree/4f128369ca1fb6a16e0ef206c09d24b99993fef2/docs)。仓库主页网址字段为空。

对现有站点发起只读请求，得到下列结果。状态码只反映核对时刻。

| 现有路径 | HTTP | 判断与迁移要求 |
|---|---|---|
| [项目根目录](https://golddream-y.github.io/obsidian-ratel/) | 404 | 发布源根部没有 `index.html`、`index.md` 或 `README.md` |
| [中文手册](https://golddream-y.github.io/obsidian-ratel/user-guide.html)、[英文手册](https://golddream-y.github.io/obsidian-ratel/user-guide.en.html) | 均为 200 | 保留旧地址和既有章节锚点，验证中英文互跳 |
| [场景安装手册](https://golddream-y.github.io/obsidian-ratel/contributing/scene-skill.html) | 200 | 保留专题，补普通只读技能入口，避免拿内置打包方式指导第三方投稿 |
| [历史聊天原型](https://golddream-y.github.io/obsidian-ratel/prototype/chat-ui-mockup.html) | 200 | 保留可达入口并标记历史版本。原页面会加载第三方字体与图片，迁移时先处理外部资源 |
| [商店清单](https://golddream-y.github.io/obsidian-ratel/skill-index.json) | 200 | 可解析，`skills` 为空。首页不得把示例列成已上架技能 |
| `llms.txt`、`api/manifest.json` | 均为 404 | 暂无这两个公开入口，以下地址均为建议 |

[GitHub 对入口文件的要求](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site)与上面的结果一致。判断首页缺失由发布根目录缺少入口文件导致。当前方式下，可以只补一份 `docs/index.md` 恢复首页。它适合先解决访问问题，但仍会继续从整个 `docs/` 构建。

## 2. 官网导航与开发者中心

已确认一级导航为 **首页 · 使用指南 · 技能商店 · 开发者中心 · 更新日志 · GitHub**。

开发者中心按编写技能的过程组织为 **快速开始 · Skill 开发规范 · API Reference · 示例与模板 · 测试与调试 · 发布到技能商店**。手写和 AI 辅助编写共用这些文档。

在开发者中心的版本选择旁提供「复制链接」。作者只需把这个网址和自己的需求发给 AI。建议默认选中已验证的最新稳定版，按钮只复制该版开发指南的完整网址。页面同时显示可手动复制的地址。切换版本后地址同步变化，已分享的旧链接保留原版本。

例如，作者把链接和“帮我写一个核对项目决定的只读技能”发给 AI。即使 AI 只能读取一个页面，也能从指南拿到首例需要的格式、工具参数、失败处理和测试用例。

首页围绕 [2.0 核心目标](../../prd/2.0/README.md)「构建面向 AI 时代的知识沉淀、消费与生产能力」展开。首屏文案见[传播方案](../../prd/gtm.md#建议首屏)。用同一组示例笔记展示三步，先从复盘中提炼经验，再回到原文核实上次的决定，最后把适用的经验写进新方案。用户可以点击引用查看原文，判断草稿有没有依据。

演示使用虚构笔记，标明模拟操作。知识挖掘、主动通知等功能按发布证据标注，开发分支上的界面或设计图不能充当稳定版教程。

**第一条完整路径建议选“查证项目决定”。** 作者从示例进入 `search_vault`，看到输入是 `query` 与 `topK`，再从返回的 `metadata.path` 找到 `read_note`。在同一页对照正常命中、没有命中、索引未就绪和原文无法读取。用户看懂引用来自哪里，作者知道怎样处理失败，Agent 能照着检查自己的调用。

[Agent Skills 的规范页](https://agentskills.io/specification)把格式和示例放在一起，[机器目录](https://agentskills.io/llms.txt)直接链接 Markdown 页面。Ratel 可以沿用这种入口，再补上目标插件版本、工具可见性和宿主限制。[llms.txt](https://llmstxt.org/) 仍是一项提议，支持项目子路径。网页和仓库说明都应直接给出入口，不能假设所有 Agent 会自动发现它。

## 3. 建站方案比较

**先决定如何发布。** [保留分支发布](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)可以最快恢复入口。若只需手册和几个链接，到这里就够了。要从发布版代码生成工具目录、排除未审资料并在部署前核对分享链接，建议改由独立 Actions 工作流构建和发布，保留现有域名与项目路径。

**再选生成器。** 候选都按独立构建考虑。比较能否保留旧链接、复用中英文 Markdown、支持浏览器内搜索和按版本分享开发指南，同时不增加插件运行时依赖。

| 方案 | 可复用的能力 | 项目需要承担的工作 | 适用判断 |
|---|---|---|---|
| VitePress + Pages Actions | [Markdown 路由](https://vitepress.dev/guide/routing)、[多语言](https://vitepress.dev/guide/i18n)、[浏览器本地搜索](https://vitepress.dev/reference/default-theme-search)、[同名静态文件](https://vitepress.dev/guide/asset-handling) | 独立站点依赖、前缀与旧链接测试。自建工具快照选择和版本索引 | **当前首选**。以文档和数据为主，仅冻结按版本变化的参考 |
| Astro Starlight + Pages Actions | [多语言路由](https://starlight.astro.build/guides/i18n/)、[Pagefind 本地搜索](https://starlight.astro.build/guides/site-search/)、[静态发布](https://docs.astro.build/en/guides/deploy/github/) | 引入 Astro 项目和独立内容映射。仍需实现机器目录与版本校验 | 如果官网演进为以定制展示、案例和不同页面布局为主，优先重新比较 |
| Docusaurus + Pages Actions | [多版本文档与侧栏](https://docusaurus.io/docs/versioning)可以冻结整套文档 | 需要维护多套文档、导航与翻译，工具数据仍要独立导出 | 若多个长期支持版本的教程和操作方式明显分叉，再优先考虑 |

**VitePress 胜在迁移成本。** 例如 `user-guide.en.md` 可按原名生成 `user-guide.en.html`，公开的 JSON 和 Markdown 文件可按原名复制。团队只需为工具快照维护版本列表，避免为每个插件版本重复维护中英文教程。上述判断基于资料和当前目录结构。尚未安装或跑过这些生成器。决定采用前，用同一条中文检索词、两份中英文手册、一个版本快照和旧路径做小规模构建验证，尤其要测中文分词、页面锚点和直接读取指南的效果。

建议保留同一仓库，设独立 `site/` 和依赖锁文件。插件的 `main.js`、`manifest.json`、`styles.css` 保持原样。网站构建不进入插件安装包或 Obsidian 启动流程。按 [VitePress 子路径部署规则](https://vitepress.dev/guide/deploy) 设置 `base` 为 `/obsidian-ratel/`，浏览器直达和页面内跳转都需测试。

## 4. 面向作者的静态 API

[GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) 可托管公开静态文件。首版提供可读取的能力说明，外部 Agent 据此编写技能。网站没有连接用户的 Obsidian 进程，无法执行 `read_note` 或处理笔记搜索请求。未来若要给其他 Agent 本地执行权限，需要另行设计连接、身份、授权与撤销机制。

以下路径都相对于站点根地址 `https://golddream-y.github.io/obsidian-ratel/`。与 [S-SKILL-AUTHOR](../../superpowers/specs/2026-12-27-ratel-skill-author-design.md) 使用相同版本字段。路径命名和清单格式均待评审。

| 建议路径 | 由谁维护 | 读取约定 |
|---|---|---|
| `llms.txt` | 站点构建 | 短目录，链接作者手册、版本清单和示例。按需加载，避免把所有工具塞进提示词 |
| `api/manifest.json` | 审核后的版本列表 | 列出 `schemaVersion`、`pluginId`、`latestStable` 和可用快照。只推荐已通过验证的稳定版 |
| `api/1.7.0/manifest.json` | 版本导出 | 固定插件版本和发布提交，指向同目录下的手册、工具、样例及验收记录 |
| `api/1.7.0/tools.json` | 发布版本的工具定义与维护者补充 | 公开范围、参数、调用前提、权限、副作用、错误与已验证结果。未覆盖字段明确标识 |
| `api/1.7.0/tools/search_vault.json` | 从同一工具清单拆分 | 支持只读取一个工具，内容须与总表相同 |
| `api/1.7.0/authoring.md`、`api/1.7.0/examples/search-and-read.json` | 同一份作者资料和测试样例 | 「复制链接」指向前者。指南内提供同版本详细资料的完整网址 |
| `skill-index.json` | 当前主分支的[商店清单](../../skill-index.json) | 与插件共用内容。商店展示随清单更新，独立于历史 API 快照 |

例如，下面是拟议的 `api/manifest.json`。其中的相对地址以这个清单文件为基准。站点更新教程时仍保留已发布版本的目录。

```json
{
  "schemaVersion": 1,
  "pluginId": "ratel-vault",
  "latestStable": "1.7.0",
  "versions": [
    { "pluginVersion": "1.7.0", "manifest": "1.7.0/manifest.json" }
  ]
}
```

**分享路径。** 以 1.7.0 为例，拟复制的网址是 `https://golddream-y.github.io/obsidian-ratel/api/1.7.0/authoring.md`，尚未上线。AI 直接读取该页。需要查其他工具时再跟随页内链接。`llms.txt` 和版本列表供自主发现文档的 Agent 使用。清单内的相对路径按所在文件解析。版本不存在或快照不一致时停止兼容性判断，保留通用草稿。不能用最新工具说明悄悄替换旧版本。不存在的 JSON 路径要返回真实的未找到状态，不能返回首页 HTML 冒充成功。

**公开范围。** 本地从 [1.7.0](https://github.com/golddream-y/obsidian-ratel/releases/tag/1.7.0) 导出了 46 个静态工具名和输入定义。只用虚构数据直接验证了 `search_vault` 和 `read_note` 的部分行为，未运行完整授权与模型调用流程。建议首批补齐这两个工具的行为验证，其他 44 项先留在内部候选表，逐项核验后再公开。公开表标注覆盖范围，缺少条目时说明“尚未提供开发参考”，不能断定该版本不存在此工具。

内部说明、个人设置、用户覆盖、动态 MCP 名称和未发布工具不纳入默认参考。每个版本的网页、Markdown 和 JSON 都从同一批已审材料生成。更正历史文档需标注修订，保留原提交与修订原因。

## 5. 发布和迁移

**网站内容、工具参考、商店清单各有自己的更新时间。** 发布站点时同时组装三者，避免一篇教程的改动让旧版工具发生变化。

1. **建立发布清单。** 明确列出可公开的用户指南、开发手册、静态资源、兼容入口及已审工具快照。只构建列出的文件，检查媒体、搜索索引和分享链接。避免把内部设计、调研、测试记录或未发布功能生成到官网。公开仓库中的文件仍可在 GitHub 阅读。
2. **绑定版本。** 正式 Release 生成后，由发版维护者提交站点版本列表变更，记录 tag、对应提交与插件清单版本。PR 检查核对三者并导出差异。合并后再更新 `latestStable`。新版本尚未核验时，保留上一版参考并分别展示插件版本和可查版本。不要为站点打 `docs-*` 或 `api-*` 标签，当前[发版工作流](../../../.github/workflows/release.yml)会匹配这些标签并尝试创建插件 Release。
3. **分离构建和部署。** PR 只做只读检查。合并到 `main` 后，由站点内容、版本列表、导出逻辑和商店清单的变更触发完整构建，保留人工重建入口。插件发布使用 `GITHUB_TOKEN`，受[后续工作流触发规则](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)限制，不能把另一个工作流收到 Release 事件作为唯一途径。
4. **预演迁移。** 先补齐并在线验证旧站首页，记录可用提交、原发布源和旧链接。将候选构建放在本地或 CI 临时静态服务器的 `/obsidian-ratel/` 下，禁用首页回退。直接访问页面、刷新深层链接、检查第 6 节中的路径、锚点、API 和版本指南。任一关键路径失败就保留旧站。提前保存可直接重新部署的已验证静态产物。
5. **正式切换。** 经授权将来源从 `main:/docs` 切到 GitHub Actions。使用[独立的构建和部署任务](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)，仅部署任务取得 Pages 发布所需的写入权限。发布后重新请求线上关键路径，通过后再填仓库主页字段、更新 README 入口。
6. **线上复验与回退。** 切换后检查实际 HTTPS、项目路径、响应类型和外部网络请求，重跑关键路径。首页或旧手册不可达、版本错配、意外发布未审内容时，立即停止推广并恢复上一份已核验产物。首次切换可恢复已验证的分支发布配置和首页。官网回退无需回退插件或技能包。

插件目前固定[从主分支原始文件读取商店清单](../../../src/skills/store/skill-index.ts)。保留原地址，避免旧客户端依赖官网上线。展示商店时解释官方与推荐的差别，清单为空时展示开发示例和投稿流程，不能作为安装推荐。网站不自动请求 npm、模型、统计脚本或用户本地接口。GitHub 会按其[托管规则](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)记录访客 IP。旧原型使用的第三方字体、图片须单独审查，可用纯静态说明页保留原入口。

## 6. 何时可以切换

| 检查 | 通过条件 |
|---|---|
| 首页、导航和旧链接 | 根地址返回 200。两份指南、场景手册、原型入口与商店清单可达。语言切换、章节锚点及子路径静态资源都可用 |
| Agent 自助编写 | 只给分享链接和一句需求，无需登录或执行页面脚本即可读取首例并编写只读技能。无法读取时明确说明，未提供的版本不冒用最新版 |
| 契约一致 | 版本、提交、工具总表和分项一致。复制的链接与当前版本一致，指南示例可重放。移除工具、改变必填项或放宽公开范围须经审查 |
| 内容与隐私 | 无真实笔记、配置、密钥或未审材料。检查初次加载的外部请求，公开资源和搜索索引在允许范围内 |
| 发布隔离 | 文档更新不触发插件发版，PR 不能部署。商店清单变更后官网反映正确内容。可恢复上次已核验的站点 |

**结论。** 近期最小改动是恢复现有首页并链接已上线的指南。长期首选同仓 VitePress 加独立 Pages 工作流。切换依据是上表的真实验证结果。当前只核实了现网站点与版本导出的可行性，尚未建站或迁移。
