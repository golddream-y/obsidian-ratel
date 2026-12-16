/**
 * @file tests/settings/chat-profile-delete.test.ts
 * @description 对话配置删除 — 计划、切相邻、落盘回滚、撤销两种结果、序号高水位与确认文案
 * @module tests/settings/chat-profile-delete
 */

import { describe, it, expect, vi } from 'vitest';
import {
	buildChatProfileDeleteConfirmText,
	buildChatProfileMenuItems,
	deleteChatProfileWithUndo,
	planChatProfileDeletion,
	restoreChatProfileSnapshot,
	snapshotChatProfileSettings,
	undoChatProfileDeletion,
	type ChatProfileDeletionUndo,
} from '../../src/settings/chat-profile-delete';
import {
	copyChatProfile,
	createChatProfile,
	nextChatKeySerial,
	switchChatProfile,
	type ChatProfile,
} from '../../src/settings/chat-profiles';
import type { RatelVaultSettings } from '../../src/settings';

/** 构造一套配置。 */
function makeProfile(id: string, name: string, model: string): ChatProfile {
	return {
		id,
		name,
		apiBase: `https://${id}.example/v1`,
		model,
		contextLengthPreset: '128k',
		chatModelMaxTokens: 128_000,
		providerId: 'custom',
		keySerial: 1,
	};
}

/** 构造设置；四个全局字段与当前套一致，便于断言回滚。 */
function makeSettings(
	profiles: ChatProfile[],
	activeId: string,
): RatelVaultSettings {
	const active = profiles.find((profile) => profile.id === activeId);
	return {
		chatProfiles: profiles,
		activeChatProfileId: activeId,
		chatApiBase: active?.apiBase ?? '',
		chatModel: active?.model ?? '',
		contextLengthPreset: active?.contextLengthPreset ?? 'custom',
		chatModelMaxTokens: active?.chatModelMaxTokens ?? 0,
		chatHeaders: active?.headers ? { ...active.headers } : {},
		chatKeySerialHighWater: {},
	} as unknown as RatelVaultSettings;
}

/** 三套：甲、乙、丙。 */
function threeProfiles(): ChatProfile[] {
	return [
		makeProfile('p1', '甲', 'model-a'),
		makeProfile('p2', '乙', 'model-b'),
		makeProfile('p3', '丙', 'model-c'),
	];
}

/** 切换替身 — 与真实切换链路同效：写四字段并改当前 id。 */
function makeSwitchTo(settings: RatelVaultSettings) {
	return vi.fn(async (id: string) => {
		switchChatProfile(settings, id);
	});
}

describe('planChatProfileDeletion', () => {
	it('删除计划 - 删中间那套当前套 - 接任的是下一套', () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const plan = planChatProfileDeletion(settings, 'p2');
		expect(plan.ok).toBe(true);
		expect(plan.wasActive).toBe(true);
		expect(plan.nextActiveId).toBe('p3');
		expect(plan.index).toBe(1);
	});

	it('删除计划 - 删末尾那套当前套 - 接任的是上一套', () => {
		const settings = makeSettings(threeProfiles(), 'p3');
		const plan = planChatProfileDeletion(settings, 'p3');
		expect(plan.nextActiveId).toBe('p2');
	});

	it('删除计划 - 只剩一套 - 拒绝并给出原因', () => {
		const settings = makeSettings([makeProfile('p1', '甲', 'model-a')], 'p1');
		const plan = planChatProfileDeletion(settings, 'p1');
		expect(plan.ok).toBe(false);
		expect(plan.reason).toBe('only-one');
	});

	it('删除计划 - 配置不存在 - 拒绝', () => {
		const settings = makeSettings(threeProfiles(), 'p1');
		expect(planChatProfileDeletion(settings, 'missing').reason).toBe('missing');
	});

	it('删除计划 - 删非当前套 - 不产生接任套', () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const plan = planChatProfileDeletion(settings, 'p1');
		expect(plan.ok).toBe(true);
		expect(plan.wasActive).toBe(false);
		expect(plan.nextActiveId).toBeUndefined();
	});
});

