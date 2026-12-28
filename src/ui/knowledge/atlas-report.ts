/**
 * @file src/ui/knowledge/atlas-report.ts
 * @description 从同一份全库统计和核验后的原文判断生成摘要与独立 HTML
 * @module ui/knowledge/atlas-report
 * @depends core/knowledge-atlas, ui/knowledge/atlas-view, i18n
 */
import { get } from 'svelte/store';
import type { AtlasReport } from '../../core/knowledge-atlas';
import { langStore, tNow } from '../../i18n';
import { articleHtml, articleStyles, articleSummary } from './atlas-article';
import { board, focusStyles } from './atlas-board';
import { changes, features, utc } from './atlas-features';
import { atlasStyles } from './atlas-styles';
import { atlasView, endpoints, serial, strength, type AtlasView } from './atlas-view';
import { escape } from './report-text';

const sections = ['map', 'features', 'relations', 'sources'] as const;

function restricted({ scope }: AtlasReport) {
	return !!scope?.folder || scope?.since !== undefined || scope?.until !== undefined;
}

function titleFor(report: AtlasReport) {
	if (report.article) return tNow(restricted(report) ? 'atlas.subset' : 'atlas.title');
	return tNow(restricted(report) ? 'atlas.subsetStats' : 'atlas.stats');
}

function findings({ links, refs }: AtlasView) {
	if (!links.length) return `<p>${tNow('atlas.noRelation')}</p>`;
	return links.map(link => {
		const cause = link.explanation && link.attribution !== 'unknown' ?
			`<b>${tNow(`atlas.${link.attribution}`)}</b><p>${escape(link.explanation)}</p>` : `<b>${tNow('atlas.unknown')}</b>`;
		const compare = link.alternative ?
			`<div class="compare"><div>${cause}</div><div><b>${tNow('atlas.alternative')}</b><p>${escape(link.alternative)}</p></div></div>` :
			link.explanation ? cause : '';
		return `<article class="insight" id="case${link.n}">
		<div class="relid">${serial(link.n)}<span>${escape(endpoints(link))}</span><small>${tNow(`atlas.${link.kind}`)} · ${strength(link)}</small></div>
		<div><small>${tNow('atlas.phenomenon')}</small><h3>${escape(link.phenomenon)}</h3>
		<div class="proof">${tNow('knowledge.graph.support')} ${refs(link.support)}
		${link.against.length ? tNow('knowledge.graph.against') + refs(link.against) : ''}</div>
		${compare}
		${link.boundary ? `<p class="take"><b>${tNow('atlas.boundary')}</b> ${escape(link.boundary)}</p>` : ''}
		${link.next ? `<p class="take"><b>${tNow('atlas.next')}</b> ${escape(link.next)}</p>` : ''}
		<div class="proof"><a href="#${link.key}">↖ ${tNow('atlas.back')}</a></div></div></article>`;
	}).join('');
}

function sources({ citations, links, terms, read }: AtlasView) {
	if (!citations.length) return `<p>${tNow('atlas.noQuotes')}</p>`;
	const rows = citations.map(c => {
		const quote = c.quote || c.text;
		// 片段定位以零为起点，原句可能位于片段中间。
		const line = c.line + c.text.slice(0, c.text.indexOf(quote)).split('\n').length;
		const related = links.filter(l => l.support.includes(c.id) || l.against.includes(c.id));
		const back = related.map(l => `<a href="#case${l.n}">${tNow('atlas.return', { n: serial(l.n) })} ↑</a>`);
		const words = terms.filter(t => t.support.includes(c.id)).map(t => `<a href="#${t.key}">${escape(t.word)} ↑</a>`);
		return `<article id="q${c.n}" class="quote"><div class="qhead"><span class="qno">${serial(c.n)}</span>
		<b>${escape(c.path)}</b><span class="loc">${tNow('knowledge.line', { line })}</span></div>
		<blockquote>${escape(quote)}</blockquote><div class="return">${back.join('')}${words.join('')}</div></article>`;
	});
	return `<p class="sourceintro">${read}</p><div class="quotes">${rows.join('')}</div>`;
}

function method({ report, count, read }: AtlasView) {
	const { usage, census } = report;
	const totals = [
		(usage.requests > 0 || usage.tools === undefined) && tNow('atlas.requests', { n: usage.requests, input: usage.input, output: usage.output }),
		usage.tools !== undefined && tNow('atlas.tools', { n: usage.tools }),
		usage.unknown && tNow('atlas.reserved', { n: usage.unknown }),
		usage.requests && usage.used !== undefined && tNow('atlas.cost', { amount: usage.used }),
	].filter(Boolean).join(' · ');
	return `<section id="method" class="method"><h2>${tNow('atlas.method')}</h2><div class="methods">
	<article><h3>${tNow('atlas.counting')}</h3><p>${count} · ${read}</p><p>${tNow('atlas.countHelp', { n: census.unclassified })}</p></article>
	<article><h3>${tNow('atlas.legend')}</h3><p>${tNow('atlas.mapHelp')}</p></article>
	<article><h3>${tNow('atlas.strength')}</h3><p>${tNow('atlas.evidenceHelp')}</p></article></div>
	<details><summary>${tNow('atlas.usage')}</summary><p>${escape(totals)}</p></details></section>`;
}

