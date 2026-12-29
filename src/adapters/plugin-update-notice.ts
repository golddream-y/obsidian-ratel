/**
 * @file src/adapters/plugin-update-notice.ts
 * @description 读取官网公开版本清单并引导用户进入第三方插件设置
 * @module adapters/plugin-update-notice
 * @depends obsidian, core/plugin-update-notice, website
 */

import { type App, requestUrl } from 'obsidian';
import { createUpdateSubscription, type PluginUpdateNotice } from '../core/plugin-update-notice';
import { RATEL_WEBSITE } from '../website';

const COMMUNITY_PLUGINS_TAB = 'community-plugins';

interface HostSettings {
	open?(): void;
	openTabById?(id: string): { id: string } | null | undefined;
	activeTab?: { id: string };
}

async function readManifest(): Promise<unknown> {
	const response = await requestUrl({
		method: 'GET',
		url: RATEL_WEBSITE + 'api/manifest.json',
		throw: false,
	});
	return response.status >= 200 && response.status < 300 ? response.json : undefined;
}

function openCommunityPlugins(app: App): boolean {
	try {
		// 宿主未公开设置跳转接口。旧版需先打开窗口，且有些版本不返回页签。
		const { setting } = app as App & { setting?: HostSettings };
		if (typeof setting?.openTabById !== 'function') return false;
		setting.open?.();
		const tab = setting.openTabById(COMMUNITY_PLUGINS_TAB);
		return (tab === undefined ? setting.activeTab : tab)?.id === COMMUNITY_PLUGINS_TAB;
	} catch {
		// 无法确认定位时，由聊天界面提供手动路径。
		return false;
	}
}

/**
 * 为当前插件实例创建提醒服务，创建时不联网。
 *
 * @param app - 仅在点击提醒时访问宿主设置
 * @param installedVersion - 本机版本只用于内存比较
 * @returns 可订阅、可跳转设置的版本提醒服务
 */
export function createPluginUpdateNotice(app: App, installedVersion: string): PluginUpdateNotice {
	return {
		...createUpdateSubscription(installedVersion, readManifest),
		openSettings: () => openCommunityPlugins(app),
	};
}
