import { describe, expect, it } from 'vitest';
import { decidePlacement, SessionRunRegistry } from '../../src/core/session-run-registry';

describe('SessionRunRegistry', () => {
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
});
