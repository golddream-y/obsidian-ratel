/**
 * @file tests/core/knowledge-census.test.ts
 * @description 用可控分片检验本地全量扫描、内容去重、趋势和选材边界
 * @module tests/core/knowledge-census
 */
import { expect,it,vi } from 'vitest';
import { CensusPass } from '../../src/core/knowledge-census-engine';
import { buildCensus } from '../../src/core/knowledge-census';
import { createExploreTools } from '../../src/core/knowledge-explore-tools';
import { terms } from '../../src/core/knowledge-vectors';
import type { Census } from '../../src/core/knowledge-atlas';
import { KnowledgeEngine, type MiningSource } from '../../src/core/knowledge-mining';
import { KnowledgeSession, type MiningHost } from '../../src/core/knowledge-session';

const day=86_400_000;
const now=100*day;
const source=(path:string,chunkCount=1,inputHash=path):MiningSource=>({path,inputHash,chunkCount,revision:1});

function fixture(sources:MiningSource[], axes:(path:string,chunk:number)=>number, dimensions=3) {
	const engine=new KnowledgeEngine();
	const read=vi.fn(async()=>{throw new Error('不可读取原文');});
	let pending:MiningSource[]=[],file=0,chunk=0;
	const host:MiningHost={
		identity:'fixed',dimensions,files:()=>sources.map(s=>s.path),allowed:()=>true,
		read,current:()=>true,stat:()=>({mtime:1,size:100}),busy:()=>false,
		client:{
			listAnalyzable:async()=>[...sources],
			openAnalysis:async list=>{pending=list;file=0;chunk=0;return 'cursor';},
			closeAnalysis:async()=>{},
			pageAnalysis:async()=>{
				const rows=[];
				while (file<pending.length && rows.length<127) {
					const {path,chunkCount}=pending[file]!;
					const vector=new Float32Array(dimensions);
					vector[axes(path,chunk)]=1;
					rows.push({path,chunkIndex:chunk,startOffset:chunk*20,vector,headingPath:[]});
					if (++chunk===chunkCount) {file++;chunk=0;}
				}
				return {done:file===pending.length,rows};
			},
		},
		worker:{
			prepare:async(...args)=>engine.prepare(...args),
			add:async rows=>engine.add(rows),discover:()=>engine.discover(),
			fitCensus:()=>engine.fitCensus(),trace:req=>engine.trace(req),dispose:()=>{},
		},
	};
	return {host,session:new KnowledgeSession(host),read};
}

function explore(census:Census,allowWords=true) {
	const {host,session}=fixture([],()=>0);
	return createExploreTools({census,session,worker:host.worker,allowWords,allowExcerpts:false,check:async()=>{}});
}

it('全库词频 - 同篇跨簇反复命中且各簇均未选为标签 - 按篇去重并仅向获准模型提供主归属分布',()=>{
	const docs=['内部/海岸甲.md','内部/海岸乙.md','内部/山林甲.md','内部/山林乙.md'].map((path,i)=>source(path,i===0?3:1));
	const axes=[new Float32Array([1,0]),new Float32Array([0,1])];
	const pass=new CensusPass(docs,2,axes);
	for (const [i,doc] of docs.entries()) {
		for (let k=0;k<doc.chunkCount;k++) pass.add([{
			path:doc.path,chunkIndex:k,startOffset:k*30,headingPath:i===2 || (i===0 && k<2)?['迁徙','迁徙']:[],
			vector:axes[i>=2||k===2?1:0]!,
		}]);
	}
	const census=buildCensus({...pass.finish(()=>{}),total:4,duplicates:0,limited:false,skipped:0,reused:0},()=>now-1,now);
	expect(census.clusters.every(c=>!c.words.includes('迁徙'))).toBe(true);
	const summary=explore(census).overview();
	expect(summary).toMatchObject({keywords:expect.arrayContaining([{
		word:'迁徙',sources:2,clusters:[{cluster:1,sources:1},{cluster:2,sources:1}],
	}])});
	expect(JSON.stringify(summary)).not.toMatch(/内部|\.md|path|offset|\.vector|海岸甲/);
	expect(JSON.stringify(explore(census,false).overview())).not.toMatch(/words|迁徙|海岸|山林/);
});

