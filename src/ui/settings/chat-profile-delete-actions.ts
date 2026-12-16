/**
 * @file src/ui/settings/chat-profile-delete-actions.ts
 * @description 对话配置删除编排 — 确认弹窗、执行、8 秒撤销与失败提示
 * @module ui/settings/chat-profile-delete-actions
 * @depends obsidian, ../../main, ../../settings/chat-profile-delete, ../chat/activate-chat-profile, ../../secrets/ratel-secrets, ./chat-profile-delete-modal, ../../i18n
 */

import { App, Notice } from "obsidian";
import type RatelVaultPlugin from "../../main";
import {
	buildChatProfileDeleteConfirmText,
	deleteChatProfileWithUndo,
	planChatProfileDeletion,
	undoChatProfileDeletion,
	type ChatProfileDeletionUndo,
} from "../../settings/chat-profile-delete";
import {
	deleteChatProfileSecret,
	readChatProfileSecret,
	setChatProfileSecret,
} from "../../secrets/ratel-secrets";
import { applyChatProfileSwitch } from "../chat/activate-chat-profile";
import { tNow } from "../../i18n";
import { showChatProfileDeleteConfirm } from "./chat-profile-delete-modal";

/** 撤销窗口 — 与提示的显示时长一致。 */
export const CHAT_PROFILE_DELETE_UNDO_MS = 8000;

/** 待撤销的删除。只保留最近一次，避免多条提示互相覆盖后又都能撤销。 */
interface PendingUndo {
	token: number;
	undo: ChatProfileDeletionUndo;
	secret: string | null;
	expiresAt: number;
}

let pendingUndo: PendingUndo | null = null;
let undoToken = 0;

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
	// 关键路径:密钥快照必须在删除前读。删除会尝试清空槽位,撤销要把它写回去。
	const secret = readChatProfileSecret(app, profile);
	showChatProfileDeleteConfirm(app, text, () =>
		performChatProfileDelete(app, plugin, profile.id, secret, options?.onDeleted),
	);
}

/**
 * 执行删除并给出提示。
 *
 * 关键路径:落盘失败时设置层已回滚内存,这里只重建 LLM、重绘列表并提示失败;
 * 成功时按「是否删的当前套」给不同文案,并挂上 8 秒撤销。
 */
async function performChatProfileDelete(
	app: App,
	plugin: RatelVaultPlugin,
	profileId: string,
	secret: string | null,
	onDeleted?: () => void,
): Promise<void> {
	const name =
		plugin.settings.chatProfiles.find((item) => item.id === profileId)?.name ?? "";
	const outcome = await deleteChatProfileWithUndo(plugin.settings, profileId, {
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
	onDeleted?.();
	plugin.settingTab?.update();

	const active = plugin.settings.chatProfiles.find(
		(item) => item.id === plugin.settings.activeChatProfileId,
	);
	const message =
		outcome.plan.wasActive && active
			? tNow("settings.chatProfiles.deletedSwitched", {
					name,
					active: active.name,
				})
			: tNow("settings.chatProfiles.deleted", { name });
	offerUndo(app, plugin, outcome.undo!, secret, message);
}

/**
 * 把「已删除」提示连同撤销按钮一起发出。
 *
 * @param app - Obsidian App
 * @param plugin - 插件
 * @param undo - 删除结果里的撤销记录
 * @param secret - 删除前读到的密钥值；null 表示没有可恢复的密钥
 * @param message - 提示正文
 */
function offerUndo(
	app: App,
	plugin: RatelVaultPlugin,
	undo: ChatProfileDeletionUndo,
	secret: string | null,
	message: string,
): void {
	undoToken += 1;
	const token = undoToken;
	pendingUndo = {
		token,
		undo,
		secret,
		expiresAt: Date.now() + CHAT_PROFILE_DELETE_UNDO_MS,
	};

	const content = createFragment();
	content.createSpan({ text: message });
	const action = content.createEl("button", {
		cls: "ratel-notice-action",
		text: tNow("settings.chatProfiles.undo"),
		attr: { type: "button" },
	});
	const notice = new Notice(content, CHAT_PROFILE_DELETE_UNDO_MS);
	action.addEventListener("click", () => {
		// 关键路径:只认最近一次删除,且过了窗口就不再执行。
		if (pendingUndo?.token !== token) return;
		if (Date.now() > pendingUndo.expiresAt) return;
		pendingUndo = null;
		notice.hide();
		void runUndo(app, plugin, undo, secret);
	});
}

/** 撤销删除:恢复配置、密钥与当前套（仅在窗口内没发生其它切套时）。 */
async function runUndo(
	app: App,
	plugin: RatelVaultPlugin,
	undo: ChatProfileDeletionUndo,
	secret: string | null,
): Promise<void> {
	const outcome = await undoChatProfileDeletion(plugin.settings, undo, {
		save: () => plugin.saveSettings({ refreshSettingsTab: false }),
		restoreSecret:
			secret != null
				? (profile) => setChatProfileSecret(app, profile, secret)
				: undefined,
		afterRestore: () => plugin.rebuildLLM(),
	});
	plugin.settingTab?.update();

	if (outcome === "failed") {
		new Notice(
			tNow("settings.chatProfiles.undoFailed", { name: undo.profile.name }),
			5000,
		);
		return;
	}
	if (outcome === "active") {
		new Notice(
			tNow("settings.chatProfiles.undoRestored", { name: undo.profile.name }),
			3000,
		);
		return;
	}
	const active = plugin.settings.chatProfiles.find(
		(item) => item.id === plugin.settings.activeChatProfileId,
	);
	new Notice(
		tNow("settings.chatProfiles.undoRestoredRowOnly", {
			name: undo.profile.name,
			active: active?.name ?? "",
		}),
		5000,
	);
}
