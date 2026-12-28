/**
 * @file tests/release-changelog.test.ts
 * @description 在临时目录验证 GitHub Release 的版本筛选和发布前校验。
 * @module tests/release-changelog
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const heading = '## [2.0.0] - 2026-12-29\n';
const current = heading + '\n### Added\n\n- **新增。** [说明](https://example.org)\n\n### Fixed\n\n- 修复。\n\n';
const history = '## [1.7.0] - 2026-12-20\n\n- 旧版内容。\n';

function extract(changelog: string, tag = '2.0.0') {
	const cwd = mkdtempSync(join(tmpdir(), 'release-changelog-'));
	try {
		writeFileSync(join(cwd, 'manifest.json'), JSON.stringify({ version: '2.0.0' }));
		writeFileSync(join(cwd, 'CHANGELOG.md'), changelog);
		return spawnSync(process.execPath, [resolve('scripts/release-changelog.mjs'), tag], { cwd, encoding: 'utf8' });
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
}

it('生成发版说明 - 多个版本 - 仅输出目标版本的标题和完整原文', () => {
	const result = extract('# 更新日志\n\n## [Unreleased]\n\n' + current + history);
	expect(result.status, result.stderr).toBe(0);
	expect(result.stdout).toBe(current);
});

it.each(['```', '~~~'])('生成发版说明 - %s 围栏内有二级标题 - 保留示例、后文和原始换行', fence => {
	const other = fence === '~~~' ? '```' : '~~~';
	const example = [`  ${fence}md`, other, '## 示例', `${fence}  `, '- 后文。  ', ''].join('\r\n');
	const result = extract(current + example + history);
	expect(result.status, result.stderr).toBe(0);
	expect(result.stdout).toBe(current + example);
});

it.each([
	['标签与清单不符', current + history, '1.7.0', 'manifest.json'],
	['缺少本版', history, '2.0.0', 'CHANGELOG.md'],
	['本版标题只在代码示例里', '~~~md\n' + current + '~~~\n' + history, '2.0.0', 'CHANGELOG.md'],
	['本版重复', current + current, '2.0.0', 'CHANGELOG.md'],
	['本版空白', heading + '\n  \n' + history, '2.0.0', '正文'],
	['仅有分类标题', heading + '\n### Added\n', '2.0.0', '正文'],
	['围栏未闭合', current + '````md\n```\n' + history, '2.0.0', '围栏'],
])('生成发版说明 - %s - 失败且不输出正文', (_, changelog, tag, error) => {
	const result = extract(changelog, tag);
	expect(result.status).toBe(1);
	expect(result.stdout).toBe('');
	expect(result.stderr).toContain(error);
});
