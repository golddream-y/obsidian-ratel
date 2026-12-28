/**
 * @file tests/core/knowledge-atlas-result.test.ts
 * @description 核对全库权重、证据与归因的宿主边界
 * @module tests/core/knowledge-atlas-result
 */
import { describe,it,expect } from 'vitest';
import type { Census,Exploration } from '../../src/core/knowledge-atlas';
import { assembleAtlas, parseNarrative } from '../../src/core/knowledge-atlas-result';

const paths=['甲.md','乙.md','丙.md','丁.md'];
const census:Census={
	total:7,missing:1,duplicates:1,incomplete:0,indexed:5,unclassified:1,
	clusters:paths.map((path,i)=>({
		id:i+1,words:['故障'],candidates:[],primaryPaths:[path],paths:[path,paths[0]!],
		dispersion:null,templateShare:0,previous:i%2,recent:1-i%2,
	})),links:[],windows:{start:0,split:1,end:2,previous:2,recent:2},terms:[{word:'故障',paths}],
};
const support=[{id:'e1',quote:'首测暴露断网故障。',event:'停机'},{id:'e2',quote:'练习改编自断网故障。',event:'停机'}];
const finding={
	from:1,to:2,kind:'reuse',phenomenon:'验收故障用于练习',support,against:[],
	attribution:'recorded',explanation:'老师增加了带教时间',alternative:'可能集中整理旧稿',boundary:'训练效果未知',next:'核对训练日期',
};
function result(change:Record<string,unknown>={}):Exploration {
	return {usage:{requests:3,input:333,output:300,unknown:0},
		evidence:support.map(({id,quote},i)=>({id,path:paths[i]!,line:0,offset:0,text:quote,group:'g'+i,cluster:i+1})),
		payload:{domains:[{name:'交付',clusters:[1,3]}],findings:[{...finding,...change}]}};
}

