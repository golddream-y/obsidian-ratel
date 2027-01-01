/**
 * @file src/ui/settings/chat-profile-page-nav.ts
 * @description 配置详情页的入栈守卫 — 同一时间只允许一层详情页，返回后释放引用
 * @module ui/settings/chat-profile-page-nav
 * @depends obsidian
 */

import type { App } from "obsidian";

/** 详情页暴露给导航层的最小接口。 */
export interface ChatProfilePageLike {
	/** 脱离窗口后不能再复用旧页面。 */
	readonly containerEl?: { readonly isConnected: boolean };
	/** 复用已打开的页面，切换成另一套配置的内容。 */
	openProfile(profileId: string): void;
}

/** 设置 Modal 上用到的导航方法；`openPage` 未写进公开 d.ts。 */
export interface SettingsModalNav {
	openPage?: (page: unknown) => void;
	closePage?: () => void;
	close?: () => void;
	open?: (...args: unknown[]) => unknown;
}

/**
 * 当前压在设置 Modal 栈上的配置详情页。
 *
 * 关键路径:框架的 `openPage` 只负责入栈，没有公开的出栈 API；
 * 每次进入都 new 一页会让返回按钮需要按多次。这里守住「最多一页」。
 */
let openedPage: ChatProfilePageLike | null = null;

/** 取设置 Modal 的导航能力，拿不到返回 undefined。 */
export function getSettingsModalNav(app: App): SettingsModalNav | undefined {
	return (app as unknown as { setting?: SettingsModalNav }).setting;
}

/**
 * 进入某一套的详情页：栈上已有详情页就换内容，不再压新的一层。
 *
 * @returns 是否成功进入（宿主没有 openPage 时返回 false，调用方降级）
 */
export function openChatProfilePageOnce(
	app: App,
	profileId: string,
	create: () => ChatProfilePageLike,
): boolean {
	const modal = getSettingsModalNav(app);
	if (typeof modal?.openPage !== "function") return false;
	if (openedPage && openedPage.containerEl?.isConnected !== false) {
		openedPage.openProfile(profileId);
		return true;
	}
	const page = create();
	openedPage = page;
	modal.openPage(page);
	return true;
}

/**
 * 页面被隐藏（框架返回、切 Tab、关设置）时释放引用，下一次进入重新建页。
 *
 * @param page - 正在隐藏的页面实例；只释放自己，避免误清掉新页
 */
export function releaseChatProfilePage(page: ChatProfilePageLike): void {
	if (openedPage === page) openedPage = null;
}

/**
 * 删除后只退出发起删除的详情页。保存期间用户可能已返回或打开另一套。
 * closePage 与 openPage 都是宿主运行时方法，旧版本缺少前者时再重开设置。
 */
export function returnToSettingsList(app: App, expected?: ChatProfilePageLike): void {
	if (expected && openedPage !== expected) return;
	const modal = getSettingsModalNav(app);
	openedPage = null;
	if (typeof modal?.closePage === "function") {
		modal.closePage();
		return;
	}
	if (typeof modal?.close !== "function") return;
	modal.close();
	if (typeof modal.open !== "function") return;
	// 让关闭动画先落地，避免把请求开在一个正在关闭的 Modal 上。
	window.setTimeout(() => modal.open?.(), 50);
}

/** 当前是否已有详情页在栈上（测试与守卫用）。 */
export function hasOpenChatProfilePage(): boolean {
	return openedPage !== null;
}

/** 清空导航状态 — 供测试在用例之间复位。 */
export function resetChatProfilePageNav(): void {
	openedPage = null;
}
