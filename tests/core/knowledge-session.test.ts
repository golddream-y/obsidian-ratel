// @vitest-environment jsdom
/**
 * @file tests/core/knowledge-session.test.ts
 * @description 梳理任务的访问、失效、模型及证据约束
 * @module tests/core/knowledge-session
 */
import { it, expect, vi } from 'vitest';
import { KnowledgeSession, type MiningHost } from '../../src/core/knowledge-session';
import { analyzeEvidence, type Excerpt } from '../../src/core/knowledge-evidence';
import { sha256 } from '../../src/utils/hash';
import { KnowledgeEngine } from '../../src/core/knowledge-mining';

const text = '我没有提出提前核验，只负责试行。';
const quote: Excerpt = { path:'private/file.md', text, offset:0, line:0 };
const output = JSON.stringify({facts:[{source:1,quote:text,action:'试行',mode:'记录'}]});
it('调用模型 - 独立证据 - 仅发送匿名片段，工具、截断和伪造均拒绝',async()=>{
	const chat = vi.fn(async function* (){yield {text:output,finishReason:'stop' as const};});
	const signal = new AbortController().signal;
	expect((await analyzeEvidence({chat},[quote],signal,8000)).length).toBe(1);
	expect(JSON.stringify(chat.mock.calls)).not.toContain(quote.path);
	expect(JSON.stringify(chat.mock.calls)).not.toContain('"tools"');
	for (const bad of [output.replace('试行。','实施。'),output.replace('1','7'),'[]']) {
		await expect(analyzeEvidence({async *chat(){yield {text:bad,finishReason:'stop'};}},[quote],signal,8000)).rejects.toThrow();
	}
	for (const finishReason of ['tool_calls','length','content_filter'] as const) {
		await expect(analyzeEvidence({async *chat(){yield {text:output,finishReason};}},[quote],signal,8000)).rejects.toThrow();
	}
});
async function fixture() {
	const engine = new KnowledgeEngine();
	const records = await Promise.all(['a.md','b.md','z.md'].map(async path=>({
		path, inputHash:await sha256(path+text),chunkCount:1,revision:1,state:'present' as const,
	})));
	const read=vi.fn(async (path:string)=>path+text);
	const accepted = new Set(['a.md','b.md']);
	const openAnalysis=vi.fn(async ()=>'c');
	const closeAnalysis=vi.fn(async ()=>{});
	const host: MiningHost = {
		identity:'v',dimensions:2,files:()=>records.map(r=>r.path),allowed:p=>accepted.has(p),read,
		current:()=>true, stat:()=>({mtime:10,size:50}),busy:()=>false,
		client:{listAnalyzable:async()=>records,openAnalysis,closeAnalysis,pageAnalysis: async()=>({
			done:true,rows: records.slice(0,2).map(m=>({path:m.path,vector:new Float32Array([1,0]),chunkIndex:0,startOffset:0,headingPath:[]})),
		})},
		worker:{
			prepare:async (...args)=>engine.prepare(...args),
			add:async rows=>engine.add(rows),discover:()=>engine.discover(),dispose:()=>{},
		},
	};
	return {host,accepted,read,openAnalysis,closeAnalysis};
}
it('梳理 - 默认只读向量 - 已排除来源不取页，重复扫描不再取页',async()=>{
	const {host,read,openAnalysis,closeAnalysis}=await fixture();
	const s = new KnowledgeSession(host);
	const first=await s.scan({});
	expect(first.files.length).toBe(2);
	expect(JSON.stringify(openAnalysis.mock.calls)).not.toContain('z.md');
	expect(read).not.toHaveBeenCalled();
	expect((await s.scan({})).reused).toBe(2);
	expect(openAnalysis).toHaveBeenCalledTimes(1);
	expect(closeAnalysis).toHaveBeenCalledTimes(1);
});
it('打开依据 - 内容更改或撤权 - 不得按旧偏移返回内容',async()=>{
	const {host,accepted,read}=await fixture();
	const s = new KnowledgeSession(host);
	await s.scan({});
	expect((await s.excerpts(['a.md']))[0]!.text).toContain(text);
	read.mockResolvedValue('新正文');
	await expect(s.excerpts(['a.md'])).rejects.toThrow();
	accepted.clear();
	await expect(s.excerpts(['b.md'])).rejects.toThrow();
	expect(read).toHaveBeenCalledTimes(2);
});
it('中途停止 - 取页迟到 - 关闭游标且不发布',async()=>{
	const {host,closeAnalysis}=await fixture();
	const s = new KnowledgeSession(host);
	const page=host.client!.pageAnalysis;
	host.client!.pageAnalysis=async c=>{s.cancel();return page(c);};
	await expect(s.scan({})).rejects.toThrow();
	expect(closeAnalysis).toHaveBeenCalled();
});
it('缺少可信向量 - 限定目录 - 仅手动查看授权材料',async()=>{
	const {host,read}=await fixture();
	host.client=undefined;
	const s=new KnowledgeSession(host);
	expect((await s.scan({folder:'no'})).files).toHaveLength(0);
	const result=await s.scan({});
	expect(result.limited).toBe(true);
	expect(result.files).toHaveLength(2);
	expect(read).not.toHaveBeenCalled();
});
it('核对引文 - 小数和多动作 - 数字不得断开，否定不能跨分句传播',async()=>{
	const run=(body:string,phrase:string,action:string)=>analyzeEvidence({async *chat(){
		yield {text:JSON.stringify({facts:[{source:1,quote:phrase,action,mode:'记录'}]}),finishReason:'stop'};
	}},[{...quote,text:body}],new AbortController().signal,8000);
	await expect(run('预计 1.5 次将被退回。','5 次将被退回。','退回')).rejects.toThrow();
	expect((await run(text,text,'试行'))[0]?.mode).toBe('记录');
	expect((await run(text,text,'提出'))[0]?.mode).toBe('否定');
});
it('恢复扫描 - 首次只有标题，索引随后完成 - 重扫恢复向量',async()=>{
	const {host}=await fixture();
	const old=host.client;
	host.client=undefined;
	const s=new KnowledgeSession(host);
	expect((await s.scan({})).limited).toBe(true);
	host.client=old;
	expect((await s.scan({})).limited).toBe(false);
	host.client!.listAnalyzable=async()=>[];
	expect((await s.scan({})).limited).toBe(true);
});

