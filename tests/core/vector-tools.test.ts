/**
 * @file tests/core/vector-tools.test.ts
 * @description 模拟宿主和索引，在普通工具注册表中验证本轮快照、取证、报告和释放
 * @module tests/core/vector-tools
 * @depends core/vector-tools, core/tool-registry
 */
import { expect, it, vi } from 'vitest';
import type { AtlasReport, CensusCluster } from '../../src/core/knowledge-atlas';
import type { MiningResult } from '../../src/core/knowledge-mining';
import type { MiningHost } from '../../src/core/knowledge-session';
import { agentLoop } from '../../src/core/agent-loop';
import { ContextManager } from '../../src/core/context-manager';
import { HookRegistry } from '../../src/core/hooks';
import type { LLMClient, ToolCall } from '../../src/ports/llm';
import { ToolRegistry } from '../../src/core/tool-registry';
import { createVectorTools } from '../../src/core/vector-tools';
import { sha256 } from '../../src/utils/hash';

const url = '.ratel-reports/mock.html';
const article = '现场问题后来进入了演练材料。[e1][e2]';

async function fixture(count = 2, separateLast = count === 2) {
	const paths = Array.from({ length: count }, (_, i) => '私有/样本' + i + '.md');
	const bodies = paths.map((_, i) => ['现场验证失效。', '根据现场问题安排演练。'][i] ?? '记录' + i + '。');
	if (count > 2) bodies[0] = '甲'.repeat(480) + '\n下一段。';
	const sources = await Promise.all(paths.map(async (path, i) => ({
		path, revision: 1, chunkCount: 1, inputHash: await sha256(bodies[i]!),
	})));
	const candidates = paths.map(path => ({
		path, group: path, offset: 0, words: ['验收'], distance: 0.1, peripheral: null,
	}));
	function cluster(id: number, members: typeof candidates): CensusCluster {
		const files = members.map(c => c.path);
		return { id, paths: files, primaryPaths: files, candidates: members, words: ['验收'],
			templateShare: 0, dispersion: 0, previous: 0, recent: 0 };
	}
	const clusters = separateLast
		? [cluster(1, candidates.slice(0, -1)), cluster(2, candidates.slice(-1))]
		: [cluster(1, candidates)];
	const read = vi.fn(async (path: string) => bodies[paths.indexOf(path)]!);
	const dispose = vi.fn();
	const discover = vi.fn(async (): Promise<MiningResult> => ({
		files: paths.map(path => ({ path, offsets: [0] })), topics: [], links: [],
		census: { clusters, links: count === 2 ? [{
			a: 1, b: 2, similarity: 0.7, overlap: 0, jaccard: 0, pair: [candidates[0]!, candidates[1]!],
		}] : [] },
	}));
	const host: MiningHost = {
		identity: 'mock', dimensions: 2, files: () => [...paths, '范围外.md'], stat: () => ({ mtime: 99, size: 60 }),
		read, current: () => true, allowed: () => true, busy: () => false,
		client: {
			listAnalyzable: async () => sources, openAnalysis: async () => 'cursor',
			pageAnalysis: async () => ({ rows: [], done: true }), closeAnalysis: async () => {},
		},
		worker: {
			prepare: async () => [], add: async () => {}, fitCensus: async () => {}, dispose, discover,
			trace: async () => [{ path: paths[1]!, offset: 0, similarity: 0.7 }],
		},
	};
	const open = vi.fn(async () => host);
	const before = vi.fn(async () => true);
	const publish = vi.fn(async (_report: AtlasReport, _check: () => Promise<boolean>) => url);
	const controller = new AbortController();
	const run = createVectorTools(open, publish, controller.signal, before);
	const registry = new ToolRegistry();
	for (const tool of run.tools) registry.register(tool);
	const call = (name: string, args: Record<string, unknown> = {}) => registry.execute({ id: 'call', name, args });
	return { ...run, registry, call, host, bodies, read, open, before, publish, dispose, discover, controller };
}

