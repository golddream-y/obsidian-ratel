# S-CHAT-PROFILE-DELETE — 对话配置删除与确认

> 日期: 2026-12-16
> 状态: Active
> Spec ID: **S-CHAT-PROFILE-DELETE**
> 关联: [S-CHAT-PROFILES](../../archive/S-CHAT-PROFILES/2026-09-24-chat-profiles-design.md)（CP-01 修订）、`src/settings/chat-profiles.ts`、`src/secrets/ratel-secrets.ts`、`src/ui/settings/chat-profiles-render.ts`、`src/ui/chat/activate-chat-profile.ts`

---

## 1. 背景

设置页「已保存的配置」现在的删除能力有两处问题。

1. 入口是 Obsidian 声明式列表框架自带的删除按钮（`SettingDefinitionList.onDelete`）。它同时绑定 Delete/Backspace 快捷键，删除前没有确认，也不区分是否是当前套。
2. 业务规则更硬：`deleteChatProfile` 直接拒绝删除当前套，提示「请先切换到另一个」（归档 spec [S-CHAT-PROFILES](../../archive/S-CHAT-PROFILES/2026-09-24-chat-profiles-design.md) 的 CP-01）。用户要删掉正在用的那套，必须先去顶栏或详情页切到别的套，再回来删。

同时，删除后配置的密钥槽位可能留下残留：宿主 `secretStorage.deleteSecret` 是可选 API，扩展实现不保证提供。旧的序号分配（同一供应商取「最小未占用序号」）会在删除后把已用过的序号重新发给新配置，让新配置读到上一个配置残留的密钥。

本 spec 定义删除入口、确认、立即删除、失败回滚与序号高水位，并修订 CP-01。

## 2. 目标

1. 任一对话配置都能删除，包括当前正在用的那套；删除当前套时自动切到相邻一套，不需要用户先手动切走。
2. 删除前必须确认，确认弹窗写清对象名与自动切换目标。
3. 删除立即落盘、立即反馈；确认后关闭详情回到列表，不提供撤销入口。
4. 落盘失败不得留下半删状态：内存、当前 id、四个全局字段与界面都要回滚。
5. 删除后新配置的密钥序号单调递增，不复用已删除配置的槽位；文案不承诺密钥被彻底清除。
6. 只剩一套时删除入口禁用并说明，不提供「重置为空白配置」的替代路径。

## 3. 非目标

- 不做触屏形态（Ratel Vault 是桌面端插件），不引入长按、滑动等手势。
- 不在顶栏模型菜单里提供删除，不做顶栏菜单删除入口。
- 不把删除做成常驻的垃圾桶图标：入口是列表行尾的「⋯」菜单项与详情页危险区。
- 不重置为空白配置，不允许删到零套。
- 不承诺「彻底清除密钥」：`deleteSecret` 不存在时只保证序号不再复用，残留项不会被新配置读到。
- 不改版本号、不打 tag、不发版。

## 4. 需求

| ID | 需求 | 验收口径 |
|---|---|---|
| CPD-01 | 列表行尾「⋯」菜单可删除 | 行悬停或键盘聚焦才出现；点开菜单里有「删除」；菜单项点击进确认弹窗 |
| CPD-02 | 详情页危险区可删除 | 底部独立危险区，小号文字入口；下方 11px 小字说明密钥可能残留 |
| CPD-03 | 两处同一确认弹窗 | 标题「删除「X」？」；正文一句「配置与相关设置会一起移除。」；用宿主 Modal，取消为默认焦点 |
| CPD-04 | 删当前套自动切相邻 | 取下一套，末尾取上一套；复用现有切换链路；Notice 写明切到哪套 |
| CPD-05 | 只剩一套禁用 | 入口禁用并说明，不做重置空白 |
| CPD-06 | 删除立即生效 | 确认后立即落盘、立即反馈；删完关闭详情回到列表并移除目标行，不留空白页 |
| CPD-07 | 落盘失败回滚 | 内存、当前 id、四个全局字段与界面都回到删除前 |
| CPD-08 | 序号不复用 | 同一供应商的密钥序号单调递增，新增持久化高水位，不进入 agent 可写白名单 |
| CPD-09 | 密钥尽力清理 | `deleteSecret` 存在时才调；文案不承诺彻底清除 |

## 5. 详细设计

### 5.1 修订 CP-01 的理由

归档 spec 的 CP-01 写「删除当前这套时先要求切走」。当时的目的是保证当前对话不会指向一套已经不存在的配置，实现方式是把切换成本交给用户。

这次修订的理由：

- 切换本身已经是一条成熟链路（`switchChatProfile` → 查窗口 → 落盘 → 重建 LLM），删除时可以自己调用，不需要用户代劳。
- 旧规则让「删掉我正在用的这套」变成三步操作（切走 → 回来 → 删），而误删风险并没有因此下降：列表里没有确认，也没有撤销。
- 新规则把风险控制放在该放的地方：一次确认弹窗（写清会切到哪套、目标套未配置时额外提示）+ 落盘失败回滚。删除当前套从「禁止」变成「一次确认即可完成的原子操作」。
- CP-01 的原始约束仍然保留一半：只剩一套时不可删除，配置列表永远不为空，当前 id 永远指向存在的配置。

