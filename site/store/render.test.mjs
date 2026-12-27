/**
 * @file site/store/render.test.mjs
 * @description 商店目录、详情及不可信元数据的静态构建回归
 * @module site/store/render.test
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { storePages } from './render.mjs';

const fixture = {
	name: 'team-notes',
	channel: 'official',
	status: 'active',
	description: 'Meeting notes',
	descriptionI18n: { zh: '整理会议记录' },
	package: '@team/notes',
	version: '1.0.0',
	minAppVersion: '1.7.0',
	integrity: 'sha512-dGVzdA==',
	hasScripts: false,
};

function pages(skills, version = '1.7.0') {
	const index = { schemaVersion: 1, updatedAt: '2026-12-17T00:00:00Z', skills };
	return storePages({ index, base: '/obsidian-ratel/', version });
}

test('空目录 - 明确区分内置技能，不生成上架项', () => {
	const [list, ...details] = pages([]);
	assert.equal(list.path, 'skills/index.html');
	assert.match(list.html, /暂无上架技能/);
	assert.match(list.html, /内置技能/);
	assert.match(list.html, /\/obsidian-ratel\/developers\/1\.7\.0\/#发布到技能商店/);
	assert.match(list.html, /type="search"/);
	assert.equal(details.length, 3);
	for (const { path, html } of details) {
		assert.match(path, /^skills\/builtin\/[a-z-]+\/index\.html$/);
		assert.ok(list.html.includes('/obsidian-ratel/' + path.replace('index.html', '')));
		assert.ok(html.includes('/' + path.split('/')[2]));
		assert.match(html, /无需安装/);
	}
});

test('其他版本 - 不会自动沿用旧版内置技能', () => {
	const [list, ...details] = pages([], '2.0.0');
	assert.deepEqual(details, []);
	assert.doesNotMatch(list.html, /diary-month-ledger/);
});

test('商店详情 - 官方与推荐来源分组展示，保留最低版本和脚本风险', () => {
	const [list, ...details] = pages([
		fixture,
		{
			...fixture,
			name: 'notes-review',
			hasScripts: true,
			channel: 'recommended',
			author: { name: 'Review Lab' },
			repo: 'https://github.com/team/notes-review',
		},
	]);
	assert.match(list.html, /data-store-channel="recommended"/);
	assert.match(list.html, /data-store-channel="official"/);
	assert.match(list.html, /整理会议记录/);
	assert.doesNotMatch(list.html, /暂无上架技能/);
	const { html } = details.find((item) => item.path === 'skills/notes-review/index.html');
	assert.match(html, /未审核、未签名/);
	assert.match(html, /脚本/);
	assert.match(html, /1\.7\.0/);
	assert.match(html, /Review Lab/);
	assert.match(html, /https:\/\/github\.com\/team\/notes-review/);
	assert.match(html, /商店/);
});

test('目录生命周期 - 下架项不出现在目录，弃用项明确提示', () => {
	const [list, ...details] = pages([
		{ ...fixture, name: 'gone', status: 'removed' },
		{ ...fixture, name: 'legacy', status: 'deprecated' },
	]);
	assert.doesNotMatch(list.html, /gone/);
	assert.match(list.html, /已弃用/);
	assert.ok(!details.some((item) => item.path.includes('/gone/')));
	assert.match(details.find((item) => item.path === 'skills/legacy/index.html').html, /已弃用/);
});

test('迁移期 - 商店同名技能不会覆盖内置技能的详情地址', () => {
	const [list, ...details] = pages([{ ...fixture, name: 'diary-month-ledger' }]);
	assert.match(list.html, /skills\/builtin\/diary-month-ledger\//);
	assert.match(list.html, /skills\/diary-month-ledger\//);
	assert.equal(new Set(details.map((item) => item.path)).size, 4);
});

test('目录校验 - 拒绝非法路径、重复技能和未经识别的来源', () => {
	for (const bad of [
		{ name: '../escape' },
		{ name: 'one\n' },
		{ channel: 'builtin' },
		{ hasScripts: 'false' },
		{ status: 'draft' },
		{ version: 'latest' },
		{ integrity: 'unchecked' },
		{ package: '../fake' },
	]) {
		assert.throws(() => pages([{ ...fixture, ...bad }]));
	}
	assert.throws(() => pages([fixture, fixture]));
});

test('详情转义 - 文案与作者不生成标签，不嵌入危险链接或含凭据链接', () => {
	const [list, ...details] = pages([
		{
			...fixture,
			author: { name: '<script>bad</script>', url: 'javascript:alert(1)' },
			descriptionI18n: { 'zh-CN': '"><img src=x onerror=bad>' },
			repo: 'https://user:passwd@example.com/',
		},
	]);
	const html = list.html + details.find((item) => item.path === 'skills/team-notes/index.html').html;
	assert.doesNotMatch(html, /<script>|<img src=x|javascript:|passwd/);
	assert.match(html, /&lt;img/);
	assert.match(html, /&lt;script&gt;/);
});

test('上架技能 - 关联技能必须存在且来源一致 - 详情注明最低版本', () => {
	assert.throws(() => pages([{ ...fixture, peers: ['missing'] }]));
	assert.throws(() =>
		pages([
			{ ...fixture, peers: ['other'] },
			{ ...fixture, name: 'other', channel: 'recommended' },
		]),
	);
	const [, detail] = pages([{ ...fixture, minAppVersion: '2.0.0' }]);
	assert.match(detail.html, /安装前.*Ratel 2\.0\.0/);
});
