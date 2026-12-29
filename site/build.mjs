/** 仅将明确列出的页面和资源写入独立的 Pages 发布目录。 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { layout, repo } from './views/layout.mjs';
import { localize } from './views/localize.mjs';
import { book } from './views/books.mjs';
import { storePages } from './store/render.mjs';
import { writeSkillDownloads } from './store/downloads.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = resolve(here, 'dist');
const source = (path) => readFileSync(resolve(here, path), 'utf8');
const base = '/obsidian-ratel/';
const catalog = JSON.parse(source('reference/api/manifest.json'));
const versions = catalog.versions.map((item) => item.pluginVersion);
const api = catalog.latestStable;
// 版本只用于定位受核对的静态资料，显示和复制使用固定入口。
const previews = catalog.previews ?? [];
const preview = previews[0]?.pluginVersion;
if (
	catalog.pluginId !== 'ratel-vault' ||
	!versions.includes(api) ||
	versions.some((v) => !/^\d+\.\d+\.\d+$/.test(v)) ||
	previews.length > 1 ||
	previews.some(({ pluginVersion: v, manifest }) =>
		!/^\d+\.\d+\.\d+-km\.\d+$/.test(v) || manifest !== v + '/manifest.json')
)
	throw new Error('发布信息不匹配');
const cfg = { base, api, preview };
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
// 按对应章节保留双向锚点，兼容历史分享链接。
function withAlternateAnchors(data, other) {
	if (!['manual', 'developers'].includes(data.active)) return data;
	const headings = /<h([23]) id="([^"]+)">/g;
	const targets = [...other.html.matchAll(headings)];
	let i = 0;
	const html = data.html.replace(headings, (tag, depth, id) => {
		const to = targets[i++];
		if (!to || depth !== to[1]) throw Error('中英文章节不匹配 ' + data.path + ' ' + id);
		return id === to[2] ? tag : tag + '<span class="anchor-alias" id="' + to[2] + '"></span>';
	});
	return { ...data, html };
}
function page(data, english = data, aliases = []) {
	for (const lang of ['en', 'zh-CN']) {
		const prefix = lang === 'en' ? '' : 'zh/';
		const html = localize(layout({ ...(lang === 'en' ? withAlternateAnchors(english, data) : withAlternateAnchors(data, english)), lang }, cfg), { base, lang });
		for (const path of [data.path, ...aliases]) emit(prefix + path, html);
		if (lang === 'en' && data.path === 'user-guide.html') emit('user-guide.en.html', html);
	}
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
	html: source('views/home.html').replaceAll('{{base}}', base),
	scripts: ['home'],
});
function manual(path, title, description, slug, lang = 'zh-CN') {
	const sourcePath = 'docs/' + slug + '.md';
	const body = lang === 'en' && slug.startsWith('contributing/') ? source('views/scene.en.md') : source('../' + sourcePath);
	return book({ path, active: 'manual', title, description, lang, source: body, sourcePath }, cfg);
}
page(
	manual('user-guide.html', '使用指南', '安装 Ratel、设置模型、检索笔记和规划日常任务。', 'user-guide'),
	manual('user-guide.html', 'User guide', 'Install Ratel, configure a model and work with your notes.', 'user-guide.en', 'en'),
);
const scene = 'contributing/scene-skill';
page(
	manual(scene+'.html', '场景安装技能', '为 Obsidian 配置场景所需的插件、权限和模板。', scene),
	manual(scene+'.html', 'Setup skills', 'Configure plugins, permissions and templates for Obsidian.', scene, 'en'),
);
const log = {
	path: 'changelog/index.html',
	active: 'releases',
	title: '更新日志',
	description: '按版本查看 Ratel 的发布日期、功能、改进和修复，了解尚未发布的变化。',
	source: source('../CHANGELOG.md'),
	sourcePath: 'CHANGELOG.md',
};
page(book(log, cfg), book({
	...log, lang: 'en', title: 'Changelog', description: 'Ratel releases, features and fixes.',
	source: source('views/releases.en.md'),
}, cfg));

const index = source('../docs/skill-index.json');
emit('skill-index.json', index);
for (const entry of storePages({ index: JSON.parse(index), base })) {
	const aliases = /^skills\/(install-diary-plugins|diary-month-ledger)\/index\.html$/.test(entry.path)
		? [entry.path.replace('skills/', 'skills/builtin/')] : [];
	page({ ...entry, active: 'skills', scripts: ['store'], styles: ['store'] }, undefined, aliases);
}
writeSkillDownloads(out, JSON.parse(index).skills);
for (const path of ['llms.txt', 'api/manifest.json']) copy('reference/' + path, path);
for (const ver of preview ? [...versions, preview] : versions) {
	const dir = 'api/' + ver + '/';
	const files = ['manifest.json', 'tools.json'];
	const manifest = JSON.parse(source('reference/' + dir + 'manifest.json'));
	if (manifest.vector) files.push('vector/authoring.md', 'vector/tools.json');
	if (ver === preview) files.push('authoring.md');
	if (ver !== preview) {
		const data = JSON.parse(source('reference/' + dir + 'tools.json'));
		files.push('verification.json', 'examples/search-and-read.json');
		for (const { name } of data.tools) {
			if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('工具名非法');
			files.push('tools/' + name + '.json');
		}
	}
	for (const path of files) copy('reference/' + dir + path, dir + path);
	const legacy = 'developers/' + ver + '/index.html';
	if (ver === preview) {
		// 旧向量指南地址直达主文档，详细的机器参考继续独立提供。
		const url = base + 'developers/#向量分析';
		const alias = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="refresh" content="0;url=${url}"><title>向量分析 · Ratel</title>
<a href="${url}">查看开发者中心的向量分析章节</a></html>`;
		emit('developers/vector/index.html', alias);
		emit(legacy, alias);
		continue;
	}
	const current = ver === api;
	const path = current ? 'developers/index.html' : legacy;
	const sourcePath = dir + 'authoring.md';
	let guide = source('reference/' + sourcePath);
	if (manifest.vector) guide = guide.replace('## 验证结果', source('reference/vector-section.md') + '\n## 验证结果');
	emit(sourcePath, guide);
	if (current) {
		// 网页和复制给 AI 的指南使用同一份正文。保留各版本原有的工具清单与校验范围。
		if (manifest.vector) {
			for (const file of ['authoring.md', 'tools.json']) copy('reference/' + dir + 'vector/' + file, 'api/vector/' + file);
		}
		emit('api/authoring.md', guide);
		copy('reference/' + dir + 'tools.json', 'api/tools.json');
	}
	const dev = {
		// 历史开发指南与当前指南均保持中英文内容对应。
		path,
		active: 'developers',
		title: 'Skill 开发指南',
		description: '为 Ratel 编写 Skill，选择合适的工具、核对原文并验证结果。',
		source: guide,
		sourcePath,
		version: ver,
	};
	const content = source('views/developers.en.md');
	const english = manifest.vector ? content : content.replace('[Explore the index](#vector-analysis)', '[Explore the index](https://golddream-y.github.io/obsidian-ratel/developers/#vector-analysis)').replace(/## Vector analysis[\s\S]*?(?=## Verification)/, '');
	emit(dir+'authoring.en.md', english);
	if (current) emit('api/authoring.en.md', english);
	page(book(dev, cfg), book({
		...dev, lang: 'en', title: 'Skill developer guide',
		description: 'Write, verify and publish a skill for Ratel.', source: english,
	}, cfg), current ? [legacy] : []);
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
		[repo + '/blob/main/docs/prototype/chat-ui-mockup.html', '原型源文件'],
	],
);
notice('404.html', '找不到此页面', '请核对访问地址或从首页重新选择栏目。', [
	[base, '返回首页'],
	[base + 'developers/', '开发者中心'],
]);
console.log('Ratel · 构建完成 · ' + base);
