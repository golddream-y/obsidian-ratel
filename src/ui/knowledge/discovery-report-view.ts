/**
 * @file src/ui/knowledge/discovery-report-view.ts
 * @description 仅在用户请求时打开独立报告标签页，随原会话任务失效而撤回
 * @module ui/knowledge/discovery-report-view
 * @depends obsidian, svelte/store, i18n
 */
import { ItemView, Notice, type App } from 'obsidian';
import { get, type Readable } from 'svelte/store';
import { tNow } from '../../i18n';

export interface ReportPreview {
	state: Readable<{phase: string; quotable?: boolean}>;
	report(): Promise<string | undefined>;
}

export const VIEW_TYPE_DISCOVERY_REPORT = 'ratel-discovery-report';

/**
 * 只读报告只绑定发起它的任务。工作区状态不携带 HTML、来源或原会话标识。
 * 标签页关闭时解除监听，用户仍可在原会话重新打开报告。
 */
export class DiscoveryReportView extends ItemView {
	private owner?: ReportPreview;
	private unsubscribe?: () => void;
	private closed = false;

	/** 供 Obsidian 识别独立的报告标签页。 */
	getViewType(): string { return VIEW_TYPE_DISCOVERY_REPORT; }
	/** 使用固定标题，避免把笔记标题写入工作区。 */
	getDisplayText(): string {
		return tNow(this.owner && !get(this.owner.state).quotable ? 'atlas.stats' : 'atlas.title');
	}
	/** 标签页使用文档图标。 */
	getIcon(): string { return 'file-chart-column'; }

	/** 重启后工作区只会还原空标签，不能凭旧布局重建授权。 */
	async onOpen(): Promise<void> {
		this.contentEl.setText(tNow('discovery.expired'));
	}

	/** 仅复用当前任务已打开的标签页，避免覆盖另一份报告。 */
	owns(request: ReportPreview): boolean {
		return this.owner === request;
	}

	/** 工作区加载期间可以切换笔记、关闭标签或撤权，交付前须核对归属。 */
	show(request: ReportPreview, html: string): void {
		if (this.closed || this.leaf.view !== this || (this.owner && this.owner !== request)) return;
		if (get(request.state).phase !== 'ready') {
			this.withdraw();
			return;
		}
		this.owner = request;
		this.unsubscribe ??= request.state.subscribe(state => {
			if (state.phase !== 'ready') this.withdraw();
		});
		this.contentEl.replaceChildren();
		// 关键路径:独立文档保留导出时的 CSP。空权限沙箱禁止脚本及访问宿主页面。
		const frame = this.contentEl.createEl('iframe', {
			attr: {
				title: this.getDisplayText(), sandbox: '', referrerpolicy: 'no-referrer',
				width: '100%', height: '100%', frameborder: '0',
			},
		});
		// 修复: srcdoc 的相对链接会落到宿主页面。只给渲染器生成的锚点和配套样式补上文档地址，
		// 保留导出文件的相对链接，已转义的正文和原文不会匹配标签。
		frame.srcdoc = html.replace(/<a\b[^<>]*>|<style>[^<]*<\/style>/gu,
			tag => tag.replace(/href="(#[\w-]+)"/gu, 'href="about:srcdoc$1"'));
	}

	private clear(): void {
		this.closed = true;
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.owner = undefined;
		this.contentEl.replaceChildren();
	}

	private withdraw(): void {
		// 关键路径:先同步清除正文。若用户已切换为其他视图，不可关闭那份笔记。
		this.clear();
		if (this.leaf.view === this) this.leaf.detach();
	}

	/** 主动关闭标签页时只丢弃这份预览。 */
	async onClose(): Promise<void> { this.clear(); }
}

/**
 * 由会话内的显式打开动作调用，每次均通过原任务复核后按需生成报告。
 * @param app 当前 Obsidian 实例
 * @param request 发起分析的会话任务
 */
export async function openDiscoveryReport(app: App, request: ReportPreview): Promise<void> {
	try {
		const {workspace} = app;
		const html = await request.report();
		if (!html || get(request.state).phase !== 'ready') return;
		const existing = workspace.getLeavesOfType(VIEW_TYPE_DISCOVERY_REPORT)
			.find(leaf => leaf.view instanceof DiscoveryReportView && leaf.view.owns(request));
		const leaf = existing ?? workspace.getLeaf('tab');
		if (!existing) await leaf.setViewState({type: VIEW_TYPE_DISCOVERY_REPORT, active: true});
		// revealLeaf 同时等待延迟加载的视图就绪，之后不能假定当前视图仍是报告。
		await workspace.revealLeaf(leaf);
		if (leaf.view instanceof DiscoveryReportView) leaf.view.show(request, html);
	} catch {
		new Notice(tNow('discovery.openFailed'));
	}
}