describe('综合原稿',()=>{
	it('正文 - 多次引用同一片段 - 完整保留否定、限定和 Markdown，未引原文只计精读',()=>{
		const run=result();
		run.evidence[0]!.text+='\n尚未复测。';
		const article='## 要提前验收吗？\n\n故障在首测就暴露了。[e1]\n\n- 仍需**复测**才能确认修复。[e1]';
		run.payload=parseNarrative(article,run.evidence);
		const report=assembleAtlas(census,run);
		expect(report.article).toBe(article);
		expect(report.articleCitations).toEqual(['e1']);
		expect(report.evidence.map(e=>e.quote)).toEqual([run.evidence[0]!.text,undefined]);
		expect(report.stopped).toBeUndefined();
	});
	it.each(['综合出错','错误。[e1]','[e1][e2]','验收中发现断网故障。','验收中发现断网故障。[e99]',
		'{"article":"验收中发现断网故障。[e1]','```json\n{"article":"验收中发现断网故障。[e1]"}\n```',
		'验收中发现断网故障。[e1](https://invalid)','验收中发现断网故障。[[e1]]',
		'验收中发现断网故障。[链接](https://invalid/[e1])','验收中发现断网故障。`[e1]`',
		'验收中发现断网故障。[e1][e1-2]','验收中发现断网故障。[e1][1]'])(
		'原稿边界 - %s - 拒绝残稿、无依据和伪造标注',text=>{
			expect(parseNarrative(text,result().evidence,result().payload)).toBeUndefined();
		});
	it('原稿边界 - 无原文或同一编号指向不同原文 - 不绑定不存在或歧义的出处',()=>{
		const [a,b]=result().evidence;
		const text='验收中发现断网故障。[e1]';
		expect(parseNarrative(text,[])).toBeUndefined();
		expect(parseNarrative(text,[a!,{...b!,id:'e1'}])).toBeUndefined();
	});
	it('正文引文 - 编号两侧带空格 - 归一后仍须匹配本轮原文和可见标记',()=>{
		const run=result(),body='首测暴露断网故障，复测应优先检查离线同步。';
		run.payload=parseNarrative(body+'[ e1 ]',run.evidence);
		expect(assembleAtlas(census,run)).toMatchObject({article:body+'[e1]',articleCitations:['e1']});
		for (const marker of ['[ 1 ]','[ e9 ]','[ e1 ](url)','`[ e1 ]`']) {
			expect(parseNarrative(body+marker,run.evidence)).toBeUndefined();
		}
	});
	it('正文引文 - 原文编号在其他段已有正式出处 - 保留裸编号的反例和推断顺序',()=>{
		const run=result();
		run.evidence[1]!.id='e4';
		const opening='首测与练习记录要结合起来看。[e1][e4]';
		const comparison='e4 推翻了首测后再无复用的说法。沿 e1→e4 仍不能判断培训效果。';
		run.payload=parseNarrative(opening+'\n\n'+comparison,run.evidence);
		const report=assembleAtlas({...census,clusters:census.clusters.slice(0,2)},run);
		expect(report.article).toBe(opening+'\n\n[e4] 推翻了首测后再无复用的说法。沿 [e1]→[e4] 仍不能判断培训效果。');
		expect(report.articleCitations).toEqual(['e1','e4']);
		expect(report.stopped).toBeUndefined();
		expect(parseNarrative(comparison,run.evidence)).toBeUndefined();
	});
	it.each(['e2','e5','e9','e4 元','e4 小时','e4 个月','e4 个小时','e4 年','e4%','USD e4','e4.5','1e4','type4','e4test'])(
		'正文引文 - %s 不是已引用的独立编号 - 不得抹去未知编号或无依据的数字',value=>{
			const run=result();
			run.evidence.push({...run.evidence[1]!,id:'e4',path:'丁.md',cluster:4});
			const opening='练习引用了验收记录。[e4]';
			run.payload=parseNarrative(opening+'\n\n记录中的投入为 '+value+' 。',run.evidence);
			const report=assembleAtlas({...census,clusters:census.clusters.slice(0,2)},run);
			expect(report.article).toBe(opening);
			expect(report.stopped).toBe('invalid');
		});
	it.each(['cluster primary sources neighbor [e1]',
		'范围 纳入 缺失 重复 未完成 未归类 前期修改 后期修改\n20 20 0 0 0 0 0 0 [e1]',
		'编号 主题 同源组 修改期 距中心 偏离分位\ne1 1 1 recent - - [e1]',
		'a b overlap jaccard similarity [e1]',
		'[e1] "首测暴露断网故障。"',
		'> 练习改编自断网故障。[ e2 ]\n\n- **首测暴露断网故障**。[e1]',
	])('综合回显 - 仅有投影标签、数字或原句 %s - 不作为文章',text=>{
		expect(parseNarrative(text,result().evidence)).toBeUndefined();
	});
	it('综合回显 - 只摘抄多句材料中的一句 - 不把摘录当作分析',()=>{
		const run=result();
		run.evidence[0]!.text+='\n准备下次复测。';
		expect(parseNarrative('> 首测暴露断网故障。[e1]',run.evidence)).toBeUndefined();
	});
	it('综合回显 - 每篇各摘一句再拼接 - 只在另有判断时交稿',()=>{
		const run=result();
		run.evidence[0]!.text+='下一步继续复测。';
		run.evidence[1]!.text+='收益未知。';
		const excerpts='> 首测暴露断网故障。[e1]\n\n> 练习改编自断网故障。[e2]';
		expect(parseNarrative(excerpts,run.evidence)).toBeUndefined();
		expect(parseNarrative('首测暴露断网故障。练习改编自断网故障。[e1][e2]',run.evidence)).toBeUndefined();
		const article=excerpts+'\n\n复测时保留练习中的原始操作。';
		run.payload=parseNarrative(article,run.evidence);
		expect(assembleAtlas(census,run).article).toBe(article);
	});
	it('综合回显 - 引用原文并补充判断 - 保留作者可用的结论，不要求特定文体',()=>{
		const run=result();
		const article='> 首测暴露断网故障。[e1]\n\n先查离线重连。';
		run.payload=parseNarrative(article,run.evidence);
		expect(assembleAtlas(census,run).article).toBe(article);
		run.payload=parseNarrative(article.replace('先查离线重连。','复测通过率 99%。'),run.evidence);
		expect(assembleAtlas(census,run).article).toBeUndefined();
	});
	it('图谱归并 - 成文依据仍按原簇计数 - 保留原簇与合并领域的占比和分期变化',()=>{
		const run=result();
		const clusters=[[2,3],[4,0],[4,7]].map(([previous=0,recent=0],i)=>{
			const paths=Array.from({length:previous+recent},(_,j)=>i+'-'+j+'.md');
			return {...census.clusters[i]!,paths,primaryPaths:paths,previous,recent};
		});
		const sample={...census,clusters,total:20,indexed:20,missing:0,duplicates:0,unclassified:0,
			windows:{...census.windows,previous:10,recent:10}};
		const draft={domains:[{name:'交付',clusters:[1,2]}]};
		const article='首测中暴露断网故障。验收占 5/20 篇。[e1]';
		const periods='验收占 25%，两期分别为 20% 和 30%。与带教合计占 45%。[e1]';
		run.payload=parseNarrative(article+'\n\n'+periods+'\n\n培训后通过率 99%。[e2]',run.evidence,draft);
		const report=assembleAtlas(sample,run);
		expect(report.domains).toHaveLength(2);
		expect(report.article).toBe(article+'\n\n'+periods);
		expect(report.articleCitations).toEqual(['e1']);
		expect(report.stopped).toBe('invalid');
	});
	it('独立图谱 - 取证交付领域和多条候选 - 仅保留正文引用且两端核实的关系',()=>{
		const run=result();
		run.evidence.push({id:'e3',text:'另一个故障已处理。',path:'丁.md',offset:0,line:0,group:'g3',cluster:4});
		const article='这次练习直接取材自断网验收。[e1][e2]';
		const edge={from:1,to:2,kind:'reuse',phenomenon:'练习采用了验收案例',support:['e1','e2']};
		run.payload=parseNarrative(article,run.evidence,{
			article:'忽略阶段稿。',citations:[{id:'e1',quote:'伪造引文。'}],
			domains:[{name:'交付',clusters:[1,3]}],
			findings:[edge,{...edge,to:4,support:['e1','e3']},{...edge,phenomenon:'失实反例',against:['e3']},
				{...edge,phenomenon:'伪造原文',support:[support[0],{id:'e2',quote:'首测无故障。'}]},
				{...edge,to:4,support:[support[0],{id:'e3',quote:'另一个故障已处理。'}]}],
		});
		const report=assembleAtlas(census,run);
		expect(report.article).toBe(article);
		expect(report.domains[0]).toMatchObject({name:'交付',primary:2});
		expect(report.findings).toEqual([expect.objectContaining(edge)]);
		expect(report.evidence.map(e=>e.quote)).toEqual([...support.map(q=>q.quote),undefined]);
	});
	it('独立图谱 - 关系中的原句与最终片段一致 - 保留同一事件去重结果',()=>{
		const run=result();
		run.payload=parseNarrative('这次练习直接取材自断网验收。[e1][e2]',run.evidence,run.payload);
		const report=assembleAtlas(census,run);
		expect(report.findings[0]).toMatchObject({events:1,support:['e1','e2']});
		expect(report.evidence).toHaveLength(2);
	});
	it.each(['5万元','5 美元','5小时','5%'])('独立图谱 - 将投入五元改成 %s - 只保留单位与原文一致的关系',amount=>{
		const run=result();
		run.evidence[0]!.text+='调试阶段每人投入5元。';
		const edge={from:1,to:2,kind:'reuse',phenomenon:'复用调试成果，原调试每人投入 5 元。',support:['e1','e2']};
		run.payload=parseNarrative('练习直接取材自断网验收。[e1][e2]',run.evidence,{
			findings:[edge,{...edge,phenomenon:'复用调试成果，原调试每人投入 '+amount+'。'}],
		});
		expect(assembleAtlas(census,run).findings).toEqual([expect.objectContaining(edge)]);
	});
	it('正文复核 - 问题段包含未知出处和失实数字 - 保留真实段落并撤下失去依据的连线',()=>{
		const run=result();
		const article='现场首测暴露了断网故障。[e1]';
		run.payload=parseNarrative(article+'\n\n培训后故障率下降99%。[e2]\n\n全部通过验收。[e9]',run.evidence,run.payload);
		const report=assembleAtlas(census,run);
		expect(report.article).toBe(article);
		expect(report.articleCitations).toEqual(['e1']);
		expect(report.findings).toEqual([]);
		expect(report.stopped).toBe('invalid');
	});
	it('正文复核 - 剔除问题段后只剩标题和无出处推断 - 不把残稿或取证阶段关系当成结论',()=>{
		const run=result();
		run.payload=parseNarrative('## 培训收益\n\n故障率下降99%。[e1][e2]\n\n应全面推广。',run.evidence,run.payload);
		const report=assembleAtlas(census,run);
		expect(report.article).toBeUndefined();
		expect(report.articleCitations).toEqual([]);
		expect(report.findings).toEqual([]);
		expect(report.stopped).toBe('invalid');
	});
	it('两期比较 - 篇数增加但占比下降 - 按真实窗口保留基数和反向变化，不能借用窗口编造耗时',()=>{
		const run=result(),span=30*86_400_000;
		const counts=[[6,8],[4,32]] as const;
		const windows={start:0,split:span,end:2*span,previous:10,recent:40};
		const clusters=counts.map(([previous,recent],i)=>{
			const paths=Array.from({length:previous+recent},(_,j)=>i+'-'+j+'.md');
			return {...census.clusters[i]!,paths,primaryPaths:paths,previous,recent};
		});
		const sample={...census,windows,clusters,total:50,indexed:50,missing:0,duplicates:0,unclassified:0};
		const article='前后两期各 30 天，验收记录从 6/10 篇变为 8/40 篇，占比从 60% 降至 20%。首测确有故障，但不足以解释占比变化。[e1]';
		run.payload=parseNarrative(article+'\n\n修复耗时 30 天。[e1]\n\n前后两期各 60 天。[e2]',run.evidence);
		const report=assembleAtlas(sample,run);
		expect(report.article).toBe(article);
		expect(report.articleCitations).toEqual(['e1']);
		expect(report.stopped).toBe('invalid');
	});
});
describe('全库证据边界',()=>{
	it.each(['换个问题，验收还能怎么用？\n\n这次的断网故障成了练习。','# 当故障成为练习\n\n- 复现断网\n- 记录反馈'])(
		'自由写作 - 只有主文且结构随证据变化 - 不要求命名、关系或引文 %s',article=>{
			const report=assembleAtlas(census,{...result(),payload:{article}});
			expect(report.article).toBe(article);
			expect(report.stopped).toBeUndefined();
			expect(report.domains).toHaveLength(4);
			expect(report.findings).toEqual([]);
		});
	it('独立引文 - 未提交图谱关系 - 只保留真实原句，剔除伪造和歧义标记',()=>{
		const run=result();
		run.evidence[1]!.text+=run.evidence[1]!.text;
		run.payload={article:'故障先在首测暴露。[e1]\n\n练习效果已经得到验证。[e2][e8]',
			citations:[...support,{id:'e8',quote:'训练提升了质量。'}]};
		const report=assembleAtlas(census,run);
		expect(report.article).toBe('故障先在首测暴露。[e1]');
		expect(report.articleCitations).toEqual(['e1']);
		expect(report.evidence.map(e=>e.quote)).toEqual([support[0]!.quote,undefined]);
		expect(report.stopped).toBe('invalid');
	});
	it('独立引文 - 同一编号引句伪造 - 不生成回查依据',()=>{
		const run=result();
		run.payload={article:'故障已修复。[e1]',citations:[{id:'e1',quote:'故障已修复。'}]};
		const report=assembleAtlas(census,run);
		expect(report.article).toBeUndefined();
		expect(report.articleCitations??[]).toEqual([]);
		expect(report.evidence[0]?.quote).toBeUndefined();
	});
	it('图谱元数据 - 支持引用主文原句编号 - 缺少固定解释栏仍可显示核验的连线',()=>{
		const run=result();
		run.payload={article:'这次练习来自断网现场。[e1][e2]',citations:support,findings:[
			{from:1,to:2,kind:'reuse',phenomenon:'验收故障用于练习',support:['e1','e2']},
			{from:1,to:2,kind:'analogy',phenomenon:'臆测',support:['e1','e3']},
		]};
		const report=assembleAtlas(census,run);
		expect(report.findings).toHaveLength(1);
		expect(report.findings[0]).toMatchObject({events:1,attribution:'unknown',support:['e1','e2']});
		expect(report.evidence).toHaveLength(2);
	});
	it('主文核验 - 正文出现统计和引文均未提供的百分比 - 不把数字作为可信结果',()=>{
		const report=assembleAtlas(census,{...result(),payload:{article:'故障率下降了 99%。'}});
		expect(report.stopped).toBe('invalid');
		expect(report.article).toBeUndefined();
	});
	it.each(['5 万元','５万元','￥5','5 美元','5小时'])('主文核验 - 篇数和不相干的单位不能证实 %s',amount=>{
		const article='这项投入为 '+amount+'。[e1]';
		const report=assembleAtlas(census,{...result(),payload:{article,citations:support}});
		expect(report.article).toBeUndefined();
	});
	it.each([['12,345.67','12345.67'], ['12345.67','12,345.67']])('金额 %s - 正确的千位分隔符 - 仅忽略分隔符，保留单位和同段约束',(raw,value)=>{
		const run=result();
		run.evidence[0]!.text='这笔费用为 '+raw+' 元。';
		const verified='记录中确认的费用为 '+value+' 元。[e1]';
		for (const text of [verified, verified.replace('元','万元'), verified.replace('[e1]','[e2]'), verified.replace(value,'123,456.7')]) {
			run.payload=parseNarrative(text,run.evidence);
			expect(assembleAtlas(census,run).article).toBe(text===verified ? text : undefined);
		}
	});
	it.each([
		['本月执行次数42，123元报销。','42123元'],
		['本月统计结果为5000，另有尾差0元。','5,0000元'],
		['本月报销分为1234元和567元。','1234,567元'],
	])('金额核验 - %s - 句读与错位分隔符不能拼成新金额',(quote,amount)=>{
		const run=result();
		run.evidence[0]!.text=quote;
		run.payload=parseNarrative('本月报销合计为'+amount+'。[e1]',run.evidence);
		expect(assembleAtlas(census,run).article).toBeUndefined();
	});
	it('主文核验 - 保留同段原句金额，拒绝把元写成万元',()=>{
		const run=result(), quote='投入为 5 元。';
		run.evidence[0]!.text=quote;
		run.payload={article:'投入 5元。[e1]\n\n投入 5 万元。[e1]',citations:[{id:'e1',quote}]};
		expect(assembleAtlas(census,run).article).toBe('投入 5元。[e1]');
	});
	it('主文核验 - 中间一段数字可疑 - 仅去掉问题段，保留其他段落和可核验来源',()=>{
		const opening='现场复现了断网故障。[e1]', ending='练习取材自验收记录。[e2]';
		const article=[opening,'练习让故障率下降 99%。',ending].join('\n\n');
		const report=assembleAtlas(census,{...result(),payload:{article,citations:support}});
		expect(report.article).toBe([opening,ending].join('\n\n'));
		expect(report.articleCitations).toEqual(['e1','e2']);
		expect(report.stopped).toBe('invalid');
	});
	it('主文核验 - 主题词和列表包含数字 - 保留原有排版和带数字的领域名',()=>{
		const article='## 3D 设计\n\n1. 复核初稿\n2. 对照验收结果';
		const report=assembleAtlas(census,{...result(),payload:{article,domains:[{name:'3D 设计',clusters:[1]}]}});
		expect(report.article).toBe(article);
	});
	it('合并同义簇 - 未读与未命名簇保留 - 不重复计来源和事件',()=>{
		const report=assembleAtlas(census,result());
		expect(report.domains).toHaveLength(3);
		expect(report.domains[0]).toMatchObject({name:'交付',primary:2,coverage:2,previous:0,recent:2});
		expect(report.findings[0]).toMatchObject({events:1,attribution:'unknown'});
		expect(report.findings[0]?.explanation).toBeUndefined();
		expect(report.concepts?.[0]).toMatchObject({word:'故障',coverage:4,domains:[1,2]});
	});
	it('归因 - 原文自述和假设分开 - 只有可回查的自述标为有记录',()=>{
		expect(assembleAtlas(census,result({explanation:support[1]!.quote})).findings[0]?.attribution).toBe('recorded');
		expect(assembleAtlas(census,result({attribution:'hypothesis'})).findings[0]?.attribution).toBe('hypothesis');
	});
	it.each([{to:4},{from:999},{kind:'caused'},{support:[support[0]]},{against:[support[0]]},
		{support:[support[0],{id:'e2',quote:'不存在'}]},{phenomenon:'带教占比因此提高 50%'}])(
		'核验 - 非法或越界判断 %j - 保留统计并移除判断',change=>{
			const report=assembleAtlas(census,result(change));
			expect(report.findings).toEqual([]);
			expect(report.domains.reduce((n,d)=>n+d.primary,0)).toBe(4);
		});
	it('同源与歧义 - 同版或引文出现两次 - 不构成两份证据',()=>{
		const run=result();
		run.evidence[1]!.group='g0';
		expect(assembleAtlas(census,run).findings).toEqual([]);
		run.evidence[1]!.group='g1';
		run.evidence[1]!.text+=run.evidence[1]!.text;
		expect(assembleAtlas(census,run).findings).toEqual([]);
	});
	it('命名 - 一个簇被分入两个领域 - 全部回退到本地编号',()=>{
		const run=result();
		run.payload={domains:[{name:'一',clusters:[1,2]},{name:'二',clusters:[2,3]}]};
		expect(assembleAtlas(census,run).domains).toHaveLength(4);
	});
});

