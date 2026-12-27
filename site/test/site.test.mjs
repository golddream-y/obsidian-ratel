import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'parse5';

const root = new URL('../dist/', import.meta.url);
const base = '/obsidian-ratel/';
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const list = () => readdirSync(root, { recursive: true });
const attr = (el, name) => el.attrs?.find((a) => a.name === name)?.value;
function* walk(el) {
	yield el;
	for (const c of el.childNodes || []) yield* walk(c);
	if (el.content) yield* walk(el.content);
}
function elements(path) {
	return [...walk(parse(read(path)))].filter((n) => n.tagName);
}

test('每个栏目都有独立地址，首页只保留三个场景弹窗', () => {
	for (const path of [
		'index.html',
		'user-guide.html',
		'skills/index.html',
		'developers/1.7.0/index.html',
		'changelog/index.html',
	]) {
		const els = elements(path);
		assert.equal(els.filter((e) => e.tagName === 'h1').length, 1, path);
		const nav = els.find((e) => e.tagName === 'nav' && attr(e, 'id') === 'nav');
		assert.deepEqual(
			[...walk(nav)].filter((e) => e.tagName === 'a').map((e) => attr(e, 'href')),
			['', 'user-guide.html', 'skills/', 'developers/1.7.0/', 'changelog/'].map((p) => base + p),
		);
		if (path !== 'index.html') assert.ok(!els.some((e) => e.tagName === 'dialog'));
	}
	assert.equal(elements('index.html').filter((e) => e.tagName === 'template').length, 3);
	assert.doesNotMatch(read('index.html'), /互动示例|虚构笔记|#start|#market|#guide-1/);
	assert.match(read('index.html'), /知识沉淀、消费与生产/);
});
test('版本目录和正文默认折叠 1.0 之前的版本，保留全部旧链接', () => {
	const elementsInLog = elements('changelog/index.html');
	const archives = elementsInLog.filter((el) => attr(el, 'class') === 'legacy-releases');
	assert.equal(archives.length, 2);
	for (const group of archives) {
		assert.equal(group.tagName, 'details');
		assert.equal(attr(group, 'open'), undefined);
		assert.equal(group.childNodes.find((el) => el.tagName)?.tagName, 'summary');
	}
	const hrefs = (group) => [...walk(group)].filter((el) => el.tagName === 'a').map((el) => attr(el, 'href'));
	const headings = elementsInLog.filter((el) => el.tagName === 'h2');
	const old = headings.filter((el) => el.childNodes[0].childNodes[0].value.startsWith('v0.'));
	const prior = old.map((el) => '#' + attr(el, 'id'));
	assert.ok(prior.includes('#0100') && prior.includes('#010'));
	assert.deepEqual(hrefs(archives[0]), prior);
	assert.deepEqual(
		[...walk(archives[1])].filter((el) => el.tagName === 'h2').map((el) => '#' + attr(el, 'id')),
		prior,
	);
	const toc = elementsInLog.find((el) => attr(el, 'class') === 'chapters');
	assert.deepEqual(
		hrefs(toc),
		headings.map((el) => '#' + attr(el, 'id')),
	);
	assert.equal(
		hrefs(toc)
			.filter((link) => !prior.includes(link))
			.at(-1),
		'#100',
	);
});
test('保留旧站入口，只发布核准的文件与已发布内容', () => {
	for (const path of [
		'user-guide.html',
		'user-guide.en.html',
		'contributing/scene-skill.html',
		'prototype/chat-ui-mockup.html',
		'llms.txt',
		'api/manifest.json',
		'api/1.7.0/authoring.md',
	])
		assert.ok(read(path).length > 0);
	assert.equal(
		read('skill-index.json'),
		readFileSync(new URL('../../docs/skill-index.json', import.meta.url), 'utf8'),
	);
	assert.doesNotMatch(read('changelog/index.html'), /Unreleased|从侧栏或命令面板找到没写双链/);
	assert.doesNotMatch(read('user-guide.html'), /跨主题发现|知识梳理/);
	assert.ok(!list().some((f) => /^(?:docs|src|superpowers|prd|research|\.git|node_modules)\b|\.mjs$/.test(f)));
});
test('静态页面无外部资源请求，所有站内链接、资源和锚点都可解析', () => {
	const files = new Set(list());
	const pages = new Map([...files].filter((f) => f.endsWith('.html')).map((f) => [f, elements(f)]));
	const ids = new Map();
	for (const [file, els] of pages) {
		const all = els
			.filter((e) => attr(e, 'id') !== undefined)
			.map((e) => attr(e, 'id'))
			.filter((x) => x !== 'dialogtitle');
		assert.equal(all.length, new Set(all).size, file + ' 重复锚点');
		ids.set(file, new Set(all));
	}
	const broken = [];
	for (const [file, els] of pages)
		for (const el of els)
			for (const name of ['src', 'href']) {
				const raw = attr(el, name);
				if (!raw || raw.startsWith('data:image/') || el.tagName === 'use') continue;
				if (el.tagName === 'link' && attr(el, 'rel') === 'canonical') {
					assert.equal(raw, 'https://golddream-y.github.io' + base + file.replace(/index\.html$/, ''));
					continue;
				}
				const link = new URL(raw, 'https://site.invalid' + base + file);
				if (link.origin !== 'https://site.invalid') {
					if (el.tagName !== 'a' || !['https:', 'http:', 'mailto:'].includes(link.protocol))
						broken.push([file, raw]);
					continue;
				}
				const target =
					decodeURIComponent(link.pathname).slice(base.length) +
					(link.pathname.endsWith('/') ? 'index.html' : '');
				if (!link.pathname.startsWith(base) || !files.has(target)) broken.push([file, raw]);
				const id = decodeURIComponent(link.hash.slice(1));
				if (id && !ids.get(target)?.has(id) && !ids.get(target)?.has(id + '-page'))
					broken.push([file, raw]);
			}
	assert.deepEqual(broken, []);
});
