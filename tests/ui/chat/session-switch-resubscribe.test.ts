// tests/ui/chat/session-switch-resubscribe.test.ts
import { describe, expect, it } from 'vitest';
import { SessionRunRegistry } from '../../../src/core/session-run-registry';
import { hydrateSessionMessages } from '../../../src/ui/chat/message-stream/hydrate-session-messages';
import { appendToolCall, attachToolResult, appendText } from '../../../src/ui/chat/message-stream/segment-appender';
import type { Message } from '../../../src/ui/chat/message-stream/types';

describe('background buffering', () => {
	it('buffers events while away and replays in order', () => {
		const r = new SessionRunRegistry();
		const ac = new AbortController();
		r.startRun('s1', 'running', ac);
		r.bufferEvent('s1', { type: 'message.delta', payload: { text: 'a' } } as never);
		r.bufferEvent('s1', { type: 'message.delta', payload: { text: 'b' } } as never);
		expect(r.drainBufferedEvents('s1').map((e) => (e as { payload: { text: string } }).payload.text)).toEqual(['a', 'b']);
		expect(r.drainBufferedEvents('s1')).toEqual([]);
	});
	it('notifies drain only when fully drained without failure', () => {		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'failed');
		expect(r.shouldNotifyDrain('s1')).toBe(false);
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'done');
		expect(r.shouldNotifyDrain('s1')).toBe(true);
	});
	it('buffered events do not block drain notification once finished', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.bufferEvent('s1', { type: 'message.delta', payload: { text: 'a' } } as never);
		r.bufferEvent('s1', { type: 'message.delta', payload: { text: 'b' } } as never);
		r.finishRun('s1', 'done');
		// 缓冲≠未完成：后台终局时缓冲必然非空，不得因此抑制 Notice。
		expect(r.shouldNotifyDrain('s1')).toBe(true);
	});
	it('abortAll stops every active run', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.startRun('s2', 'waiting', null);
		expect(r.abortAll().sort()).toEqual(['s1', 's2']);
		expect(r.hasActiveRun('s1')).toBe(false);
	});
});

function runningTurn() {
	const am: Message = { id: 'live', role: 'assistant', segments: [] };
	const user: Message = { id: 'current', role: 'user', segments: [{ type: 'text', text: '分析' }] };
	for (let i = 0; i < 25; i++) {
		appendToolCall(am, { name: 'read_evidence', displayName: 'read_evidence', args: { i }, status: 'calling', startAt: i });
		if (i < 24) attachToolResult(am, 'read_evidence', i);
	}
	return { am, user, priorUsers: 0 };
}

describe('切回运行中的会话', () => {
	it('恢复步骤 - 无后台事件时切回 - 继续接收同一轮工具结果和正文', async () => {
		const live = runningTurn();
		const raw = [{ role: 'user' as const, content: '分析' }];
		const ui = await hydrateSessionMessages(raw, undefined, 'a', { live });
		expect(ui.at(-1)).toBe(live.am);
		attachToolResult(live.am, 'read_evidence', 24);
		appendText(live.am, '完成');
		expect(ui.at(-1)?.segments).toHaveLength(26);
		const again = await hydrateSessionMessages(raw, undefined, 'a', { live });
		expect(again.at(-1)?.segments).toEqual(ui.at(-1)?.segments);
		expect(again).toHaveLength(2);
	});
	it('恢复步骤 - 存在部分落盘记录 - 不重复追加已保存的助手消息', async () => {
		const live = runningTurn();
		const ui = await hydrateSessionMessages([
			{ role: 'user', content: '分析' }, { role: 'assistant', content: '部分结果' },
		], undefined, 'a', { live });
		expect(ui).toEqual([live.user, live.am]);
	});
	it('恢复步骤 - 当前用户句还未写入 - 保留上一轮同名提问的回答', async () => {
		const live = { ...runningTurn(), priorUsers: 1 };
		const ui = await hydrateSessionMessages([
			{ role: 'user', content: '分析' }, { role: 'assistant', content: '上一轮' },
		], undefined, 'a', { live });
		expect(ui[1]?.segments).toEqual([{ type: 'text', text: '上一轮' }]);
		expect(ui.slice(2)).toEqual([live.user, live.am]);
	});
});
