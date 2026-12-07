// tests/ui/chat/session-switch-resubscribe.test.ts
import { describe, expect, it } from 'vitest';
import { SessionRunRegistry } from '../../../src/core/session-run-registry';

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
