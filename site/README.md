# Ratel 官网

五个栏目由静态 HTML 组成。默认英文，中文页面位于同一路径的 `zh/` 前缀下。切换语言保留页面、查询和章节，选择保存在浏览器。旧英文手册地址继续有效，早期版本的更新日志链接直达中文原文。

- 共用界面、首页和商店的英文文案由 `views/en.json` 按中文原文匹配，改动后同步更新。示例对话在 `assets/home.js`。
- 英文开发文档、场景指南和日志摘要分别维护在 `views/developers.en.md`、`views/scene.en.md`、`views/releases.en.md`。发版同步更新英文摘要，版本号和日期与根目录日志一致。未发布区有内容时同步展示。手册和开发指南中英文二三级标题按顺序对应，构建保留另一语言的章节锚点。

官网独立构建。插件运行不依赖本站。默认路径是 `/obsidian-ratel/`。正式上线前，本机的复制链接只能供本机访问。

## 开发与验证

在含有发布标签的 Git 工作副本中使用 Node.js 24。以下命令在仓库根目录执行。

```sh
npm ci --prefix site --ignore-scripts
npm --prefix site run check
npm --prefix site run preview
```

按终端输出打开预览。页面不会自动构建，修改后运行 `npm --prefix site run build` 并刷新。在另一个终端运行 `npm --prefix site run smoke`，逐项比对预览的响应与构建产物，检查不存在的 API 版本返回 404。使用自定义端口时，将完整的项目根网址作为参数传给 `node site/smoke.mjs`。

## 内容来源

- `views/home.html`、`views/layout.mjs` 和 `assets/` 维护首页、共用导航和本地资源。首页的三个应用场景可展开，四个其他栏目均是可直达的页面。首页安装入口使用 Obsidian 社区商店中 Ratel 的固定地址。复盘演示进入视野后每 8 秒切换场景，点击场景或查看原文后暂停。系统开启减少动态效果时默认暂停。搜索不发送查询，明暗选择保存在浏览器。
- 使用指南来自当前工作树 `docs/user-guide.md`、`docs/user-guide.en.md` 和 `docs/contributing/scene-skill.md`。更新时核对中英内容与旧章节锚点。历史聊天原型入口只保留说明和源码链接。
- 中文更新日志取根目录 `CHANGELOG.md`，英文摘要取 `site/views/releases.en.md`。同步未发布条目、版本与日期后运行 `npm --prefix site run check` 并核对 `changelog/` 和 `zh/changelog/`。官网只在更新日志里展示产品版本号。未发布条目单列，已发布条目按版本号排列，正文同时显示发布日期。早期记录默认折叠，可用版本号、日期、正文和旧锚点定位。
- 商店保留随插件提供的 Ratel Config。其余官方技能由 `store/downloads.mjs` 按文件白名单读取 `official-skills/` 和项目许可，生成 `skills/downloads/` 下供手动安装的 ZIP。插件内商店的公开清单 `docs/skill-index.json` 独立维护，构建时原样复制。同名技能上架后，仅在官方渠道、包名匹配、无脚本且仍在维护时保留 ZIP，详情页同时说明两种安装方式。
- 开发者中心只有一份目录。构建时把 `reference/vector-section.md` 合入 `developers/` 和分享给 AI 的 `api/authoring.md`。旧的 `developers/vector/` 直达同页「向量分析」章节。详细调用示例和参数保留在 `api/vector/authoring.md`、`api/vector/tools.json`。内部按 `reference/api/manifest.json` 定位各版本资料，机器清单保留版本字段。网站提供静态参考，无法远程操作笔记库。
- 开发者中心的「从编写到上架」流程图和分享给 AI 的 Markdown 共用同一份有序列表。发布规则调整时，同步核对[发包指南](../docs/contributing/publish-skill.md)、[收录表单](../.github/ISSUE_TEMPLATE/skill-submission.yml)、[索引 PR 检查项](../.github/pull_request_template.md)和打包示例测试。
- 稳定版保留工具分项、回放样例和验证记录，入口见版本清单。安装仓库根目录依赖后，执行 `node site/reference/replay.mjs` 用指定标签的发布代码和内存数据核对读写边界与技能加载。`--export` 只更新稳定版参数与分项，提交前检查差异。
- 向量分析参考与通用参考使用同一正式标签。默认回放会同时核对七项向量工具和示例技能，`--legacy` 回放旧版搜索与读取示例。站点独立构建时不加载插件源码。更新参考时同步核对 `reference/verify.mjs` 的允许范围和 `llms.txt`。

## GitHub Pages

[站点工作流](../.github/workflows/site.yml) 在拉取请求中只构建检查。主分支和手动任务可以生成待发布产物。默认不部署。发布目标是 `site/dist/`，只包含构建器显式列出的公开文件。

正式切换需先核实主分支的完整检查和产物，保留当前发布配置与上一份可恢复产物。获得发布授权后，将 Pages 来源切换至 GitHub Actions，设置仓库变量 `RATEL_PAGES_ENABLED=true`，对 main 执行站点工作流。具体权限见 [GitHub Pages 工作流说明](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。使用相同提交的构建产物执行线上核对。

```sh
node site/smoke.mjs https://golddream-y.github.io/obsidian-ratel/
```

浏览器复验中英文指南、商店、引用和开发链接。若发现异常，关闭发布变量，再重新部署上一份已验证产物或恢复原分支来源。网站上线和回滚均不打插件标签。

## 插件与官网联合发布

常规插件发布同步部署官网。先构建插件和官网，在仓库根目录执行 `npm run check:release -- --online`。内置 ratel-config 跟随插件，官方技能保留各自的 npm 版本和最低兼容版本。在线检查读取 npm 与索引登记的仓库，对照技能源码、索引、固定版本安装包和手动下载 ZIP。

正式标签发布后，按[发版流程](../.agents/skills/releasing-obsidian-plugin/SKILL.md)登记新 API 快照并重放示例。执行 `npm --prefix site run check`、`npm run check:release -- --published --online`，部署后执行 `node site/smoke.mjs https://golddream-y.github.io/obsidian-ratel/`。本地检查可省略 `--online`，此时不核验 npm 远端内容。
