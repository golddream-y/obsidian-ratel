/**
 * @file site/markdown/render.mjs
 * @description 将已选定的 Markdown 手册编译为静态正文和带原站锚点的目录。
 * @module site/markdown
 * @depends marked
 */
import { marked, Renderer } from 'marked';

const published = 'https://golddream-y.github.io/obsidian-ratel/';
const repository = 'https://github.com/golddream-y/obsidian-ratel/';
const pages = new Map([
	['docs/user-guide.md', 'user-guide.html'],
	['docs/user-guide.en.md', 'user-guide.en.html'],
	['docs/contributing/scene-skill.md', 'contributing/scene-skill.html'],
	['docs/skill-index.json', 'skill-index.json'],
	['CHANGELOG.md', 'changelog/'],
]);
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text) => text.replace(/[&<>"']/g, (ch) => entities[ch]);

// 修复: 发布标签不可改。只在站点渲染时纠正迁移预告、手册错链和排版。
function correctPublishedMarkup(source, { sourcePath, version }) {
	if (version !== '1.7.0') return source;
	if (sourcePath === 'docs/user-guide.md') {
		return source
			.replace('明确调用内置工作流', '直接调用日记工作流')
			.replace(
				/^日记两件（.*建议提前安装。$/m,
				'Ratel 1.7.0 已内置 `/install-diary-plugins` 和 `/diary-month-ledger`，可以直接使用。' +
					'如果安装了同名商店版，Ratel 会优先使用商店版。库内同名技能优先级最高。' +
					'可安装的技能请查看[技能商店](' +
					published +
					'skills/)。',
			);
	}
	if (sourcePath === 'docs/user-guide.en.md') {
		return source
			.replace('invoke the built-in workflow explicitly', 'run the diary workflow directly')
			.replace(
				/^The two diary skills .*install them in advance\.$/m,
				'Ratel 1.7.0 includes `/install-diary-plugins` and `/diary-month-ledger`. You can use both immediately. ' +
					'An installed store version takes precedence over the built-in skill of the same name. ' +
					'A matching vault skill takes precedence over both. ' +
					'Check the [Skill Store](' +
					published +
					'skills/) for available skills.',
			);
	}
	if (sourcePath === 'docs/contributing/scene-skill.md') {
		return source.replace(
			'[prd/ecosystem.md](../architecture/host/ecosystem.md)',
			'[prd/ecosystem.md](../prd/ecosystem.md)',
		);
	}
	if (sourcePath === 'CHANGELOG.md') {
		return source.replace(/^- `\*\*(\/(?:new|compact))` /gm, '- **`$1` ');
	}
	return source;
}

function linkTarget(raw, { sourcePath, base, version }) {
	const href = raw.trim();
	if (!href || /[\\\p{Cc}]/u.test(href) || href.startsWith('//')) return null;
	if (href.startsWith('#')) return href;
	// 外站链接保留显式 HTTPS 目标。屏蔽协议相对链接和脚本 URI。
	if (/^[a-z][a-z\d+.-]*:/i.test(href)) {
		if (!/^https:\/\//i.test(href) || !URL.canParse(href)) return null;
		const url = new URL(href);
		if (url.href.startsWith(published)) return base + url.href.slice(published.length);
		return url.href;
	}

	// 相对地址以源文档而非最终渲染页为基准。API 原文和 HTML 的层级不同。
	const url = new URL(href, new URL(sourcePath, published));
	const path = url.pathname.slice(new URL(published).pathname.length);
	if (!url.href.startsWith(published)) return null;
	if (path.startsWith('api/')) return base + path + url.search + url.hash;
	const page = pages.get(path);
	const dest = page ? base + page : repository + 'blob/' + version + '/' + path;
	return dest + url.search + url.hash;
}

// 标题由 marked 格式化后再取纯文本，剔除强调、代码和链接标签。
function titleText(markup) {
	return markup
		.replace(/<[^>]*>/g, '')
		.replace(
			/&(amp|lt|gt|quot|#39);/g,
			(_, key) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[key],
		)
		.trim();
}

/**
 * 生成站点正文及导航用的纯文本标题。每次调用单独计算去重序号。
 *
 * @param {string} source - 发布版 Markdown
 * @param {{sourcePath:string,base:string,version:string}} options - 仓库相对路径、站点前缀与插件版本
 * @returns {{html:string,headings:{id:string,text:string,level:number}[]}} 正文与对应目录
 */
export function renderMarkdown(source, options) {
	const headings = [];
	const used = new Set();
	const renderer = new Renderer();
	renderer.heading = function ({ tokens, depth }) {
		const markup = this.parser.parseInline(tokens);
		const text = titleText(markup);
		const slug =
			text
				.toLowerCase()
				.replace(/[^\p{L}\p{M}\p{N} _-]/gu, '')
				.replaceAll(' ', '-') || 'section';
		let id = slug;
		for (let i = 1; used.has(id); i++) id = slug + '-' + i;
		used.add(id);
		headings.push({ id, text, level: depth });
		return '<h' + depth + ' id="' + id + '">' + markup + '</h' + depth + '>\n';
	};
	renderer.link = function ({ href, tokens, title }) {
		const url = linkTarget(href, options);
		const label = this.parser.parseInline(tokens);
		const hint = title ? ' title="' + escape(title) + '"' : '';
		return url ? '<a href="' + escape(url) + '"' + hint + '>' + label + '</a>' : label;
	};
	// 尚无需要加载的图片。只显示替代文字，杜绝文档在打开时向第三方发请求。
	renderer.image = ({ text }) => escape(text);
	renderer.html = ({ text }) => escape(text);
	renderer.table = function (token) {
		return '<div class="table-scroll">' + Renderer.prototype.table.call(this, token) + '</div>\n';
	};
	const markdown = correctPublishedMarkup(source, options);
	return { html: marked.parse(markdown, { renderer, async: false }), headings };
}
