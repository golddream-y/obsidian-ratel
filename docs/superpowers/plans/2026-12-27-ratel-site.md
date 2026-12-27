# P-WEB-01 · 官网实施

[S-WEB-01](../specs/2026-12-27-ratel-site.md) · 目标是可在项目子路径独立运行的五栏目静态站。使用 Node、marked、原生 HTML/CSS/JS 和独立 Pages 构建，不依赖 Obsidian 进程。

## 任务与验证

- [ ] 站点入口。先用 site/test/ 固定公开文件、导航、版本和链接边界。将已审首页与插画分离为 site/views/ 和 site/assets/，用 site/build.mjs 生成共用导航与独立页面。
- [ ] 手册和日志。site/markdown/ 处理已发布的中英文 Markdown 与历史锚点。验收本地全文搜索、版本索引和站内链接。
- [ ] 技能商店。site/store/ 生成清单、筛选与详情，验证空清单、已收录技能及不可信输入。
- [ ] 开发者中心。site/reference/ 维护机器目录、版本化指南和静态 API。核对清单、工具参数、样例和浏览器中复制的地址。
- [ ] 部署准备。site/preview.mjs 在子路径提供静态预览。独立站点工作流检查构建与链接，发布步骤默认不启用。运行 npm --prefix site run check 和本地浏览器验收。记录结果与未执行的外部步骤。
