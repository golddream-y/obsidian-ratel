/**
 * @file src/ui/settings/chat-profile-row.ts
 * @description 「已保存的配置」列表行 — 整行进详情、行尾 › 提示可点、悬停/聚焦出现「⋯」菜单
 * @module ui/settings/chat-profile-row
 * @depends obsidian, ../../main, ../../settings/chat-profiles, ../../settings/chat-profile-delete, ../../i18n
 */

import { Menu, Setting, setIcon } from "obsidian";
import type RatelVaultPlugin from "../../main";
import type { ChatProfile } from "../../settings/chat-profiles";
import {
	buildChatProfileMenuItems,
	planChatProfileDeletion,
	type ChatProfileMenuItemSpec,
} from "../../settings/chat-profile-delete";
import { tNow } from "../../i18n";

/** 配置行与行尾菜单的操作。 */
export interface ChatProfileRowActions {
	/** 进入这一套的详情页 */
	onOpen: () => void;
	/** 复制这一套配置 */
	onCopy: () => void;
	/** 打开删除确认 */
	onDelete: () => void;
}

/**
 * 渲染一套配置的列表行。
 *
 * 设计要点(S-CHAT-PROFILE-DELETE):
 * - 整行可点进详情:鼠标点行任意空白、键盘聚焦到行后回车都走同一条路。
 * - 行尾一个向右的 › 提示「可点」,只作视觉提示,不单独接收点击。
 * - 「⋯」在 › 左侧,行悬停或行内有焦点时显形;隐藏时仍占位并保留 Tab 顺序,
 *   `aria-label` 带配置名。点「⋯」只开菜单,不触发行点击。
 * - 菜单先列复制再列删除，仅删除用危险色。
 *
 * @param plugin - 插件实例（读当前套、判断是否可删）
 * @param profile - 这一行的配置
 * @param setting - 框架给的设置行
 * @param actions - 进详情、复制和打开删除确认的回调
 * @returns 宿主复用或移除行节点前调用的清理函数
 */
export function renderChatProfileRow(
	plugin: RatelVaultPlugin,
	profile: ChatProfile,
	setting: Setting,
	actions: ChatProfileRowActions,
): () => void {
	const row = setting.settingEl;
	const active = profile.id === plugin.settings.activeChatProfileId;
	row.addClass("ratel-chat-profile-row");
	row.classList.toggle("is-active", active);
	row.tabIndex = 0;
	row.setAttribute("role", "button");
	row.setAttribute(
		"aria-label",
		tNow("settings.chatProfiles.openRow", { name: profile.name }),
	);

	setting.setName(profile.name);
	const desc = createFragment();
	desc.appendText(
		profile.model || tNow("settings.chatProfiles.unconfigured"),
	);
	if (active) {
		desc.createSpan({
			cls: "ratel-chat-profile-active",
			text: tNow("settings.chatProfiles.activeMark"),
		});
	}
	setting.setDesc(desc);

	const canDelete = planChatProfileDeletion(plugin.settings, profile.id).ok;
	const moreLabel = tNow("settings.chatProfiles.moreActions", {
		name: profile.name,
	});
	setting.addExtraButton((btn) => {
		btn.setIcon("more-horizontal");
		btn.setTooltip(moreLabel);
		btn.extraSettingsEl.addClass("ratel-chat-profile-more");
		btn.extraSettingsEl.setAttribute("aria-label", moreLabel);
		btn.extraSettingsEl.setAttribute("aria-haspopup", "menu");
		btn.onClick(() => {
			openProfileMenu(btn.extraSettingsEl, canDelete, profile.name, actions);
		});
	});

	// 向右的 › 跟在「⋯」右侧,纯视觉提示:告诉用户这一行可以点进去。
	const chevron = setting.controlEl.createSpan({
		cls: "ratel-chat-profile-chevron",
	});
	chevron.setAttribute("aria-hidden", "true");
	setIcon(chevron, "chevron-right");

	const onClick = (evt: MouseEvent): void => {
		const target = evt.target as HTMLElement | null;
		// 关键路径:点「⋯」只开菜单,不能顺带进详情。
		if (target?.closest(".extra-setting-button")) return;
		actions.onOpen();
	};
	const onKeyDown = (evt: KeyboardEvent): void => {
		// 「⋯」自己处理键盘激活;行只在自身获得焦点时响应回车/空格。
		if (evt.target !== row) return;
		if (evt.key !== "Enter" && evt.key !== " ") return;
		evt.preventDefault();
		actions.onOpen();
	};
	row.addEventListener("click", onClick);
	row.addEventListener("keydown", onKeyDown);

	// 修复:删除配置后宿主复用行节点，旧监听器会先打开原先那套配置。
	return () => {
		row.removeEventListener("click", onClick);
		row.removeEventListener("keydown", onKeyDown);
	};
}

/**
 * 打开行尾菜单。
 *
 * @param anchor - 「⋯」按钮，菜单贴它下沿展开
 * @param canDelete - 是否允许删除（只剩一套时为 false）
 * @param profileName - 配置名，用于菜单项的读屏名称
 * @param actions - 复制和打开删除确认的回调
 */
function openProfileMenu(
	anchor: HTMLElement,
	canDelete: boolean,
	profileName: string,
	actions: Pick<ChatProfileRowActions, "onCopy" | "onDelete">,
): void {
	const menu = new Menu();
	for (const spec of buildChatProfileMenuItems(canDelete, profileName)) {
		menu.addItem((item) => {
			item.setTitle(menuTitle(spec));
			if (spec.warning) item.setWarning(true);
			if (spec.disabled) item.setDisabled(true);
			else if (spec.action === "copy") item.onClick(actions.onCopy);
			else if (spec.action === "delete") item.onClick(actions.onDelete);
		});
	}
	const rect = anchor.getBoundingClientRect();
	menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
}

/** 配置名只放进读屏节点，菜单标题保持简短。 */
function menuTitle(spec: ChatProfileMenuItemSpec): string | DocumentFragment {
	if (!spec.ariaLabel) return spec.title;
	const title = createFragment();
	title.createSpan({ text: spec.title, attr: { "aria-hidden": "true" } });
	title.createSpan({ cls: "ratel-sr-only", text: spec.ariaLabel });
	return title;
}
