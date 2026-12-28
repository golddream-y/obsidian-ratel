// @vitest-environment jsdom
/**
 * @file tests/core/knowledge-end-to-end.test.ts
 * @description 用合成索引验证普通工具从取证到报告的完整流程
 * @module tests/core/knowledge-end-to-end
 * @depends core/vector-tools, core/knowledge-mining, ui/knowledge/atlas-report
 */
import { expect, it, vi } from 'vitest';
import { createVectorTools } from '../../src/core/vector-tools';
import { ToolRegistry } from '../../src/core/tool-registry';
import { renderAtlas } from '../../src/ui/knowledge/atlas-report';
import { KnowledgeEngine, type MiningSource } from '../../src/core/knowledge-mining';
import type { MiningHost } from '../../src/core/knowledge-session';
import { sha256 } from '../../src/utils/hash';

const acceptance = '验收时发现断网导致同步失败。';
const exercise = '培训练习改编自验收时的断网故障。';
const observation = '验收故障被改编为练习';
const hypothesis = '可能为了帮助新人识别风险';
const notes = [
	{ path: '内部/验收.md', body: '# 现场\n' + acceptance, vector: [1, 0, 0] },
	{ path: '内部/带教.md', body: '# 示例\n' + exercise, vector: [3, 4, 0] },
	// 独立板块占一半，不应因没有连线或未被精读而丢失。
	{ path: '内部/物候甲.md', body: '候鸟抵达。', vector: [0, 0, 1] },
	{ path: '内部/物候乙.md', body: '柳树发芽。', vector: [0, 0, 1] },
	{ path: '内部/物候副本.md', body: '柳树发芽。', vector: [0, 0, 1] },
];
const scope = '范围 6 篇 · 统计 4 篇 · 缺少索引 1 篇 · 重复 1 篇 · 未完成扫描 0 篇';

interface Passage { id: string; cluster: number; text: string }

// 只使用本轮真实返回的编号，簇编号和两端顺序由向量引擎决定。
function synthesize(evidence: Passage[]) {
	if (!evidence.length) return { domains: [{ name: '臆测领域', clusters: [1] }], findings: [] };
	const from = evidence.find(e => e.text === acceptance)!;
	const to = evidence.find(e => e.text === exercise)!;
	const domains = [{ name: '交付', clusters: [from.cluster] }, { name: '培训', clusters: [to.cluster] }];
	const support = evidence.map(e => ({ id: e.id, quote: e.text, event: '断网验收' }));
	const finding = {
		from: from.cluster, to: to.cluster, kind: 'reuse', phenomenon: observation, support, against: [],
		attribution: 'hypothesis', explanation: hypothesis, alternative: '也可能是现成材料易于取用',
		boundary: '练习效果未知', next: '查阅培训反馈',
	};
	const forged = { ...finding, phenomenon: '培训改善了同步', support: [support[0], { ...support[1], quote: '同步成功。' }] };
	return { domains, findings: [forged, finding] };
}

async function fixture() {
	const engine = new KnowledgeEngine();
	const sources = await Promise.all(notes.map(async ({ path, body }) => ({
		path, inputHash: await sha256(body), chunkCount: 1, revision: 1,
	})));
	const note = (path: string) => notes.find(n => n.path === path)!;
	const read = vi.fn(async (path: string) => note(path).body);
	const dispose = vi.fn();
	let pending: MiningSource[] = [];
	const host: MiningHost = {
		identity: '合成库', dimensions: 3, read, files: () => [...notes.map(n => n.path), '内部/未索引.md'],
		current: () => true, busy: () => false, allowed: () => true, stat: () => ({ mtime: 1, size: 100 }),
		client: {
			listAnalyzable: async () => [...sources],
			openAnalysis: async list => { pending = list; return 'cursor'; },
			closeAnalysis: async () => {},
			pageAnalysis: async () => ({ done: true, rows: pending.map(({ path }) => ({
				path, vector: new Float32Array(note(path).vector), headingPath: [], startOffset: 0, chunkIndex: 0,
			})) }),
		},
		worker: {
			prepare: async (...args) => engine.prepare(...args), fitCensus: () => engine.fitCensus(),
			add: async rows => engine.add(rows), discover: () => engine.discover(), dispose,
		},
	};
	let html='';
	const run=createVectorTools(async()=>host, async (report,current)=>{
		expect(await current()).toBe(true);
		html=renderAtlas(report);
		return '.ratel-reports/test.html';
	});
	const registry=new ToolRegistry().fork(run.tools);
	const call=(name:string,args:Record<string,unknown>={})=>registry.execute({name,id:name,args},{sessionId:'test'});
	return {call,read,dispose,run,html:()=>html};
}

it('普通 Skill - 全库向量取证和模型成文 - 保留全库分母和独立领域，返回 HTML 链接',async()=>{
	const {call,html,run,dispose}=await fixture();
	const overview=await call('vector_overview',{words:true,excerpts:true});
	expect(overview).toMatchObject({total:6,indexed:4,missing:1,duplicates:1});
	expect(JSON.stringify(overview)).not.toContain('内部/');
	const page=await call('vector_relations') as {items:{ids:string[]}[]};
	const {evidence}=await call('read_evidence',{ids:page.items[0]!.ids}) as {evidence:Passage[]};
	const {domains,findings}=synthesize(evidence);
	const article='断网验收的失败情形进入了新人练习，但这还不能证明学习效果。'+evidence.map(e=>'['+e.id+']').join('');
	const output=await call('render_report',{article,domains,findings:findings.slice(1)});
	expect(output).toEqual({url:'.ratel-reports/test.html'});
	const text=new DOMParser().parseFromString(html(),'text/html').body.textContent!;
	for (const phrase of [scope,'物候','精读 2 篇，共 2 段',acceptance,exercise,observation,hypothesis]) expect(text).toContain(phrase);
	expect(text).not.toMatch(/培训改善了同步|模型请求 0 次/u);
	run.close();
	expect(dispose).toHaveBeenCalledOnce();
});

it('普通 Skill - 只看分布 - 不发关键词、不给片段且无需生成报告',async()=>{
	const {call,html,run,read}=await fixture();
	const overview=await call('vector_overview');
	expect(JSON.stringify(overview)).not.toMatch(/内部|物候|断网|\.md/u);
	expect(overview).toMatchObject({total:6,indexed:4,allowWords:false,allowExcerpts:false});
	await expect(call('read_evidence',{ids:['p1']})).rejects.toThrow();
	expect(read).not.toHaveBeenCalled();
	expect(html()).toBe('');
	run.close();
});