describe('deleteChatProfileWithUndo', () => {
	it('删当前套 - 先切到相邻下一套再移除 - 四字段跟着换', async () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const switchTo = makeSwitchTo(settings);
		const save = vi.fn(async () => {});
		const clearSecret = vi.fn();

		const outcome = await deleteChatProfileWithUndo(settings, 'p2', {
			switchTo,
			save,
			clearSecret,
		});

		expect(outcome.ok).toBe(true);
		expect(switchTo).toHaveBeenCalledWith('p3');
		expect(settings.chatProfiles.map((p) => p.id)).toEqual(['p1', 'p3']);
		expect(settings.activeChatProfileId).toBe('p3');
		expect(settings.chatModel).toBe('model-c');
		expect(save).toHaveBeenCalledTimes(1);
		expect(clearSecret).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'p2' }),
		);
		expect(outcome.undo).toMatchObject({ index: 1, wasActive: true });
	});

	it('删非当前套 - 不切套 - 当前 id 与四字段不变', async () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const switchTo = makeSwitchTo(settings);

		const outcome = await deleteChatProfileWithUndo(settings, 'p1', {
			switchTo,
			save: async () => {},
		});

		expect(outcome.ok).toBe(true);
		expect(switchTo).not.toHaveBeenCalled();
		expect(settings.activeChatProfileId).toBe('p2');
		expect(settings.chatModel).toBe('model-b');
		expect(settings.chatProfiles.map((p) => p.id)).toEqual(['p2', 'p3']);
	});

	it('只剩一套 - 不落盘不切换 - 返回计划失败', async () => {
		const settings = makeSettings([makeProfile('p1', '甲', 'model-a')], 'p1');
		const switchTo = makeSwitchTo(settings);
		const save = vi.fn(async () => {});

		const outcome = await deleteChatProfileWithUndo(settings, 'p1', {
			switchTo,
			save,
		});

		expect(outcome.ok).toBe(false);
		expect(outcome.plan.reason).toBe('only-one');
		expect(save).not.toHaveBeenCalled();
		expect(switchTo).not.toHaveBeenCalled();
		expect(settings.chatProfiles).toHaveLength(1);
	});

	it('落盘失败 - 回滚内存、当前 id、四字段与请求头 - 不清密钥', async () => {
		const profiles = threeProfiles();
		profiles[1]!.headers = { 'x-test': '1' };
		const settings = makeSettings(profiles, 'p2');
		const switchTo = makeSwitchTo(settings);
		const clearSecret = vi.fn();
		const onRollback = vi.fn();

		const outcome = await deleteChatProfileWithUndo(settings, 'p2', {
			switchTo,
			save: async () => {
				throw new Error('磁盘只读');
			},
			clearSecret,
			onRollback,
		});

		expect(outcome.ok).toBe(false);
		expect(outcome.error).toBeInstanceOf(Error);
		expect(settings.chatProfiles.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
		expect(settings.chatProfiles[1]!.headers).toEqual({ 'x-test': '1' });
		expect(settings.activeChatProfileId).toBe('p2');
		expect(settings.chatModel).toBe('model-b');
		expect(settings.chatApiBase).toBe('https://p2.example/v1');
		expect(settings.contextLengthPreset).toBe('128k');
		expect(settings.chatModelMaxTokens).toBe(128_000);
		expect(settings.chatHeaders).toEqual({ 'x-test': '1' });
		expect(clearSecret).not.toHaveBeenCalled();
		expect(onRollback).toHaveBeenCalledTimes(1);
	});

	it('快照/恢复 - 独立对象 - 后续改动不污染快照', () => {
		const settings = makeSettings(threeProfiles(), 'p1');
		const snapshot = snapshotChatProfileSettings(settings);
		settings.chatProfiles[0]!.name = '改过';
		settings.chatModel = '改过';
		restoreChatProfileSnapshot(settings, snapshot);
		expect(settings.chatProfiles[0]!.name).toBe('甲');
		expect(settings.chatModel).toBe('model-a');
	});
});

