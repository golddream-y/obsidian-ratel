import { describe, expect, it } from 'vitest';
import { decidePlacement, SessionRunRegistry } from '../../src/core/session-run-registry';

describe('SessionRunRegistry', () => {
	it('首条消息等待名额 - 切回已落盘会话 - 临时会话仍可调度和取回失效原稿', () => {
		const registry = new SessionRunRegistry();
		const saved = [{ id: 'a', title: '已有会话', createdAt: 1, updatedAt: 2 }];
		registry.startRun('a', 'running', new AbortController());
		const ref = { sessionId: 'b', identity: 'v1', markdown: '待核引用', sources: [{path: 'n.md', version: '1'}] };
		const item = registry.enqueue('b', '未发原稿', undefined, [ref]);
		registry.startRun('b', decidePlacement(registry.runningCount(), 1), null);
		registry.finishRun('a', 'done');
		const entries = registry.withPendingSessions(saved);
		expect(entries.filter(e => registry.get(e.id).status === 'waiting').map(e => e.id)).toEqual(['b']);
		expect(saved).toHaveLength(1);
		expect(JSON.stringify(entries)).not.toMatch(/未发原稿|待核引用/);
		expect(registry.holdForReview('b', item.id, [])).toBe(true);
		expect(registry.withPendingSessions(saved).map(e => e.id)).toContain('b');
		expect(registry.pendingSession('b')).toMatchObject({id: 'b', title: ''});
		expect(registry.removeQueuedMessage('b', item.id)).toMatchObject({text: '未发原稿', needsReview: true});
		expect(registry.pendingSession('b')).toBeUndefined();
		expect(registry.withPendingSessions(saved)).toEqual(saved);
	});
	it('首条消息晋升 - 队首已移除到会话落盘之间 - 临时入口不中断且落盘后不重复', () => {
		const registry = new SessionRunRegistry();
		registry.startRun('b', 'running', new AbortController());
		expect(registry.withPendingSessions([]).map(e => e.id)).toEqual(['b']);
		const saved = [{id: 'b', title: '已落盘', createdAt: 1, updatedAt: 2}];
		expect(registry.withPendingSessions(saved)).toEqual(saved);
		registry.finishRun('b', 'done');
		expect(registry.withPendingSessions([])).toEqual([]);
		expect(registry.pendingSession('unknown')).toBeUndefined();
		expect(registry.size).toBe(1);
	});
	it('enqueues while active and shifts FIFO', () => {
		const r = new SessionRunRegistry();
		const ac = new AbortController();
		r.startRun('s1', 'running', ac);
		r.enqueue('s1', 'first');
		r.enqueue('s1', 'second');
		expect(r.shiftQueue('s1')?.text).toBe('first');
		expect(r.shiftQueue('s1')?.text).toBe('second');
		expect(r.shiftQueue('s1')).toBeUndefined();
	});
	it('abort returns false when idle and clears nothing', () => {
		const r = new SessionRunRegistry();
		expect(r.abort('s9')).toBe(false);
		expect(r.clearQueue('s9')).toBe(0);
	});
	it('finishRun sets failLatch on failed and resets on stopped', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'failed');
		expect(r.get('s1').failLatch).toBe(true);
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'stopped');
		expect(r.get('s1').failLatch).toBe(false);
		expect(r.get('s1').queue).toEqual([]);
	});
	it('counts exclude a session', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.startRun('s2', 'running', new AbortController());
		r.enqueue('s2', 'x');
		expect(r.runningCount()).toBe(2);
		expect(r.runningCount('s1')).toBe(1);
		expect(r.queuedCount('s2')).toBe(0);
		expect(r.queuedCount()).toBe(1);
	});
	it('decidePlacement caps at max', () => {
		expect(decidePlacement(3, 4)).toBe('running');
		expect(decidePlacement(4, 4)).toBe('waiting');
	});
	it('waiting runs hold no controller but are abortable', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'waiting', null);
		expect(r.hasActiveRun('s1')).toBe(true);
		expect(r.abort('s1')).toBe(true);
	});
	it('isRunTokenCurrent 仅当前存活 run 的令牌为真', () => {
		const r = new SessionRunRegistry();
		expect(r.isRunTokenCurrent('unknown', 'r1')).toBe(false);
		const id = r.startRun('s1', 'running', new AbortController());
		expect(r.isRunTokenCurrent('s1', id)).toBe(true);
		expect(r.isRunTokenCurrent('s1', 'r999')).toBe(false);
		r.finishRun('s1', 'done');
		expect(r.isRunTokenCurrent('s1', id)).toBe(false);
	});
	it('abort-after-finish 返回 false', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'done');
		expect(r.abort('s1')).toBe(false);
	});
	it('stale runId 的 finish 是 no-op（状态/队列/锁存全不变）', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.enqueue('s1', 'keep');
		r.finishRun('s1', 'failed');
		const before = r.get('s1');
		r.finishRun('s1', 'done', 'r-stale');
		const after = r.get('s1');
		expect(after.runId).toBe(before.runId);
		expect(after.status).toBe('failed');
		expect(after.failLatch).toBe(true);
		expect(after.queue.map((m) => m.text)).toEqual(['keep']);
	});
	it('同 runId double-finish 允许覆盖', () => {
		const r = new SessionRunRegistry();
		const id = r.startRun('s1', 'running', new AbortController());
		r.finishRun('s1', 'done', id);
		expect(r.get('s1').status).toBe('done');
		r.finishRun('s1', 'failed', id);
		expect(r.get('s1').status).toBe('failed');
		expect(r.get('s1').failLatch).toBe(true);
	});
	it('只读探测未知会话不使 registry 增长', () => {
		const r = new SessionRunRegistry();
		expect(r.size).toBe(0);
		expect(r.hasActiveRun('ghost')).toBe(false);
		expect(r.isRunTokenCurrent('ghost', 'r1')).toBe(false);
		expect(r.abort('ghost')).toBe(false);
		expect(r.size).toBe(0);
		expect(r.runningCount()).toBe(0);
		expect(r.queuedCount()).toBe(0);
	});
	it('failed→done 保留 failLatch 且保留队列', () => {
		const r = new SessionRunRegistry();
		r.startRun('s1', 'running', new AbortController());
		r.enqueue('s1', 'pending');
		r.finishRun('s1', 'failed');
		r.finishRun('s1', 'done');
		expect(r.get('s1').status).toBe('done');
		expect(r.get('s1').failLatch).toBe(true);
		expect(r.get('s1').queue.map((m) => m.text)).toEqual(['pending']);
	});
	it('double-startRun 采用 latest-wins，前 controller 不自动 abort', () => {
		const r = new SessionRunRegistry();
		const ac1 = new AbortController();
		const id1 = r.startRun('s1', 'running', ac1);
		const id2 = r.startRun('s1', 'running', new AbortController());
		expect(id2).not.toBe(id1);
		expect(ac1.signal.aborted).toBe(false);
		expect(r.isRunTokenCurrent('s1', id1)).toBe(false);
		expect(r.isRunTokenCurrent('s1', id2)).toBe(true);
	});
	it('peekQueue 只窥视不移除', () => {
		const r = new SessionRunRegistry();
		expect(r.peekQueue('ghost')).toBeUndefined();
		r.enqueue('s1', 'first');
		r.enqueue('s1', 'second');
		expect(r.peekQueue('s1')?.text).toBe('first');
		expect(r.peekQueue('s1')?.text).toBe('first');
		expect(r.shiftQueue('s1')?.text).toBe('first');
		expect(r.peekQueue('s1')?.text).toBe('second');
	});
	it('removeQueuedMessage 只删指定条目，不存在返回 undefined', () => {
		const r = new SessionRunRegistry();
		expect(r.removeQueuedMessage('s1', 'q-nope')).toBeUndefined();
		const a = r.enqueue('s1', 'a');
		const b = r.enqueue('s1', 'b');
		const c = r.enqueue('s1', 'c');
		expect(r.removeQueuedMessage('s1', 'q-nope')).toBeUndefined();
		expect(r.removeQueuedMessage('s1', b.id)?.text).toBe('b');
		expect(r.get('s1').queue.map((m) => m.id)).toEqual([a.id, c.id]);
		expect(r.removeQueuedMessage('s1', b.id)).toBeUndefined();
	});
	it('压缩标记按会话独立，未标记返回 false', () => {
		const r = new SessionRunRegistry();
		expect(r.hasCompacting('s1')).toBe(false);
		r.markCompacting('s1');
		expect(r.hasCompacting('s1')).toBe(true);
		expect(r.hasCompacting('s2')).toBe(false);
		r.unmarkCompacting('s1');
		expect(r.hasCompacting('s1')).toBe(false);
	});
});
