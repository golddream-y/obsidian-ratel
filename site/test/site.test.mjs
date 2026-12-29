import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'parse5';

const root = new URL('../dist/', import.meta.url);
const base = '/obsidian-ratel/';
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const stable = JSON.parse(readFileSync(new URL('../reference/api/manifest.json', import.meta.url))).versions.at(-1).pluginVersion;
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
		'developers/index.html',
		'changelog/index.html',
	]) {
		const els = elements(path);
		assert.equal(els.filter((e) => e.tagName === 'h1').length, 1, path);
		const nav = els.find((e) => e.tagName === 'nav' && attr(e, 'id') === 'nav');
		assert.deepEqual(
			[...walk(nav)].filter((e) => e.tagName === 'a').map((e) => attr(e, 'href')),
			['', 'user-guide.html', 'skills/', 'developers/', 'changelog/'].map((p) => base + p),
		);
		if (path !== 'index.html') assert.ok(!els.some((e) => e.tagName === 'dialog'));
	}
	assert.equal(elements('index.html').filter((e) => e.tagName === 'template').length, 3);
	assert.doesNotMatch(read('index.html'), /互动示例|虚构笔记|#start|#market|#guide-1/);
	assert.match(read('index.html'), /Capture, use, create/);
	assert.match(read('zh/index.html'), /知识沉淀、消费与生产/);
});
test('首页 - 直达 Obsidian 商店，三个场景共用可暂停的演示', () => {
	const els = elements('index.html');
	for (const page of [els, elements('user-guide.html'), elements('user-guide.en.html')]) {
		assert.ok(page.some((e) => attr(e, 'href') === 'https://community.obsidian.md/plugins/ratel-vault'));
	}
	assert.doesNotMatch(read('index.html'), /\/releases\//);
	const tabs = els.filter(e => attr(e, 'class') === 'tab');
	assert.equal(tabs.length, 3);
	assert.equal(tabs.filter(e => attr(e, 'aria-pressed') === 'true').length, 1);
	assert.ok(els.some(e => e.tagName === 'button' && attr(e, 'aria-label') === 'Pause slideshow'));
	assert.ok(els.some(e => attr(e, 'id') === 'note' && attr(e, 'aria-live') === 'off'));
});

test('开发指南 - 向量分析在主文档，旧页面回到同一章节，机器接口仍可单独读取', () => {
	const preview = '1.7.1-km.5';
	const catalog = JSON.parse(read('api/manifest.json'));
	assert.equal(catalog.latestStable, stable);
	const ref = JSON.parse(read('api/' + stable + '/manifest.json'));
	const vector = JSON.parse(read('api/vector/tools.json'));
	assert.equal(vector.pluginVersion, stable);
	assert.equal(vector.channel, 'stable');
	assert.equal(vector.sourceCommit, ref.sourceCommit);
	assert.equal(vector.tools.length, 7);
	assert.equal(read('api/authoring.md'), read('api/' + stable + '/authoring.md'));
	assert.ok(read('api/1.7.0/manifest.json').includes('1.7.0'));
	assert.ok(!catalog.versions.some((v) => v.pluginVersion === preview));
	const path = 'zh/developers/index.html';
	const guide = read('api/authoring.md');
	const els = elements(path);
	const article = [...walk(els.find((e) => e.tagName === 'article'))];
	const share = [...walk(article.find((e) => attr(e, 'class') === 'share'))];
	const link = share.find((e) => attr(e, 'class') === 'guide-url');
	assert.equal(attr(link, 'href'), base + 'api/authoring.md');
	assert.doesNotMatch(link.childNodes[0].value, /\/api\//);
	assert.equal(share.filter((e) => attr(e, 'data-copy-guide') !== undefined).length, 1);
	assert.equal(article.filter((e) => e.tagName === 'pre').length, 1);
	assert.doesNotMatch(read(path), /场景安装技能|Agent 文档目录|发布到技能商店|developers\/vector\//);
	assert.ok(els.some(e => attr(e, 'href') === '#向量分析'));
	assert.equal(els.filter(e => e.tagName === 'h2' && attr(e, 'id') === '向量分析').length, 1);
	assert.match(guide, /^## 向量分析$/m);
	for (const {name} of JSON.parse(read('api/vector/tools.json')).tools) {
		assert.ok(guide.includes(name) && visible(els.find(e => e.tagName === 'article')).includes(name), name);
	}
	for (const prefix of ['', 'vector/']) {
		assert.ok(article.some((e) => attr(e, 'href') === base + 'api/' + prefix + 'tools.json'));
		assert.equal(read('api/' + prefix + 'tools.json'), read('api/' + stable + '/' + prefix + 'tools.json'));
	}
	assert.equal(read('api/vector/authoring.md'), read('api/' + stable + '/vector/authoring.md'));
	assert.equal(read('zh/developers/' + stable + '/index.html'), read(path));
	for (const slug of ['vector', preview]) {
		const alias = elements('developers/' + slug + '/index.html');
		assert.ok(alias.some(e => attr(e, 'http-equiv') === 'refresh' && attr(e, 'content') === '0;url=' + base + 'developers/#向量分析'));
		assert.ok(alias.some(e => attr(e, 'href') === base + 'developers/#向量分析'));
	}
	const dir = 'api/' + preview + '/';
	assert.deepEqual(list().filter((p) => p.startsWith(dir)).sort(),
		['authoring.md', 'manifest.json', 'tools.json'].map((p) => dir + p));
});
test('更新日志 - 早期记录默认折叠 - 目录和正文保留全部旧链接', () => {
	const elementsInLog = elements('zh/changelog/index.html');
	const archives = elementsInLog.filter((el) => attr(el, 'class') === 'legacy-releases');
	assert.equal(archives.length, 2);
	for (const group of archives) {
		assert.equal(group.tagName, 'details');
		assert.equal(attr(group, 'open'), undefined);
		assert.equal(group.childNodes.find((el) => el.tagName)?.tagName, 'summary');
	}
	const hrefs = (group) => [...walk(group)].filter((el) => el.tagName === 'a').map((el) => attr(el, 'href'));
	const headings = elementsInLog.filter((el) => el.tagName === 'h2');
	const old = headings.filter((el) => attr(el, 'id').startsWith('0'));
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
test('官网构建 - 保留旧站入口 - 只发布核准的文件与内容', () => {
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
	assert.doesNotMatch(read('zh/changelog/index.html'), />Unreleased</);
	const history = elements('changelog/index.html');
	const rootLog = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8');
	const versions = [...rootLog.matchAll(/^## \[((?!0\.)[\d.]+)\] - ([\d-]+)$/gm)].map(([,version,date]) => 'v'+version+date);
	if (/^## \[Unreleased\]\s+(?!## )\S/m.test(rootLog)) versions.unshift('Unreleased');
	assert.deepEqual(history.filter(e => e.tagName === 'h2').map(visible), versions);
	assert.doesNotMatch(read('user-guide.html'), /跨主题发现|知识梳理/);
	assert.ok(!list().some((f) => /^(?:docs|src|superpowers|prd|research|\.git|node_modules)\b|\.mjs$/.test(f)));
});
function visible(node) {
	return [...walk(node)].filter((child) => child.nodeName === '#text').map((child) => child.value).join('');
}

test('更新日志 - 目录与标题使用根目录记录的版本号 - 保留日期和同日发布记录', () => {
	const source = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8');
	const history = elements('zh/changelog/index.html');
	const releases = history.filter((el) => el.tagName === 'h2');
	const published = [...source.matchAll(/^## \[(.+?)\] - (\d{4}-\d{2}-\d{2})$/gm)];
	const pending = source.match(/^## \[Unreleased\]\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1]?.trim();
	const labels = published.map(([, version]) => 'v' + version);
	if (pending) labels.unshift('尚未发布');
	const toc = history.find((el) => attr(el, 'class') === 'chapters');
	assert.deepEqual([...walk(toc)].filter((el) => el.tagName === 'a').map(visible), labels);
	assert.deepEqual(releases.map((el) => visible(el.childNodes.find((node) => node.tagName === 'a'))), labels);
	for (const [i, [, , date]] of published.entries()) {
		const time = releases[i + Number(!!pending)].childNodes.find((node) => node.tagName === 'time');
		assert.equal(attr(time, 'datetime'), date);
		assert.equal(visible(time), date);
	}
	assert.match(visible(history.find((el) => el.tagName === 'article')), /Ratel 1\.0：让积累的笔记参与工作/);
	assert.equal(visible(releases[0]) === '尚未发布', !!pending);
	if (pending) {
		const first = pending.match(/^- (.+)$/m)[1].replace(/[*`]/g, '').slice(0, 12);
		assert.ok(visible(history.find((el) => el.tagName === 'article')).includes(first));
	}
});

test('官网可见文案 - 只有更新日志展示产品版本号 - 其他页面与分享指南不显示', () => {
	const version = /\b\d+\.\d+\.\d+\b|\bv\d+\.\d+\b|(?:Ratel|Obsidian|Apache) \d+\.\d+/iu;
	for (const path of list().filter((name) => name.endsWith('.html') && !name.endsWith('changelog/index.html'))) {
		const doc = parse(read(path));
		const labels = [...walk(doc)].flatMap((el) => ['title', 'content', 'placeholder', 'alt', 'aria-label'].map((key) => attr(el, key)));
		const copy = visible(doc) + '\n' + labels.join('\n');
		assert.equal(copy.match(version)?.[0], undefined, path + ' ' + copy.match(version)?.[0]);
	}
	for (const path of ['llms.txt', 'api/authoring.md', 'api/vector/authoring.md']) {
		assert.doesNotMatch(read(path), version, path);
	}
});

test('官方技能 - 中英文手册和场景专题 - 日记标注需安装且指向商店', () => {
	for (const file of ['user-guide.html', 'user-guide.en.html', 'contributing/scene-skill.html', 'zh/user-guide.html', 'zh/contributing/scene-skill.html']) {
		const html = read(file);
		assert.match(html, /install-diary-plugins/);
		assert.match(html, /diary-month-ledger/);
		assert.doesNotMatch(html, /仍随插件内置|内置日记|内置晨间|内置技能三份|built-in diary|built-in planning|remain built in/i);
		if (file.startsWith('user-guide')) assert.ok(html.includes('href="/obsidian-ratel/skills/'), file);
	}
});

test('技能下载 - 已分享的日记入口 - 打开官方技能详情并保留新地址', () => {
	for (const name of ['diary-month-ledger', 'install-diary-plugins']) {
		const path = 'skills/' + name + '/index.html';
		assert.ok(read(path).includes('skills/downloads/' + name + '.zip'));
		assert.equal(read('skills/builtin/' + name + '/index.html'), read(path));
	}
});

test('知识挖掘 - 各页面和手册命令表均使用首版说明', () => {
	for (const page of ['index.html', 'skills/knowledge-mining/index.html', 'user-guide.html', 'user-guide.en.html', 'changelog/index.html']) {
		const content = visible(parse(read(page)));
		assert.match(content, /知识挖掘|knowledge mining/i);
		assert.doesNotMatch(content, /知识挖掘.{0,12}(?:测试中|正在测试|试用版|测试版)|knowledge mining.{0,18}(?:in testing|beta|preview)/i, page);
		if (page.startsWith('user-guide')) {
			const command = elements(page).find(e => e.tagName === 'tr' && visible(e).includes('/knowledge-mining'));
			assert.ok(command, page);
			assert.doesNotMatch(visible(command), /测试环境|test environment/i, page);
		}
	}
});

test('开发者中心 - 从编写到上架 - 官网流程图与分享给 AI 的指南使用同一套步骤', () => {
	const guide = read('api/authoring.md');
	const els = elements('zh/developers/index.html');
	const flow = els.find(el => el.tagName === 'ol' && attr(el, 'class') === 'skill-flow');
	assert.ok(flow, '缺少上架流程图');
	const steps = flow.childNodes.filter(el => el.tagName === 'li');
	assert.equal(steps.length, 5);
	for (const li of steps) {
		const title = visible([...walk(li)].find(el => el.tagName === 'strong'));
		assert.ok(guide.includes('**' + title + '**'));
	}
	assert.ok(els.some(el => attr(el, 'id') === '从编写到上架'));
	assert.match(read('zh/skills/index.html'), /developers\/#从编写到上架/);
	for (const term of ['npm', 'GitHub', 'dist.integrity', 'ratel.minAppVersion', '8 KiB', 'skill-submission.yml', 'publish-skill.md']) {
		assert.ok(guide.includes(term), term);
	}
	assert.ok(!read('developers/vector/index.html').includes('class="skill-flow"'));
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
					const canonical = file.replace('user-guide.en.html', 'user-guide.html').replace(/index\.html$/, '')
						.replace(/skills\/builtin\/(install-diary-plugins|diary-month-ledger)\/$/, 'skills/$1/')
						.replace('developers/' + stable + '/', 'developers/');
					assert.equal(raw, 'https://golddream-y.github.io' + base + canonical);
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

test('双语页面 - 首次访问英文 - 中文切换指向同一页且不复制下载资源', () => {
	for (const path of list().filter(p => p.endsWith('.html') && !p.startsWith('zh/') && !read(p).includes('http-equiv="refresh"'))) {
		const en = elements(path);
		const alt = en.find(el => attr(el, 'hreflang') === 'zh-CN' && el.tagName === 'a');
		assert.equal(attr(en.find(el => el.tagName === 'html'), 'lang'), 'en', path);
		const route = path.replace('user-guide.en.html','user-guide.html').replace(/index\.html$/, '')
			.replace(/^skills\/builtin\/(install-diary-plugins|diary-month-ledger)\/$/, 'skills/$1/')
			.replace('developers/' + stable + '/', 'developers/');
		assert.equal(attr(alt,'href'), base+'zh/'+route, path);
		const zh = elements('zh/'+(route.endsWith('/') || !route ? route+'index.html' : route));
		assert.equal(attr(zh.find(el => el.tagName === 'html'), 'lang'), 'zh-CN', path);
		assert.equal(attr(zh.find(el => attr(el, 'hreflang') === 'en' && el.tagName === 'a'),'href'), base+route);
	}
	assert.ok(!list().some(p => p.startsWith('zh/') && /\.(zip|json)$/.test(p)));
});

test('站点偏好 - 访问英文地址且已选中文 - 保留查询和章节并阻止重复跳转', async () => {
	const { runInNewContext } = await import('node:vm');
	const run = (preference, lang = 'en', blocked = false, hash = '#vector-analysis') => {
		let next;
		const href = 'https://example.org/obsidian-ratel/zh/' + (hash === '#0100' ? 'changelog/' : 'developers/');
		runInNewContext(read('assets/theme.js'), {
			URL,
			document: {
				documentElement: { classList: { toggle() {} } },
				querySelector: () => ({ href, hreflang: lang === 'en' ? 'zh-CN' : 'en' }),
			},
			location: {
				search: '?from=app', hash, pathname: '/obsidian-ratel/developers/',
				replace: url => { next = url; },
			},
			localStorage: { getItem: key => {
				if (blocked) throw Error('no storage');
				return key === 'ratel-language' ? preference : null;
			} },
		});
		return next;
	};
	assert.equal(run(null), undefined);
	assert.equal(run(null, 'en', true, '#0100'), 'https://example.org/obsidian-ratel/zh/changelog/?from=app#0100');
	assert.equal(run('zh-CN'), 'https://example.org/obsidian-ratel/zh/developers/?from=app#vector-analysis');
	assert.equal(run('zh-CN', 'zh-CN'), undefined);
	assert.equal(run('en'), undefined);
	assert.equal(run('zh-CN', 'en', true), undefined);
});

test('英文站点 - 主要栏目与开发指南 - 文案与工具参考可完整使用', () => {
	for (const path of ['index.html','developers/index.html','skills/index.html','changelog/index.html','skills/knowledge-mining/index.html','skills/install-diary-plugins/index.html','skills/diary-month-ledger/index.html','skills/builtin/ratel-config/index.html']) {
		const els = elements(path);
		const body = visible(els.find(e => e.tagName === 'main'));
		assert.doesNotMatch(body, /\p{Script=Han}/u, path);
		for (const e of els) for (const key of ['content', 'title', 'alt', 'placeholder', 'aria-label'])
			assert.doesNotMatch(attr(e,key) ?? '', /\p{Script=Han}/u, path);
	}
	const dev = elements('developers/index.html');
	const link = dev.find(e => attr(e,'class') === 'guide-url');
	assert.equal(attr(link, 'href'), base+'api/authoring.en.md');
	const guide = read('api/authoring.en.md');
	for (const { name } of JSON.parse(read('api/vector/tools.json')).tools) assert.ok(guide.includes(name), name);
	assert.ok(dev.some(e => attr(e,'class') === 'skill-flow'));
});
