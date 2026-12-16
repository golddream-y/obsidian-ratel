/**
 * @file src/settings/chat-profile-delete.ts
 * @description 对话配置删除 — 删除计划、快照回滚、撤销、确认文案与行菜单项定义
 * @module settings/chat-profile-delete
 * @depends settings, settings/chat-profiles, ui/tokens/context-length-presets, i18n
 */

import type { RatelVaultSettings } from '../settings';
import {
	deleteChatProfile,
	switchChatProfile,
	type ChatProfile,
} from './chat-profiles';
import type { ContextLengthPresetId } from '../ui/tokens/context-length-presets';
import { tNow } from '../i18n';

/**
 * 删除前的完整快照。落盘失败时按字段逐个恢复，不留半删状态。
 */
export interface ChatProfileDeleteSnapshot {
	profiles: ChatProfile[];
	activeChatProfileId: string;
	chatApiBase: string;
	chatModel: string;
	contextLengthPreset: ContextLengthPresetId;
	chatModelMaxTokens: number;
	chatHeaders?: Record<string, string>;
}

/** 深拷贝一套配置 — 撤销与快照都要独立对象，不能与后来被改的实例共用。 */
function cloneChatProfile(profile: ChatProfile): ChatProfile {
	return {
		...profile,
		headers: profile.headers ? { ...profile.headers } : undefined,
	};
}

/**
 * 记录删除前的可回滚状态。
 *
 * @param settings - 插件设置
 * @returns 快照（含 profiles 深拷贝与四个全局字段）
 */
export function snapshotChatProfileSettings(
	settings: RatelVaultSettings,
): ChatProfileDeleteSnapshot {
	return {
		profiles: settings.chatProfiles.map(cloneChatProfile),
		activeChatProfileId: settings.activeChatProfileId,
		chatApiBase: settings.chatApiBase,
		chatModel: settings.chatModel,
		contextLengthPreset: settings.contextLengthPreset,
		chatModelMaxTokens: settings.chatModelMaxTokens,
		chatHeaders: settings.chatHeaders ? { ...settings.chatHeaders } : undefined,
	};
}

/**
 * 把设置恢复到快照状态。
 *
 * @param settings - 插件设置（可变对象）
 * @param snapshot - snapshotChatProfileSettings 的返回值
 */
export function restoreChatProfileSnapshot(
	settings: RatelVaultSettings,
	snapshot: ChatProfileDeleteSnapshot,
): void {
	settings.chatProfiles = snapshot.profiles.map(cloneChatProfile);
	settings.activeChatProfileId = snapshot.activeChatProfileId;
	settings.chatApiBase = snapshot.chatApiBase;
	settings.chatModel = snapshot.chatModel;
	settings.contextLengthPreset = snapshot.contextLengthPreset;
	settings.chatModelMaxTokens = snapshot.chatModelMaxTokens;
	settings.chatHeaders = snapshot.chatHeaders ? { ...snapshot.chatHeaders } : undefined;
}

/** 删除被拦下的原因：找不到配置，或只剩一套。 */
export type ChatProfileDeleteBlockReason = 'missing' | 'only-one';

/** 删除计划 — 是否可删、删哪套、删后接任的是哪套。 */
export interface ChatProfileDeletionPlan {
	ok: boolean;
	reason?: ChatProfileDeleteBlockReason;
	/** 要删除的配置（引用，仅供读取） */
	profile?: ChatProfile;
	/** 在列表中的位置 */
	index?: number;
	/** 删的是不是当前套 */
	wasActive?: boolean;
	/** 删除后接任当前的那套；删非当前套时为空 */
	nextActiveId?: string;
}

/**
 * 判定本次删除是否允许，并算出删后接任的相邻套。
 *
 * 关键路径(S-CHAT-PROFILE-DELETE):只剩一套时拒绝，保证列表永不为空、
 * 当前 id 永远指向存在的配置；删当前套时取下一套，末尾取上一套。
 *
 * @param settings - 插件设置
 * @param id - 要删除的配置 id
 * @returns 删除计划
 */