describe('undoChatProfileDeletion', () => {
	/** 删除当前套（乙 → 丙）并返回撤销记录。 */
	async function deleteActiveForUndo(
		settings: RatelVaultSettings,
	): Promise<ChatProfileDeletionUndo> {
		const outcome = await deleteChatProfileWithUndo(settings, 'p2', {
			switchTo: makeSwitchTo(settings),
			save: async () => {},
		});
		if (!outcome.undo) throw new Error('撤销记录缺失');
		return outcome.undo;
	}

	it('撤销 - 窗口内未发生其它切套 - 恢复为当前套与原位置', async () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const undo = await deleteActiveForUndo(settings);
		const restoreSecret = vi.fn();
		const afterRestore = vi.fn();

		const outcome = await undoChatProfileDeletion(settings, undo, {
			save: async () => {},
			restoreSecret,
			afterRestore,
		});

		expect(outcome).toBe('active');
		expect(settings.chatProfiles.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
		expect(settings.activeChatProfileId).toBe('p2');
		expect(settings.chatModel).toBe('model-b');
		expect(restoreSecret).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'p2' }),
		);
		expect(afterRestore).toHaveBeenCalledTimes(1);
	});

	it('撤销 - 窗口内切过别的套 - 只恢复行并保留当前套', async () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const undo = await deleteActiveForUndo(settings);
		switchChatProfile(settings, 'p1');

		const outcome = await undoChatProfileDeletion(settings, undo, {
			save: async () => {},
		});

		expect(outcome).toBe('row');
		expect(settings.chatProfiles.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
		expect(settings.activeChatProfileId).toBe('p1');
		expect(settings.chatModel).toBe('model-a');
	});

	it('撤销 - 删的是非当前套 - 只恢复行不改当前套', async () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const deleted = await deleteChatProfileWithUndo(settings, 'p1', {
			switchTo: makeSwitchTo(settings),
			save: async () => {},
		});

		const outcome = await undoChatProfileDeletion(settings, deleted.undo!, {
			save: async () => {},
		});

		expect(outcome).toBe('row');
		expect(settings.chatProfiles.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
		expect(settings.activeChatProfileId).toBe('p2');
	});

	it('撤销落盘失败 - 列表回到撤销前且不改当前套', async () => {
		const settings = makeSettings(threeProfiles(), 'p2');
		const undo = await deleteActiveForUndo(settings);

		const outcome = await undoChatProfileDeletion(settings, undo, {
			save: async () => {
				throw new Error('磁盘只读');
			},
		});

		expect(outcome).toBe('failed');
		expect(settings.chatProfiles.map((p) => p.id)).toEqual(['p1', 'p3']);
		expect(settings.activeChatProfileId).toBe('p3');
	});
});

