// @vitest-environment jsdom
/**
 * @file tests/core/knowledge-actions.test.ts
 * @description 用户确认、纠正和重读期间的权限竞争场景
 * @module tests/core/knowledge-actions
 */
import { expect,it,vi } from 'vitest';
import { KnowledgeController } from '../../src/ui/knowledge/controller';
import { KnowledgeEngine } from '../../src/core/knowledge-mining';
import type { MiningHost } from '../../src/core/knowledge-session';

function fixture() {
	const engine=new KnowledgeEngine();
	const notes=new Map([['a.md','我把检查提前到排期前。'],['b.md','先核验证照，再定开业日期。']]);
	const saved=new Map<string,string>();
	const allow=new Set(notes.keys());
	const host:MiningHost={
		identity:'local',dimensions:512,files:()=>Array.from(notes.keys()),
		allowed:p=>allow.has(p),stat:()=>({mtime:1,size:10}),read:async p=>notes.get(p)!,
		current:()=>true,busy:()=>false,worker:{prepare:async(...a)=>engine.prepare(...a),add:async r=>engine.add(r),discover:()=>engine.discover(),dispose:()=>{}},
	};
	const chat=vi.fn(async function*(){yield {text:'{"facts":[]}',finishReason:'stop' as const};});
	const insert=vi.fn();
	const actions=new KnowledgeController({
		host:()=>host,
		check:async()=>true,
		model:()=>({label:'Test',context:8000,client:{chat}}),
		open:async()=>{},save:async()=>{},insert,
		decisions:{
			read:async key=>saved.get(key)??'',
			write:async (key,text)=>{saved.set(key,text);},
			clear:async()=>{saved.clear();},
		},
	});
	return {actions,chat,notes,insert,allow};
}
it('对照 - 用户纠正后再次查看 - 不自动发给模型，纠正仅绑定原始证据',async()=>{
	const {actions,chat,notes}=fixture();
	await actions.scan({},()=>{});
	const parts=await actions.compare(['a.md','b.md']);
	expect(parts.excerpts).toHaveLength(2);
	await actions.remember('只负责试行');
	expect((await actions.compare(['b.md','a.md'])).decision).toBe('只负责试行');
	expect(chat).not.toHaveBeenCalled();
	await actions.analyze();
	expect(chat).toHaveBeenCalledOnce();
	expect(JSON.stringify(chat.mock.calls)).not.toContain('只负责试行');
	notes.set('a.md','内容已修改。');
	await expect(actions.analyze()).rejects.toThrow();
	expect(chat).toHaveBeenCalledOnce();
});
it('使用 - 撤回任一来源 - 不写入草稿和模型',async()=>{
	const {actions,chat,allow,insert}=fixture();
	await actions.scan({},()=>{});
	await actions.compare(['a.md','b.md']);
	allow.delete('a.md');
	await expect(actions.insert!('text')).rejects.toThrow();
	await expect(actions.analyze()).rejects.toThrow();
	expect(chat).not.toHaveBeenCalled();
	expect(insert).not.toHaveBeenCalled();
});
it('取消 - 拒绝旧请求 - 不把过期的对照带入新任务',async()=>{
	const {actions,insert}=fixture();
	await actions.scan({},()=>{});
	const late=actions.compare(['a.md']);
	actions.cancel();
	await expect(late).rejects.toThrow();
	await expect(actions.insert!('foo')).rejects.toThrow();
	expect(insert).not.toHaveBeenCalled();
});
