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

// 手册隐藏产品版本，更新日志保留历史原文。文件大小、阈值和接口参数保持不变。
function publicMarkdown(source, { sourcePath }) {
	if (sourcePath === 'docs/user-guide.md') {
		return source
			.replace(/，需要 \d+\.\d+\.\d+ 或更新版本/u, '，请保持 Obsidian 更新')
			.replace(/升级到 \d+\.\d+ 后首次启动会重建索引/u, '如升级涉及索引布局变更，首次启动会重建索引');
	}
	if (sourcePath === 'docs/user-guide.en.md') {
		return source.replace(/ and requires version \d+\.\d+\.\d+ or later/u, '. Keep Obsidian up to date');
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

function linkTarget(raw, { sourcePath, base, version = 'main' }) {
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
 * @param {string} source - 公开的 Markdown 正文
 * @param {{sourcePath:string,base:string,version?:string}} options - 仓库相对路径、站点前缀与插件版本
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
	const markdown = publicMarkdown(source, options);
	return { html: marked.parse(markdown, { renderer, async: false }), headings };
}