CP-01 的验收口径同步改为：「可增删多套对话配置；删除当前这套时自动切到相邻一套」。

### 5.2 入口

| 位置 | 形态 | 条件 |
|---|---|---|
| 列表行尾 | 「⋯」图标按钮，点开菜单，菜单里一项「删除」；「⋯」右侧是行尾 › | 「⋯」在行悬停或键盘聚焦时淡入；› 常驻，只提示整行可点 |
| 详情页底部 | 独立「危险操作」区，小号文字按钮「删除此配置」，下方一行 11px 说明 | 始终可见，随页面滚动到底部 |

两处走同一个确认弹窗（`ChatProfileDeleteConfirmModal`），不各写一套。

列表行不设单独的「查看」按钮：整行点击即进详情页，行尾一个向右的镂空三角 `›` 表示可点。`›` 只是视觉提示，不接收点击；「⋯」放在 `›` 左侧，点「⋯」只开菜单，不触发行点击。

### 5.3 列表行交互与可访问性

- 整行是一个可聚焦的按钮（`role="button"`、`tabindex="0"`、`aria-label` 带配置名）：鼠标点行任意位置、键盘聚焦后按 Enter/Space 都进详情。
- 「⋯」按钮始终占位，隐藏时 `opacity: 0` + `pointer-events: none`：不接收指针，但不影响布局，也不会让行文字宽度跳动或让 `›` 位移。
- 显形条件：行 `:hover`、行 `:focus-within`。键盘 Tab 到「⋯」时行内已有焦点，按钮随聚焦显形，因此隐藏态不影响 Tab 顺序。
- 行内焦点顺序：行本身 → 「⋯」。`›` 不可聚焦，读屏器也不会读出它（`aria-hidden`）。
- 点「⋯」只触发菜单：行点击处理遇到 `.extra-setting-button` 直接返回，不会顺带进详情。
- `aria-label` 带配置名（`「X」更多操作`），`aria-haspopup="menu"`；按钮按 Enter/Space 打开菜单，与鼠标点击同一条路径。
- 菜单内「删除」用危险色（`MenuItem.setWarning()`），不放在菜单第一项之前的分组里抢注意力。
- 菜单项可见文字只写「删除」，不带配置名；配置名只进读屏名称（`删除「X」`），避免长名字把菜单撑宽。确认弹窗仍带配置名。
- 只剩一套时：菜单项「删除」置灰不可点，其下补一条不可点的说明项「至少保留一套配置」。

### 5.4 确认弹窗

- 标题：`删除「X」？`
- 正文首句：`配置与相关设置会一起移除。`
- 删除的是当前套时追加：`删除后将切换到「Y」。`
- 目标套（删除后成为当前的那套）未配置模型时再追加：`「Y」尚未配置模型，删除后对话将没有可用模型。`
- 按钮：`取消` / `删除`；删除当前套时为 `删除并切换`。
- 打开时焦点落在「取消」上（不落在危险按钮）；Esc 关闭等同取消。

### 5.5 删除执行顺序

```
plan（是否可删、删哪套、删后切到谁）
  → 快照（profiles 深拷贝 + activeId + 四个全局字段 + chatHeaders）
  → 删当前套时先切换（switchChatProfile → 查窗口 → 重建 LLM，复用切换链路）
  → 从数组移除
  → 落盘（saveSettings({ refreshSettingsTab: false })）
      ├ 失败 → 回滚快照 → 重建 LLM → 重绘界面 → 提示失败
      └ 成功 → 尽力清空密钥槽位 → 关闭详情回列表（或刷新列表）→ Notice
```

关键路径：先切换再移除，`syncChatWindow` 读到的目标套必须还在数组里；清空密钥放在落盘成功之后，落盘失败时钥匙串没被动过，不需要补偿。

### 5.6 删除后的界面反馈

- 确认弹窗用宿主 `Modal`：`titleEl` 写标题，正文是普通段落，按钮放在 `modal-button-container` 里，主题、宽度与按钮样式全部继承宿主。
- 详情页入口删除成功后关闭并重开设置 Modal，由框架重建根列表，目标行随之消失；列表入口直接重绘设置面板。两条路径都不停在空白页。
- Notice 立即给出：普通删除写「已删除「X」」，删当前套写「已删除「X」，已切换到「Y」」。
- 不提供撤销：没有撤销按钮、没有计时窗口，也没有可回滚的撤销记录。

> 修订（2026-12-16 收口）：原设计有 8 秒撤销 + 密钥快照。实测详情页删除后弹窗样式异常、确认后停在空白页，撤销链路也把「删除」拆成了两段状态。收口为「立即删除 + 立即反馈 + 失败回滚」，删除撤销相关实现、文案、样式与测试。

### 5.6.1 页面栈与返回

