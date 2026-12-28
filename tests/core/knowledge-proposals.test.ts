/**
 * @file tests/core/knowledge-proposals.test.ts
 * @description 用合成原文核对单次关系提议、方向、引用失效与旧格式兼容
 * @module tests/core/knowledge-proposals
 */
import { expect,it,vi } from 'vitest';
import { analyzeEvidence,analyzeProposals,requestSize,type Excerpt } from '../../src/core/knowledge-evidence';
import { parseProposals } from '../../src/core/knowledge-proposals';
import type { ChatRequest } from '../../src/ports/llm';

const part=(text:string,path:string):Excerpt=>({text,path,line:0,offset:0});
const reading=part('读完一章，我先合上书复述，再翻书找漏点。','阅读笔记.md');
const interview=part('我先凭记忆作答，再对照标准答案补漏。','面试练习.md');
const parts=[reading,interview];
const first={id:'f1',source:1,quote:reading.text,action:'合上书复述',mode:'记录'};
const second={id:'f2',source:2,quote:interview.text,action:'凭记忆作答',mode:'记录'};
const pair={kind:'analogy',support:['f1','f2'],against:[],
	claim:'先凭记忆作答，再对照材料找遗漏。',difference:'参照物分别是原书和标准答案。'};
const example={facts:[first,second],relations:[pair],unknowns:['隔天还能记住多少']};
const signal=new AbortController().signal;

function client(data:unknown) {
	return {chat:vi.fn(async function* (_request:ChatRequest) {
		yield {text:JSON.stringify(data),finishReason:'stop' as const};
	})};
}
const run=(data:unknown,selected=parts)=>analyzeProposals(client(data),selected,signal,8000);

it('提议联系 - 阅读与面试练习 - 一次匿名调用同时得到事实、原句关联与未知项',async()=>{
	const api=client(example);
	const result=await analyzeProposals(api,parts,signal,8000);
	expect(api.chat).toHaveBeenCalledOnce();
	const request=api.chat.mock.calls[0]![0];
	expect(request.messages).toHaveLength(2);
	expect(request.messages[1]?.content).toBe(JSON.stringify(parts.map(p=>p.text)));
	expect(request.messages[0]?.content).toContain('relations');
	expect(JSON.stringify(request)).not.toContain('.md');
	expect(request.tools).toBeUndefined();
	expect(request.options?.maxTokens).toBe(1200);
	expect(result.facts).toEqual(example.facts);
	expect(result.unknowns).toEqual(example.unknowns);
	expect(result.relations).toEqual([{...pair,support:result.facts}]);
	expect(result.relations[0]?.support[1]).toBe(result.facts[1]);
});

it('预算 - 两段各 480 字中文 - 保留完整原文并按剩余上下文限制输出',async()=>{
	const selected=parts.map(p=>({...p,text:p.text.padEnd(480,'文')}));
	const size=requestSize(selected);
	expect(size).toBeLessThanOrEqual(4000);
	const api=client(example);
	await expect(analyzeProposals(api,selected,signal,size+255)).rejects.toThrow();
	expect(api.chat).not.toHaveBeenCalled();
	await analyzeProposals(api,selected,signal,size+320);
	expect(api.chat.mock.calls[0]![0].options?.maxTokens).toBe(320);
});

it('提议联系 - 无关系与旧响应 - 保留摘录且不合成关系，旧格式伪造引文仍整组失败',async()=>{
	const fact={source:1,quote:reading.text,action:first.action,mode:first.mode};
	const empty={facts:[first],relations:[],unknowns:[]};
	expect(await run(empty)).toEqual(empty);
	expect(await run({facts:[fact]})).toEqual({...empty,facts:[fact]});
	await expect(run({facts:[{...fact,quote:'没有合上书复述。'}]})).rejects.toThrow();
	expect(await analyzeEvidence(client(example),parts,signal,8000)).toEqual(example.facts);
});

it('核对材料性质 - 同句否定与实录并存 - 拆分动作并保留预期和开放概念',async()=>{
	const quote='我没有提出调整，只负责试行，预计退回次数减少。';
	const fact={...first,quote,action:'提出'};
	const concept={id:'f3',source:1,quote,concept:'退回次数',mode:'记录'};
	const facts=[fact,{...fact,id:'f2',action:'试行'},concept];
	const result=await run({facts,relations:[],unknowns:[]},[part(quote,'记录.md')]);
	expect(result.facts.map(f=>f.mode)).toEqual(['否定','记录','预期']);
	expect(result.facts[2]).toMatchObject({concept:'退回次数',action:'退回次数'});
});

it('提议方向 - 依赖关系顺序反转 - 始终按显式方向返回原事实对象',async()=>{
	const a=part('封面定稿依赖插图。','封面.md'),b=part('插图取自底稿。','插图.md');
	const facts=[{...first,quote:a.text,action:'封面定稿'},{...second,quote:b.text,action:'插图'}];
	const edge={...pair,kind:'depends_on',support:['f2','f1'],from:'f1',to:'f2',claim:'封面定稿依赖插图。'};
	const result=await run({facts,relations:[edge],unknowns:[]},[a,b]);
	expect(result.relations[0]?.from).toBe(result.facts[0]);
	expect(result.relations[0]?.to).toBe(result.facts[1]);
});

