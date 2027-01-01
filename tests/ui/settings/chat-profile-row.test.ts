/**
 * @file tests/ui/settings/chat-profile-row.test.ts
 * @description 对话配置行的菜单操作与整行点击互不干扰
 * @module tests/ui/settings/chat-profile-row
 */
// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import type { Setting } from 'obsidian';
import type RatelVaultPlugin from '../../../src/main';
import type { ChatProfile } from '../../../src/settings/chat-profiles';
import { renderChatProfileRow } from '../../../src/ui/settings/chat-profile-row';

// 用独立于设置行的按钮承载菜单，让 jsdom 处理点击冒泡与禁用状态。
const menu = document.createElement('div');
vi.mock('obsidian', () => ({
	setIcon: vi.fn(),
	Menu: class {
		addItem(define: (item: unknown) => void) {
			const button = menu.createEl('button');
			define({
				setTitle: (title: Node | string) => button.append(title),
				setWarning: vi.fn(),
				setDisabled: (disabled: boolean) => { button.disabled = disabled; },
				onClick: (handler: () => void) => button.addEventListener('click', handler),
			});
		}
		showAtPosition() {}
	},
}));

afterEach(() => {
	menu.replaceChildren();
	vi.unstubAllGlobals();
});

const first = { id: 'p1', name: '甲', model: 'm' } as ChatProfile;
const second = { ...first, id: 'p2', name: '乙' };

function makeSetting(): Setting {
	vi.stubGlobal('createFragment', () =>
		Object.assign(document.createElement('span'), { appendText: vi.fn() }),
	);
	const row = document.createElement('div');
	const controlEl = row.createDiv();
	row.addClass = (cls) => row.classList.add(cls);
	return {
		settingEl: row,
		controlEl,
		setName: vi.fn(),
		setDesc: vi.fn(),
		addExtraButton(define: (button: unknown) => void) {
			const more = controlEl.createEl('button', { cls: 'extra-setting-button' });
			more.addClass = (cls) => more.classList.add(cls);
			define({
				extraSettingsEl: more,
				setIcon: vi.fn(),
				setTooltip: vi.fn(),
				onClick: (handler: () => void) => more.addEventListener('click', handler),
			});
		},
	} as unknown as Setting;
}

function renderRow(profile: ChatProfile, chatProfiles: ChatProfile[], setting = makeSetting()) {
	const plugin = { settings: { chatProfiles, activeChatProfileId: first.id } } as RatelVaultPlugin;
	const actions = { onOpen: vi.fn(), onCopy: vi.fn(), onDelete: vi.fn() };
	const cleanup = renderChatProfileRow(plugin, profile, setting, actions);
	const row = setting.settingEl;
	const openMenu = () => {
		row.querySelector('button')!.createSpan().click();
		return menu.querySelectorAll('button');
	};
	return { row, actions, cleanup, openMenu };
}

it('行尾菜单 - 仅有一套配置 - 复制不进详情且无法删除', () => {
	const { row, actions, openMenu } = renderRow(first, [first]);
	const items = openMenu();
	items[0]!.click();
	expect(actions.onCopy).toHaveBeenCalledOnce();
	expect(items[0]?.querySelector('.ratel-sr-only')?.textContent).toBe('复制配置「甲」');
	expect(actions.onOpen).not.toHaveBeenCalled();
	expect(items[1]!.disabled).toBe(true);
	items[1]!.click();
	expect(actions.onDelete).not.toHaveBeenCalled();
	row.click();
	expect(actions.onOpen).toHaveBeenCalledOnce();
});

it('行尾菜单 - 多套配置时选择删除 - 只触发删除确认', () => {
	const { actions, openMenu } = renderRow(first, [first, second]);
	const items = openMenu();
	expect(items).toHaveLength(2);
	items[1]!.click();
	expect(actions.onDelete).toHaveBeenCalledOnce();
	expect(actions.onOpen).not.toHaveBeenCalled();
	expect(actions.onCopy).not.toHaveBeenCalled();
});

it('行节点复用 - 删除前一套后乙占用甲的行 - 点击和键盘只打开乙且清除当前标记', () => {
	const setting = makeSetting();
	const previous = renderRow(first, [{ ...first, id: 'p0', name: '丙' }, first, second], setting);
	const row = previous.row;
	expect(row.classList.contains('is-active')).toBe(true);

	// 模拟宿主更新列表：运行上次渲染的清理函数，只清空控件，保留行节点。
	previous.cleanup?.();
	setting.controlEl.replaceChildren();
	const current = renderRow(second, [first, second], setting);
	expect.soft(row.classList.contains('is-active')).toBe(false);
	current.openMenu()[0]!.click();
	expect(current.actions.onCopy).toHaveBeenCalledOnce();
	expect(current.actions.onOpen).not.toHaveBeenCalled();
	expect(previous.actions.onCopy).not.toHaveBeenCalled();
	row.click();
	expect(current.actions.onOpen).toHaveBeenCalledOnce();
	for (const key of ['Enter', ' ']) row.dispatchEvent(new KeyboardEvent('keydown', { key }));
	expect(current.actions.onOpen).toHaveBeenCalledTimes(3);
	expect(previous.actions.onOpen).not.toHaveBeenCalled();
});
