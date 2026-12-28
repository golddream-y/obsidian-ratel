/** 官方下载必须保留技能目录结构，不能携带开发资料或其它技能。 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { writeSkillDownloads } from './downloads.mjs';

test('官网下载 - 解压三项技能 - 正文与参考文件精确匹配', t => {
	const dir = mkdtempSync(join(tmpdir(), 'ratel-download-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeSkillDownloads(dir);
	for (const [name, refs] of Object.entries({
		'install-diary-plugins': ['daily-note-template.md', 'month-note-template.md'],
		'diary-month-ledger': [],
		'knowledge-mining': ['analysis.md'],
	})) {
		const items = unzipSync(readFileSync(join(dir, 'skills/downloads', name + '.zip')));
		const files = ['SKILL.md', ...refs.map(file => 'references/' + file)];
		assert.deepEqual(Object.keys(items).sort(), [...files, 'LICENSE'].map(file => name + '/' + file).sort());
		for (const path of files) {
			const file = name + '/' + path;
			assert.deepEqual(Buffer.from(items[file]), readFileSync(new URL('../../official-skills/' + file, import.meta.url)));
		}
	}
});

test('商店下架 - 清单有同名技能 - 停止生成独立下载包', t => {
	const dir = mkdtempSync(join(tmpdir(), 'ratel-removed-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeSkillDownloads(dir, [{ name: 'knowledge-mining', status: 'removed' }]);
	assert.ok(!existsSync(join(dir, 'skills/downloads/knowledge-mining.zip')));
});

test('官方商店发布后保留 ZIP，停止维护或同名第三方包没有独立下载', t => {
	const dir = mkdtempSync(join(tmpdir(), 'ratel-official-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const item = { name: 'knowledge-mining', channel: 'official', status: 'active', hasScripts: false,
		package: '@ratel-works/obsidian-skill-knowledge-mining' };
	for (const [folder, change] of Object.entries({ live: {}, retired: { status: 'deprecated' },
		other: { channel: 'recommended' }, foreign: { package: '@other/mining' }, scripts: { hasScripts: true } })) {
		writeSkillDownloads(join(dir, folder), [{ ...item, ...change }]);
		assert.equal(existsSync(join(dir, folder, 'skills/downloads/knowledge-mining.zip')), folder === 'live', folder);
	}
});