export function planChatProfileDeletion(
	settings: RatelVaultSettings,
	id: string,
): ChatProfileDeletionPlan {
	const profiles = settings.chatProfiles ?? [];
	const index = profiles.findIndex((profile) => profile.id === id);
	if (index < 0) return { ok: false, reason: 'missing' };
	if (profiles.length <= 1) return { ok: false, reason: 'only-one' };
	const profile = profiles[index]!;
	const wasActive = settings.activeChatProfileId === id;
	const next = wasActive ? (profiles[index + 1] ?? profiles[index - 1]) : undefined;
	return {
		ok: true,
		profile,
		index,
		wasActive,
		nextActiveId: next?.id,
	};
}

/** 删除编排的外部依赖 — 由 UI 注入，设置层不直接碰宿主。 */
export interface DeleteChatProfileDeps {
	/** 切到接任套：复用现有切换链路（写四字段、查窗口、重建 LLM），不落盘、不提示 */
	switchTo: (profileId: string) => Promise<void> | void;
	/** 落盘；抛错视为失败并触发回滚 */
	save: () => Promise<void>;
	/** 删除成功后尽力清空密钥槽位；宿主没有 deleteSecret 时内部自行降级 */
	clearSecret?: (profile: ChatProfile) => void;
	/** 回滚后的界面外补偿（如重建 LLM） */
	onRollback?: () => void;
}

/** 撤销记录 — 配置对象、原位置、原是否当前套、删除后接任的当前套。 */
export interface ChatProfileDeletionUndo {
	profile: ChatProfile;
	index: number;
	wasActive: boolean;
	/** 删除完成后处于当前的那套；撤销时当前仍是它才把恢复的套设回当前 */
	activeAfterDelete: string;
}

/** 删除结果。失败时 plan.ok 仍为 true，表示「计划允许但执行失败」。 */
export interface DeleteChatProfileOutcome {
	ok: boolean;
	plan: ChatProfileDeletionPlan;
	undo?: ChatProfileDeletionUndo;
	error?: unknown;
}

/**
 * 执行删除：切换 → 移除 → 落盘 → 尽力清密钥。
 *
 * 关键路径:先切换再移除 —— 查窗口要读到接任套；清密钥放在落盘成功之后 ——
 * 落盘失败时钥匙串没被动过，不需要补偿。
 *
 * @param settings - 插件设置
 * @param id - 要删除的配置 id
 * @param deps - 切换、落盘与清理依赖
 * @returns 删除结果；失败时内存已回滚
 */
export async function deleteChatProfileWithUndo(
	settings: RatelVaultSettings,
	id: string,
	deps: DeleteChatProfileDeps,
): Promise<DeleteChatProfileOutcome> {
	const plan = planChatProfileDeletion(settings, id);
	if (!plan.ok || !plan.profile) return { ok: false, plan };

	const snapshot = snapshotChatProfileSettings(settings);
	const removed = cloneChatProfile(plan.profile);
	try {
		if (plan.wasActive && plan.nextActiveId) await deps.switchTo(plan.nextActiveId);
		deleteChatProfile(settings, id);
		await deps.save();
	} catch (error) {
		restoreChatProfileSnapshot(settings, snapshot);
		deps.onRollback?.();
		return { ok: false, plan, error };
	}

	deps.clearSecret?.(removed);
	return {
		ok: true,
		plan,
		undo: {
			profile: removed,
			index: plan.index ?? 0,
			wasActive: plan.wasActive === true,
			activeAfterDelete: settings.activeChatProfileId,
		},
	};
}

/** 撤销依赖 — 落盘、密钥快照回写与界面外补偿。 */
export interface UndoChatProfileDeleteDeps {
	save: () => Promise<void>;
	/** 把删除前读到的密钥写回原槽位；没有快照时不提供 */
	restoreSecret?: (profile: ChatProfile) => void;
	/** 恢复后的界面外补偿（如重建 LLM） */
	afterRestore?: () => void;
}

/** 撤销结果：恢复为当前套 / 只插回行 / 落盘失败。 */
export type UndoChatProfileDeleteOutcome = 'active' | 'row' | 'failed';

/**
 * 撤销一次删除。
 *
 * 关键路径:只有「删的是当前套」且「窗口内没有发生其它切套」时才恢复为当前套；
 * 否则只把行插回原位置，并保留用户后来选的当前套。
 *
 * @param settings - 插件设置
 * @param undo - deleteChatProfileWithUndo 返回的撤销记录
 * @param deps - 落盘与密钥回写依赖
 * @returns 撤销结果
 */