function heading(view: AtlasView, title: string) {
	const { report, count, read, stopped } = view;
	const { scope } = report;
	const range = [scope?.folder, scope?.since !== undefined && utc(scope.since),
		scope?.until !== undefined && utc(scope.until)].filter(Boolean).join(' · ');
	if (report.article) {
		const scopeText = range ? `<small>${title} · ${escape(range)}</small><br>` : '';
		return `${scopeText}<article class="prose">${articleHtml(view)}</article>
		<div class="prose-note">${tNow('atlas.interpretation')}
		${stopped ? `<strong>${stopped}</strong>` : ''}</div>`;
	}
	return `<section class="intro"><div class="title"><h1>${title}</h1>
	${range ? `<small>${escape(range)}</small>` : ''}
	<p><strong>${stopped} ${tNow('atlas.noArticle')}</strong></p><p>${count} · ${read}</p>
	</div></section>`;
}

/**
 * 交给会话正文开篇的短摘要，缺少正文时明确说明限制并回退到已有统计。
 * @param report 通过本次权限与原文核验的结果
 * @returns 交给纯文本控件显示的摘要
 */
export function atlasSummary(report: AtlasReport): string {
	const view = atlasView(report);
	const { count, read, stopped } = view;
	const { warning } = changes(view);
	if (report.article) {
		const summary = articleSummary(report.article);
		const title = restricted(report) || !summary ? titleFor(report) : '';
		return [title, summary, warning, stopped].filter(Boolean).join('\n');
	}
	// 修复: 未成稿时不能把领域排名、修改占比或图谱中的第一条关系拼成分析。
	const scope = restricted(report) && titleFor(report);
	return [scope, stopped, tNow('atlas.noArticle'), warning, count + ' · ' + read].filter(Boolean).join('\n');
}

/**
 * 生成无脚本、无外部资源的静态文档。路径与模型文字只进入转义后的显示文本。
 * @param report 与摘要共用的核验结果
 * @returns 可独立打开的受限 HTML，支持页内定位、返回和打印
 */
export function renderAtlas(report: AtlasReport): string {
	const view = atlasView(report);
	const title = titleFor(report);
	const nav = sections.map(key => `<a href="#${key}">${tNow(`atlas.${key}`)}</a>`);
	const up = `<a class="up" href="#top">${tNow('atlas.top')} ↑</a>`;
	const chapter = (key: typeof sections[number]) => `<div class="chapter" id="${key}"><h2><span>${serial(sections.indexOf(key))}.</span> ${tNow(`atlas.${key}`)}</h2>${up}</div>`;
	return `<!doctype html>
<html lang="${get(langStore) === 'zh' ? 'zh-CN' : 'en'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>${title} · Ratel</title><style>${atlasStyles}${articleStyles}${focusStyles(view)}
.appendix>summary{padding:18px 0;border-top:1px solid var(--line);font-size:16px;color:var(--accent)}
</style></head>
<body id="top"><a class="skip" href="#main">${tNow('atlas.skip')}</a>
<header><div class="wrap mast"><a class="brand" href="#top">
<svg aria-hidden="true" viewBox="0 0 40 40"><rect width="40" height="40" fill="#231f1b" rx="9"/><path fill="#faf8f1" fill-rule="evenodd" d="M8 31V8h10q10 0 10 8 0 5-5 7l5 8h-7l-5-8h-2v8zm6-13h4q4 0 4-3t-4-3h-4z"/><circle fill="#fc682c" cx="32" cy="28" r="3.3"/></svg>
<b>Ratel</b><span>${tNow('atlas.brand')}</span></a><nav aria-label="${tNow('atlas.nav')}">${nav.join('')}</nav>
<div class="edition"><time>${utc(report.census.windows.end).slice(0, 10)}</time></div></div></header>
<main class="wrap" id="main">${heading(view, title)}
<details class="appendix"><summary>${tNow('atlas.appendix')}</summary>
${board(view)}<div class="caption"><span>${view.count} · ${view.read}</span><a href="#method">${tNow('atlas.method')} ↘</a></div>
${chapter('features')}${features(view)}
${chapter('relations')}${findings(view)}
${chapter('sources')}${sources(view)}${method(view)}</details></main>
<footer><div class="wrap"><b>Ratel</b><span>${tNow('atlas.copy')}</span>${up}</div></footer></body></html>`;
}
