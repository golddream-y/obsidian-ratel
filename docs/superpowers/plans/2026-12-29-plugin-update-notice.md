# Ratel 新版本提醒实施计划

> 使用 subagent-driven-development 分工实施，逐项测试，先审需求符合性再审代码质量。

**目标**　在聊天顶栏提供轻量提醒并引导至第三方插件设置。见[设计](../specs/2026-12-29-plugin-update-notice.md)和 [REQ-2-UPD-001](../../prd/2.0/plugin-update-notice.md)。

**架构**　插件持有更新服务，聊天组件只订阅结果和触发导航。纯版本判断及调度独立于 Obsidian，适配器负责官网请求与设置入口。采用 TypeScript、Svelte 5、Obsidian API、Vitest、esbuild。

## 1. 版本检查与宿主适配

- [ ] 在 `tests/adapters/plugin-update-notice.test.ts` 先用模拟请求和时钟验证 2.9.9 到 2.10.0、预览、离线、请求合并、关闭重开、超时迟到及设置跳转。运行 `npx vitest run tests/adapters/plugin-update-notice.test.ts` 先见失败。
- [ ] 在 `src/core/plugin-update-notice.ts` 实现每个插件独享的订阅与缓存。由 `src/adapters/plugin-update-notice.ts` 提供 `createPluginUpdateNotice(app, installedVersion)`，在 `src/main.ts` 装配为 `plugin.updateNotice`，卸载时清理。复跑上述测试。
- [ ] 对照模拟请求验证稳定版、错误和旧响应路径，核对插件卸载后无遗留任务。服务契约如下。

```ts
interface PluginUpdateNotice {
  subscribe(listener: (version: string | null) => void): () => void
  openSettings(): boolean
  dispose(): void
}
```

## 2. 聊天顶栏与欢迎语

- [ ] 在 `tests/ui/chat/discovery-chat.test.ts` 使用可控订阅替身覆盖空会话和对话、点击与失败引导、输入焦点、取消订阅。先运行 `npx vitest run tests/ui/chat/discovery-chat.test.ts` 确认失败。
- [ ] 修改 `src/ui/chat/ChatView.svelte`、`src/ui/motion/empty/EmptyStage.svelte` 和 `src/i18n/{zh,en,types}.ts`。移除旧副标，提供有键盘焦点的轻量按钮和双语提示，长模型名省略。挂载及清理遵循以下边界。

```ts
let updateVersion = $state<string | null>(null)
onMount(() => plugin.updateNotice?.subscribe(version => { updateVersion = version }))
```

- [ ] 复跑挂载测试。检查常规及 320 像素宽度、深浅色、长模型名和空会话点击区域。

## 3. 文档与交付

- [ ] 同步 `README.md`、`README.zh-CN.md`、`docs/user-guide*.md` 的网络说明和操作路径，以及 `CHANGELOG.md`、`site/views/releases.en.md` 的未发布条目。检查官网生成内容。
- [ ] 完成需求和代码审查，执行 `npm run typecheck`、`npm run lint`、`npm test -- --maxWorkers=4`、`npm run build` 及 `npm --prefix site run check`，核对官网预览和开发预览库链接。

## 自审

检查计时与重试仅存在于有订阅者的服务内，宿主不支持跳转时保留手动路径，版本提示不参与上下文计算或会话保存。测试不需要真实模型、笔记内容或安装任何插件。
