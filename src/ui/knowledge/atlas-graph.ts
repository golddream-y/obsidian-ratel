/**
 * @file src/ui/knowledge/atlas-graph.ts
 * @description 离线全库图谱的布局、点阵和可选关系。只接受本地生成的坐标、样式及锚点
 * @module ui/knowledge/atlas-graph
 * @depends ui/knowledge/atlas-view, i18n
 */
import { tNow } from '../../i18n';
import { escape } from './report-text';
import { endpoints, serial, type AtlasView, type Domain, type Link } from './atlas-view';

const DOT_LIMIT = 1200;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
type Point = [number, number];
interface Node { domain: Domain; x: number; y: number; r: number }

// 中心优先留给连接领域最多的节点，周围五个位置优先放它的邻居。
// 其余领域沿用同一面积比例，按行追加，避免为大库缩小字号。
function layout(view: AtlasView, narrow: boolean) {
	const { domains, hub } = view;
	const width = narrow ? 374 : 800, height = 420;
	const columns = narrow ? 2 : 4, rowHeight = narrow ? 150 : 190;
	const places: Point[] = narrow
		? [[185, 190], [82, 75], [296, 73], [296, 319], [63, 295], [175, 357]]
		: [[389, 200], [148, 126], [646, 103], [658, 316], [190, 322], [404, 355]];
	if (domains.length <= 2) {
		places[0] = domains.length === 1 ? [width / 2, 210] : narrow ? [106, 117] : [230, 210];
		places[1] = narrow ? [268, 300] : [570, 210];
	} else if (domains.length === 3) {
		places[0] = narrow ? [185, 290] : [390, 273];
	}
	const ordered = [...domains].sort((a, b) => {
		const rank = (d: Domain) => d === hub ? 2 : hub?.neighbors.has(d.id) ? 1 : 0;
		return rank(b) - rank(a);
	});
	const max = Math.max(1, ...domains.map(d => d.primary));
	const nodes = ordered.map((domain, i): Node => {
		const j = i - places.length;
		const [x, y] = places[i] ?? [(j % columns + .5) * width / columns, height + (Math.floor(j / columns) + .5) * rowHeight];
		const r = (narrow ? 37 : 56) * Math.sqrt(domain.primary / max);
		return { domain, x, y, r };
	});
	return { width, height: height + rowHeight * Math.ceil(Math.max(0, nodes.length - places.length) / columns), nodes };
}

/** 小点只显示完整的一组，点数上限与笔记总数解耦。 */
function cloud({ domain, x, y, r }: Node, stride: number, narrow: boolean, height: number) {
	const count = Math.floor(domain.primary / stride);
	const outer = Math.min(r * 2 + 8, y - 5, height - y - 5, x - 5, (narrow ? 374 : 800) - x - 5);
	const inner = r + 5;
	const dots = Array.from({ length: count }, (_, i) => {
		// 等面积螺旋，半径与明度变化只为分辨邻近的小点。
		const angle = i * GOLDEN_ANGLE;
		const radius = Math.sqrt(inner ** 2 + (outer ** 2 - inner ** 2) * i / count);
		const size = (narrow ? 1.08 : 1.8) * (1 + .4 * Math.sin(i * 41));
		return `<circle class="note" cx="${(radius * Math.cos(angle)).toFixed(1)}" cy="${(radius * Math.sin(angle)).toFixed(1)}" r="${size.toFixed(1)}" opacity="${(.55 + .23 * Math.cos(i)).toFixed(2)}"/>`;
	}).join('');
	return `<g class="nebula ${domain.key}" fill="${domain.color}" transform="translate(${x} ${y})">
	<circle r="${outer * .93}" opacity=".04"/><circle r="${inner}" fill="none" stroke="${domain.color}" opacity=".32"/>${dots}</g>`;
}

/** 只缩短图内长名称，完整名称保留在提示、侧栏和可访问标签中。 */
function label(name: string, width: number) {
	const chars = Array.from(name);
	let used = 0;
	for (let i = 0; i < chars.length; i++) {
		used += /[\u0020-\u007e]/u.test(chars[i]!) ? .62 : 1;
		if (used > width) return chars.slice(0, Math.max(1, i - 1)).join('') + '…';
	}
	return name;
}

function planet({ domain: d, x, y, r }: Node, narrow: boolean) {
	const outside = r < (narrow ? 17 : 24);
	const font = outside ? (narrow ? 11 : 14) : Math.max(narrow ? 9 : 11, Math.min(narrow ? 14 : 19, r * .4));
	const name = label(d.name, outside ? 6 : r * 1.7 / font);
	const count = d.primary.toLocaleString('en-US');
	const neighbors = d.neighbors.size;
	const title = escape(`${d.name} · ${count} ${tNow('common.docs')}` + (neighbors ? ' · ' + tNow('atlas.connects', { n: neighbors }) : ''));
	return `<a href="#${d.key}" class="planet ${d.key}" aria-label="${title}" transform="translate(${x} ${y})">
	<title>${title}</title><circle class="halo" r="${Math.max(19, r + 4)}" fill="transparent" stroke="${d.color}" stroke-width="2"/>
	<circle class="sun" r="${r}" fill="${d.color}"/>
	${neighbors ? `<g transform="translate(${.75 * r + 3} ${-.75 * r - 3})"><circle r="10" fill="var(--panel)" stroke="${d.color}"/>
	<text y="4" font-size="11" font-weight="650" fill="var(--ink)" text-anchor="middle">${neighbors}</text></g>` : ''}
	<g transform="translate(0 ${outside ? r + font + 5 : 0})" text-anchor="middle" fill="${outside ? 'var(--ink)' : '#fff'}">
	${outside ? `<rect width="${font * 6.7}" x="${-font * 3.35}" y="${-font * 1.2}" height="${font * 2.6}" fill="var(--panel)" rx="4"/>` : ''}
	<text font-size="${font}" font-weight="650" y="-2">${escape(name)}</text>
	<text font-size="${font * .87}" font-family="var(--mono)" y="${font}">${count}</text></g></a>`;
}

