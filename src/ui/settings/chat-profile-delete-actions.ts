/**
 * @file src/ui/settings/chat-profile-delete-actions.ts
 * @description 对话配置删除编排 — 确认弹窗、立即落盘、回到列表与失败提示
 * @module ui/settings/chat-profile-delete-actions
 * @depends obsidian, ../../main, ../../settings/chat-profile-delete, ../chat/activate-chat-profile, ../../secrets/ratel-secrets, ./chat-profile-delete-modal, ../../i18n
 */

import { App, Notice } from "obsidian";
import type RatelVaultPlugin from "../../main";
import {
	buildChatProfileDeleteConfirmText,
	deleteChatProfileAndSave,
	planChatProfileDeletion,
} from "../../settings/chat-profile-delete";
import { deleteChatProfileSecret } from "../../secrets/ratel-secrets";
import { applyChatProfileSwitch } from "../chat/activate-chat-profile";
import { tNow } from "../../i18n";
import { showChatProfileDeleteConfirm } from "./chat-profile-delete-modal";

/** 打开某套配置的删除确认。入口：列表行「⋯」菜单与详情页危险区。 */
export function requestChatProfileDelete(
	app: App,
	plugin: RatelVaultPlugin,
	profileId: string,
	options?: { onDeleted?: () => void },
): void {
	const plan = planChatProfileDeletion(plugin.settings, profileId);
	if (!plan.ok || !plan.profile) return;
	const profile = plan.profile;
	const next = plan.nextActiveId
		? plugin.settings.chatProfiles.find((item) => item.id === plan.nextActiveId)
		: undefined;
	const text = buildChatProfileDeleteConfirmText({
		profileName: profile.name,
		wasActive: plan.wasActive === true,
		nextActiveName: next?.name,
		nextActiveUnconfigured: next ? !next.model : undefined,
	});
	showChatProfileDeleteConfirm(app, text, () =>
		performChatProfileDelete(app, plugin, profile.id, options?.onDeleted),
	);
}

/**
 * 执行删除并给出提示。
 *
 * 关键路径:删除立即落盘、立即反馈,没有撤销窗口。详情页入口传 onDeleted
 * (关闭详情回到列表);列表入口没有 onDeleted,由这里刷新设置面板。
 * 落盘失败时设置层已回滚内存,这里只重建 LLM、重绘界面并提示失败。
 */
async function performChatProfileDelete(
	app: App,
	plugin: RatelVaultPlugin,
	profileId: string,
	onDeleted?: () => void,
): Promise<void> {
	const name =
		plugin.settings.chatProfiles.find((item) => item.id === profileId)?.name ?? "";
	const outcome = await deleteChatProfileAndSave(plugin.settings, profileId, {
		switchTo: (id) => applyChatProfileSwitch(plugin, id),
		save: () => plugin.saveSettings({ refreshSettingsTab: false }),
		clearSecret: (profile) => deleteChatProfileSecret(app, profile.id, profile),
		onRollback: () => plugin.rebuildLLM(),
	});
	if (!outcome.ok) {
		// plan 未通过(找不到/只剩一套)不是执行失败,不冒充「已恢复」。
		if (outcome.plan.ok) {
			new Notice(tNow("settings.chatProfiles.deleteFailed", { name }), 5000);
		}
		plugin.settingTab?.update();
		return;
	}

	plugin.rebuildLLM();
	// 详情页:关闭页面,由 hide() 的重绘把目标行从列表移除;列表入口:直接刷新面板。
	if (onDeleted) onDeleted();
	else plugin.settingTab?.update();

	const active = plugin.settings.chatProfiles.find(
		(item) => item.id === plugin.settings.activeChatProfileId,
	);
	new Notice(
		outcome.plan.wasActive && active
			? tNow("settings.chatProfiles.deletedSwitched", {
					name,
					active: active.name,
				})
			: tNow("settings.chatProfiles.deleted", { name }),
		4000,
	);
}
