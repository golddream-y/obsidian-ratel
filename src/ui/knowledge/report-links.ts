/**
 * @file src/ui/knowledge/report-links.ts
 * @description 仅在发起会话的内存中解析报告链接，旧地址不能作为库内文件打开
 * @module ui/knowledge/report-links
 */
import { randomUUID } from 'node:crypto';
import { Notice, type App } from 'obsidian';
import { writable } from 'svelte/store';
import type { AtlasReport } from '../../core/knowledge-atlas';
import { tNow } from '../../i18n';
import { renderAtlas } from './atlas-report';
import { openDiscoveryReport, type ReportPreview } from './discovery-report-view';

const PREFIX = '.ratel-reports/';
const LIMIT = 4;

interface Link extends ReportPreview {
	sessionId: string;
	sources: Set<string>;
	revoke(): void;
}

/** 临时地址只用于消息中的 Markdown 链接，不注册外部协议，不把文件写进库。 */
export class ReportLinks {
	private readonly entries = new Map<string, Link>();
	private closed = false;

	constructor(private readonly app: App) {}

	/** 仅登记结果。打开时再复核快照并排版，避免在聊天途中显示报告。 */
	async publish(sessionId: string, report: AtlasReport, current: () => Promise<boolean>): Promise<string> {
		if (this.closed || !sessionId || !await current().catch(() => false) || this.closed) {
			throw new Error(tNow('knowledge.expired'));
		}
		const path = PREFIX + randomUUID() + '.html';
		const state = writable({ phase: 'ready', quotable: !!report.article });
		const link: Link = {
			sessionId, state,
			sources: new Set([...report.census.clusters.flatMap(c => c.paths), ...report.evidence.map(e => e.path)]),
			revoke: () => {
				this.entries.delete(path);
				state.set({phase: 'expired', quotable: false});
			},
			report: async () => {
				if (!await current().catch(() => false) || !this.entries.has(path)) {
					link.revoke();
					new Notice(tNow('discovery.expired'));
					return;
				}
				return renderAtlas(report);
			},
		};
		if (this.entries.size >= LIMIT) this.entries.values().next().value?.revoke();
		this.entries.set(path,link);
		return path;
	}

	/** 失效和跨会话的地址也须消费，避免回落到打开或创建笔记。 */
	open(sessionId: string, path: string): boolean {
		if (!path.startsWith(PREFIX)) return false;
		const link = this.entries.get(path);
		if (link?.sessionId === sessionId) void openDiscoveryReport(this.app, link);
		else new Notice(tNow('discovery.expired'));
		return true;
	}

	/** 撤回依赖变更来源的可见报告。 */
	changed(path: string, previous?: string): void {
		for (const link of this.entries.values()) {
			if (path === '.ratelignore' || previous === '.ratelignore' ||
				link.sources.has(path) || (previous && link.sources.has(previous))) link.revoke();
		}
	}

	/** 插件卸载时同步清空所有标签页里的报告。 */
	close(): void {
		this.closed = true;
		for (const link of this.entries.values()) link.revoke();
	}
}
