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
