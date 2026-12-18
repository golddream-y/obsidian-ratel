/**
 * @file tests/skills/store/validate-skill-index.test.ts
 * @description 索引发布校验 — 空索引阻断、beta 条目放行(S-SKILL-STORE §11.3)
 * @module tests/skills/store/validate-skill-index
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = path.join(process.cwd(), 'scripts/validate-skill-index.mjs');

/** 以离线模式运行发布校验,避免测试联网。 */
function runValidator(args: string[]): ReturnType<typeof spawnSync> {
	return spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: process.cwd(),
		encoding: 'utf-8',
		timeout: 30_000,
	});
}

describe('技能索引发布校验', () => {
	it('非空 beta fixture - 离线校验通过', () => {
		const result = runValidator(['--index', 'tests/fixtures/skill-index-beta.json', '--offline']);
		expect(result.status, `${result.stderr}`).toBe(0);
		expect(result.stdout).toContain('skill index validation passed');
	});

	it('空索引 - 默认阻断发布', () => {
		const result = runValidator(['--index', 'tests/fixtures/skill-index-empty.json', '--offline']);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('索引为空');
	});

	it('空索引 - 显式 --allow-empty 才放行', () => {
		const result = runValidator([
			'--index',
			'tests/fixtures/skill-index-empty.json',
			'--offline',
			'--allow-empty',
		]);
		expect(result.status, `${result.stderr}`).toBe(0);
	});
});