describe('密钥序号高水位', () => {
	it('删除后新建 - 不复用被删配置的序号', async () => {
		const settings = makeSettings([], '');
		settings.activeChatProfileId = '';
		const first = createChatProfile(settings, '甲');
		const second = createChatProfile(settings, '乙');
		expect(first.keySerial).toBe(1);
		expect(second.keySerial).toBe(2);

		switchChatProfile(settings, second.id);
		await deleteChatProfileWithUndo(settings, second.id, {
			switchTo: async () => {},
			save: async () => {},
		});

		const third = createChatProfile(settings, '丙');
		expect(third.keySerial).toBe(3);
		expect(settings.chatKeySerialHighWater?.custom).toBe(3);
	});

	it('撤销不回退高水位 - 恢复的配置保留原序号', async () => {
		const settings = makeSettings([], '');
		const first = createChatProfile(settings, '甲');
		const second = createChatProfile(settings, '乙');
		switchChatProfile(settings, second.id);
		const deleted = await deleteChatProfileWithUndo(settings, second.id, {
			switchTo: async (id) => {
				switchChatProfile(settings, id);
			},
			save: async () => {},
		});
		expect(settings.chatKeySerialHighWater?.custom).toBe(2);

		await undoChatProfileDeletion(settings, deleted.undo!, {
			save: async () => {},
		});

		expect(settings.chatKeySerialHighWater?.custom).toBe(2);
		expect(
			settings.chatProfiles.find((item) => item.id === second.id)?.keySerial,
		).toBe(2);
		expect(first.keySerial).toBe(1);
	});

	it('复制配置 - 也受高水位约束', () => {
		const settings = makeSettings([], '');
		const first = createChatProfile(settings, '甲');
		const copied = copyChatProfile(settings, first.id, '副本');
		expect(copied?.keySerial).toBe(2);
		expect(settings.chatKeySerialHighWater?.custom).toBe(2);
	});

	it('分配序号 - 无高水位时按最小未占用', () => {
		expect(
			nextChatKeySerial(
				[
					{ providerId: 'custom', keySerial: 1 },
					{ providerId: 'custom', keySerial: 3 },
				],
				'custom',
			),
		).toBe(2);
	});

	it('分配序号 - 有高水位时从高水位之后开始', () => {
		expect(
			nextChatKeySerial([{ providerId: 'custom', keySerial: 1 }], 'custom', {
				custom: 5,
			}),
		).toBe(6);
	});
});

describe('删除确认文案', () => {
	it('文案 - 删非当前套 - 单句正文与普通删除按钮', () => {
		const text = buildChatProfileDeleteConfirmText({
			profileName: '甲',
			wasActive: false,
		});
		expect(text.title).toBe('删除「甲」？');
		expect(text.lines).toEqual(['配置与相关设置会一起移除，8 秒内可撤销。']);
		expect(text.cancel).toBe('取消');
		expect(text.confirm).toBe('删除');
	});

	it('文案 - 删当前套 - 写明切换到哪套且按钮为删除并切换', () => {
		const text = buildChatProfileDeleteConfirmText({
			profileName: '甲',
			wasActive: true,
			nextActiveName: '乙',
		});
		expect(text.lines).toEqual([
			'配置与相关设置会一起移除，8 秒内可撤销。',
			'删除后将切换到「乙」。',
		]);
		expect(text.confirm).toBe('删除并切换');
	});

	it('文案 - 接任套未配置模型 - 追加风险提示', () => {
		const text = buildChatProfileDeleteConfirmText({
			profileName: '甲',
			wasActive: true,
			nextActiveName: '乙',
			nextActiveUnconfigured: true,
		});
		expect(text.lines).toContain('「乙」尚未配置模型，删除后对话将没有可用模型。');
	});
});

describe('行尾菜单项', () => {
	it('菜单项 - 可删除 - 可见只写删除、读屏名带配置名且为危险色', () => {
		expect(buildChatProfileMenuItems(true, '甲')).toEqual([
			{
				title: '删除',
				ariaLabel: '删除「甲」',
				action: 'delete',
				warning: true,
			},
		]);
	});

	it('菜单项 - 只剩一套 - 删除置灰并补说明项', () => {
		expect(buildChatProfileMenuItems(false, '甲')).toEqual([
			{
				title: '删除',
				ariaLabel: '删除「甲」',
				action: 'delete',
				warning: true,
				disabled: true,
			},
			{ title: '至少保留一套配置', disabled: true },
		]);
	});

	it('菜单项 - 可见文字不含配置名 - 长名字不撑宽菜单', () => {
		const [item] = buildChatProfileMenuItems(true, '一个很长的配置名字');
		expect(item!.title).toBe('删除');
		expect(item!.title).not.toContain('一个很长的配置名字');
		expect(item!.ariaLabel).toBe('删除「一个很长的配置名字」');
	});
});
