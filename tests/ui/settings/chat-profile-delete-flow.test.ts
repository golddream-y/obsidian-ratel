/**
 * @file tests/ui/settings/chat-profile-delete-flow.test.ts
 * @description 删除编排回归 — 详情页删后回列表、立即提示且无撤销、落盘失败回滚、唯一一套不弹窗
 * @module tests/ui/settings/chat-profile-delete-flow
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { App } from 'obsidian';

const captured = vi.hoisted(() => ({
	notices: [] as string[],
	confirm: null as null | (() => void | Promise<void>),
}));

vi.mock('obsidian', () => {
	class FakeNotice {
		constructor(message: unknown, _duration?: number) {
			captured.notices.push(String(message));
		}
		hide() {}
	}
	class FakeModal {}
	class FakeButton {}
	return {
		Notice: FakeNotice,
		Modal: FakeModal,
		ButtonComponent: FakeButton,
		Setting: class {},
	};
});

vi.mock('../../../src/ui/settings/chat-profile-delete-modal', () => ({
	showChatProfileDeleteConfirm: (
		_app: unknown,
		_text: unknown,
		onConfirm: () => void | Promise<void>,
	) => {
		captured.confirm = onConfirm;
	},
}));

vi.mock('../../../src/secrets/ratel-secrets', () => ({
	deleteChatProfileSecret: vi.fn(),
}));

vi.mock('../../../src/ui/chat/activate-chat-profile', () => ({
	applyChatProfileSwitch: vi.fn(
		async (plugin: { settings: { chatProfiles: unknown[] } }, id: string) => {
			const { switchChatProfile } = await import('../../../src/settings/chat-profiles');
			switchChatProfile(plugin.settings as never, id);
		},
	),
}));

import * as actions from '../../../src/ui/settings/chat-profile-delete-actions';
import { requestChatProfileDelete } from '../../../src/ui/settings/chat-profile-delete-actions';
import { switchChatProfile, type ChatProfile } from '../../../src/settings/chat-profiles';
import type { RatelVaultSettings } from '../../../src/settings';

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

/** 三套：甲、乙、丙，当前为乙。 */
function makeSettings(): RatelVaultSettings {
	const profiles = [
		makeProfile('p1', '甲', 'model-a'),
		makeProfile('p2', '乙', 'model-b'),
		makeProfile('p3', '丙', 'model-c'),
	];
	return {
		chatProfiles: profiles,
		activeChatProfileId: 'p2',
		chatApiBase: 'https://p2.example/v1',
		chatModel: 'model-b',
		contextLengthPreset: '128k',
		chatModelMaxTokens: 128_000,
		chatHeaders: {},
		chatKeySerialHighWater: {},
	} as unknown as RatelVaultSettings;
}

/** 插件替身：记录落盘、列表刷新与 LLM 重建。 */
function makePlugin(settings: RatelVaultSettings, save: () => Promise<void> = async () => {}) {
	const update = vi.fn();
	return {
		settings,
		settingTab: { update, containerEl: {} },
		saveSettings: vi.fn(save),
		rebuildLLM: vi.fn(),
	} as never as Parameters<typeof requestChatProfileDelete>[1] & {
		saveSettings: ReturnType<typeof vi.fn>;
		rebuildLLM: ReturnType<typeof vi.fn>;
	};
}

const app = {} as App;

describe('对话配置删除编排', () => {
	beforeEach(() => {
		captured.notices.length = 0;
		captured.confirm = null;
	});

	it('详情页删除当前套 - 关闭详情回列表 - 提示切到哪套 - 不留撤销入口', async () => {
		const settings = makeSettings();
		const plugin = makePlugin(settings);
		const onDeleted = vi.fn();

		requestChatProfileDelete(app, plugin, 'p2', { onDeleted });
		expect(captured.confirm).toBeTypeOf('function');
		await captured.confirm!();

		// 详情页入口靠 onDeleted 关闭页面回到列表,不在这里重绘设置面板。
		expect(onDeleted).toHaveBeenCalledTimes(1);
		expect((plugin as unknown as { settingTab: { update: () => void } }).settingTab.update).not.toHaveBeenCalled();
		expect(captured.notices).toEqual(['已删除「乙」，已切换到「丙」']);
		expect(captured.notices.join()).not.toContain('撤销');
		expect(settings.chatProfiles.map((item) => item.id)).toEqual(['p1', 'p3']);
	});

	it('列表删除非当前套 - 直接刷新设置面板 - 提示含配置名', async () => {
		const settings = makeSettings();
		const plugin = makePlugin(settings);
		const update = (plugin as unknown as { settingTab: { update: ReturnType<typeof vi.fn> } })
			.settingTab.update;

		requestChatProfileDelete(app, plugin, 'p1');
		await captured.confirm!();

		expect(update).toHaveBeenCalledTimes(1);
		expect(captured.notices).toEqual(['已删除「甲」']);
		expect(settings.activeChatProfileId).toBe('p2');
	});

	it('落盘失败 - 回滚内存与当前套 - 不关闭详情 - 报错', async () => {
		const settings = makeSettings();
		const plugin = makePlugin(settings, async () => {
			throw new Error('磁盘只读');
		});
		const onDeleted = vi.fn();

		requestChatProfileDelete(app, plugin, 'p2', { onDeleted });
		await captured.confirm!();

		expect(onDeleted).not.toHaveBeenCalled();
		expect(settings.chatProfiles.map((item) => item.id)).toEqual(['p1', 'p2', 'p3']);
		expect(settings.activeChatProfileId).toBe('p2');
		expect(settings.chatModel).toBe('model-b');
		expect(captured.notices).toEqual(['删除「乙」失败，已恢复原有设置']);
	});

	it('只剩一套 - 不打开确认弹窗', () => {
		const settings = {
			...makeSettings(),
			chatProfiles: [makeProfile('p1', '甲', 'model-a')],
			activeChatProfileId: 'p1',
		} as unknown as RatelVaultSettings;
		const plugin = makePlugin(settings);

		requestChatProfileDelete(app, plugin, 'p1');

		expect(captured.confirm).toBeNull();
	});

	it('模块不再暴露撤销能力', () => {
		expect(Object.keys(actions).filter((key) => /undo/i.test(key))).toEqual([]);
	});

	it('删除后当前套指向仍存在的配置 - 不会留下悬空 id', async () => {
		const settings = makeSettings();
		const plugin = makePlugin(settings);
		switchChatProfile(settings, 'p2');

		requestChatProfileDelete(app, plugin, 'p2');
		await captured.confirm!();

		const active = settings.chatProfiles.find(
			(item) => item.id === settings.activeChatProfileId,
		);
		expect(active).toBeDefined();
		expect(active?.name).toBe('丙');
	});
});
