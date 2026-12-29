# Ratel 新版本提醒实施计划

> 使用 subagent-driven-development 分工实施，逐项测试，先审需求符合性再审代码质量。

**目标**　在聊天顶栏提供轻量提醒并引导至第三方插件设置。见[设计](../specs/2026-12-29-plugin-update-notice.md)和 [REQ-2-UPD-001](../../prd/2.0/plugin-update-notice.md)。

**架构**　插件持有更新服务，聊天组件只订阅结果和触发导航。纯版本判断及调度独立于 Obsidian，适配器负责官网请求与设置入口。采用 TypeScript、Svelte 5、Obsidian API、Vitest、esbuild。

## 1. 版本检查与宿主适配

- [x] 在 `tests/adapters/plugin-update-notice.test.ts` 先用模拟请求和时钟验证 2.9.9 到 2.10.0、预览、离线、请求合并、关闭重开、超时迟到及设置跳转。运行 `npx vitest run tests/adapters/plugin-update-notice.test.ts` 先见失败。
- [x] 在 `src/core/plugin-update-notice.ts` 实现每个插件独享的订阅与缓存。由 `src/adapters/plugin-update-notice.ts` 提供 `createPluginUpdateNotice(app, installedVersion)`，在 `src/main.ts` 装配为 `plugin.updateNotice`，卸载时清理。复跑上述测试。
- [x] 对照模拟请求验证稳定版、错误和旧响应路径，核对插件卸载后无遗留任务。服务契约如下。

```ts
interface PluginUpdateNotice {
  subscribe(listener: (version: string | null) => void): () => void
  openSettings(): boolean
  dispose(): void
}
```

## 2. 聊天顶栏与欢迎语

- [x] 在 `tests/ui/chat/discovery-chat.test.ts` 使用可控订阅替身覆盖空会话和对话、点击与失败引导、输入焦点、取消订阅。先运行 `npx vitest run tests/ui/chat/discovery-chat.test.ts` 确认失败。
- [x] 修改 `src/ui/chat/ChatView.svelte`、`src/ui/motion/empty/EmptyStage.svelte` 和 `src/i18n/{zh,en,types}.ts`。移除旧副标，提供有键盘焦点的轻量按钮和双语提示，长模型名省略。挂载及清理遵循以下边界。

```ts
let updateVersion = $state<string | null>(null)
onMount(() => plugin.updateNotice?.subscribe(version => { updateVersion = version }))
```

- [x] 复跑挂载测试。检查常规及 320 像素宽度、深浅色、长模型名和空会话点击区域。

## 3. 文档与交付

- [x] 同步 `README.md`、`README.zh-CN.md`、`docs/user-guide*.md` 的网络说明和操作路径，以及 `CHANGELOG.md`、`site/views/releases.en.md` 的未发布条目。检查官网生成内容。
- [x] 完成需求和代码审查，执行 `npm run typecheck`、`npm run lint`、`npm test -- --maxWorkers=4`、`npm run build` 及 `npm --prefix site run check`，核对官网预览和开发预览库链接。

## 自审

检查计时与重试仅存在于有订阅者的服务内，宿主不支持跳转时保留手动路径，版本提示不参与上下文计算或会话保存。测试不需要真实模型、笔记内容或安装任何插件。

## 2026-12-29 本地验收

在 `feat/quiet-plugin-updates` 完成实现（`aca16c7`），通过需求符合性和代码质量审查。

- 官网公开清单与当前发布记录一致。模拟本机加载 2.1.0 时提示 2.1.1，加载 2.1.1 时无提醒。每次验证均同时订阅两个视图，各只读一次清单。
- 全量测试 4,254 项通过，29 项跳过。补充 Esc 收起提示的交互后，复跑提醒、聊天和欢迎区共 72 项，全部通过。类型检查无错误，保留 9 条既有 Svelte 警告。ESLint 和生产构建通过。
- 使用聊天组件和宿主样式进行隔离渲染，在 320、360、454 像素共 9 组中英文、深浅色与会话状态下检查了按钮点击区域、键盘操作、提示收起和长标题布局。
- 官网检查 36 项通过，本地预览 101 项检查通过。核对了中英文指南和未发布日志。
- 开发预览库的三个插件文件均链接到本工作树。设置跳转在模拟宿主验证，尚未重载真实 Obsidian 实测关闭设置后回到原会话。未合并或发布。

## 连续失败重试复测

- [x] 用模拟时钟验证连续失败后等待 30 分钟、2 小时，随后每次等待 6 小时。关闭后重开侧栏仍按原时间重试，迟到的成功响应不会清零，读到有效的同版清单会清零。
- [x] 模拟两个聊天窗口持续断网 24 小时，共检查 6 次，包含首次检查。重启插件后重新计时。提醒与聊天测试 65 项、官网检查 36 项通过，类型检查、ESLint 和构建通过。
