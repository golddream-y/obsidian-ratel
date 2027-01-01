/**
 * @file tests/ui/settings/chat-profile-list.test.ts
 * @description 复现设置框架返回时复用上一次列表定义的行为，覆盖复制、新建、删除后再次进入
 * @module tests/ui/settings/chat-profile-list
 */
// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import type { App, Setting, SettingDefinitionRender, SettingGroup } from 'obsidian';
import type RatelVaultPlugin from '../../../src/main';
import { buildChatProfileList, type ChatProfileSettingPage } from '../../../src/ui/settings/chat-profiles-render';
import { resetChatProfilePageNav } from '../../../src/ui/settings/chat-profile-page-nav';
import type { ChatProfileRowActions } from '../../../src/ui/settings/chat-profile-row';
import { chatProfileSecretId } from '../../../src/secrets/ratel-secrets';

const ui = vi.hoisted(() => ({
	buttons: new Map<string, () => void>(),
	disabled: new Map<string, boolean>(),
	submit: null as null | ((name: string) => Promise<void>),
	confirm: null as null | (() => Promise<void>),
	row: null as null | ChatProfileRowActions,
}));
vi.mock('../../../src/ui/settings/chat-profile-row', () => ({
	renderChatProfileRow: (_plugin: unknown, _profile: unknown, _setting: unknown, actions: ChatProfileRowActions) => {
		ui.row = actions;
	},
}));
vi.mock('../../../src/ui/settings/chat-profile-delete-modal', () => ({
	showChatProfileDeleteConfirm: (_app: unknown, _text: unknown, confirm: () => Promise<void>) => { ui.confirm = confirm; },
}));
vi.mock('obsidian', async (original) => {
	const lib = await original<typeof import('../../helpers/obsidian-mock')>();
	return {
		...lib,
		Modal: class { open() { ui.submit = (this as unknown as { onSubmit: typeof ui.submit }).onSubmit; } },
		Setting: class extends lib.Setting {
			settingEl = { addClass: vi.fn(), dataset: {} };
			addTextArea() { return this; }
			addButton(define?: (button: unknown) => void) {
				let label = '';
				define?.({
					setButtonText: (text: string) => { label = text; },
					buttonEl: Object.assign(document.createElement('button'), { addClass: vi.fn() }),
					setCta: vi.fn(), setDestructive: vi.fn(), setIcon: vi.fn(),
					setDisabled: (disabled: boolean) => ui.disabled.set(label, disabled),
					onClick: (click: () => void) => ui.buttons.set(label, click),
				});
				return this;
			}
		},
	};
});

afterEach(() => {
	resetChatProfilePageNav();
	ui.buttons.clear();
	ui.disabled.clear();
	ui.submit = ui.confirm = ui.row = null;
});

function setup(profiles = ['甲', '乙']) {
	const chatProfiles = profiles.map((name, i) => ({
		id: 'p' + i, name, model: 'model-' + i, apiBase: 'https://example.org/v1',
		providerId: 'custom', keySerial: i + 1,
	}));
	const keys = new Map([[chatProfileSecretId(chatProfiles[1]!), 'source-key']]);
	let page: ChatProfileSettingPage | undefined;
	const setting = {
		openPage: vi.fn((next: ChatProfileSettingPage) => {
			page = next;
			Object.assign(next, { containerEl: Object.assign(document.createElement('div'), { empty: vi.fn() }) });
			next.display();
		}),
		closePage: vi.fn(() => { page?.hide(); page = undefined; }),
		close: vi.fn(),
	};
	const app = { setting, secretStorage: { getSecret: keys.get.bind(keys), setSecret: keys.set.bind(keys), deleteSecret: keys.delete.bind(keys) } } as unknown as App;
	// 返回时宿主只重绘缓存的 items，只有 update 才重新生成定义。
	const update = vi.fn(() => { list = buildChatProfileList(app, plugin); });
	const saveSettings = vi.fn(async () => {});
	const plugin = { settings: { chatProfiles, activeChatProfileId: 'p0', chatKeySerialHighWater: {} },
		settingTab: { update }, saveSettings, rebuildLLM: vi.fn() } as unknown as RatelVaultPlugin;
	let list = buildChatProfileList(app, plugin);
	function row(index: number) {
		const def = list.items![index] as SettingDefinitionRender;
		def.render({} as Setting, {} as SettingGroup);
		return ui.row!;
	}
	return { setting, plugin, keys, saveSettings, row, list, names: () => list.items!.map(item => item.name) };
}