it('普通工具 - 不运行概览 - 七项只读能力可见且不创建宿主', async () => {
	const { registry, call, open, check, tools } = await fixture();
	expect(tools.filter(t => t.timeoutMs).map(t => [t.definition.name,t.timeoutMs])).toEqual([['vector_overview',300_000]]);
	const names = registry.definitions().map(t => t.name).sort();
	expect(names).toEqual(['read_evidence', 'render_report', 'vector_cluster', 'vector_evolution',
		'vector_neighbors', 'vector_overview', 'vector_relations']);
	expect(names.every(name => registry.isReadOnly(name))).toBe(true);
	await expect(call('vector_relations')).rejects.toThrow();
	expect(await check()).toBe(true);
	expect(open).not.toHaveBeenCalled();
});

it('全景 - 重复及并发概览 - 仅扫描一次且拒绝扩大初始范围和材料权限', async () => {
	const { call, open, discover, read } = await fixture();
	for (const args of [{ folder: '../' }, { folder: '/目录' }, { since: 9, until: 1 }, { words: 'yes' }]) {
		await expect(call('vector_overview', args)).rejects.toThrow();
	}
	expect(open).not.toHaveBeenCalled();
	const [first, again] = await Promise.all([
		call('vector_overview', { folder: '私有', since: 80, until: 100 }), call('vector_overview'),
	]);
	expect(first).toMatchObject({ total: 2, indexed: 2, restricted: true, clipped: true });
	expect(again).toEqual(first);
	expect(open).toHaveBeenCalledOnce();
	expect(discover).toHaveBeenCalledOnce();
	const relation = await call('vector_relations');
	const period = await call('vector_evolution', { cluster: 2 });
	expect(period).toMatchObject({ recent: { sources: 1, total: 2 } });
	expect(JSON.stringify([first, relation, period])).not.toMatch(/私有|\.md|验收|words|ids|inputHash|path|offset|vector|\b80\b/);
	await expect(call('vector_overview', { excerpts: true })).rejects.toThrow();
	await expect(call('vector_overview', { folder: '其他' })).rejects.toThrow();
	await expect(call('read_evidence', { ids: ['p1'] })).rejects.toThrow();
	await expect(call('vector_cluster', { cluster: 1 })).rejects.toThrow();
	expect(read).not.toHaveBeenCalled();
});

it('证据与报告 - 自选簇和近邻后直接撰文 - 返回匿名原句，拒绝伪造依据并在关闭后复查版本', async () => {
	const { call, publish, close, dispose, bodies } = await fixture();
	const overview = await call('vector_overview', { words: true, excerpts: true, folder: '私有' });
	const first = await call('vector_cluster', { cluster: 1, mode: 'edge' });
	const second = await call('vector_neighbors', { id: 'p1', kind: 'transfer' });
	expect(first).toMatchObject({ items: [{ id: 'p1', words: ['验收'] }] });
	expect(second).toMatchObject({ items: [{ id: 'p2', cluster: 2 }] });
	const read = await call('read_evidence', { ids: ['p1', 'p2'] });
	expect(read).toMatchObject({ accepted: ['e1', 'e2'], evidence: [{ id: 'e1', text: bodies[0] }, { id: 'e2', text: bodies[1] }] });
	expect(JSON.stringify([overview, first, second, read])).not.toMatch(/私有|\.md|inputHash|path|offset|vector/);
	for (const text of ['无来源的任意结论。', article + '[e9]', article + '\n\n未记录的金额是 999 元。[e1]']) {
		await expect(call('render_report', { article: text })).rejects.toThrow();
	}
	await expect(call('render_report', {article:article + '\n\n未经核实的数字 9876 元。[e1]'}))
		.rejects.toThrow(/第 2 段.*数字|[Pp]aragraph 2.*number/u);
	await expect(call('render_report', {article:article + '\n\n所引记录并不存在。[e99]'}))
		.rejects.toThrow(/第 2 段.*编号|[Pp]aragraph 2.*citation/u);
	await expect(call('render_report', {article, findings:[{kind:'invalid'}]}))
		.rejects.toThrow(/关系|findings/u);
	expect(publish).not.toHaveBeenCalled();
	const domains = [{ name: '现场', clusters: [1] }];
	const finding = { from: 1, to: 2, kind: 'reuse', phenomenon: '现场问题改为演练', support: ['e1', 'e2'] };
	expect(await call('render_report', { article, domains, findings: [finding] })).toEqual({ url });
	const [report, current] = publish.mock.calls[0]!;
	expect(report).toMatchObject({ article, articleCitations: ['e1', 'e2'], scope: { folder: '私有' }, findings: [finding] });
	expect(report.domains[0]?.name).toBe('现场');
	close();
	close();
	expect(dispose).toHaveBeenCalledOnce();
	await expect(call('vector_relations')).rejects.toThrow();
	expect(await current()).toBe(true);
	bodies[0] = '现场验证成功。';
	expect(await current()).toBe(false);
});