it('短词去重 - 命中篇数相同但来源不同 - 全局与簇内保留独立短词，仅合并来源相同的子串',()=>{
	const docs=['甲.md','乙.md','丙.md','丁.md'].map(path=>source(path));
	const vector=new Float32Array([1,0]);
	const pass=new CensusPass(docs,2,[vector]);
	pass.add(docs.map(({path},i)=>({path,chunkIndex:0,startOffset:0,headingPath:[i<2?'aiops ops':'ai'],vector})));
	const census=buildCensus({...pass.finish(()=>{}),total:4,duplicates:0,limited:false,skipped:0,reused:0},()=>now-1,now);
	// 同一集合以不同顺序到达也应折叠。ai 与 aiops 的两篇来源完全不同。
	census.terms!.find(t=>t.word==='ops')!.paths.reverse();
	expect(explore(census).overview().keywords?.map(t=>t.word)).toEqual(['aiops','ai']);
	expect(census.clusters[0]?.words).toEqual(['aiops','ai']);
});

it('主簇取证 - 许多独立日期标题只混入一篇重复日记 - 仅按同票出现的重复日历占比判断',()=>{
	const regular=Array.from({length:100},(_,i)=>source('2026-01-01 观测'+String.fromCharCode(0x4e00+i)+'.md'));
	const docs=[...regular,source('2026-01-01 日记 海潮.md'),source('计划甲.md'),source('计划乙.md')];
	const axes=[new Float32Array([1,0]),new Float32Array([0,1])];
	const pass=new CensusPass(docs,2,axes);
	pass.add(docs.map(({path},i)=>({path,chunkIndex:0,startOffset:0,headingPath:[],vector:axes[Number(i>100)]!})));
	const census=buildCensus({...pass.finish(()=>{}),total:docs.length,duplicates:0,limited:false,skipped:0,reused:0},()=>now-1,now);
	expect(census.clusters[0]).toMatchObject({templateShare:1,templateKinds:expect.arrayContaining(['date','repeat'])});
	const summary=explore(census).overview();
	expect(summary.focus).toEqual([1,2]);
	expect(JSON.stringify(summary)).not.toContain('repeatedCalendarShare');
});

it('模板降噪 - 日期标题内有重复栏目与独特小节 - 保留真实领域、忽略日历字段和生硬切词',()=>{
	const diary=Array.from({length:8},(_,i)=>source('2024-06-0'+(i+1)+'.md'));
	const docs=[...diary,source('内容甲.md'),source('内容乙.md')];
	const axes=[new Float32Array([1,0]),new Float32Array([0,1])];
	const pass=new CensusPass(docs,2,axes);
	pass.add(docs.map(({path},i)=>({
		path,chunkIndex:0,startOffset:0,headingPath:i<8
			?['Today','Last updated','今日任务','固定栏目',...(i<3?['海洋调查']:[])]
			:['系统设计','系统设计'],vector:i<8?new Float32Array([.97,.1]):axes[1]!,
	})));
	const census=buildCensus({...pass.finish(()=>{}),total:10,duplicates:0,limited:false,skipped:0,reused:0},()=>now-1,now);
	const summary=explore(census).overview();
	const json=JSON.stringify(summary);
	expect(json).not.toMatch(/today|updated|last|今日|任务|固定|栏目|"统设"|"洋调"/i);
	expect(json).toMatch(/海洋调查/);
	expect(json).toMatch(/系统设计/);
	expect(summary).toMatchObject({indexed:10});
	expect(summary.focus[0]).toBe(2);
});

it('概览授权 - 只有一个小主题或无可分析来源 - 允许无关键词并保持空范围',()=>{
	const empty:Census={clusters:[],terms:[],links:[],total:0,indexed:0,duplicates:0,incomplete:0,missing:0,
		unclassified:0,windows:{start:0,split:1,end:2,previous:0,recent:0}};
	expect(explore(empty).overview()).toMatchObject({focus:[],keywords:[]});
	const single:Census={...empty,indexed:1,total:1,terms:[{word:'机密',paths:['甲.md']}],clusters:[
		{id:6,words:[],primaryPaths:['甲.md'],paths:['甲.md'],candidates:[],templateShare:0,dispersion:0,previous:0,recent:0},
	]};
	expect(explore(single).overview()).toMatchObject({focus:[6],keywords:[]});
	expect(explore(single,false).overview()).not.toHaveProperty('keywords');
});