export async function undoChatProfileDeletion(
	settings: RatelVaultSettings,
	undo: ChatProfileDeletionUndo,
	deps: UndoChatProfileDeleteDeps,
): Promise<UndoChatProfileDeleteOutcome> {
	const before = settings.chatProfiles;
	const profiles = [...before];
	const index = Math.min(Math.max(undo.index, 0), profiles.length);
	profiles.splice(index, 0, cloneChatProfile(undo.profile));
	settings.chatProfiles = profiles;

	const restoreAsActive = undo.wasActive && settings.activeChatProfileId === undo.activeAfterDelete;
	if (restoreAsActive) switchChatProfile(settings, undo.profile.id);
	try {
		await deps.save();
	} catch {
		settings.chatProfiles = before;
		if (restoreAsActive) switchChatProfile(settings, undo.activeAfterDelete);
		return 'failed';
	}
	deps.restoreSecret?.(undo.profile);
	deps.afterRestore?.();
	return restoreAsActive ? 'active' : 'row';
}

/** 确认弹窗文案。 */
export interface ChatProfileDeleteConfirmText {
	title: string;
	/** 正文段落，按顺序成段显示 */
	lines: string[];
	cancel: string;
	confirm: string;
}

/** 确认弹窗文案入参。 */
export interface ChatProfileDeleteConfirmArgs {
	/** 被删配置名 */
	profileName: string;
	/** 删的是不是当前套 */
	wasActive: boolean;
	/** 删除后接任当前的那套名称；删非当前套时为空 */
	nextActiveName?: string;
	/** 接任套尚未配置模型（写入后对话没有可用模型） */
	nextActiveUnconfigured?: boolean;
}

/**
 * 生成确认弹窗文案。
 *
 * @param args - 被删配置名、是否当前套、接任套名称与其是否已配置
 * @returns 标题、正文段落与按钮文字
 */
export function buildChatProfileDeleteConfirmText(
	args: ChatProfileDeleteConfirmArgs,
): ChatProfileDeleteConfirmText {
	const lines = [tNow('settings.chatProfiles.deleteConfirm.body')];
	if (args.wasActive && args.nextActiveName) {
		lines.push(
			tNow('settings.chatProfiles.deleteConfirm.switchTo', { name: args.nextActiveName }),
		);
		if (args.nextActiveUnconfigured) {
			lines.push(
				tNow('settings.chatProfiles.deleteConfirm.targetUnconfigured', {
					name: args.nextActiveName,
				}),
			);
		}
	}
	return {
		title: tNow('settings.chatProfiles.deleteConfirm.title', { name: args.profileName }),
		lines,
		cancel: tNow('settings.chatProfiles.deleteConfirm.cancel'),
		confirm: tNow(
			args.wasActive
				? 'settings.chatProfiles.deleteConfirm.confirmSwitch'
				: 'settings.chatProfiles.deleteConfirm.confirm',
		),
	};
}

/** 行尾「⋯」菜单的一项。 */
export interface ChatProfileMenuItemSpec {
	/** 可见文字；删除项只写「删除」，不带配置名 */
	title: string;
	/** 读屏用名称；删除项为「删除「X」」，可见文字保持简短 */
	ariaLabel?: string;
	/** 菜单项动作；说明项没有动作 */
	action?: 'delete';
	/** 危险色 */
	warning?: boolean;
	disabled?: boolean;
}

/**
 * 行尾菜单项。只剩一套时「删除」置灰，并补一条不可点的说明。
 *
 * 关键路径(S-CHAT-PROFILE-DELETE):可见文字只写「删除」，配置名只进读屏名称，
 * 避免菜单项被长名字撑开；确认弹窗仍带配置名。
 *
 * @param canDelete - 计划是否允许删除
 * @param profileName - 这一行的配置名，仅用于读屏名称
 * @returns 菜单项定义
 */
export function buildChatProfileMenuItems(
	canDelete: boolean,
	profileName: string,
): ChatProfileMenuItemSpec[] {
	const deleteItem: ChatProfileMenuItemSpec = {
		title: tNow('settings.chatProfiles.delete'),
		ariaLabel: tNow('settings.chatProfiles.deleteA11y', { name: profileName }),
		action: 'delete',
		warning: true,
	};
	if (canDelete) return [deleteItem];
	return [
		{ ...deleteItem, disabled: true },
		{ title: tNow('settings.chatProfiles.deleteOnlyOneHint'), disabled: true },
	];
}