it('复核 - 已读内容变化但时间与大小相同 - 后续工具和派发均停止', async () => {
	const { call, bodies, check, publish, dispose } = await fixture();
	await call('vector_overview', { excerpts: true });
	await call('vector_relations');
	await call('read_evidence', { ids: ['p1', 'p2'] });
	bodies[0] = '现场验证成功。';
	expect(await check()).toBe(false);
	await expect(call('render_report', { article })).rejects.toThrow();
	expect(dispose).toHaveBeenCalledOnce();
	expect(publish).not.toHaveBeenCalled();
});

it('来源变更 - 已发报告随后复核失败 - 恢复旧文字也不重新启用已失效的报告', async () => {
	const { call, publish, check, bodies } = await fixture();
	await call('vector_overview', { excerpts: true });
	await call('vector_relations');
	await call('read_evidence', { ids: ['p1', 'p2'] });
	await call('render_report', { article });
	const [, current] = publish.mock.calls[0]!;
	const prior = bodies[0]!;
	bodies[0] = '现场验证成功。';
	expect(await check()).toBe(false);
	bodies[0] = prior;
	expect(await current()).toBe(false);
});

it('复核 - 排除规则变更 - 不再读取或转发材料', async () => {
	const { call, before, read, check } = await fixture();
	await call('vector_overview', { excerpts: true });
	await call('vector_relations');
	before.mockResolvedValue(false);
	await expect(call('read_evidence', { ids: ['p1'] })).rejects.toThrow();
	expect(await check()).toBe(false);
	expect(read).not.toHaveBeenCalled();
});

it('概览 - 未就绪的索引 - 仅返回覆盖缺口并且不读正文', async () => {
	const { call, host, read, discover } = await fixture();
	host.client = undefined;
	expect(await call('vector_overview', { excerpts: true })).toMatchObject({
		total: 3, indexed: 0, missing: 3, gap: 'no_index', restricted: false, clipped: false,
	});
	expect(discover).not.toHaveBeenCalled();
	expect(read).not.toHaveBeenCalled();
});

it('概览 - 无法打开索引 - 隐去底层路径，允许聊天继续说明缺口', async () => {
	const { call, open, check } = await fixture();
	open.mockRejectedValueOnce(new Error('打不开 私有/索引文件'));
	await expect(call('vector_overview')).rejects.toThrow(/^((?!私有).)+$/u);
	expect(await check()).toBe(true);
});

it('失败 - 底层异常含私密路径 - 对话仅收到通用错误且立即释放线程', async () => {
	const { call, dispose, discover, check } = await fixture();
	discover.mockRejectedValueOnce(new Error('无法打开 私有/样本0.md'));
	await expect(call('vector_overview')).rejects.toThrow(/^((?!私有|\.md).)+$/u);
	expect(dispose).toHaveBeenCalledOnce();
	expect(await check()).toBe(false);
});

it('隔离 - 另一轮使用旧编号 - 未签发候选与假引文都不能取用', async () => {
	const a = await fixture();
	const b = await fixture();
	await a.call('vector_overview', { excerpts: true });
	await a.call('vector_relations');
	await a.call('read_evidence', { ids: ['p1', 'p2'] });
	await b.call('vector_overview', { excerpts: true });
	expect(await b.call('read_evidence', { ids: ['p1', 'p2'] })).toMatchObject({ skipped: 2, evidence: [] });
	await expect(b.call('render_report', { article })).rejects.toThrow();
	expect(b.read).not.toHaveBeenCalled();
	expect(b.publish).not.toHaveBeenCalled();
});