it('概览频次 - 每篇词在多个簇都出现 - 只计一次并限制返回词数和主簇数',()=>{
	const axes=Array.from({length:5},(_,i)=>Float32Array.from({length:5},(_,k)=>Number(i===k)));
	const docs=axes.map((_,i)=>source('样本'+i+'.md',3));
	const pass=new CensusPass(docs,axes.length,axes);
	const label=Array.from({length:18},(_,i)=>'term'+String.fromCharCode(97+i)).join(' ');
	pass.add(docs.flatMap(({path},i)=>[0,1,2].map(k=>({
		path,chunkIndex:k,startOffset:k,headingPath:[label],vector:axes[k===2?(i+1)%axes.length:i]!,
	}))));
	const census=buildCensus({...pass.finish(()=>{}),total:5,duplicates:0,limited:false,skipped:0,reused:0},()=>now-1,now);
	const {keywords}=explore(census).overview();
	expect(keywords).toHaveLength(12);
	for (const keyword of keywords!) {
		expect(keyword.sources).toBe(5);
		expect(keyword.clusters).toEqual([1,2,3].map(cluster=>({cluster,sources:1})));
	}
});

it('标题拆词 - 连续英文词超过单次配额 - 限制到六十四个',()=>{
	const label=Array.from({length:80},(_,i)=>'label'+i).join(' ');
	expect(terms({path:'',headingPath:[label]}).size).toBe(64);
});

it('代表性选材 - 中心片段所属笔记的主领域另有其簇 - 独立来源优先主归属，中心查询保留距离次序',async()=>{
	const paths=['甲.md','乙.md'];
	const candidates=paths.map((path,i)=>({path,group:path,offset:0,words:[],distance:.1*i,peripheral:null}));
	const clusters=[1,2].map(id=>({id,paths,primaryPaths:[paths[id%2]!],candidates,words:[],templateShare:0,
		dispersion:0,previous:0,recent:0}));
	const {session,host}=fixture(paths.map(path=>source(path)),()=>0);
	await session.scan({census:true});
	const tools=createExploreTools({census:{clusters,links:[],total:2,indexed:2,duplicates:0,incomplete:0,missing:0,
		unclassified:0,windows:{start:0,split:1,end:2,previous:0,recent:0}},
		session,worker:host.worker,
		allowWords:false,allowExcerpts:true,check:async()=>{}});
	const compare=async(mode:string)=>{
		const page=await tools.execute({id:'c',name:'vector_cluster',args:{cluster:1,mode}});
		return (page.items as {distance:number}[]).map(i=>i.distance);
	};
	expect(await compare('distinct')).toEqual([.1,0]);
	expect(await compare('center')).toEqual([0,.1]);
});

it('全局关系 - 小簇相似度最高 - 首页兼顾主要领域和异类线索，翻页完整，局部查询仍按相似度',async()=>{
	const clusters=[10,8,2,1,1,1].map((size,i)=>{
		const paths=Array.from({length:size},(_,j)=>i+'-'+j+'.md');
		return {id:i+1,primaryPaths:paths,paths,candidates:[],words:[],dispersion:0,templateShare:0,previous:0,recent:0};
	});
	const links=[[3,4,.99],[3,5,.98],[3,6,.97],[4,5,.96],[2,6,.84],[1,5,.81],[1,4,.72]].map(([a,b,similarity])=>({
		a:a!,b:b!,similarity:similarity!,jaccard:0,overlap:0,
	}));
	const tools=explore({clusters,links,total:23,indexed:23,duplicates:0,incomplete:0,missing:0,unclassified:0,
		windows:{start:0,split:1,end:2,previous:0,recent:0}});
	async function pairs(args:Record<string,unknown>) {
		const result=await tools.execute({id:'r',name:'vector_relations',args});
		return {next:result.next,edges:(result.items as {a:number;b:number}[]).map(p=>[p.a,p.b])};
	}
	const first=await pairs({});
	expect(first.edges).toEqual(expect.arrayContaining([[1,5],[2,6],[3,4]]));
	const second=await pairs({cursor:first.next});
	expect([...first.edges,...second.edges].sort()).toEqual(links.map(l=>[l.a,l.b]).sort());
	expect((await pairs({a:1})).edges).toEqual([[1,5],[1,4]]);
});