it('校验结构 - 未知编号、无效方向、越界及私加属性 - 整组拒绝',async()=>{
	for (const fact of [{...first,id:'f2'},{...first,source:3},{...first,concept:'复述'},
		{...first,roleIds:['f1']},{...first,resultIds:['f3']},{...first,author:'本人'}]) {
		await expect(run({...example,facts:[fact,second]})).rejects.toThrow();
	}
	for (const edge of [{...pair,against:['f3']},{...pair,support:['f3','f1']},
		{...pair,kind:'depends_on'},{...pair,kind:'evolves_to',from:'f1',to:'f1'},
		{...pair,kind:'counterexample',from:'f1',to:'f3'},{...pair,from:'f2',to:'f1'},
		{...pair,kind:'causes'},{...pair,against:['f2']},{...pair,benefit:500}]) {
		await expect(run({...example,relations:[edge]})).rejects.toThrow();
	}
	for (const invalid of [{...example,unknowns:[{}]},{...example,relations:Array(4).fill(pair)},
		{...example,facts:Array.from({length:9},(_,i)=>({...first,id:String(i)}))}]) {
		await expect(run(invalid)).rejects.toThrow();
	}
});

it('关系引用 - 角色条件和结果间接参与提议 - 依赖保留原对象，失效只影响相关判断',async()=>{
	const third=part('试行由小组负责。核对限于当天。记录用时五分钟。','范围.md');
	const facts=[first,second,
		{...first,source:3,id:'f3',quote:'试行由小组负责。',action:'小组',conditionIds:['f4']},
		{...first,source:3,id:'f4',quote:'核对限于当天。',action:'当天',resultIds:['f5']},
		{...first,source:3,id:'f5',quote:'记录用时五分钟。',action:'五分钟'},
		{...first,id:'f6',action:'找漏点',roleIds:['f3']}];
	const relations=[pair,{...pair,kind:'contrast',support:['f6','f2']},{...pair,against:['f5']}];
	const data={facts,relations,unknowns:[]};
	const ok=await run(data,[...parts,third]);
	expect(ok.relations[1]?.dependencies).toEqual(ok.facts.slice(2,5));
	expect(ok.relations[2]?.against[0]).toBe(ok.facts[4]);
	const partial=await run(data,[...parts,{...third,text:third.text.replace('五分钟','十分钟')}]);
	expect(partial.facts.map(f=>f.id)).toEqual(['f1','f2']);
	expect(partial.relations).toEqual([ok.relations[0]]);
	await expect(run({...data,relations:[{...pair,against:['missing']}]},
		[...parts,{...third,text:''}])).rejects.toThrow();
});

it('校验来源 - 同一文件、相同引文或重复编号 - 不可充当两处独立支持',async()=>{
	expect((await run(example,[reading,{...interview,path:reading.path}])).relations).toEqual([]);
	const duplicate={...first,id:'f2',source:2};
	expect((await run({...example,facts:[first,duplicate]},[reading,{...interview,text:reading.text}])).relations).toEqual([]);
	expect((await run({...example,relations:[{...pair,support:['f1','f1']}]})).relations).toEqual([]);
});

it('定位原句 - 引文错写、截短、拼接多句或重复 - 只隐藏无法核对的事实和对应关系',async()=>{
	for (const [quote,text] of [
		['另一条不存在的记录。',reading.text],
		['合上书复述，再翻书找漏点。',reading.text],
		[reading.text+'次日忘记。',reading.text+'次日忘记。'],
		[reading.text,reading.text.repeat(2)],
	] as const) {
		const data={...example,facts:[{...first,quote},second]};
		const partial=await run(data,[{...reading,text},interview]);
		expect(partial.facts).toEqual([second]);
		expect(partial.relations).toEqual([]);
	}
});

it('核对材料性质 - 前置预期涵盖后续数据 - 不把预计收益标为已发生',async()=>{
	const quote='预计下月检查后，退回率降低一成。';
	const fact={...first,quote,action:'退回率'};
	const result=await run({facts:[fact],relations:[],unknowns:[]},[part(quote,'预估.md')]);
	expect(result.facts[0]?.mode).toBe('预期');
});

it('接收响应 - 断流、截断、过滤与工具调用 - 即使已有完整 JSON 也不接受',async()=>{
	for (const finishReason of [undefined,'length','content_filter','tool_calls'] as const) {
		await expect(analyzeProposals({async *chat(){
			yield {text:JSON.stringify(example),finishReason};
		}},parts,signal,8000)).rejects.toThrow();
	}
});

it('关系依据 - 给相同动作换编号后同时用作支持和反例 - 拒绝矛盾提议',()=>{
	const source=['甲已核验。','乙已核验。'].map((text,i)=>({text,path:String(i),offset:0,line:0}));
	const facts=[0,1,0].map((n,id)=>({id:String(id),source:n+1,quote:source[n]!.text,mode:'记录',action:'核验'}));
	expect(()=>parseProposals({facts,unknowns:[],relations:[
		{kind:'analogy',claim:'两者均已核验',difference:'',support:['0','1'],against:['2']},
	]},source)).toThrow();
});

it('模型判断 - 附带下次应用建议 - 保留为单独字段且要求为文本',()=>{
	const parts=['甲核验。','乙核验。'].map((text,i)=>({text,path:String(i),offset:0,line:0}));
	const facts=parts.map((p,i)=>({id:String(i),source:i+1,quote:p.text,mode:'记录',action:'核验'}));
	const build=(application:unknown)=>parseProposals({facts,unknowns:[],relations:[
		{kind:'analogy',claim:'都核验',difference:'阶段不同',support:['0','1'],against:[],application},
	]},parts);
	expect(build('开会时先核验').relations[0]?.application).toBe('开会时先核验');
	expect(()=>build(['不能直接执行'])).toThrow();
});
