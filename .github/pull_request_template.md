## 变更说明

<!-- 这个 PR 做了什么、为什么 -->

## 检查项

- [ ] 改动范围与关联 issue/spec 一致，没有顺手重构
- [ ] 用户可见文案已进 `src/i18n/zh.ts` 与 `en.ts`
- [ ] 已运行相关测试（列出命令）
- [ ] 涉及 UI 的改动已在 Obsidian Sandbox 预览库验证（不碰日常库）

## 技能提交（仅当本 PR 修改 `docs/skill-index.json`）

- [ ] 已关联收录 Issue，核对公开源码、许可证、读写和联网范围
- [ ] 只修改索引文件与必要说明，不改插件源码
- [ ] 已更新 updatedAt，技能名和包名各自唯一，minAppVersion 不低于包内要求，hasScripts 与实包一致
- [ ] 索引条目字段齐全，`version` 与 npm 一致，`integrity` 与 `dist.integrity` 一致
- [ ] 已确认包内无安装脚本、无依赖、无第二个 `SKILL.md`
- [ ] `channel` 已由维护者最终确认（提交者只申请，不自行定为 official）
- [ ] `peers` 引用的条目存在且 `channel` 相同
- [ ] 已运行 `node scripts/validate-skill-index.mjs`