it('扫描大库 - 两万篇互异且超过中心样本上限 - 分母不受容量限制并保留未拟合的小主题', async()=>{
	const sources=Array.from({length:20_000},(_,i)=>source('技术'+i+'.md',1,String(i).padStart(6,'0')));
	sources.push(source('副本.md',1,sources[0]!.inputHash));
	const {session,host,read}=fixture(sources,path=>/^技术1999[89]/.test(path)?1:0,512);
	host.files=()=>[...sources.map(s=>s.path),'缺索引.md'];
	const seen:number[]=[];
	const overview=await session.scan({census:true},value=>seen.push(value));
	expect(overview.files.length).toBe(20_000);
	expect(overview).toMatchObject({total:20002,duplicates:1,skipped:1,sampledOut:0});
	expect(seen).toEqual([...seen].sort((a,b)=>a-b));
	expect(read).not.toHaveBeenCalled();
	const {buildCensus}=await import('../../src/core/knowledge-census');
	const result=buildCensus(overview,()=>now-1,now);
	expect(result).toMatchObject({indexed:20000,incomplete:0,duplicates:1,missing:1,unclassified:0});
	expect(result.clusters.map(c=>c.primaryPaths.length).sort((a,b)=>a-b)).toEqual([2,19998]);
},30_000);

it.each([7168,7169])('统计跨主题来源 - %i 篇、长文尾块跨簇 - 主归属按块数判定且相交只计一次',async size=>{
	const sources=Array.from({length:size},(_,i)=>source('交付'+i+'.md',i===0?35:1));
	const {session,host}=fixture(sources,(path,chunk)=>path==='交付0.md'?Number(chunk>=34):Number(path==='交付1.md'),512);
	const result=await session.scan({census:true});
	expect(result.files.find(f=>f.path==='交付0.md')?.clusters?.length).toBe(2);
	const {buildCensus}=await import('../../src/core/knowledge-census');
	const census=buildCensus(result,()=>now-1,now);
	expect(census.clusters.find(c=>c.primaryPaths.includes('交付0.md'))?.primaryPaths.length).toBe(size-1);
	expect(census.links[0]).toMatchObject({overlap:1,jaccard:1/size});
	const pair=census.links[0]!.pair!;
	expect(pair[0].group).not.toBe(pair[1].group);
	const hits=await host.worker.trace!({...pair[0],exclude:[],kind:'counterexample'});
	expect(hits.length).toBeGreaterThan(0);
	for (const hit of hits) expect(census.clusters.some(c=>c.candidates.some(r=>r.path===hit.path && r.offset===hit.offset))).toBe(true);
},20_000);

it('扫描中断 - 只完成一篇且另一篇仅收到首块 - 剩余计入缺口、半篇禁止选读',async()=>{
	const {session,host,read}=fixture([source('甲.md'),source('乙.md',2),source('丙.md')],()=>0);
	const page=host.client!.pageAnalysis;
	let round=0;
	const open=host.client!.openAnalysis;
	host.client!.openAnalysis=async list=>{round++;return open(list);};
	host.client!.pageAnalysis=async cursor=>{
		const data=await page(cursor);
		if (round!==2) return data;
		return {done:true,rows:[...data.rows.filter(r=>r.path==='甲.md'),...data.rows.filter(r=>r.path==='乙.md' && !r.chunkIndex)]};
	};
	const overview=await session.scan({census:true});
	expect(overview.files.map(f=>f.path)).toEqual(['甲.md']);
	const {buildCensus}=await import('../../src/core/knowledge-census');
	expect(buildCensus(overview,()=>now-1,now)).toMatchObject({indexed:1,incomplete:2});
	await expect(session.excerpts(['乙.md'])).rejects.toThrow();
	expect(read).not.toHaveBeenCalled();
});

