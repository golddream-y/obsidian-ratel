/**
 * @file tests/ui/chat/session-run-guard.test.ts
 * @description 发送路由守卫 — 目标会话有活跃 run 则入队，否则开跑
 * @module tests/ui/chat/session-run-guard
 */

import { describe, expect, it } from 'vitest';
import { routeSend, decidePlacement } from '../../../src/core/session-run-registry';

describe('send routing', () => {
	it('目标会话有活跃 run 时入队', () => {
		expect(routeSend(true)).toBe('enqueue');
		expect(routeSend(false)).toBe('start');
	});
	it('名额未满时直接跑', () => {
		expect(decidePlacement(3, 4)).toBe('running');
		expect(decidePlacement(4, 4)).toBe('waiting');
	});
});

describe('per-session compact marks', () => {
	it('tracks per-session compact marks independently', async () => {
		const { SessionRunRegistry } = await import('../../../src/core/session-run-registry');
		const r = new SessionRunRegistry();
		expect(r.hasCompacting('s1')).toBe(false);
		r.markCompacting('s1');
		r.markCompacting('s1');
		expect(r.hasCompacting('s1')).toBe(true);
		r.markCompacting('s2');
		r.unmarkCompacting('s1');
		expect(r.hasCompacting('s1')).toBe(false);
		expect(r.hasCompacting('s2')).toBe(true);
		r.unmarkCompacting('nope');
		expect(r.hasCompacting('s2')).toBe(true);
	});
});
