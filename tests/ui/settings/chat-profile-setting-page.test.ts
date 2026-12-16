/**
 * @file tests/ui/settings/chat-profile-setting-page.test.ts
 * @description 配置详情页回归 — 配置已删除时退回列表，不再渲染空白页
 * @module tests/ui/settings/chat-profile-setting-page
 */

import { describe, it, expect, vi } from 'vitest';
import type { App } from 'obsidian';
import { ChatProfileSettingPage } from '../../../src/ui/settings/chat-profiles-render';

describe('ChatProfileSettingPage', () => {
	it('配置已被删除 - 重新进入该页时退回列表 - 不渲染空白页', () => {
		const plugin = {
			settings: { chatProfiles: [], activeChatProfileId: '' },
			settingTab: null,
		} as never;
		const page = new ChatProfileSettingPage({} as App, plugin, 'gone');
		const empty = vi.fn();
		(page as unknown as { containerEl: unknown }).containerEl = { empty };
		const hide = vi.spyOn(page, 'hide');

		page.display();

		// 关键路径:只清空容器就返回(靠 hide 回列表),不会继续 build 一页空白内容。
		expect(empty).toHaveBeenCalledTimes(1);
		expect(hide).toHaveBeenCalledTimes(1);
	});
});