it('并发扫描 - 共用同一索引会话 - 按游标串行且取消等待者不抢占',async()=>{
	const {session,host}=fixture([source('甲.md'),source('乙.md')],()=>0);
	const first=host.client!.openAnalysis;
	const calls:string[]=[];
	let release!:()=>void;
	const blocked=new Promise<void>(resolve=>{release=resolve;});
	host.client!.openAnalysis=async list=>{calls.push('开');await blocked;return first(list);};
	host.client!.closeAnalysis=async()=>{calls.push('关');};
	const running=session.scan({});
	await vi.waitFor(()=>expect(calls).toEqual(['开']));
	const waiting=new KnowledgeSession({...host,worker:fixture([],()=>0).host.worker});
	const other=waiting.scan({});
	await new Promise(resolve=>setTimeout(resolve,10));
	waiting.cancel();
	release();
	await Promise.all([running,expect(other).rejects.toThrow()]);
	expect(calls).toEqual(['开','关']);
});

it('趋势和模板 - 九成日期日记与两组独立资料 - 只从区分词命中来源计数并保留没有联系的小簇',async()=>{
	const diary=Array.from({length:90},(_,i)=>source('2025-01-01 星期一 日记 '+i+'.md'));
	const others=Array.from({length:10},(_,i)=>source((i<7?'部署':'物候')+i+'.md'));
	const records=[...diary,...others];
	const scan=async()=>{
		const {session}=fixture(records,path=>path.startsWith('部署')?1:path.startsWith('物候')?2:0);
		const overview=await session.scan({census:true});
		expect(overview.files.filter(f=>f.clusters?.length===0).length).toBe(90);
		const {buildCensus}=await import('../../src/core/knowledge-census');
		const modified=(path:string)=>path.startsWith('2025')?now:path.startsWith('物候')?now-30*day:now-60*day;
		return buildCensus(overview,modified,now);
	};
	const census=await scan();
	expect(census).toMatchObject({indexed:100,unclassified:90,windows:{previous:7,recent:3,start:now-60*day,split:now-30*day,end:now}});
	expect(census.clusters).toHaveLength(2);
	expect(census.terms?.find(t=>t.word==='部署')?.paths.length).toBe(7);
	expect(census.clusters.find(c=>c.words.includes('物候'))).toMatchObject({previous:0,recent:3});
	expect(census.links[0]).toMatchObject({overlap:null,jaccard:null});
	expect(JSON.stringify(census.clusters.map(c=>c.words))).not.toMatch(/星期|日记/);
	records.reverse();
	expect(await scan()).toEqual(census);
});

it('统计范围 - 没有可信向量 - 全部记为缺索引且不允许手动读',async()=>{
	const {session,host,read}=fixture([source('甲.md')],()=>0);
	host.client=undefined;
	const result=await session.scan({census:true});
	expect(result).toMatchObject({limited:true,files:[],skipped:1});
	await expect(session.excerpts(['甲.md'])).rejects.toThrow();
	expect(read).not.toHaveBeenCalled();
});

it('取证补读 - 已发出的片段两侧 - 包含紧邻表格的表头、拒绝伪造偏移及过长段落',async()=>{
	const body=['|范围|计数|','|---|---|','|先前|2|','当前结果。','后续发生变化。','超'.repeat(481)].join('\n');
	const {sha256}=await import('../../src/utils/hash');
	const {session,host}=fixture([source('甲.md',1,await sha256(body))],()=>0);
	host.read=async()=>body;
	const page=host.client!.pageAnalysis;
	host.client!.pageAnalysis=async cursor=>{
		const data=await page(cursor);
		data.rows[0]!.startOffset=body.indexOf('当前');
		return data;
	};
	await session.scan({census:true});
	const [part]=await session.excerpts(['甲.md'],1,[body.indexOf('当前')],undefined,{maxChars:6,skipOversize:true,forReview:true});
	expect(part!.text).toEqual('当前结果。');
	expect((await session.adjacent(part!,'before'))?.text).toBe(body.slice(0,body.indexOf('当前')-1));
	const next=await session.adjacent(part!,'after');
	expect(next?.text).toBe('后续发生变化。');
	expect(await session.adjacent(next!,'after')).toBeUndefined();
	await expect(session.adjacent({...part!,text:'计数',offset:4},'after')).rejects.toThrow();
	host.read=async()=>body+'更新';
	await expect(session.adjacent(part!,'before')).rejects.toThrow();
});

