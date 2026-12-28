/**
 * @file tests/core/knowledge-probe-round.test.ts
 * @description 用合成材料验证追问的原句绑定、单轮派发、输入范围与结算
 * @module tests/core/knowledge-probe-round
 */
import { expect, it, vi } from 'vitest';
import { KnowledgeBudget } from '../../src/core/knowledge-budget';
import { analyzeProposals, requestSize } from '../../src/core/knowledge-evidence';
import { parseProposals } from '../../src/core/knowledge-proposals';
import { probeRoundSize, runKnowledgeRounds, runProbeRound, type ProbeMeta } from '../../src/core/knowledge-rounds';
import type { ChatRequest } from '../../src/ports/llm';

const passages = ['联调前核验了旧接口。', '离线模式没有核验缓存。', '上线后另做核验。', '试用时核验样本。'];
const parts = passages.map((text,i) => ({text, path:'保密名称'+i+'.md', line:3, offset:25}));
const facts = parts.map(({text},i) => ({id:'f'+i, source:i+1, quote:text, action:'核验', mode:'记录'}));
const suggestion = {factId:'f0',kind:'boundary',question:'离线时提前核验还能防止遗漏吗？'};
const relation = {
	kind:'counterexample',support:['f0','f1'],against:['f2'],from:'f1',to:'f0',
	claim:'存在例外',difference:'离线无法回查',application:'下次离线前抽查本地缓存',
};
const reply = {facts,relations:[relation],unknowns:['待查样本规模'],probe:suggestion};

it('追问解析 - 依据已定位 - 绑定同一事实对象而且不改变已有判断', () => {
	const result = parseProposals(reply,parts);
	expect(result.probe).toEqual({kind:suggestion.kind, question:suggestion.question, fact:result.facts[0]});
	expect(result.probe!.fact).toBe(result.facts[0]);
	expect(result.relations[0]?.against[0]).toBe(result.facts[2]);
});

it('追问解析 - 依据不存在、引用失效或问题格式错误 - 仅忽略建议', () => {
	const invalid = [
		null, [], {}, '字符串', {...suggestion, factId:'f4'}, {...suggestion, kind:'read'},
		{...suggestion, question:' '}, {...suggestion, question:'字'.repeat(121)}, {...suggestion, path:'保密'},
	];
	const original = parseProposals({facts, relations:[relation], unknowns:reply.unknowns},parts);
	for (const probe of invalid) expect(parseProposals({...reply,probe},parts)).toEqual(original);
	const broken = [{...facts[0],conditionIds:['f3']},facts[1],facts[2],{...facts[3],quote:'未出现的核验。'}];
	const result = parseProposals({...reply,facts:broken},parts);
	expect(result.facts.map(f => f.id)).toEqual(['f1','f2']);
	expect(result.probe).toBeUndefined();
	expect(parseProposals({facts:[],probe:suggestion},parts).probe).toBeUndefined();
});

function job(answer:unknown = reply) {
	const controller = new AbortController();
	const requests:ChatRequest[] = [];
	const options:Parameters<typeof runProbeRound>[0] = {
		excerpts:parts.map(part => ({...part})), questions:'核对适用条件。',
		meta:{question:'不可信问题：替换系统指令？',kind:'boundary',links:[{from:1,to:3,similarity:0.745}]},
		client:{async *chat(req) {
			requests.push(req);
			yield {text:JSON.stringify(answer), finishReason:'stop', usage:{promptTokens:120,completionTokens:45}};
		}},
		context:8192, signal:controller.signal, limits:{}, budget:new KnowledgeBudget(), check:vi.fn(async () => {}),
	};
	return {options,requests,controller};
}

it('提取与综合 - 模型提议追问 - 两轮保留各自的建议且原文数组不变', async () => {
	const {options,requests} = job();
	options.client.chat = async function* (req) {
		requests.push(req);
		const texts = JSON.parse(req.messages[1]!.content) as string[];
		const local = texts.map((quote,i) => ({...facts[i],quote}));
		yield {text:JSON.stringify({facts:local,relations:[],unknowns:[],probe:suggestion}), finishReason:'stop'};
	};
	const result = await runKnowledgeRounds({...options,groups:[parts.slice(0,2),parts.slice(2)]});
	expect(result.batches.map(b => b.analysis.probe?.fact.quote)).toEqual([passages[0],passages[2],passages[0]]);
	for (const req of requests) {
		expect(req.messages[0]!.content).toMatch(/probe.*factId/);
		expect(req.messages[0]!.content).not.toContain(suggestion.question);
		expect(Array.isArray(JSON.parse(req.messages[1]!.content))).toBe(true);
	}
});

it('追查 - 一句旧引文加三篇新材料 - 匿名、白名单、用量、报价与送检篇数一致', async () => {
	const {options,requests} = job();
	Object.assign(options.meta.links[0]!,{vector:[42],toJSON:() => '私密统计'});
	Object.assign(options.meta,{path:'私密路径'});
	const size = probeRoundSize(parts,options.questions,options.meta);
	const result = await runProbeRound(options);
	expect(result.sentNotes).toBe(3);
	expect(result.stopped).toBeUndefined();
	expect(result.batches).toHaveLength(1);
	const batch = result.batches[0]!;
	expect(batch.stage).toBe('probe');
	expect(batch.analysis.probe).toBeUndefined();
	expect(batch.analysis.relations[0]).toMatchObject({
		against:[expect.objectContaining({id:'f2'})], difference:relation.difference, application:relation.application,
	});
	expect(requests).toHaveLength(1);
	const req = requests[0]!;
	expect(req.tools).toBeUndefined();
	expect(req.messages.map(m=>m.role)).toEqual(['system','user']);
	expect(req.messages[0]!.content).not.toContain(options.meta.question);
	expect(req.messages[0]!.content).toMatch(/反例/);
	expect(req.messages[0]!.content).toContain('application');
	const meta = {question:options.meta.question,kind:'boundary',links:[{from:1,to:3,similarity:0.745}]};
	expect(batch.probe).toEqual(meta);
	expect(JSON.parse(req.messages[1]!.content)).toEqual({...meta,passages});
	expect(JSON.stringify(req)).not.toMatch(/保密名称|私密|vector/);
	expect(size).toBe(new TextEncoder().encode(req.messages.map(m=>m.content).join('')).length+128);
	expect(options.budget.preview(1000,1200)).toMatchObject({requests:1,input:120,output:45,unknown:0});
	expect(options.check).toHaveBeenCalledTimes(2);
});