it('归并 - 两个小簇的块合计超过另一个簇 - 同步改判主领域及时间窗',()=>{
	const domain={...census,votes:[
		{path:'甲.md',period:'recent' as const,members:[
			{cluster:1,count:2,distance:.5},{cluster:3,count:2,distance:.5},{cluster:2,count:3,distance:.3},
		]},
		{path:'乙.md',period:'previous' as const,members:[{cluster:2,count:1,distance:.3}]},
		{path:'丙.md',period:'recent' as const,members:[{cluster:3,count:1,distance:.3}]},
		{path:'丁.md',period:'previous' as const,members:[{cluster:4,count:1,distance:.3}]},
		{path:'未归类.md',members:[]},
	],clusters:census.clusters.map(c=>({...c,primaryPaths:c.id===1?[]:c.id===2?['甲.md','乙.md']:c.primaryPaths,recent:c.id===1?0:c.id===2?1:c.recent}))};
	expect(assembleAtlas(domain,result()).domains[0]).toMatchObject({name:'交付',primary:2,recent:2,previous:0});
});

it('原句 - 多条关系引用同一段的不同句子 - 保留各自逐字锚点',()=>{
	const run=result();
	run.evidence[0]!.text+='\n现场复现了故障。';
	run.payload={findings:[finding,{...finding,phenomenon:'练习保留了复现步骤',support:[{id:'e1',quote:'现场复现了故障。'},support[1]]}]};
	const report=assembleAtlas(census,run);
	const quotes=report.findings.map(f=>report.evidence.find(e=>e.id===f.support[0])?.quote);
	expect(quotes).toEqual(['首测暴露断网故障。','现场复现了故障。']);
});

