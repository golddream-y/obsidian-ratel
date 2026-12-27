/** 仅将明确列出的页面和资源写入独立的 Pages 发布目录。 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { layout, repo } from './views/layout.mjs';
import { book } from './views/books.mjs';
import { storePages } from './store/render.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = resolve(here, 'dist');
const source = (path) => readFileSync(resolve(here, path), 'utf8');
const base = '/obsidian-ratel/';
const version = '1.7.0';
const commit = execFileSync('git', ['rev-parse', 'refs/tags/' + version + '^{commit}'], {
	cwd: here,
	encoding: 'utf8',
}).trim();
if (commit !== '7674dfa6227af12523151b77c2004659aa05e649') throw new Error('发布标签指向的提交已变更');
const released = (path) => execFileSync('git', ['show', commit + ':' + path], { cwd: here, encoding: 'utf8' });
const plugin = JSON.parse(released('manifest.json'));
const catalog = JSON.parse(source('reference/api/manifest.json'));
const versions = catalog.versions.map((item) => item.pluginVersion);
const api = catalog.latestStable;
if (
	plugin.id !== 'ratel-vault' ||
	plugin.version !== version ||
	!versions.includes(api) ||
	versions.some((v) => !/^\d+\.\d+\.\d+$/.test(v))
)
	throw new Error('发布信息不匹配');
const cfg = { base, version, versions, api, minAppVersion: plugin.minAppVersion };
const paths = new Set();
function emit(path, contents) {
	const file = resolve(out, path);
	if (!file.startsWith(out + sep) || paths.has(file)) throw new Error('非法或重复输出路径 ' + path);
	paths.add(file);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, contents);
}
function copy(from, to = from) {
	emit(to, readFileSync(resolve(here, from)));
}
function page(data) {
	emit(data.path, layout(data, cfg));
}

// 清理上轮构建产物，避免下架内容残留在产物中。
rmSync(out, { recursive: true, force: true });
for (const file of [
	'site.css',
	'books.css',
	'main.js',
	'theme.js',
	'books.js',
	'home.js',
	'ratel.webp',
	'favicon.svg',
])
	copy('assets/' + file);
for (const file of ['store.css', 'store.js']) copy('store/' + file, 'assets/' + file);
page({
	path: 'index.html',
	active: 'home',
	title: 'Ratel · 面向 AI 时代的知识沉淀、消费与生产',
	description: '让 AI 用好你在 Obsidian 中积累的知识，帮你做出更有依据的判断，找到解决问题的新思路。',
	html: source('views/home.html').replace(/{{(base|api|version)}}/g, (_, key) => cfg[key]),
	scripts: ['home'],
});
const guides = [
	['user-guide', '使用指南', '安装 Ratel、设置模型、检索笔记和规划日常任务。'],
	['user-guide.en', 'User guide', 'Install Ratel, configure a model and work with your notes.', 'en'],
	['contributing/scene-skill', '场景安装技能', '为 Obsidian 配置场景所需的插件、权限和模板。'],
];
for (const [slug, title, description, lang] of guides) {
	const sourcePath = 'docs/' + slug + '.md';
	page(
		book(
			{
				path: slug + '.html',
				active: 'manual',
				title,
				description,
				lang,
				source: released(sourcePath),
				sourcePath,
				version,
			},
			cfg,
		),
	);
}
page(
	book(
		{
			path: 'changelog/index.html',
			active: 'releases',
			title: '更新日志',
			description: '按版本查看 Ratel 已发布的功能、改进和修复。',
			source: released('CHANGELOG.md'),
			sourcePath: 'CHANGELOG.md',
			version,
		},
		cfg,
	),
);

const index = source('../docs/skill-index.json');
emit('skill-index.json', index);
for (const entry of storePages({ index: JSON.parse(index), base, version, api })) {
	page({ ...entry, active: 'skills', scripts: ['store'], styles: ['store'] });
}
for (const path of ['llms.txt', 'api/manifest.json']) copy('reference/' + path, path);
for (const ver of versions) {
	const dir = 'api/' + ver + '/';
	const data = JSON.parse(source('reference/' + dir + 'tools.json'));
	const tools = data.tools.map((t) => {
		if (!/^[a-z][a-z0-9_]*$/.test(t.name)) throw new Error('工具名非法');
		return 'tools/' + t.name + '.json';
	});
	for (const path of [
		'manifest.json',
		'tools.json',
		'authoring.md',
		'verification.json',
		'examples/search-and-read.json',
		...tools,
	])
		copy('reference/' + dir + path, dir + path);
	const sourcePath = dir + 'authoring.md';
	page(
		book(
			{
				path: 'developers/' + ver + '/index.html',
				active: 'developers',
				title: 'Skill 开发指南 · ' + ver,
				description: 'Ratel ' + ver + ' 开发规范、只读工具参数、Skill 模板、测试和投稿指南。',
				source: source('reference/' + sourcePath),
				sourcePath,
				version: ver,
			},
			cfg,
		),
	);
}
function notice(path, title, description, links) {
	page({
		path,
		title,
		description,
		html: `<section class="message"><h1>${title}</h1><p>${description}</p>${links.map(([url, label]) => `<a class="textlink" href="${url}">${label} →</a>`).join('')}</section>`,
	});
}
notice(
	'prototype/chat-ui-mockup.html',
	'聊天界面历史原型',
	'这一版原型记录了早期的聊天界面设计。当前功能和使用方式请查阅使用指南。',
	[
		[base + 'user-guide.html', '使用指南'],
		[repo + '/blob/' + version + '/docs/prototype/chat-ui-mockup.html', '原型源文件'],
	],
);
notice('404.html', '找不到此页面', '请核对访问地址或从首页重新选择栏目。', [
	[base, '返回首页'],
	[base + 'developers/' + api + '/', '开发者中心'],
]);
console.log('Ratel ' + version + ' · ' + paths.size + ' 个文件 · ' + base);
