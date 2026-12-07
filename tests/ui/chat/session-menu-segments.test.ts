/**
 * @file tests/ui/chat/session-menu-segments.test.ts
 * @description 会话下拉菜单分段 — 进行中优先、无终态徽
 */
import { describe, expect, it } from 'vitest';
import { sortSessionRows } from '../../../src/ui/chat/session/session-row-model';

describe('session menu segments', () => {
	it('puts active sessions first and hides terminal badges', () => {
		const rows = sortSessionRows([
			{ id: 'a', status: 'done', queueCount: 0 },
			{ id: 'b', status: 'running', queueCount: 2 },
			{ id: 'c', status: 'idle', queueCount: 0 },
		]);
		expect(rows.map((r) => r.id)).toEqual(['b', 'a', 'c']);
		expect(rows.find((r) => r.id === 'a')?.badge).toBeNull();
		expect(rows.find((r) => r.id === 'b')?.badge).toEqual({ kind: 'running', queueCount: 2 });
	});
});