it('取证 - 多簇中首次只查一簇 - 按调用方选材并将相邻补读计入总量', async () => {
	const { call } = await fixture(4, true);
	await call('vector_overview', { excerpts: true });
	await call('vector_cluster', { cluster: 1 });
	expect(await call('read_evidence', { ids: ['p1', 'p2', 'p3'] })).toMatchObject({
		accepted: ['e1', 'e2', 'e3'], remaining: 9,
	});
	expect(await call('read_evidence', { id: 'e1', direction: 'after' })).toMatchObject({
		evidence: [{ id: 'e4', text: '下一段。' }], remaining: 8,
	});
});

it('分页 - 越页猜号、篡改游标或注入路径 - 拒绝读取未签发材料', async () => {
	const { call, read } = await fixture(5);
	await call('vector_overview', { excerpts: true });
	const page = await call('vector_cluster', { cluster: 1 });
	expect(page).toMatchObject({ total: 5, truncated: true, next: 'c1' });
	expect(await call('vector_cluster', { cluster: 1, mode: 'edge', cursor: 'c1' })).toEqual({ gap: 'cursor' });
	expect(await call('read_evidence', { ids: ['p5'] })).toMatchObject({ skipped: 1, evidence: [] });
	for (const args of [{ ids: ['p1'], path: '额外.md' }, { ids: ['p1', 'e1'] }, { id: 'p1', direction: 'after' }]) {
		await expect(call('read_evidence', args)).rejects.toThrow();
	}
	expect(read).not.toHaveBeenCalled();
	expect(await call('vector_cluster', { cluster: 1, cursor: 'c1' })).toMatchObject({
		items: [{ id: 'p5' }], truncated: false,
	});
	expect(await call('read_evidence', { ids: ['p5'] })).toMatchObject({ accepted: ['e1'] });
});

it('取消 - 宿主打开时已关闭本轮 - 释放迟到的线程且不再扫描', async () => {
	const { call, open, host, controller, dispose, discover } = await fixture();
	open.mockImplementationOnce(async () => { controller.abort(); return host; });
	await expect(call('vector_overview')).rejects.toThrow();
	expect(dispose).toHaveBeenCalledOnce();
	expect(discover).not.toHaveBeenCalled();
});

it('关闭 - 近邻查询迟到 - 丢弃候选并只释放一次', async () => {
	const { call, host, close, dispose } = await fixture();
	await call('vector_overview', { excerpts: true });
	await call('vector_cluster', { cluster: 1 });
	host.worker.trace = async () => { close(); return [{ path: '私有/样本1.md', offset: 0, similarity: 0.7 }]; };
	await expect(call('vector_neighbors', { id: 'p1' })).rejects.toThrow();
	expect(dispose).toHaveBeenCalledOnce();
});

it('关闭 - 报告签发时已超时 - 丢弃链接并拒绝打开迟到的报告', async () => {
	const { call, publish, close } = await fixture();
	await call('vector_overview', { excerpts: true });
	await call('vector_relations');
	await call('read_evidence', { ids: ['p1', 'p2'] });
	publish.mockImplementationOnce(async () => { close(); return url; });
	await expect(call('render_report', { article })).rejects.toThrow();
	const [, current] = publish.mock.calls[0]!;
	expect(await current()).toBe(false);
});