it('在非当前配置详情复制后返回一次就能打开副本，密钥独立且不切换', async () => {
	const { row, setting, plugin, names, keys } = setup();
	row(1).onOpen();
	ui.buttons.get('复制配置')!();
	await ui.submit!('丙');
	expect(setting.closePage).not.toHaveBeenCalled();
	setting.closePage();
	expect(names()).toEqual(['甲', '乙', '丙']);
	expect(plugin.settings.activeChatProfileId).toBe('p0');
	expect(keys.get(chatProfileSecretId(plugin.settings.chatProfiles[2]!))).toBe('source-key');
	expect(keys.size).toBe(2);
	row(2).onOpen();
	expect(setting.openPage).toHaveBeenCalledTimes(2);
});

it('从列表复制不进详情，保存失败不显示副本也不丢原密钥', async () => {
	const { row, names, saveSettings, setting, keys, plugin } = setup();
	row(1).onCopy();
	saveSettings.mockRejectedValueOnce(new Error('read-only'));
	await ui.submit!('丙');
	expect(names()).toEqual(['甲', '乙']);
	expect(plugin.settings.chatProfiles).toHaveLength(2);
	expect([...keys.values()]).toEqual(['source-key']);
	row(1).onCopy();
	await ui.submit!('丙');
	expect(names()).toEqual(['甲', '乙', '丙']);
	expect(setting.openPage).not.toHaveBeenCalled();
});

it('新建后自动进入详情，返回时已有新行', async () => {
	const { list, names, setting } = setup();
	list.addItem!.action(document.createElement('button'));
	await ui.submit!('丙');
	expect(setting.openPage).toHaveBeenCalledOnce();
	setting.closePage();
	expect(names()).toEqual(['甲', '乙', '丙']);
});

it.each(['详情', '列表'])('从%s删除后能直接打开剩余配置', async (entry) => {
	const { row, names, setting } = setup();
	if (entry === '详情') {
		row(1).onOpen();
		ui.buttons.get('删除此配置')!();
	} else row(1).onDelete();
	await ui.confirm!();
	expect(setting.close).not.toHaveBeenCalled();
	expect(names()).toEqual(['甲']);
	row(0).onOpen();
	expect(setting.openPage).toHaveBeenCalledTimes(entry === '详情' ? 2 : 1);
});

it('同名配置删除当前套后，剩余行指向接任的配置，复制后能重新删除', async () => {
	const { row, names, setting, plugin, list } = setup(['甲', '甲']);
	expect(list.items!.map(item => 'id' in item && item.id)).toEqual(['p0', 'p1']);
	row(0).onDelete();
	await ui.confirm!();
	expect(plugin.settings.activeChatProfileId).toBe('p1');
	expect(names()).toEqual(['甲']);
	row(0).onOpen();
	expect(ui.disabled.get('删除此配置')).toBe(true);
	ui.buttons.get('复制配置')!();
	await ui.submit!('乙');
	expect(ui.disabled.get('删除此配置')).toBe(false);
	ui.buttons.get('删除此配置')!();
	await ui.confirm!();
	expect(names()).toEqual(['乙']);
	expect(setting.closePage).toHaveBeenCalledOnce();
	row(0).onOpen();
	expect(setting.openPage).toHaveBeenCalledTimes(2);
});

it('用户先返回列表，复制稍后才保存完成，也能打开副本', async () => {
	const { row, names, setting, saveSettings } = setup();
	let finish!: () => void;
	saveSettings.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
	row(1).onOpen();
	ui.buttons.get('复制配置')!();
	const pending = ui.submit!('丙');
	setting.closePage();
	expect(names()).toEqual(['甲', '乙']);
	finish();
	await pending;
	expect(names()).toEqual(['甲', '乙', '丙']);
	row(2).onOpen();
	expect(setting.openPage).toHaveBeenCalledTimes(2);
});

it('列表刷新前误点已删行时，不把失效配置送进宿主导航栈', async () => {
	const { row, setting } = setup();
	const staleRow = row(1);
	staleRow.onDelete();
	await ui.confirm!();
	staleRow.onOpen();
	expect(setting.openPage).not.toHaveBeenCalled();
	row(0).onOpen();
	expect(setting.openPage).toHaveBeenCalledOnce();
});
