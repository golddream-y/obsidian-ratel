/** 手册、开发参考与更新日志共享的目录，正文始终在静态 HTML 中。 */
import { renderMarkdown } from '../markdown/render.mjs';
import { esc, icon } from './layout.mjs';

const categories = { Added: '新增', Changed: '改进', Fixed: '修复', Removed: '移除', Breaking: '兼容性变更' };
function releaseNotes(source) {
	return source
		.replace(/^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/gm, '## $1\n\n$2')
		.replace(/^### (\w+)$/gm, (s, k) => (categories[k] ? '### ' + categories[k] : s));
}
function legacyReleases(content) {
	return `<details class="legacy-releases"><summary><span>展开</span><span>收起</span> 1.0 之前的版本</summary>${content}</details>`;
}
function shareGuide(base, version) {
	const url = base + 'api/' + version + '/authoring.md';
	return `<section class="share">
    <div class="share-top"><strong>把开发指南发给 AI</strong><button class="btn primary" data-copy-guide>${icon('copy')}<span>复制链接</span></button></div>
    <p>把下面的链接和你的需求一起发给 AI，它就能按 Ratel ${version} 的规范编写 Skill。</p>
    <a class="guide-url" href="${url}">${url}</a>
    <small role="status"></small></section>`;
}

export function book({ path, title, description, source, sourcePath, active, lang = 'zh-CN', version }, cfg) {
	const { base, versions } = cfg;
	const isEn = lang === 'en',
		dev = active === 'developers',
		log = active === 'releases';
	const userGuide = sourcePath.startsWith('docs/user-guide');
	let body = source;
	if (log) body = releaseNotes(source);
	// 首页的章节列表由左侧的同一组标题代替。保留所有原始章节及其直达地址。
	if (userGuide)
		body = source.split('\n\n').slice(0, 3).join('\n\n') + '\n\n' + source.slice(source.indexOf('## '));
	let { html, headings } = renderMarkdown(body, { sourcePath, base, version });
	if (dev) html = html.replace('</h1>', '</h1>' + shareGuide(base, version));
	if (log)
		html = html.replace(
			/<h2 id="([^"]+)">([^<]+)<\/h2>\s*<p>(\d{4}-\d\d-\d\d)<\/p>/g,
			(_, id, name, date) =>
				`<h2 id="${id}"><a href="#${id}">v${name}</a><time datetime="${date}">${date}</time></h2>`,
		);
	const mainSections = headings.filter((h) => h.level === 2);
	const chapters = mainSections.map(({ id, text }, i) => {
		const label = text.replace(/^\d+\. /, '');
		const number = log ? '' : `<span>${String(i + 1).padStart(2, '0')}</span>`;
		return `<a href="#${esc(id)}">${number}${log ? 'v' : ''}${esc(label)}</a>`;
	});
	// 日志按新到旧排列。渲染完再分组，以免重复的小节标题重新编号，破坏原链接。
	const cutoff = log ? mainSections.findIndex(({ text }) => text.startsWith('0.')) : -1;
	if (cutoff !== -1) {
		const start = html.indexOf(`<h2 id="${mainSections[cutoff].id}">`);
		if (start < 0 || mainSections.slice(cutoff).some(({ text }) => !text.startsWith('0.')))
			throw new Error('更新日志版本顺序或标题异常');
		html = html.slice(0, start) + legacyReleases(html.slice(start));
		const archivedLinks = chapters.splice(cutoff);
		chapters.push(legacyReleases(archivedLinks.join('')));
	}
	const links = chapters.join('');
	const resources = dev
		? `<a href="${base}api/${version}/tools.json">工具清单 JSON ${icon('diag')}</a><a href="${base}contributing/scene-skill.html">场景安装技能 ${icon('arr')}</a><a href="${base}llms.txt">Agent 文档目录 ${icon('diag')}</a>`
		: `<a href="${base}developers/${cfg.api}/">${isEn ? 'Developer guide' : '开发者中心'} ${icon('arr')}</a><a href="${base}skills/">${isEn ? 'Skills' : '技能商店'} ${icon('arr')}</a>`;
	const versionLink =
		dev && versions.length > 1
			? `<details class="editions"><summary>v${version}</summary>${versions.map((v) => `<a href="${base}developers/${v}/">v${v}</a>`).join('')}</details>`
			: `<span>v${version}</span>`;
	const placeholder = isEn ? 'Search this guide' : log ? '搜索版本或更新内容' : '搜索文档';
	const name = isEn ? 'User guide' : log ? '版本目录' : dev ? '开发者中心' : userGuide ? '使用指南' : '场景安装';
	const action = isEn ? 'Contents' : '目录';
	const content = `<div class="book ${log ? 'history' : ''}">
    <aside class="book-side">
      <div class="side-title">${name} ${versionLink}</div>
      <div class="side-actions">
        <label class="doc-search">${icon('search')}<input type="search" placeholder="${placeholder}" aria-label="${placeholder}" autocomplete="off"></label>
        <button class="toc-toggle" aria-controls="chapters" aria-expanded="false">${action}${icon('chev')}</button>
      </div>
      <div class="toc-body" id="chapters"><div class="chapters">${links}</div><div class="resources">${resources}</div></div>
      <div class="matches" aria-live="polite" hidden></div>
    </aside>
    <article class="reading">${html}
      <div class="end-links"><a href="#home">${isEn ? 'Back to top' : '回到顶部'} ↑</a>
      <a href="${base}${dev ? 'skills/' : 'developers/' + cfg.api + '/'}">${dev ? '技能商店' : isEn ? 'Developer guide' : '开发者中心'} →</a></div>
    </article>
  </div>`;
	return { path, active, lang, title, description, html: content, styles: ['books'], scripts: ['books'] };
}