- 详情页通过 `app.setting.openPage(page)` 入栈，框架没有公开的出栈 API；`SettingPage.hide()` 是「页面内容隐藏」的清理回调，不是导航命令。
- 旧实现把 `hide()` 当导航用，并在其中 `setTimeout` 调 `settingTab.update()`：返回时重绘会把刚出栈的页面又画回来，表现为「返回要按两次」；删除后调 `hide()` 只留下一个空页。
- 现在：`hide()` 只做清理（释放页面引用、同步/移除列表行）；同一时间最多只有一个详情页实例，已开页时换内容而不是再入栈；删除后关掉再打开设置 Modal，让框架重建根列表。
- 其他二级页（如诊断页）走声明式 `page` 工厂，由框架入栈/出栈，没有自定义 `hide()`，不存在同类问题。

### 5.7 失败回滚

回滚范围：`chatProfiles`、`activeChatProfileId`、`chatModel`、`chatApiBase`、`contextLengthPreset`、`chatModelMaxTokens`、`chatHeaders`。回滚后重建 LLM 并重绘设置页，提示「删除失败，已恢复原有设置」。

### 5.8 密钥残留与序号高水位

- 删除时调用 `deleteChatProfileSecret`，内部只在宿主提供 `deleteSecret` 时调用（含旧命名 `ratel-chat-profile-<id>` 的清理）。
- 正确性不锚在「删掉了」，而锚在序号单调递增：新增持久化字段 `chatKeySerialHighWater: Record<string, number>`（键为供应商 slug，值为已发放过的最大序号）。
- 分配序号时同时考虑「当前占用」与「高水位」：`max(高水位, 已占用) + 1` 起步。删除后高水位不减，新配置不会落到被删配置的槽位上。
- `chatKeySerialHighWater` 只由插件内部维护，**不进入 `update_app_config` 白名单**（与 `chatProfiles` / `activeChatProfileId` 同级的安全红线）。
- 文案只说「密钥可能残留」，不说「已彻底清除」。

### 5.9 数据形态

`RatelVaultSettings` 增加一个可选字段：

```ts
/** 每个供应商已发放过的最大密钥序号；删除配置不回退，避免新配置复用残留槽位。 */
chatKeySerialHighWater?: Record<string, number>;
```

旧 `data.json` 没有这个字段时按空对象处理；加载时用现有配置的序号把高水位抬到实际最大值，避免升级后又从 1 开始。

## 6. 影响面

| 区域 | 变化 |
|---|---|
| `src/settings/chat-profiles.ts` | `deleteChatProfile` 只做移除（去掉当前套拒绝）；序号分配接高水位 |
| `src/settings/chat-profile-delete.ts` | 删除计划、快照/回滚、确认文案、菜单项定义 |
| `src/ui/settings/chat-profile-row.ts` | 新建：列表行的「⋯」菜单渲染 |
| `src/ui/settings/chat-profile-delete-modal.ts` | 确认弹窗：宿主 Modal 结构、取消默认焦点、Esc 关闭 |
| `src/ui/settings/chat-profiles-render.ts` | 列表项由 page 改为 render 行 + 危险区入口；删除后关详情回列表，配置已删时不渲染空白页 |
| `src/ui/chat/activate-chat-profile.ts` | 抽出「切换 + 查窗口 + 重建 LLM」核心，删除路径与菜单共用 |
| `src/settings.ts` | 新增 `chatKeySerialHighWater` 字段与默认值 |
| `src/settings/config-whitelist.ts` | 红线注释补新字段（不入白名单） |
| `src/i18n/{zh,en,types}.ts` | 入口、弹窗、Notice、危险区文案；不含撤销文案 |
| `styles.css` | 行尾「⋯」显隐与危险色、危险区小字；无撤销按钮样式 |
| 测试 | 删除计划、切相邻、唯一一套、序号不复用、落盘失败回滚、详情页删后回列表且无空白页、无撤销、弹窗文案与焦点 |

## 7. 验收

1. 单测覆盖 CPD-01～CPD-09 的纯逻辑与文案（`tests/settings/chat-profile-delete.test.ts`、`tests/ui/settings/chat-profile-delete-modal.test.ts`、`tests/ui/settings/chat-profile-delete-flow.test.ts`、`tests/ui/settings/chat-profile-setting-page.test.ts`）。
2. 定向 vitest、`npm run typecheck`、`npm run lint`、`npm run build` 通过。
3. 真实入口验证在 Obsidian Sandbox 预览库执行：详情页危险区删除 → 确认 → 回列表且行已消失；列表行「⋯」→ 删除 → 确认；删当前套后顶栏模型名切换；只剩一套时入口禁用。日常主库不做任何操作。

## 8. 参考

- 归档 spec：[S-CHAT-PROFILES](../../archive/S-CHAT-PROFILES/2026-09-24-chat-profiles-design.md)（CP-01 修订来源）
- `src/secrets/ratel-secrets.ts`（`chatProfileSecretId` / `deleteChatProfileSecret`）
- `src/ui/chat/activate-chat-profile.ts`（复用切换链路）
- `docs/superpowers/STATUS.md`（登记）
