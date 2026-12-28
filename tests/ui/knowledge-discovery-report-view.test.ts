// @vitest-environment jsdom
/**
 * @file tests/ui/knowledge-discovery-report-view.test.ts
 * @description 在模拟的 Obsidian 工作区打开报告，检查隔离、复核和撤下时机
 * @module tests/ui/knowledge-discovery-report-view
 */
import type { App, WorkspaceLeaf } from 'obsidian';
import { get, writable } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import type { AtlasReport } from '../../src/core/knowledge-atlas';
import { renderAtlas } from '../../src/ui/knowledge/atlas-report';
import { DiscoveryReportView, openDiscoveryReport, type ReportPreview, VIEW_TYPE_DISCOVERY_REPORT } from '../../src/ui/knowledge/discovery-report-view';

async function fixture() {
	const result: AtlasReport = {
		census: {
			total: 1, indexed: 1, missing: 0, duplicates: 0, incomplete: 0, unclassified: 0,
			clusters: [], links: [], windows: {start: 0, split: 10, end: 20, previous: 1, recent: 0},
		},
		domains: [{id: 1, name: '独立领域', clusters: [1], words: [], primary: 1, coverage: 1, previous: 1, recent: 0}],
		findings: [], evidence: [], usage: {requests: 0, input: 0, output: 0, unknown: 0}, stopped: 'local',
	};
	const check = vi.fn(async () => {});
	const state = writable({phase: 'ready'});
	const close = vi.fn((phase: 'closed' | 'expired' = 'closed') => state.set({phase}));
	const request: ReportPreview & {close: typeof close} = {
		state, close,
		async report() {
			if (get(state).phase !== 'ready') return;
			try {
				await check();
			} catch {
				close('expired');
				return;
			}
			return get(state).phase === 'ready' ? renderAtlas(result) : undefined;
		},
	};
	const leaf = {setViewState: vi.fn(), detach: vi.fn()} as unknown as WorkspaceLeaf;
	const contentEl = document.createElement('div');
	// 只补宿主负责构造的字段，标签页的生命周期与文档生成均用真实实现。
	const view = Object.assign(new DiscoveryReportView(leaf), {leaf, contentEl});
	leaf.view = view;
	const workspace = {
		getLeavesOfType: vi.fn(() => [] as WorkspaceLeaf[]),
		getLeaf: vi.fn(() => leaf),
		revealLeaf: vi.fn(async () => {}),
	};
	const app = {workspace} as unknown as App;
	return {app, workspace, request, result, leaf, view, contentEl, check};
}

it('报告预览 - 点击打开且复核成功 - 仅在新标签页展示与导出相同的隔离文档', async () => {
	const {app, workspace, request, result, leaf, view, contentEl, check} = await fixture();
	expect(check).not.toHaveBeenCalled();
	expect(workspace.getLeaf).not.toHaveBeenCalled();
	expect(contentEl.querySelector('iframe')).toBeNull();
	await openDiscoveryReport(app, request);
	expect(check).toHaveBeenCalledOnce();
	expect(workspace.getLeaf).toHaveBeenCalledWith('tab');
	expect(leaf.setViewState).toHaveBeenCalledWith({type: VIEW_TYPE_DISCOVERY_REPORT, active: true});
	expect(view.getViewType()).toBe(VIEW_TYPE_DISCOVERY_REPORT);
	expect(workspace.revealLeaf).toHaveBeenCalledWith(leaf);
	const frame = contentEl.querySelector('iframe')!;
	expect(view.getDisplayText()).toContain('统计');
	expect(frame.title).toBe(view.getDisplayText());
	expect(frame.getAttribute('sandbox')).toBe('');
	expect(frame.hasAttribute('src')).toBe(false);
	expect(frame.srcdoc.replaceAll('about:srcdoc#','#')).toBe(renderAtlas(result));
	expect(frame.srcdoc).toContain("default-src 'none'");
	expect(contentEl.querySelector('script,main,style')).toBeNull();
	expect(contentEl.textContent).not.toContain('独立领域');
	workspace.getLeavesOfType.mockReturnValue([leaf]);
	await openDiscoveryReport(app, request);
	expect(check).toHaveBeenCalledTimes(2);
	expect(workspace.getLeaf).toHaveBeenCalledOnce();
	expect(contentEl.querySelectorAll('iframe')).toHaveLength(1);
});