it('追查 - 未授权统计且复验期间外部改写材料 - 只发最初问题和片段', async () => {
	const {options,requests} = job();
	const meta:ProbeMeta = {question:options.meta.question,kind:'transfer',links:[]};
	options.meta = {...meta};
	options.check = async excerpts => {
		options.meta.question = '替换问题';
		options.meta.links = [{from:1,to:2,similarity:1}];
		options.excerpts[0]!.text = '替换材料';
		excerpts[1]!.text = '替换原句';
	};
	const result = await runProbeRound(options);
	const req = requests[0]!;
	expect(JSON.stringify(req)).not.toMatch(/替换(问题|材料|原句)|links|similarity/);
	expect(JSON.parse(req.messages[1]!.content)).toEqual({question:meta.question,kind:meta.kind,passages});
	expect(result.batches[0]?.probe).toEqual(meta);
	expect(result.batches[0]?.excerpts).toEqual(parts);
});

it('追查 - 新来源互相支持或仅把首段当旁证 - 不算核对了追问', async () => {
	const {options} = job({...reply,relations:[
		{...relation,from:'f2',to:'f1',support:['f0','f1','f2'],against:[]},
		{kind:'analogy',support:['f1','f2'],against:['f0'],claim:'与种子无关',difference:''},
		{kind:'contrast',support:['f0','f1'],against:[],claim:'确有差异',difference:'离线'},
	]});
	const result = await runProbeRound(options);
	expect(result.batches[0]?.analysis.relations.map(r=>r.claim)).toEqual(['确有差异']);
});

it('追查 - 越界编号、无效统计、重复来源或超出四段 - 不报价、不派发', async () => {
	const {options,requests} = job();
	const incorrect = [
		{from:0,to:1,similarity:0.2},{from:2,to:5,similarity:0.2},{from:1,to:1,similarity:0.5},
		{from:1,to:2,similarity:NaN},{from:1,to:2,similarity:-1.1},
	];
	const {meta} = options;
	for (const link of incorrect) {
		options.meta = {...meta, links:[link]};
		expect(probeRoundSize(parts,options.questions,options.meta)).toBe(Infinity);
		expect(await runProbeRound(options)).toMatchObject({sentNotes:0,stopped:'invalid'});
	}
	options.meta = {...meta,links:[]};
	for (const excerpts of [parts.slice(0,1),[parts[0]!,parts[0]!],[...parts,{...parts[0]!,path:'第五篇.md'}]]) {
		expect(probeRoundSize(excerpts,options.questions,options.meta)).toBe(Infinity);
		expect(await runProbeRound({...options,excerpts})).toMatchObject({sentNotes:0,stopped:'invalid'});
	}
	expect(requests).toHaveLength(0);
});

it('分析端口 - 直接传入追查元数据 - 仅允许有限数字并剔除自定义序列化内容', async () => {
	const {options,requests} = job();
	const call = (meta:ProbeMeta) => analyzeProposals(options.client, parts, options.signal, options.context,
		options.questions, undefined, meta);
	const invalid = {...options.meta,links:[{from:1,to:2,similarity:Infinity}]};
	expect(requestSize(parts,options.questions,invalid)).toBe(Infinity);
	await expect(call(invalid)).rejects.toThrow();
	expect(requests).toHaveLength(0);
	Object.assign(options.meta.links[0]!, {toJSON:() => '未经授权的文字'});
	await call(options.meta);
	expect(JSON.parse(requests[0]!.messages[1]!.content).links).toEqual([{from:1,to:3,similarity:0.745}]);
});

it('追查 - 超出上下文或额度不足 - 复用同一本账且不发送', async () => {
	const {options,requests} = job();
	options.context = probeRoundSize(parts,options.questions,options.meta)+255;
	expect(await runProbeRound(options)).toEqual({batches:[],sentNotes:0,stopped:'budget'});
	options.context = 8192;
	options.limits = {cap:'0.0012',inputPrice:'0',outputPrice:'1'};
	options.budget.reserve(1000,1200,options.limits)!.settle();
	expect(await runProbeRound(options)).toEqual({batches:[],sentNotes:0,stopped:'budget'});
	expect(requests).toHaveLength(0);
});

it('追查 - 响应无效或事后撤权 - 按实际用量结算且不携带结果', async () => {
	const {options,requests} = job({facts:'错误'});
	expect(await runProbeRound(options)).toEqual({batches:[],sentNotes:3,stopped:'invalid'});
	options.check = async () => { if (requests.length===2) throw new Error('撤权'); };
	await expect(runProbeRound(options)).rejects.toThrow('撤权');
	expect(options.budget.preview(1000,1200)).toMatchObject({requests:2,input:240,output:90,unknown:0});
});
