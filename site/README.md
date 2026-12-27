# Ratel 官网

五个栏目由静态 HTML 组成。官网独立构建，插件打包、加载和发版均不依赖本站。默认路径是 `/obsidian-ratel/`。正式上线前，本机的复制链接只能供本机访问。

## 开发与验证

在含有发布标签的 Git 工作副本中使用 Node.js 24。以下命令在仓库根目录执行。

```sh
npm ci --prefix site --ignore-scripts
npm --prefix site run check
npm --prefix site run preview
```

按终端输出打开预览。页面不会自动构建，修改后运行 `npm --prefix site run build` 并刷新。在另一个终端运行 `npm --prefix site run smoke`，逐项比对预览的响应与构建产物，检查不存在的 API 版本返回 404。使用自定义端口时，将完整的项目根网址作为参数传给 `node site/smoke.mjs`。

## 内容来源

- `views/home.html`、`views/layout.mjs` 和 `assets/` 维护首页、共用导航和本地资源。首页的三个应用场景可展开，四个其他栏目均是可直达的页面。演示只切换页面内的内容。搜索不发送查询，明暗选择保存在浏览器。
- `build.mjs` 固定手册对应的发布版本与提交。中英文手册、场景开发专题和更新日志取自该提交。更新版本时核对标签、旧章节锚点与 `markdown/render.mjs` 中的勘误。历史聊天原型只保留说明和源码链接，页面不加载原型中的第三方资源。
- `docs/skill-index.json` 随仓库独立更新，发布时原样复制。商店展示与插件安装校验分离。发布前仍需通过仓库原有的 Skill index 检查。随插件提供的技能在 `store/render.mjs` 按发行版单列，变更时先核实插件内的实际加载来源。
- `reference/api/manifest.json` 只列出已经核对的版本。每个版本保留独立目录，网页和给 AI 的链接共用该目录的 `authoring.md`。公开 API 是静态资料，不能远程读取或操作笔记库。插件更新而工具参考尚未核对时，保留上一份参考及其原版本标识。
- 更新工具参考时先核实发布提交、清单和工具行为，再更新 `reference/verify.mjs` 的审核范围、对应版本目录和 `llms.txt`。如已安装仓库根目录开发依赖，可执行 `node site/reference/replay.mjs`，用 1.7.0 的实际代码和内存数据核验两项只读工具及最小技能。该命令不操作真实笔记库。维护者可用 `--export` 更新两项工具的参数与分项，提交前检查差异。历史快照勘误需记录原因。

## GitHub Pages

[站点工作流](../.github/workflows/site.yml) 在拉取请求中只构建检查。主分支和手动任务可以生成待发布产物。默认不部署。发布目标是 `site/dist/`，只包含构建器显式列出的公开文件。

正式切换需先核实主分支的完整检查和产物，保留当前发布配置与上一份可恢复产物。获得发布授权后，将 Pages 来源切换至 GitHub Actions，设置仓库变量 `RATEL_PAGES_ENABLED=true`，对 main 执行站点工作流。具体权限见 [GitHub Pages 工作流说明](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。使用相同提交的构建产物执行线上核对。

```sh
node site/smoke.mjs https://golddream-y.github.io/obsidian-ratel/
```

浏览器复验中英文指南、商店、引用和开发链接。若发现异常，关闭发布变量，再重新部署上一份已验证产物或恢复原分支来源。网站上线和回滚均不打插件标签。
