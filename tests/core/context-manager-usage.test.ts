/**
 * @file tests/core/context-manager-usage.test.ts
 * @description ContextManager.getContextUsage() — 上下文使用率计算单测
 * @module tests/core/context-manager-usage
 * @depends core/context-manager
 */

import { describe, it, expect } from 'vitest';
import { ContextManager } from '../../src/core/context-manager';
import type { Persistence, Session } from '../../src/ports/persistence';

function createMockPersistence(sessions: Map<string, Session> = new Map()): Persistence {
	return {
		sessions: {
			get: async (id: string) => sessions.get(id) ?? null,
			upsert: async (session: Session) => { sessions.set(session.id, session); },
			list: async () => Array.from(sessions.values()),
			delete: async (id: string) => { sessions.delete(id); },
		},
		notes: {
			get: async () => null,
			upsert: async () => {},
			listByPath: async () => [],
			delete: async () => {},
		},
		hooks: {
			append: async () => {},
			list: async () => [],
		},
		getLastSessionId: async () => null,
		setLastSessionId: async () => {},
		listSessionIndex: async () => [],
	};
}

describe('ContextManager.getContextUsage', () => {
	it('空会话 - usedTokens 仅含系统提示,percentage 按 maxTokens 计算', async () => {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		await ctx.load('s1');
		const usage = ctx.getContextUsage(32000);
		expect(usage.maxTokens).toBe(32000);
		expect(usage.usedTokens).toBeGreaterThan(0);
		expect(usage.percentage).toBe(Math.round((usage.usedTokens / 32000) * 100));
	});

	it('maxTokens=0 - percentage 防除零返回 0', async () => {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		await ctx.load('s1');
		const usage = ctx.getContextUsage(0);
		expect(usage.percentage).toBe(0);
	});

	it('历史消息累积 - usedTokens 随消息增加而增加', async () => {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		await ctx.load('s1');
		const before = ctx.getContextUsage(32000).usedTokens;
		ctx.addUserMessage('A'.repeat(400));
		const after = ctx.getContextUsage(32000).usedTokens;
		expect(after).toBeGreaterThan(before);
	});

	it('attachmentTokens 透传 - 加在 usedTokens 外,percentage 含附件', async () => {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		await ctx.load('s1');
		const usage = ctx.getContextUsage(32000, 374);
		expect(usage.attachmentTokens).toBe(374);
		// percentage = (used + attachment) / max * 100
		expect(usage.percentage).toBe(Math.round(((usage.usedTokens + 374) / 32000) * 100));
	});

	it('rag 意图 - usedTokens 包含 RAG 系统提示(比 direct 长)', async () => {
		const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
		await ctx.load('s1');
		const direct = ctx.getContextUsage(32000, 0, 'direct').usedTokens;
		const rag = ctx.getContextUsage(32000, 0, 'rag').usedTokens;
		expect(rag).toBeGreaterThan(direct);
	});

	it('getContextUsage - 中文文本 - 用 estimateTokens 而非 length/4', async () => {
		// 修复:比较中文与 ASCII，抵消新增用户发送时间戳的固定开销。
		const chinese = new ContextManager(createMockPersistence(), undefined, 8000);
		const ascii = new ContextManager(createMockPersistence(), undefined, 8000);
		await chinese.load('cjk');
		await ascii.load('ascii');
		chinese.addUserMessage('你好世界测试');
		ascii.addUserMessage('abcdefgh');
		expect(chinese.getContextUsage(1000, 0, 'direct').usedTokens
			- ascii.getContextUsage(1000, 0, 'direct').usedTokens).toBe(2);
	});
});

