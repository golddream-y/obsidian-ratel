/**
 * @file src/ui/settings/chat-profile-row.ts
 * @description 「已保存的配置」列表行 — 名称进详情、行尾「⋯」菜单
 * @module ui/settings/chat-profile-row
 * @depends obsidian, ../../main, ../../settings/chat-profiles, ../../settings/chat-profile-delete, ../../i18n
 */

import { Menu, Setting } from "obsidian";
import type RatelVaultPlugin from "../../main";
import type { ChatProfile } from "../../settings/chat-profiles";
import {
	buildChatProfileMenuItems,
	planChatProfileDeletion,
} from "../../settings/chat-profile-delete";
import { tNow } from "../../i18n";

/** 列表行需要的两个动作。 */
export interface ChatProfileRowActions {
	/** 进入这一套的详情页 */
	onOpen: () => void;
	/** 打开删除确认 */
	onDelete: () => void;
}

/**
 * 渲染一套配置的列表行。
 *
 * 设计要点(S-CHAT-PROFILE-DELETE):
 * - 名称本身是按钮:鼠标点行、键盘 Tab 到名称再回车都能进详情。
 * - 行尾「⋯」只在行悬停或行内有焦点时显形(CSS 控制),隐藏时仍占位并保留 Tab 顺序;
 *   `aria-label` 带配置名,读屏不会只听到「更多操作」。
 * - 删除低频,不进常驻图标:菜单里一项「删除」,用危险色。
 *
 * @param plugin - 插件实例（读当前套、判断是否可删）
 * @param profile - 这一行的配置
 * @param setting - 框架给的设置行
 * @param actions - 进详情 / 打开删除确认
 */
export function renderChatProfileRow(
	plugin: RatelVaultPlugin,
	profile: ChatProfile,
	setting: Setting,
	actions: ChatProfileRowActions,
): void {
	const row = setting.settingEl;
	row.addClass("ratel-chat-profile-row");
	if (profile.id === plugin.settings.activeChatProfileId) {
		row.addClass("is-active");
	}

	// 名称区整体是一个按钮:既保留「点行进详情」,又给键盘一个明确的落点。
	const info = setting.infoEl;
	info.empty();
	const open = info.createEl("button", {
		cls: "ratel-chat-profile-open",
		attr: { type: "button" },
	});
	open.createDiv({ cls: "setting-item-name", text: profile.name });
	const desc = open.createDiv({ cls: "setting-item-description" });
	desc.createSpan({
		text: profile.model || tNow("settings.chatProfiles.unconfigured"),
	});
	if (profile.id === plugin.settings.activeChatProfileId) {
		desc.createSpan({
			cls: "ratel-chat-profile-active",
			text: tNow("settings.chatProfiles.activeMark"),
		});
	}
	open.addEventListener("click", () => actions.onOpen());

	// 鼠标点在行的空白处也算进详情;两个按钮自己的点击不重复触发。
	row.addEventListener("click", (evt) => {
		const target = evt.target as HTMLElement | null;
		if (target?.closest(".ratel-chat-profile-open")) return;
		if (target?.closest(".extra-setting-button")) return;
		actions.onOpen();
	});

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
			openProfileMenu(btn.extraSettingsEl, canDelete, actions.onDelete);
		});
	});
}

/**
 * 打开行尾菜单。
 *
 * @param anchor - 「⋯」按钮，菜单贴它下沿展开
 * @param canDelete - 是否允许删除（只剩一套时为 false）
 * @param onDelete - 菜单「删除」的回调
 */
function openProfileMenu(
	anchor: HTMLElement,
	canDelete: boolean,
	onDelete: () => void,
): void {
	const menu = new Menu();
	for (const spec of buildChatProfileMenuItems(canDelete)) {
		menu.addItem((item) => {
			item.setTitle(spec.title);
			if (spec.warning) item.setWarning(true);
			if (spec.disabled) item.setDisabled(true);
			if (spec.action === "delete") item.onClick(() => onDelete());
		});
	}
	const rect = anchor.getBoundingClientRect();
	menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
}
