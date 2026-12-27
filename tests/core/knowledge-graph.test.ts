/**
 * @file tests/core/knowledge-graph.test.ts
 * @description 核对实践去重、关系方向与当前来源授权范围
 * @module tests/core/knowledge-graph
 */
import { expect, it } from 'vitest';
import type { KnowledgeItem } from '../../src/core/knowledge-discoveries';
import { knowledgeGraph, type PracticeReview } from '../../src/core/knowledge-graph';

function discovery(name:string):KnowledgeItem {
	return {
		kind:'analogy',claim:name,difference:'',corrected:false,paths:[name+'.md','对照.md'],offsets:[0,0],
		nodes:['核验','定日期','公布日期'].map((action,i)=>({source:i===2 ? 2 : 1,action,side:'support'})),
	};
}

function reviewed(name:string,changes:Partial<PracticeReview>={}):PracticeReview {
	return {item:discovery(name),event:name,phase:'done',from:0,to:1,relation:'before',vote:'support',scope:'研发',...changes};
}

function graph(rows:PracticeReview[],scope='') {
	return knowledgeGraph(rows.map(row=>row.item),rows,scope);
}

it('覆盖与关系 - 五次独立交付含一份周报副本 - 统计支持、反例、未提及并保留全部出处',()=>{
	const rows=[
		reviewed('结算'),reviewed('周报',{event:' 结算 '}),reviewed('会员'),reviewed('热修',{vote:'against'}),
		reviewed('开店',{scope:'运营'}),reviewed('采购',{scope:'运营',from:1,relation:'single'}),
	];
	const all=graph(rows);
	expect(all.events).toHaveLength(5);
	expect(all.nodes.find(n=>n.name==='核验')?.events).toEqual(['结算','会员','热修','开店']);
	expect(all.edges[0]).toMatchObject({from:'核验',to:'定日期',support:['结算','会员','开店'],against:['热修'],conflict:[],missing:['采购']});
	expect(all.events[0]?.reviews).toEqual(rows.slice(0,2));
	const filtered=graph(rows,'研发');
	expect(filtered.events).toHaveLength(3);
	expect(filtered.nodes.find(n=>n.name==='核验')?.events).toHaveLength(3);
	expect(filtered.edges[0]).toMatchObject({support:['结算','会员'],against:['热修'],missing:[]});
});

it('同一实践 - 两份记录顺序相反或标为反例 - 只计冲突，拆分后按方向分别统计',()=>{
	const a=reviewed('上线'), b=reviewed('复盘',{event:'上线',from:1,to:0});
	expect(graph([a,b]).edges[0]).toMatchObject({support:[],against:[],conflict:['上线'],missing:[]});
	expect(graph([a,{...b,from:0,to:1,vote:'against'}]).edges[0]?.conflict).toEqual(['上线']);
	const split=graph([a,{...b,event:'二期'}]);
	expect(split.edges[0]).toMatchObject({support:['上线'],against:['二期'],conflict:[]});
	expect(split.edges[1]).toMatchObject({support:['二期'],against:['上线'],conflict:[]});
});

it('旧判断与未定实践 - 提议、决定、计划、阅读材料和空名称 - 不推断实践或节点覆盖',()=>{
	const rows=(['proposed','decided','planned','reading'] as const).map(phase=>reviewed(phase,{phase}));
	const other=discovery('未核');
	const g=knowledgeGraph([...rows.map(r=>r.item),other],[...rows,reviewed('空白',{item:other,event:'  '})]);
	expect(g.pending).toEqual([other]);
	expect(g.events).toEqual([]);
	expect(g.nodes[0]?.events).toEqual([]);
	expect(g.edges[0]).toMatchObject({support:[],against:[],missing:[],conflict:[]});
	expect(g.readingSources).toBe(1);
});

it('撤权与纠正 - 同名新对象、无效端点和被撤下的关系 - 不复用旧记录',()=>{
	const row=reviewed('昨日');
	for (const g of [knowledgeGraph([discovery('昨日')],[row]),graph([{...row,to:99}]),knowledgeGraph([],[row])]) {
		expect(g.events).toEqual([]);
		expect(g.nodes).toEqual([]);
		expect(g.edges).toEqual([]);
	}
});

it('里程碑和适用条件 - 条件未知、不同或同一实践注明两种范围 - 保留待核且不混算',()=>{
	const rows=[reviewed('常规'),reviewed('发布',{to:2}),reviewed('紧急',{scope:'紧急',vote:'against'}),
		reviewed('未知',{scope:''}),reviewed('归属不清'),reviewed('周报',{event:'归属不清',scope:'运营'})];
	const g=graph(rows,'研发');
	expect(g.events.map(e=>e.name)).toEqual(['常规','发布']);
	expect(g.uncertain).toEqual(['未知','归属不清']);
	expect(g.edges).toHaveLength(2);
	expect(g.edges[0]).toMatchObject({support:['常规'],missing:['发布'],against:[]});
	expect(g.edges[1]).toMatchObject({support:['发布'],missing:['常规']});
});

it('对称关系 - 交换端点与附加条件 - 合并类比且不反推目标或因果',()=>{
	const result=graph([reviewed('甲',{relation:'analogy'}),reviewed('乙',{relation:'analogy',from:1,to:0}),
		reviewed('丙',{relation:'aims'}),reviewed('丁',{relation:'aims',from:1,to:0})]);
	expect(result.edges).toHaveLength(3);
	expect(result.edges[0]).toMatchObject({symmetric:true,support:['甲','乙']});
	expect(result.edges[1]).toMatchObject({symmetric:false,support:['丙'],against:[]});
});