it('旧会话 - 多条相同推理的写入工具 - 运行时合并，空闲按下一轮估算且不修改原文', async () => {
	const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
	await ctx.load('legacy-group');
	ctx.addUserMessage('测试');
	for (const id of ['1','2','3','4']) {
		ctx.addAssistantToolCall({ id, name:'write_note',args:{path:'test.md',content:'文'.repeat(9000)} }, '', 'r'.repeat(40000));
		ctx.addToolResult(id, 'ok');
	}
	const original = structuredClone(ctx.getTranscript());
	expect(ctx.toMessages().filter(m => m.reasoning)).toHaveLength(1);
	expect(ctx.getContextUsage(200000).usedTokens).toBeLessThan(1000);
	expect(ctx.tokenCount()).toBe(ctx.getContextUsage(200000).usedTokens);
	const continued = ctx.toMessages('direct',{role:'user',content:'继续'});
	expect(continued.some(m=>m.reasoning)).toBe(false);
	expect(continued.filter(m=>m.role === 'assistant' && m.toolBatchId)).toHaveLength(4);
	expect(ctx.getTranscript()).toEqual(original);
});

it('切换小窗口后按照下一轮边界裁掉过长的旧提问', async () => {
	const ctx = new ContextManager(createMockPersistence(), undefined, 2600);
	await ctx.load('old-large-user');
	ctx.addUserMessage('long'.repeat(4100));
	ctx.addAssistantMessage('ok');
	expect(ctx.tokenCount()).toBeLessThan(1000);
	expect(ctx.getTranscript()[0]?.content).toHaveLength(16400);
});

it('历史池先超限也保留技能启停指令，由最终请求核对预算', async () => {
	const ctx = new ContextManager(createMockPersistence(), undefined, 120);
	await ctx.load('trim-skill');
	ctx.addUserMessage('之前');
	ctx.appendSkillInstructions('demo', '规则'.repeat(300));
	ctx.addAssistantMessage('内容'.repeat(300));
	ctx.addUserMessage('现在');
	expect(ctx.toMessages().some(m => m.content.includes('[skill:demo]'))).toBe(true);
	expect(ctx.toMessages().some(m => m.content.includes('内容'.repeat(300)))).toBe(false);
});

it('空闲估值不含旧失败参数原文、检索和临时技能目录', async () => {
	const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
	await ctx.load('legacy-bad');
	ctx.addUserMessage('测试');
	ctx.addAssistantToolCall({ id:'bad', name:'apply_patch',args:{raw:'x'.repeat(32000)} }, '');
	ctx.addToolResult('bad', 'Error: 无效参数');
	const idle = ctx.tokenCount();
	expect(idle).toBeLessThan(1000);
	ctx.setSkillsContext('y'.repeat(8000), '');
	ctx.addSearchResults([{path:'a.md',content:'z'.repeat(8000)}]);
	expect(ctx.tokenCount()).toBe(idle);
	expect(ctx.toMessages().some(m => m.content.includes('z'.repeat(100)))).toBe(true);
});

it('同批工具中途激活技能，保存一次推理并保留技能指令', async () => {
	const ctx = new ContextManager(createMockPersistence(), undefined, 8000);
	await ctx.load('batch-skill');
	ctx.addUserMessage('测试');
	ctx.addAssistantToolCall({ id:'a', name:'read_note',args:{} }, '', '分析', false, 'step1');
	ctx.addToolResult('a', 'ok');
	ctx.appendSkillInstructions('demo', '规则');
	ctx.addAssistantToolCall({ id:'b', name:'activate_skill',args:{} }, '', '分析', false, 'step1');
	ctx.addToolResult('b', 'ok');
	expect(ctx.getTranscript().filter(m=>m.reasoning)).toHaveLength(1);
	expect(ctx.toMessages().some(m=>m.content.includes('[skill:demo]'))).toBe(true);
});

it('估算 - 包含工具定义和图片引用 - 不持久化图像正文', async () => {
	const tools = [{ name: 'sample', description: 'x'.repeat(12000), parameters: {} }];
	const ctx = new ContextManager(createMockPersistence(), {getOverrides:()=>({}), getTools:()=>tools}, 8000);
	await ctx.load('estimate-img');
	ctx.addUserMessage('图片',[{id:'image',mimeType:'image/png',base64:'unused',estimatedTokens:1500}]);
	expect(ctx.tokenCount()).toBeGreaterThan(4500);
	expect(ctx.getTranscript()[0]?.attachments?.[0]).toEqual({id:'image',mimeType:'image/png',estimatedTokens:1500});
});
