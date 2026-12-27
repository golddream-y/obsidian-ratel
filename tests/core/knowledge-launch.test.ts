/**
 * @file tests/core/knowledge-launch.test.ts
 * @description 本地入口分流、有效授权和队列引用
 * @module tests/core/knowledge-launch
 */
import { expect, it, vi } from 'vitest';
import { sha256 } from '../../src/utils/hash';
import { knowledgeCommand, validateCitations, type KnowledgeCitation } from '../../src/core/knowledge-launch';
import { adaptStoreResponse } from '../../src/adapters/skill-request';
import { SessionRunRegistry } from '../../src/core/session-run-registry';

it('直接命令不进聊天，附带正文或附件需选择，近似命令不拦截',()=>{
	expect(knowledgeCommand(' /KNOWLEDGE-MINING ',false)).toBe('open');
	expect(knowledgeCommand('/knowledge-mining\n不要外发',false)).toBe('choose');
	expect(knowledgeCommand('/knowledge-mining',true)).toBe('choose');
	expect(knowledgeCommand('/knowledge-mining-tools',false)).toBeUndefined();
	expect(knowledgeCommand('请执行 /knowledge-mining',false)).toBeUndefined();
});

it('草稿引用和用户正文独立排队，换会话、来源编辑、权限改变或换包时拒绝带入',async()=>{
	const data='原始内容';
	const ref:KnowledgeCitation={sessionId:'a',identity:'one',markdown:'判断',sources:[{path:'a.md',version:await sha256(data)}]};
	const queue=new SessionRunRegistry();
	queue.enqueue('a','我的原稿',undefined,[ref]);
	expect(queue.peekQueue('a')?.text).toBe('我的原稿');
	const refs=queue.peekQueue('a')!.citations!;
	const read=vi.fn(async()=>data);
	const current=vi.fn(async()=>true);
	const allowed=vi.fn(()=>true);
	const guard={identity:'one',read,current,allowed};
	expect(await validateCitations(refs,'b',guard)).toBe(false);
	expect(await validateCitations(refs,'a',{...guard,identity:'two'})).toBe(false);
	allowed.mockReturnValueOnce(false);
	expect(await validateCitations(refs,'a',guard)).toBe(false);
	expect(read).not.toHaveBeenCalled();
	expect(await validateCitations(refs,'a',guard)).toBe(true);
	read.mockResolvedValueOnce('新原文');
	expect(await validateCitations(refs,'a',guard)).toBe(false);
	current.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
	expect(await validateCitations(refs,'a',guard)).toBe(false);
	expect(await validateCitations(refs,'a',{...guard,read:async()=>{throw new Error('gone');}})).toBe(false);
});

it('商店二进制响应不读取 json 或解码文本，清单仍能读取',()=>{
	const buffer=new ArrayBuffer(7);
	const response={status:200,get json(){throw new Error('not json');},get text():string{throw new Error('not text');},arrayBuffer:buffer};
	expect(adaptStoreResponse(response).arrayBuffer).toBe(buffer);
	expect(adaptStoreResponse({status:200,text:'{}',arrayBuffer:buffer}).text).toBe('{}');
});

it('队首失效只撤回受影响的引用，保留草稿、附件和其它引用供取回',()=>{
	const queue=new SessionRunRegistry();
	const a={sessionId:'a',identity:'one',markdown:'a',sources:[{path:'a.md',version:'1'}]};
	const b={...a,markdown:'b'};
	const attachments=[{fileName:'image.png',mimeType:'image/png',base64:'AA=='}];
	const item=queue.enqueue('a','原稿',attachments,[a,b]);
	queue.startRun('a','waiting',null);
	expect(queue.holdForReview('a',item.id,[b])).toBe(true);
	expect(queue.hasActiveRun('a')).toBe(false);
	expect(queue.peekQueue('a')).toMatchObject({needsReview:true,citations:[b],text:'原稿',attachments});
	expect(queue.holdForReview('a','stale',[])).toBe(false);
});

it('已认领的消息首次发送被拦下时回到原队首，后续排队内容不被覆盖',()=>{
	const queue=new SessionRunRegistry();
	const next=queue.enqueue('a','后续');
	const attachments=[{fileName:'image.png',mimeType:'image/png',base64:'AA=='}];
	const ref={sessionId:'a',identity:'one',markdown:'证据',sources:[{path:'a.md',version:'1'}]};
	queue.restoreForReview('a','我的原稿',attachments,[ref]);
	expect(queue.peekQueue('b')).toBeUndefined();
	expect(queue.shiftQueue('a')).toMatchObject({needsReview:true,citations:[ref],text:'我的原稿',attachments});
	expect(queue.peekQueue('a')).toBe(next);
});