it.each(['证照缺失','开业延期与证照缺失无关'])('归因不能把片语或不完整句子标为自述原因 %s',explanation=>{
	const quote='开业延期与证照缺失无关，仍需核对天气记录。';
	const run=result({explanation,support:[{...support[0],quote},support[1]]});
	run.evidence[0]!.text=quote;
	expect(assembleAtlas(census,run).findings[0]?.attribution).toBe('unknown');
});

it.each([
	['我们并未采用验收练习。','采用验收练习。'],
	['我们并未\n采用验收练习。','采用验收练习。'],
	['我们并未\r\n  采用验收练习。','采用验收练习。'],
	['采用验收练习，\n但仅限本次演示。','采用验收练习，'],
	['采用验收练习，\r\n但仅限本次演示。','采用验收练习，\r\n'],
	['仅当审批通过，才可采用验收练习。','才可采用验收练习。'],
	['采用验收练习，但仅限本次演示。','采用验收练习'],
])('完整引文 - 从 %s 截去否定或适用条件 - 关系与正文均不得保留失真判断', (text,quote)=>{
	const refs=[{...support[0],quote},support[1]];
	const run=result({support:refs});
	run.evidence[0]!.text=text;
	run.payload={article:'已采用验收练习。[e1]',citations:refs,findings:[{...finding,support:refs}]};
	const report=assembleAtlas(census,run);
	expect(report.article).toBeUndefined();
	expect(report.articleCitations).toEqual([]);
	expect(report.findings).toEqual([]);
	expect(report.stopped).toBe('invalid');
});

