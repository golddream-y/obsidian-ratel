/**
 * @file tests/ui/settings/chat-profile-setting-page.test.ts
 * @description 配置详情页回归 — 配置已删除时不再渲染空白页，改为关/开设置回到列表
 * @module tests/ui/settings/chat-profile-setting-page
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { App } from 'obsidian';
import { ChatProfileSettingPage } from '../../../src/ui/settings/chat-profiles-render';
import {
	hasOpenChatProfilePage,
	openChatProfilePageOnce,
	resetChatProfilePageNav,
} from '../../../src/ui/settings/chat-profile-page-nav';

describe('ChatProfileSettingPage', () => {
	afterEach(() => {
		vi.useRealTimers();
		resetChatProfilePageNav();
	});

	it('配置已被删除 - 不再渲染空白页 - 关掉设置回列表', () => {
		vi.useFakeTimers();
		const modal = { openPage: vi.fn(), close: vi.fn(), open: vi.fn() };
		const app = { setting: modal } as unknown as App;
		const plugin = {
			settings: { chatProfiles: [], activeChatProfileId: '' },
			settingTab: null,
		} as never;
		const page = new ChatProfileSettingPage(app, plugin, 'gone');
		const empty = vi.fn();
		(page as unknown as { containerEl: unknown }).containerEl = { empty };
		// hide 是框架的清理回调，不是导航命令：这一页不能再靠它「返回」。
		const hide = vi.spyOn(page, 'hide');

		page.display();

		expect(empty).toHaveBeenCalledTimes(1);
		expect(hide).not.toHaveBeenCalled();
		expect(modal.close).toHaveBeenCalledTimes(1);
		expect(hasOpenChatProfilePage()).toBe(false);
		vi.runAllTimers();
		expect(modal.open).toHaveBeenCalledTimes(1);
	});

	it('框架返回触发 hide - 释放页面引用 - 下次进入只压一层', () => {
		const modal = { openPage: vi.fn(), close: vi.fn(), open: vi.fn() };
		const app = { setting: modal } as unknown as App;
		const plugin = {
			settings: {
				chatProfiles: [{ id: 'p1', name: '甲', model: 'm' }],
				activeChatProfileId: 'p1',
			},
			settingTab: null,
		} as never;
		const first = new ChatProfileSettingPage(app, plugin, 'p1');

		openChatProfilePageOnce(app, 'p1', () => first);
		expect(modal.openPage).toHaveBeenCalledTimes(1);

		// 框架返回时回调 hide:只做清理,页面引用必须释放。
		first.hide();
		expect(hasOpenChatProfilePage()).toBe(false);

		openChatProfilePageOnce(app, 'p1', () => new ChatProfileSettingPage(app, plugin, 'p1'));
		expect(modal.openPage).toHaveBeenCalledTimes(2);
	});
});
