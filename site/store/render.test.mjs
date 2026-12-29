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

test('官网技能商店 - 官方目录和内置分开 - 只有配置助手无需下载', () => {
	const [list, ...details] = pages([]);
	assert.equal(list.path, 'skills/index.html');
	assert.match(list.html, /内置技能/);
	assert.match(list.html, /官方技能/);
	assert.ok(list.html.includes('https://github.com/golddream-y/obsidian-ratel/issues/new?template=skill-submission.yml'));
	assert.match(list.html, /type="search"/);
	assert.equal(details.length, 4);
	assert.equal((list.html.match(/data-store-channel="official"/gu) ?? []).length, 3);
	assert.equal((list.html.match(/data-store-channel="builtin"/gu) ?? []).length, 1);
	assert.match(details.find(d => d.path === 'skills/builtin/ratel-config/index.html').html, /无需安装/);
	for (const name of ['install-diary-plugins','diary-month-ledger','knowledge-mining']) {
		const detail = details.find(d => d.path === 'skills/' + name + '/index.html');
		assert.ok(list.html.includes('/obsidian-ratel/skills/' + name + '/'));
		assert.ok(detail.html.includes('/obsidian-ratel/skills/downloads/' + name + '.zip'));
		assert.match(detail.html, /重新扫描/);
		assert.doesNotMatch(detail.html, /无需安装|未上架/);
	}
});

test('商店详情 - 官方与推荐来源分组展示，展示安装步骤和脚本风险', () => {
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
	assert.doesNotMatch(html, /\d+\.\d+\.\d+/);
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

test('官方技能上架 - 不重复展示或绕过已下架状态', () => {
	const [list, ...details] = pages([{ ...fixture, name: 'diary-month-ledger' }]);
	assert.doesNotMatch(list.html, /skills\/builtin\/diary-month-ledger\//);
	assert.match(list.html, /skills\/diary-month-ledger\//);
	assert.equal(details.length, 4);
	assert.doesNotMatch(pages([{ ...fixture, name:'diary-month-ledger', status:'removed' }])[0].html, /diary-month-ledger/);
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

test('上架技能 - 关联技能必须存在且来源一致 - 引导用户检查兼容性', () => {
	assert.throws(() => pages([{ ...fixture, peers: ['missing'] }]));
	assert.throws(() =>
		pages([
			{ ...fixture, peers: ['other'] },
			{ ...fixture, name: 'other', channel: 'recommended' },
		]),
	);
	const detail = pages([{ ...fixture, minAppVersion: '2.0.0' }]).find(item => item.path === 'skills/team-notes/index.html');
	assert.match(detail.html, /兼容/);
});

test('官方技能 - 商店与手动安装共用一个详情页，保留包信息和校验值', () => {
	const name = 'knowledge-mining';
	const item = { ...fixture, name, package: '@ratel-works/obsidian-skill-' + name };
	const detail = (entry) => pages([entry]).find(p => p.path === 'skills/' + name + '/index.html').html;
	for (const value of ['知识挖掘', '技能 · 连接器 → 技能商店', 'skills/downloads/knowledge-mining.zip', item.package, item.integrity]) {
		assert.ok(detail(item).includes(value), value);
	}
	for (const change of [{status: 'deprecated'}, {channel: 'recommended'}, {package: '@other/mining'}]) {
		assert.doesNotMatch(detail({ ...item, ...change }), /skills\/downloads/);
	}
});