function wire(link: Link, a: Node, b: Node, variant: string) {
	const distance = Math.hypot(b.x - a.x, b.y - a.y);
	const dx = (b.x - a.x) / distance, dy = (b.y - a.y) / distance;
	const x1 = a.x + dx * a.r, y1 = a.y + dy * a.r;
	const x2 = b.x - dx * (b.r + 1), y2 = b.y - dy * (b.r + 1);
	const line = `M${x1} ${y1} L${x2} ${y2}`;
	const stroke = 1.1 + Math.sqrt(link.events) * 1.2;
	const end = link.directed ? `marker-end="url(#head-${variant})"` : 'stroke-dasharray="6 4"';
	const kind = tNow(`atlas.${link.kind}`);
	const title = escape(`${endpoints(link)} · ${kind} · ${link.phenomenon}`);
	const compact = distance - a.r - b.r < 105 || variant === 'thin';
	const width = compact ? 30 : kind.length > 7 ? 116 : 91;
	return `<a href="#${link.key}" class="wire ${link.key}" aria-label="${title}"><title>${title}</title>
	<path d="${line}" stroke="transparent" stroke-width="25"/><path class="thread" d="${line}" stroke="var(--edge)" stroke-width="${stroke}" ${end}/>
	<g transform="translate(${(x1 + x2) / 2} ${(y1 + y2) / 2})"><rect x="${-width / 2}" y="-12" width="${width}" height="24" rx="6" fill="var(--panel)" stroke="var(--line)"/>
	<text text-anchor="middle" y="4.4" fill="var(--ink)" font-size="13">${serial(link.n)}${compact ? '' : ' · ' + kind}</text></g></a>`;
}

/**
 * 图上按发现的顺序选择不重复的相邻连接。其余关系保留数量、详情入口和完整正文。
 * @param view 本次会话的完整图谱
 * @returns 带键盘可选锚点的宽窄两套静态图及共用图例
 */
export function graph(view: AtlasView): string {
	if (!view.domains.length) return `<p>${tNow('atlas.empty')}</p>`;
	const stride = Math.max(1, Math.ceil(view.report.census.indexed / DOT_LIMIT));
	// 只连中心与邻居、外圈相邻节点。长对角线会穿过其他节点，改由领域详情直接回查。
	const outer = [1, 2, 3, 5, 4, 1];
	const { nodes } = layout(view, false);
	const seen = new Set<string>();
	const edges = view.links.flatMap(link => {
		const a = nodes.findIndex(n => n.domain === link.left), b = nodes.findIndex(n => n.domain === link.right);
		const pair = [a, b].sort().join('-');
		if (a === b || a >= 6 || b >= 6 || seen.has(pair)) return [];
		if (a && b && !outer.some((p, i) => p === a && outer[i + 1] === b || p === b && outer[i + 1] === a)) return [];
		seen.add(pair);
		return [{ link, a, b }];
	});
	const svg = (narrow: boolean) => {
		const variant = narrow ? 'thin' : 'wide';
		const { width, height, nodes } = layout(view, narrow);
		return `<svg viewBox="0 0 ${width} ${height}" class="atlas ${variant}" role="group" aria-label="${tNow('atlas.select')}">
		<defs><marker id="head-${variant}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 10 5 0 10 2 5Z" fill="var(--edge)"/></marker></defs>
		${nodes.map(node => cloud(node, stride, narrow, height)).join('')}
		${edges.map(({ link, a, b }) => wire(link, nodes[a]!, nodes[b]!, variant)).join('')}
		${nodes.map(node => planet(node, narrow)).join('')}</svg>`;
	};
	const hidden = view.links.length > edges.length ? `<a href="#relations">${tNow('atlas.partial', { shown: edges.length, total: view.links.length })} ↘</a>` : '';
	return `<div class="sky">${svg(false)}${svg(true)}</div><div class="key">
	<span><i class="little"></i>${stride === 1 ? tNow('atlas.single') : tNow('atlas.sample', { n: stride })}</span>
	${view.hub?.neighbors.size ? `<span><i class="adjacent"></i>${tNow('atlas.neighbors')}</span>` : ''}
	${edges.some(e => e.link.directed) ? `<span><i class="solid"></i>${tNow('atlas.directed')}</span>` : ''}
	${edges.some(e => !e.link.directed) ? `<span><i class="dashed"></i>${tNow('atlas.undirected')}</span>` : ''}
	${hidden}<a href="#method">${tNow('atlas.method')} ↘</a></div>`;
}