it('对照长中文笔记时为每个来源留出空间，并忽略范围外的变更',async()=>{
	const {host}=await fixture();
	const body='在同一条件下，我们先检查输入再提交结果。\n'.repeat(40);
	const session=new KnowledgeSession({...host,client:undefined,read:async()=>body});
	await session.scan({});
	expect(session.includes('z.md')).toBe(false);
	expect(session.includes('a.md')).toBe(true);
	const parts=await session.excerpts(['a.md','b.md']);
	const {requestSize}=await import('../../src/core/knowledge-evidence');
	expect(parts).toHaveLength(2);
	expect(requestSize(parts)).toBeLessThanOrEqual(4000);
});

it('本地扫描 - 两万篇笔记 - 内容去重后稳定抽样，未抽中、缺索引和副本分开计数',async()=>{
	const {host}=await fixture();
	const records=Array.from({length:20_000},(_,i)=>({path:String(i)+'.md',revision:1,chunkCount:1,inputHash:String(i)}));
	records.push({...records[0]!,path:'副本.md'});
	host.dimensions=512;
	host.files=()=>[...records.map(r=>r.path),'无索引.md'];
	host.allowed=()=>true;
	host.client!.listAnalyzable=async()=>[...records];
	const seen:string[][]=[];
	host.worker.prepare=async(_id,arr)=>{seen.push(arr.map(f=>f.inputHash));return [];};
	host.worker.discover=async()=>({topics:[],links:[],files:seen.at(-1)!.map(hash=>({path:hash+'.md',offsets:[0]}))});
	const session=new KnowledgeSession(host);
	const result=await session.scan({});
	expect(result.files).toHaveLength(14336);
	expect(result).toMatchObject({total:20002,duplicates:1,skipped:1,sampledOut:5664,reused:14336});
	records.reverse();
	await session.scan({});
	expect(seen[0]).toEqual(seen[1]);
});

it('批内同一文件的多次引用只复算一次正文，下一次复核必须重新读取',async()=>{
	const {host,read}=await fixture();
	const session=new KnowledgeSession(host);
	await session.scan({});
	const parts=[{path:'a.md',offset:0,text:'a.md',line:0},{path:'a.md',offset:4,text,line:0}];
	await session.verifyExcerpts(parts);
	expect(read).toHaveBeenCalledTimes(1);
	await expect(session.verifyExcerpts([parts[0]!,{...parts[1]!,text:'其他文字'}])).rejects.toThrow();
	expect(read).toHaveBeenCalledTimes(2);
});
