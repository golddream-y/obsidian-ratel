/** 手册、开发参考与更新日志共享的目录，正文始终在静态 HTML 中。 */
import { renderMarkdown } from '../markdown/render.mjs';
import { esc, icon } from './layout.mjs';

const categories = { Added: '新增', Changed: '改进', Fixed: '修复', Removed: '移除', Breaking: '兼容性变更' };
// 先用原始版本号生成锚点，再给目录和正文加上 v 前缀，保留已有的直达链接。
function releaseNotes(source, options) {
	const dates = new Map();
	const markdown = source
		.replace(/^## \[Unreleased\]\s*(?=^## |(?![\s\S]))/gm, '')
		.replace(/^## \[Unreleased\]$/m, '## Unreleased')
		.replace(/^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/gm, (_, name, date) => {
			dates.set(name, date);
			return '## ' + name;
		})
		.replace(/^### (\w+)$/gm, (s, k) => (options.lang !== 'en' && categories[k] ? '### ' + categories[k] : s));
	const { html, headings } = renderMarkdown(markdown, options);
	const byId = new Map();
	for (const entry of headings.filter((h) => h.level === 2)) {
		const date = dates.get(entry.text);
		if (!date && entry.text !== 'Unreleased') throw new Error('无法识别更新日志标题 ' + entry.text);
		entry.early = entry.text.startsWith('0.');
		entry.text = date ? 'v' + entry.text : options.lang === 'en' ? 'Unreleased' : '尚未发布';
		const time = date ? `<time datetime="${date}">${date}</time>` : '';
		byId.set(entry.id, `<a href="#${esc(entry.id)}">${esc(entry.text)}</a>${time}`);
	}
	return {
		html: html.replace(/<h2 id="([^"]+)">[^<]+<\/h2>/g,
			(_, id) => `<h2 id="${id}">${byId.get(id)}</h2>`),
		headings,
	};
}
function legacyReleases(content) {
	return `<details class="legacy-releases"><summary><span>展开</span><span>收起</span> 1.0 之前的版本</summary>${content}</details>`;
}
function shareGuide({ base, api }, version, en) {
	const url = base + 'api/' + (version === api ? '' : version + '/') + (en ? 'authoring.en.md' : 'authoring.md');
	return `<section class="share">
    <div class="share-top"><strong>${en ? 'Share this guide and your task with AI' : '把指南和需求发给 AI'}</strong><button class="btn primary" data-copy-guide>${icon('copy')}<span>${en ? 'Copy link' : '复制链接'}</span></button></div>
    <p class="share-top"><a class="guide-url" href="${url}">${en ? 'View Markdown' : '查看 Markdown'}</a></p>
    <small role="status"></small></section>`;
}

export function book({ path, title, description, source, sourcePath, active, lang = 'zh-CN', version }, cfg) {
	const { base } = cfg;
	const isEn = lang === 'en',
		dev = active === 'developers',
		log = active === 'releases';
	const userGuide = sourcePath.startsWith('docs/user-guide');
	let body = source;
	// 首页的章节列表由左侧的同一组标题代替。保留所有原始章节及其直达地址。
	if (userGuide)
		body = source.split('\n\n').filter((_, i) => i !== 1).slice(0, 2).join('\n\n') + '\n\n' + source.slice(source.indexOf('## '));
	const options = { sourcePath, base, version, lang };
	let { html, headings } = log ? releaseNotes(body, options) : renderMarkdown(body, options);
	if (dev) html = html.replace('</h1>', '</h1>' + shareGuide(cfg, version, isEn));
	// 只装饰通用指南中紧跟标题的列表，分享给 AI 的 Markdown 仍是步骤的唯一来源。
	if (dev && version === cfg.api)
		html = html.replace(/(<h2 id="(?:从编写到上架|publishing-a-skill)">[^<]+<\/h2>\s*)<ol>/, '$1<ol class="skill-flow" role="list">');
	const mainSections = headings.filter((h) => h.level === 2);
	const chapters = mainSections.map(({ id, text }, i) => {
		const label = text.replace(/^\d+\. /, '');
		const number = log ? '' : `<span>${String(i + 1).padStart(2, '0')}</span>`;
		return `<a href="#${esc(id)}">${number}${esc(label)}</a>`;
	});
	// 日志按新到旧排列。渲染完再分组，以免重复的小节标题重新编号，破坏原链接。
	const cutoff = log ? mainSections.findIndex(({ early }) => early) : -1;
	if (cutoff !== -1) {
		const start = html.indexOf(`<h2 id="${mainSections[cutoff].id}">`);
		if (start < 0 || mainSections.slice(cutoff).some(({ early }) => !early))
			throw new Error('更新日志版本顺序或标题异常');
		html = html.slice(0, start) + legacyReleases(html.slice(start));
		const archivedLinks = chapters.splice(cutoff);
		chapters.push(legacyReleases(archivedLinks.join('')));
	}
	const links = chapters.join('');
	const resources = dev
		? ''
		: `<div class="resources"><a href="${base}developers/">${isEn ? 'Developer guide' : '开发者中心'} ${icon('arr')}</a><a href="${base}skills/">${isEn ? 'Skills' : '技能商店'} ${icon('arr')}</a></div>`;
	const placeholder = isEn ? (log ? 'Search releases' : 'Search this guide') : log ? '搜索版本、日期或内容' : '搜索文档';
	const name = isEn ? (log ? 'Releases' : dev ? 'Developers' : userGuide ? 'User guide' : 'Setup skills') : log ? '版本目录' : dev ? '开发者中心' : userGuide ? '使用指南' : '场景安装';
	const action = isEn ? 'Contents' : '目录';
	const content = `<div class="book ${log ? 'history' : ''}">
    <aside class="book-side">
      <div class="side-title">${name}</div>
      <div class="side-actions">
        <label class="doc-search">${icon('search')}<input type="search" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off"></label>
        <button class="toc-toggle" aria-controls="chapters" aria-expanded="false">${action}${icon('chev')}</button>
      </div>
      <div class="toc-body" id="chapters"><div class="chapters">${links}</div>${resources}</div>
      <div class="matches" aria-live="polite" hidden></div>
    </aside>
    <article class="reading">${html}
      <div class="end-links"><a href="#home">${isEn ? 'Back to top' : '回到顶部'} ↑</a>
      <a href="${base}${dev ? 'skills/' : 'developers/'}">${dev ? (isEn ? 'Skill Store' : '技能商店') : isEn ? 'Developer guide' : '开发者中心'} →</a></div>
    </article>
  </div>`;
	return { path, active, lang, title, description, html: content, styles: ['books'], scripts: ['books'] };
}
