/**
 * @file tests/ui/settings/chat-profile-page-nav.test.ts
 * @description 配置详情页导航 — 单层入栈、返回释放、反复进出栈不增长、删除后回列表
 * @module tests/ui/settings/chat-profile-page-nav
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { App } from 'obsidian';
import {
	hasOpenChatProfilePage,
	openChatProfilePageOnce,
	releaseChatProfilePage,
	resetChatProfilePageNav,
	returnToSettingsList,
} from '../../../src/ui/settings/chat-profile-page-nav';

/** 设置 Modal 替身：记录入栈、关闭与打开。 */
function makeApp() {
	const modal = { openPage: vi.fn(), close: vi.fn(), open: vi.fn() };
	return { app: { setting: modal } as unknown as App, modal };
}

/** 详情页替身。 */
function makePage() {
	return { openProfile: vi.fn() };
}

describe('配置详情页导航', () => {
	beforeEach(() => {
		resetChatProfilePageNav();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('进入一次 - 只压一层页面', () => {
		const { app, modal } = makeApp();
		const page = makePage();

		expect(openChatProfilePageOnce(app, 'p1', () => page)).toBe(true);

		expect(modal.openPage).toHaveBeenCalledTimes(1);
		expect(hasOpenChatProfilePage()).toBe(true);
	});

	it('栈上已有详情页 - 换内容 - 不再压第二层', () => {
		const { app, modal } = makeApp();
		const page = makePage();

		openChatProfilePageOnce(app, 'p1', () => page);
		openChatProfilePageOnce(app, 'p2', () => makePage());

		expect(modal.openPage).toHaveBeenCalledTimes(1);
		expect(page.openProfile).toHaveBeenCalledWith('p2');
		expect(hasOpenChatProfilePage()).toBe(true);
	});

	it('返回一次 - 页面出栈 - 再次进入才重新建页', () => {
		const { app, modal } = makeApp();
		const first = makePage();

		openChatProfilePageOnce(app, 'p1', () => first);
		releaseChatProfilePage(first);
		expect(hasOpenChatProfilePage()).toBe(false);

		openChatProfilePageOnce(app, 'p2', () => makePage());
		expect(modal.openPage).toHaveBeenCalledTimes(2);
	});

	it('反复进出 5 次 - 每次只有一层 - 不累积', () => {
		const { app, modal } = makeApp();

		for (let index = 0; index < 5; index += 1) {
			const page = makePage();
			openChatProfilePageOnce(app, `p${index}`, () => page);
			expect(modal.openPage).toHaveBeenCalledTimes(index + 1);
			expect(hasOpenChatProfilePage()).toBe(true);
			releaseChatProfilePage(page);
			expect(hasOpenChatProfilePage()).toBe(false);
		}
	});

	it('宿主缺少 closePage - 回退到重开设置 - 页面引用清空', () => {
		vi.useFakeTimers();
		const { app, modal } = makeApp();
		openChatProfilePageOnce(app, 'p1', () => makePage());

		returnToSettingsList(app);

		expect(modal.close).toHaveBeenCalledTimes(1);
		expect(hasOpenChatProfilePage()).toBe(false);
		vi.runAllTimers();
		// 关动画结束后重新打开设置，框架会重画到根列表。
		expect(modal.open).toHaveBeenCalledTimes(1);
	});

	it('删除后再进入另一套 - 正常压一层新页面', () => {
		vi.useFakeTimers();
		const { app, modal } = makeApp();
		openChatProfilePageOnce(app, 'p1', () => makePage());
		returnToSettingsList(app);
		vi.runAllTimers();

		const next = makePage();
		expect(openChatProfilePageOnce(app, 'p2', () => next)).toBe(true);

		expect(modal.openPage).toHaveBeenCalledTimes(2);
		expect(hasOpenChatProfilePage()).toBe(true);
	});

	it('页面已脱离设置窗口时，点击其余配置重新入栈', () => {
		const { app, modal } = makeApp();
		const first = { ...makePage(), containerEl: { isConnected: false } };
		openChatProfilePageOnce(app, 'p1', () => first);
		openChatProfilePageOnce(app, 'p2', makePage);
		expect(first.openProfile).not.toHaveBeenCalled();
		expect(modal.openPage).toHaveBeenCalledTimes(2);
	});

	it('删除保存期间已返回并打开另一页时，晚到的回调不能关闭新页面', () => {
		const { app, modal } = makeApp();
		const first = makePage();
		openChatProfilePageOnce(app, 'p1', () => first);
		releaseChatProfilePage(first);
		openChatProfilePageOnce(app, 'p2', makePage);
		returnToSettingsList(app, first);
		expect(modal.close).not.toHaveBeenCalled();
		expect(hasOpenChatProfilePage()).toBe(true);
	});
});
