/**
 * @file tests/ui/settings/chat-profile-model-cost.test.ts
 * @description 模型下拉的成本展示 — 小单价不显示成 0、缺一侧不凑数、无单价只显示模型名
 * @module tests/ui/settings/chat-profile-model-cost
 */

import { describe, it, expect } from 'vitest';
import {
	modelOptionLabel,
	usdUnitPrice,
} from '../../../src/ui/settings/chat-profiles-render';

describe('usdUnitPrice', () => {
	it('小单价 - 保留三位有效小数 - 不显示成 0', () => {
		expect(usdUnitPrice(0.003)).toBe('0.003');
		expect(usdUnitPrice(0.14)).toBe('0.14');
	});

	it('负数或非数字 - 视为缺失', () => {
		expect(usdUnitPrice(-1)).toBeNull();
		expect(usdUnitPrice(Number.NaN)).toBeNull();
		expect(usdUnitPrice(undefined)).toBeNull();
	});
});

describe('modelOptionLabel', () => {
	it('输入与输出都有 - 模型名后附两侧单价', () => {
		expect(modelOptionLabel('m1', { input: 0.14, output: 0.28 })).toBe(
			'm1 · 输入 $0.14 / 输出 $0.28',
		);
	});

	it('只有一侧单价 - 原样返回模型名 - 不把未知价格显示成 0', () => {
		expect(modelOptionLabel('m1', { input: 0.14, output: Number.NaN })).toBe('m1');
	});

	it('名单没给单价 - 原样返回模型名', () => {
		expect(modelOptionLabel('m1', undefined)).toBe('m1');
	});
});