it('取消扫描 - 在等一页未返回的索引请求 - 立即释放游标且迟到不再处理',async()=>{
	const {session,host}=fixture([source('甲.md')],()=>0);
	let complete!:()=>void;
	const pending=new Promise<void>(resolve=>{complete=resolve;});
	const page=vi.fn(async()=>{await pending;return {done:true,rows:[]};});
	const close=vi.fn(async()=>{});
	host.client!.pageAnalysis=page;
	host.client!.closeAnalysis=close;
	const running=session.scan({census:true});
	await vi.waitFor(()=>expect(page).toHaveBeenCalledTimes(1));
	session.cancel();
	try {
		await expect(running).rejects.toThrow();
		expect(close).toHaveBeenCalledTimes(1);
	} finally {complete();}
});

it('模板选材 - 同簇大量日期标题与一篇独特小节 - 保留可读的独特记录',async()=>{
	const sources=Array.from({length:40},(_,i)=>source('2025-10-10 星期三 日记 '+String(i).padStart(2,'0')+'.md'));
	const {session,host}=fixture(sources,()=>0);
	const page=host.client!.pageAnalysis;
	host.client!.pageAnalysis=async cursor=>{
		const data=await page(cursor);
		for (const row of data.rows) if (row.path===sources[20]!.path) row.headingPath=['迁徙观察'];
		return data;
	};
	const {buildCensus}=await import('../../src/core/knowledge-census');
	const census=buildCensus(await session.scan({census:true}),()=>now-1,now);
	expect(census.clusters[0]?.candidates.map(c=>c.path)).toEqual([sources[20]!.path]);
});

it('取证 - 猜测并未签发的起点 - 验证路径和起点后才读正文',async()=>{
	const {session,read}=fixture([source('甲.md')],()=>0);
	await session.scan({census:true});
	await expect(session.excerpts(['甲.md'],1,[20])).rejects.toThrow();
	expect(read).not.toHaveBeenCalled();
});

it('补充主题 - 仅见一个低匹配来源 - 不把孤立残差或时间窗边界算到主簇',async()=>{
	const {CensusPass}=await import('../../src/core/knowledge-census-engine');
	const input=[source('交付.md',2),source('未知.md')];
	const pass=new CensusPass(input,3,[new Float32Array([1,0,0]),new Float32Array([0,1,0])]);
	const points=[{path:'交付.md',v:[0,1,0],i:0},{path:'交付.md',v:[1,0,0],i:1},{path:'未知.md',v:[0,0,1],i:0}];
	pass.add(points.map(({path,v,i})=>({path,chunkIndex:i,vector:new Float32Array(v),startOffset:i,headingPath:[]})));
	const result=pass.finish(()=>{});
	const {buildCensus}=await import('../../src/core/knowledge-census');
	const census=buildCensus({...result,total:2,limited:false,reused:0,skipped:0,duplicates:0},
		p=>p==='未知.md'?now-1:now-30*day,now);
	expect(census).toMatchObject({unclassified:1,windows:{recent:2,previous:0}});
	expect(census.clusters).toHaveLength(2);
	expect(census.clusters[0]).toMatchObject({id:1,primaryPaths:['交付.md'],recent:1});
	expect(census.clusters[1]).toMatchObject({id:2,primaryPaths:[],recent:0});
	expect(census.links[0]).toMatchObject({overlap:1,jaccard:1,similarity:null});
	expect(census.links[0]?.pair).toBeUndefined();
});

it('时段选材 - 跨过所有近心与边缘候选 - 两期主归属均有机会核对',async()=>{
	const sources=Array.from({length:30},(_,i)=>source('部署'+String(i).padStart(2,'0')+'.md'));
	const {session,host}=fixture(sources,()=>0);
	const end=Date.now();
	host.stat=path=>({mtime:path===sources[12]!.path?end-50*day:end-day,size:100});
	const {buildCensus}=await import('../../src/core/knowledge-census');
	const census=buildCensus(await session.scan({census:true,until:end}),p=>session.sourceModified(p),end);
	const c=census.clusters[0]!;
	expect(c).toMatchObject({recent:29,previous:1});
	expect(c.candidates.some(item=>item.path===sources[12]!.path)).toBe(true);
});