it('额度 - 跨页读取及补读 - 每轮最多 12 段、每段最多 480 字且第 25 次调用被拒', async () => {
	const { call } = await fixture(13);
	await call('vector_overview', { excerpts: true });
	let cursor: string | undefined;
	for (let i = 0; i < 4; i++) {
		const page = await call('vector_cluster', { cluster: 1, ...(cursor && { cursor }) }) as { next?: string; items: { id: string }[] };
		cursor = page.next;
		const read = await call('read_evidence', { ids: page.items.map(c => c.id) }) as { evidence: { text: string }[]; remaining: number };
		expect(read.remaining).toBe(Math.max(0, 12 - (i + 1) * 4));
		if (i === 0) expect(read.evidence[0]?.text).toHaveLength(480);
		expect(read.evidence.every(e => e.text.length <= 480)).toBe(true);
		if (i === 3) expect(read.evidence).toEqual([]);
	}
	expect(await call('read_evidence', { id: 'e1', direction: 'after' })).toMatchObject({ remaining: 0, skipped: 1 });
	for (let i = 10; i < 24; i++) await call('vector_overview');
	await expect(call('vector_overview')).rejects.toThrow();
});

it('派发复核 - 复读原文过程中撤权 - 复读完成后不得发送', async()=>{
	const {call,read,before,check,bodies,dispose}=await fixture();
	await call('vector_overview',{excerpts:true});
	await call('vector_cluster',{cluster:1});
	await call('read_evidence',{ids:['p1']});
	read.mockImplementationOnce(async()=>{
		before.mockResolvedValue(false);
		return bodies[0]!;
	});
	expect(await check()).toBe(false);
	expect(dispose).toHaveBeenCalledOnce();
});

it('普通对话 - 非官方技能从概览取证到返回报告链接 - 无需转交且原文不进入历史', async () => {
	const scope = await fixture();
	const upsert = vi.fn();
	const ctx = new ContextManager({
		sessions: { get: async () => null, upsert, list: vi.fn(), delete: vi.fn() },
		notes: { get: vi.fn(), upsert: vi.fn(), listByPath: vi.fn(), delete: vi.fn() },
		hooks: { append: vi.fn(), list: vi.fn() },
		getLastSessionId: vi.fn(), setLastSessionId: vi.fn(), listSessionIndex: vi.fn(),
	}, undefined, 32000);
	const tools = new ToolRegistry();
	tools.register({ definition:{name:'activate_skill',description:'',parameters:{}}, execute:async()=> '核实演练材料的由来' });
	const calls: ToolCall[] = [
		{ id:'a', name:'activate_skill', args:{name:'lesson-review'} },
		{ id:'b', name:'vector_overview', args:{words:true,excerpts:true} },
		{ id:'c', name:'vector_cluster', args:{cluster:1,mode:'edge'} },
		{ id:'d', name:'vector_neighbors', args:{id:'p1',kind:'transfer'} },
		{ id:'e', name:'read_evidence', args:{ids:['p1','p2']} },
		{ id:'f', name:'render_report', args:{article} },
	];
	const requests: string[] = [];
	const llm: LLMClient = {
		async *chat(req) {
			const toolCall = calls[requests.length];
			requests.push(JSON.stringify(req.messages));
			if (toolCall) yield {text:'',toolCall,finishReason:'tool_calls'};
			else yield {text:'[查看报告](' + url + ')',finishReason:'stop'};
		},
		supportsImages:false, countTokens:()=>10,
	};
	const permitted=vi.fn();
	const events=[];
	try {
		for await (const event of agentLoop({sessionId:'practice',message:'/lesson-review'},ctx,llm,tools,
			new HookRegistry(),undefined,async()=>'rag' as const,permitted,12,undefined,undefined,undefined,scope)) events.push(event);
	} finally { scope.close(); }
	expect(events.filter(e=>e.type==='error')).toEqual([]);
	expect(permitted.mock.calls.map(([call])=>call.name)).toEqual(calls.map(c=>c.name));
	expect(requests[0]).toContain('vector_overview');
	expect(requests[0]).toContain('read_evidence');
	expect(requests[5]).toContain(scope.bodies[0]);
	expect(requests[6]).toContain(url);
	expect(scope.publish).toHaveBeenCalledOnce();
	expect(scope.dispose).toHaveBeenCalledOnce();
	const history=JSON.stringify(upsert.mock.calls);
	expect(history).toContain('[查看报告](' + url + ')');
	for (const text of [...scope.bodies,article]) {
		expect(history).not.toContain(text);
		expect(JSON.stringify(events)).not.toContain(text);
	}
});
