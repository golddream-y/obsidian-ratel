/**
 * @file src/ui/knowledge/atlas-board.ts
 * @description 用页内锚点联动全库图谱、领域目录和关系详情
 * @module ui/knowledge/atlas-board
 * @depends ui/knowledge/atlas-graph, ui/knowledge/atlas-view, i18n
 */
import { tNow } from '../../i18n';
import { graph } from './atlas-graph';
import { endpoints, share, strength, type AtlasView, type Domain, type Link } from './atlas-view';
import { escape } from './report-text';

function panel(view: AtlasView) {
	const { domains, report, bridge } = view;
	const max = Math.max(1, ...domains.map(d => d.primary));
	const rows = domains.map(d => `<a href="#${d.key}" class="row" style="--hue:${d.color}">
		<span class="dname"><i class="dot"></i>${escape(d.name)}</span><b>${d.primary} <small>${tNow('common.docs')}</small></b><span class="share">${escape(share(d.primary, report.census.indexed))}</span>
		<span class="track"><i style="width:${100 * d.primary / max}%"></i></span></a>`);
	return `<div class="overview"><div class="ptitle"><h3>${tNow('atlas.distribution')}</h3><small>${tNow('atlas.primary')}</small></div>
	<div class="rows">${rows.join('')}</div>
	<div class="scale">${tNow('atlas.scale', { n: report.census.indexed })}</div>
	<div class="brief">${escape(bridge)}</div></div>`;
}

function back() {
	return `<a class="back" href="#map">← ${tNow('atlas.reset')}</a>`;
}

function domainDetail(d: Domain, view: AtlasView) {
	const related = view.links.filter(l => l.left === d || l.right === d);
	const reviewed = view.report.evidence.some(e => d.clusters.includes(e.cluster));
	const status = !reviewed ? tNow('atlas.noRead') : !d.neighbors.size ? tNow('atlas.noRelation') :
		tNow('atlas.connects', { n: d.neighbors.size });
	const words = d.words.map(word => `<span>${escape(word)}</span>`).join('');
	const terms = view.terms.filter(t => t.confirmed.includes(d) || d.words.includes(t.word));
	return `<section class="detail p-${d.key}">${back()}
	<h3><i class="dot" style="--hue:${d.color}"></i>${escape(d.name)} <small>${d.primary} ${tNow('common.docs')} · ${escape(share(d.primary, view.report.census.indexed))}</small></h3>
	<p>${d.unclassified ? tNow('atlas.unassigned') : tNow('atlas.coverage', { n: d.coverage })}</p>
	${words ? `<div class="tags">${words}</div>` : ''}
	${terms.length ? `<div class="term-links"><b>${tNow('atlas.term')}</b>${terms.map(t => `<a href="#${t.key}">${escape(t.word)} · ${t.coverage} ↘</a>`).join('')}</div>` : ''}
	<p class="noteText">${status}</p>
	<div class="cross">${related.map(l => `<a href="#${l.key}">${escape(l.phenomenon)} →</a>`).join('')}</div>
	<a class="accent" href="#features">${tNow('atlas.features')} ↘</a></section>`;
}

function linkDetail(link: Link, view: AtlasView) {
	return `<section class="detail p-${link.key}">${back()}<div class="ptags">${escape(endpoints(link))}</div>
	<h3>${escape(link.phenomenon)}</h3>
	<div class="tags"><span>${tNow(`atlas.${link.kind}`)}</span><span>${strength(link)}</span></div>
	<p class="noteText">${escape(link.boundary)}</p><div class="evi">${tNow('knowledge.graph.support')} ${view.refs(link.support)}
	${link.against.length ? tNow('knowledge.graph.against') + view.refs(link.against) : ''}</div>
	<a href="#case${link.n}" class="accent">${tNow('atlas.details')} ↘</a></section>`;
}

/** 只使用显示序号生成选择器，规则数量和领域、关系总数线性相关。 */
export function focusStyles({ domains, links }: AtlasView) {
	return [...domains, ...links].map(item => {
		const sel = `#${item.key}:target ~ .board`;
		const active = 'left' in item ? [item.left, item.right] : [item];
		const edges = 'left' in item ? [item] : links.filter(l => l.left === item || l.right === item);
		const visible = [...active, ...edges].map(node => '.' + node.key).join(',');
		return `${sel} .p-${item.key}{display:block}${sel} :is(${visible}){opacity:1}${sel} :is(${visible}) .halo{opacity:1}`;
	}).join('');
}

/** 所有交互仅改变文档片段标识。图、目录、正文和证据各有返回入口。 */
export function board(view: AtlasView) {
	const { domains, links } = view;
	const routes = [...domains, ...links].map(item => `<span class="route" id="${item.key}" aria-hidden="true"></span>`);
	return `<section id="map" class="stage" aria-label="${tNow('atlas.map')}">${routes.join('')}
	<div class="board"><div class="plot"><div class="plothead"><b>
	<svg width="21" height="21" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m5 7 6 4 6-6m-6 6 5 6m-5-6-6 5"/><g fill="var(--panel)"><circle cx="5" cy="6" r="2.3"/><circle cx="11" cy="11" r="2.7"/><circle cx="17.5" cy="4.5" r="2.2"/><circle cx="16" cy="17" r="2.3"/><circle cx="5" cy="16.5" r="1.8"/></g></svg>
	${tNow('atlas.map')}</b><a class="reset" href="#map">← ${tNow('atlas.reset')}</a><span class="hint">${tNow('atlas.select')}</span></div>
	${graph(view)}</div><aside class="panel" aria-label="${tNow('atlas.distribution')}">
	${panel(view)}${domains.map(d => domainDetail(d, view)).join('')}${links.map(l => linkDetail(l, view)).join('')}</aside></div></section>`;
}