it('归属复核 - 第二轮分页时来源版本变化 - 拒绝整个失效快照',async()=>{
	const sources=[source('甲.md')];
	const {session,host}=fixture(sources,()=>0);
	const open=host.client!.openAnalysis;
	let count=0;
	host.client!.openAnalysis=async selected=>{
		if (++count===2) sources[0]!.revision++;
		return open(selected);
	};
	await expect(session.scan({census:true})).rejects.toThrow();
});

it('合并前保留块数 - 单篇七块分属三个簇 - 保留全量票数、总距离和快照修改时段',async()=>{
	const {CensusPass}=await import('../../src/core/knowledge-census-engine');
	const {buildCensus}=await import('../../src/core/knowledge-census');
	const path='交叉主题.md';
	const axes=[[1,0,0],[0,1,0],[0,0,1]].map(v=>new Float32Array(v));
	const pass=new CensusPass([source(path,7)],3,axes);
	const vectors=[[4,3,0],[4,3,0],[0,1,0],[0,1,0],[0,0,1],[0,0,1],[0,0,1]];
	pass.add(vectors.map((v,i)=>({path,chunkIndex:i,startOffset:i*20,vector:new Float32Array(v),headingPath:[]})));
	const overview={...pass.finish(()=>{}),total:1,limited:false,reused:0,skipped:0,duplicates:0};
	expect(overview.census!.clusters.find(c=>c.primaryPaths.includes(path))?.id).toBe(3);
	expect(overview.census?.votes?.[0]?.members).toHaveLength(3);
	const census=buildCensus(overview,()=>now-31*day,now);
	expect(census.votes).toMatchObject([{path,period:'previous'}]);
	const members=[...census.votes![0]!.members].sort((a,b)=>a.cluster-b.cluster);
	expect(members.map(v=>[v.cluster,v.count])).toEqual([[1,2],[2,2],[3,3]]);
	expect(members[0]!.distance).toBeCloseTo(.4);
	expect(members[2]!.distance).toBe(0);
});

it('补充分组 - 56 个中心和 40 个不同方向的单例在前 - 仍能保留随后复现的小主题',async()=>{
	const {CensusPass}=await import('../../src/core/knowledge-census-engine');
	const vector=(index:number)=>{
		const coordinates=new Float32Array(98);
		coordinates[index]=1;
		return coordinates;
	};
	const basis=Array.from({length:56},(_,i)=>vector(i));
	const directions=[...Array.from({length:96},(_,i)=>i),96,96,97,97];
	const sources=directions.map((v,i)=>source((v===96?'物候':v===97?'手册-v':'材料')+i+'.md'));
	const pass=new CensusPass(sources,98,basis);
	pass.add(sources.map(({path},i)=>({path,chunkIndex:0,startOffset:0,vector:vector(directions[i]!),headingPath:[]})));
	const result=pass.finish(()=>{});
	const census=result.census!;
	expect(census.clusters.length).toBe(57);
	expect(census.clusters.at(-1)).toMatchObject({id:57,words:['物候'],primaryPaths:['物候96.md','物候97.md']});
	expect(census.clusters.every(c=>c.id<=64)).toBe(true);
	expect(census.votes?.filter(v=>v.members.length===0)).toHaveLength(42);
	expect(census.votes?.[97]?.members).toEqual([{cluster:57,count:1,distance:0}]);
	expect(census.links).toHaveLength(57*56/2);
});

it('补充主题确认后，同样落入主簇的块归入相似度更高的小簇',async()=>{
	const {CensusPass}=await import('../../src/core/knowledge-census-engine');
	const paths=['部署.md','发布.md','演练.md'];
	const pass=new CensusPass(paths.map(p=>source(p)),2,[new Float32Array([1,0])]);
	pass.add(paths.map((path,i)=>{
		const x=i===2?.56:.54;
		return {path,chunkIndex:0,startOffset:0,vector:new Float32Array([x,Math.sqrt(1-x*x)]),headingPath:[]};
	}));
	expect(pass.finish(()=>{}).census!.clusters.map(c=>c.paths.length)).toEqual([3]);
});