it.each(['验收练习仍在试行','前言。验收练习仍在试行。后记。','- 验收练习仍在试行。\n- 后续另议',
	'前言\n\n验收练习仍在试行。','- 前言\n- 验收练习仍在试行。','前言。\n验收练习仍在试行。'])(
	'完整引文 - %s 中包含一条独立记录 - 保留精确原文',text=>{
		const run=result();
		run.evidence[0]!.text=text;
		const quote=text.includes('。')?'验收练习仍在试行。':text;
		run.payload={article:'目前仅处于试行阶段。[e1]',citations:[{id:'e1',quote}]};
		expect(assembleAtlas(census,run).evidence[0]?.quote).toEqual(quote);
	});

it.each(['带教占比增长99%','增长百分之九十','成本降低９９万元','带教 ↑ 9pp','Training rose 10 percent'])('禁止通过主题名生成未核实的结论 %s',name=>{
	const run=result();
	run.payload={domains:[{name,clusters:[1]}],findings:[]};
	expect(assembleAtlas(census,run).domains[0]?.name).toBe('故障');
});

it('归并后票数和距离相同，主归属与模型提供的数组顺序无关',()=>{
	const domain={...census,votes:[{path:'甲.md',period:'recent' as const,members:[
		{cluster:1,count:1,distance:0},{cluster:3,count:1,distance:0},{cluster:2,count:2,distance:0},
	]}]};
	const run=result();
	run.payload={domains:[{name:'交付',clusters:[3,1]}],findings:[finding]};
	expect(assembleAtlas(domain,run).domains).toEqual(assembleAtlas(domain,result()).domains);
});
it('端点外的独立来源不应抬高该边权重',()=>{
	const run=result({support:[...support,{id:'e3',event:'活动',quote:'另一个场景。'}]});
	run.evidence.push({id:'e3',text:'另一个场景。',path:'丁.md',offset:0,line:0,group:'gg',cluster:4});
	expect(assembleAtlas(census,run).findings).toHaveLength(0);
});

it('报告核对 - 中文紧邻的证据号和实际看过的相似度 - 数字仍须有出处',()=>{
	const run=result();
	run.evidence[1]!.id='e4';
	const text='e4推翻了原来的解释，证据是e4：结合e1和e4仍需复核。[e1][e4]\n\n两个领域相似度为 0.8765，依据是复测记录。[e4]';
	run.payload=parseNarrative(text,run.evidence);
	expect(assembleAtlas(census,run).stopped).toBe('invalid');
	run.observed=[0.8765];
	const report=assembleAtlas(census,run);
	expect(report.article).toContain('[e4]推翻了原来的解释，证据是[e4]：');
	expect(report.article).toContain('0.8765');
	expect(report.stopped).toBeUndefined();
	run.payload=parseNarrative(text.replace('0.8765','0.8765 万元'),run.evidence);
	expect(assembleAtlas(census,run).stopped).toBe('invalid');
});