it('报告预览 - 文章引用和图谱都能在沙箱内跳转 - 导出与正文链接示例保持原样',async()=>{
	const {app,request,result,contentEl}=await fixture();
	result.article='回查原文。[e1] 示例 `<a href="#d1">`。';
	result.articleCitations=['e1'];
	result.evidence=[{id:'e1',cluster:1,group:'g',path:'来源.md',text:'原句',quote:'原句',line:0,offset:0}];
	await openDiscoveryReport(app,request);
	const frame=contentEl.querySelector('iframe')!;
	const preview=new DOMParser().parseFromString(frame.srcdoc,'text/html');
	expect(preview.querySelector('.prose code')?.textContent).toBe('<a href="#d1">');
	expect(preview.querySelector('.prose a')?.getAttribute('href')).toBe('about:srcdoc#q1');
	expect(preview.querySelector('svg a')?.getAttribute('href')).toBe('about:srcdoc#d1');
	for(const a of Array.from(preview.querySelectorAll('a'))){
		const href=a.getAttribute('href')!;
		expect(href).toMatch(/^about:srcdoc#[\w-]+$/u);
		expect(preview.getElementById(href.split('#')[1]!)).not.toBeNull();
	}
	const exported=await request.report();
	expect(exported).toContain('href="#q1"');
	expect(exported).not.toContain('about:srcdoc');
});

it.each(['expired', 'closed'] as const)('报告预览 - 任务进入 %s - 立即撤下并拒绝重开', async phase => {
	const {app, request, workspace, leaf, contentEl} = await fixture();
	await openDiscoveryReport(app, request);
	expect(contentEl.querySelector('iframe')).not.toBeNull();
	request.close(phase);
	expect(contentEl.childElementCount).toBe(0);
	expect(leaf.detach).toHaveBeenCalledOnce();
	await openDiscoveryReport(app, request);
	expect(workspace.getLeaf).toHaveBeenCalledOnce();
});

it('报告预览 - 已有标签页复核失败 - 不沿用旧文档', async () => {
	const {app, workspace, request, leaf, contentEl, check} = await fixture();
	await openDiscoveryReport(app, request);
	workspace.getLeavesOfType.mockReturnValue([leaf]);
	check.mockRejectedValueOnce(new Error('来源变更'));
	await openDiscoveryReport(app, request);
	expect(contentEl.querySelector('iframe')).toBeNull();
	expect(leaf.detach).toHaveBeenCalledOnce();
});

it('报告预览 - 等待标签页加载期间撤权 - 不展示迟到的内容', async () => {
	const {app, workspace, request, leaf, contentEl} = await fixture();
	workspace.revealLeaf.mockImplementationOnce(async () => { request.close('expired'); });
	await openDiscoveryReport(app, request);
	expect(contentEl.querySelector('iframe')).toBeNull();
	expect(leaf.detach).toHaveBeenCalledOnce();
});

it('报告预览 - 用户关闭标签页后原会话失效 - 清空上次文档且不关闭其他视图', async () => {
	const {app, request, leaf, view, contentEl} = await fixture();
	await openDiscoveryReport(app, request);
	await view.onClose();
	expect(contentEl.querySelector('iframe')).toBeNull();
	request.close();
	expect(leaf.detach).not.toHaveBeenCalled();
});

it('报告预览 - 加载时标签页已切换为笔记 - 不替换或关闭新视图', async () => {
	const {app, workspace, request, leaf, contentEl} = await fixture();
	const note = {} as WorkspaceLeaf['view'];
	workspace.revealLeaf.mockImplementationOnce(async () => { leaf.view = note; });
	await openDiscoveryReport(app, request);
	request.close();
	expect(leaf.view).toBe(note);
	expect(leaf.detach).not.toHaveBeenCalled();
	expect(contentEl.querySelector('iframe')).toBeNull();
});

it('报告链接 - 仅在相同会话主动点击后打开，移除后不能通过旧链接重开', async()=>{
	const {ReportLinks}=await import('../../src/ui/knowledge/report-links');
	const {app,result,contentEl,workspace}=await fixture();
	const links=new ReportLinks(app);
	const current=vi.fn(async()=>true);
	const path=await links.publish('first',result,current);
	expect(path).toMatch(/^\.ratel-reports\/[a-f0-9-]+\.html$/u);
	expect(links.open('first','笔记.md')).toBe(false);
	expect(links.open('other',path)).toBe(true);
	expect(workspace.getLeaf).not.toHaveBeenCalled();
	expect(links.open('first',path)).toBe(true);
	await vi.waitFor(()=>expect(contentEl.querySelector('iframe')).toBeTruthy());
	expect(workspace.getLeaf).toHaveBeenCalledTimes(1);
	current.mockResolvedValue(false);
	links.open('first',path);
	await vi.waitFor(()=>expect(contentEl.querySelector('iframe')).toBeNull());
	expect(links.open('first',path)).toBe(true);
	expect(workspace.getLeaf).toHaveBeenCalledTimes(1);
	links.close();
});

it('报告链接 - 关闭、排除规则变化或插件卸载时撤销已打开的预览', async()=>{
	const {ReportLinks}=await import('../../src/ui/knowledge/report-links');
	const {app,result,contentEl}=await fixture();
	const links=new ReportLinks(app);
	const path=await links.publish('one',result,async()=>true);
	links.open('one',path);
	await vi.waitFor(()=>expect(contentEl.querySelector('iframe')).toBeTruthy());
	links.changed('.ratelignore');
	expect(contentEl.querySelector('iframe')).toBeNull();
	links.close();
	await expect(links.publish('one',result,async()=>true)).rejects.toThrow();
});
