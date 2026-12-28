/**
 * @file src/ui/knowledge/report-diagram.ts
 * @description 独立报告中的判断、主题和引文。原生单选切换，SVG 仅绘制数值路径。
 * @module ui/knowledge/report-diagram
 */
import { tNow } from '../../i18n';
import { reportNodes, type Finding, type ReportNode } from './report-map';
import { escape } from './report-text';

// 单次模型返回至多八个事实。限定一张图对应一个判断，避免把不同判断的反例叠加计票。
// 坐标使用画布的百分比，连线与标签共用端点，文字始终使用浏览器的正常字号。
type Point = [number, number];
const layouts: Point[][] = [
	[], [[16,50]], [[16,50],[84,50]],
	[[17,25],[83,25],[50,79]],
	[[18,23],[82,23],[19,74],[81,74]],
	[[16,29],[50,12],[84,29],[23,76],[77,76]],
	[[16,25],[50,11],[84,25],[16,69],[50,79],[84,69]],
	[[16,17],[50,10],[84,17],[16,48],[84,48],[21,78],[79,78]],
	[[16,17],[50,10],[84,17],[16,45],[84,45],[16,73],[50,83],[84,73]],
];

function highlighted(quote:string, action:string):string {
	const i=quote.indexOf(action);
	if (i<0 || !action || i!==quote.lastIndexOf(action)) return escape(quote);
	return escape(quote.slice(0,i))+'<mark>'+escape(action)+'</mark>'+escape(quote.slice(i+action.length));
}

function branch(node:ReportNode, id:string, group:string, [x,y]:Point, max:number, checked:boolean) {
	const {side,coverage,label,count,citations}=node;
	const weight=tNow(side==='support'?'mapGraph.supports':'mapGraph.against',{n:count});
	const coverageLabel=coverage===null?tNow('mapGraph.note'):tNow('mapGraph.coverage',{n:coverage});
	const size=coverage===null?48:Math.round(38+46*Math.sqrt(coverage/max));
	const bend=x===50?6:0;
	const curve=`M50 50 C${50+(x-50)*0.6+bend} 50, ${x+bend} ${50+(y-50)*0.4}, ${x} ${y}`;
	// 只允许本地生成的数字进入样式和 SVG 属性。引文、文件名和模型回复只作为文本。
	return `<div class="branch ${side}" style="--x:${x}%;--y:${y/100};--size:${size}px">
	<input class="map-node" type="radio" id="${id}" name="${group}"${checked?' checked':''}>
	<label for="${id}">
		<span class="node-disc${coverage===null?' note':''}">${coverage??tNow('mapGraph.note')}</span>
		<strong>${escape(label)}</strong><span class="tally">${weight}</span>
	</label>
	<svg class="map-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="${curve}" fill="none" stroke-width="${1+count*1.8}" vector-effect="non-scaling-stroke"/></svg>
	<div class="node-proof">
		<div><b>${escape(label)}</b> <span>${coverageLabel} · ${weight}</span></div>
		${citations.map(c=>`<p><a href="#e${c.id}">${tNow('mapGraph.evidence')} [${c.id}]</a> ${highlighted(c.fact.quote,c.fact.action)}</p>`).join('')}
	</div></div>`;
}

function diagram(finding:Finding, nodes:ReportNode[], index:number, max:number): string {
	const {edge,support,against}=finding;
	const positions=layouts[nodes.length];
	if (!positions || !nodes.length) return '';
	const kind=tNow(`knowledge.graph.${edge.kind}`);
	const shared=support[0]!.fact.action.trim();
	const common=shared.length>0 && shared.length<=10 && support.every(c=>c.fact.action.trim()===shared);
	const stage=tNow(finding.probe?'miningReport.probe':finding.crossGroup?'miningReport.synthesis':'miningReport.extract');
	const group='proof-'+index;
	const counts=tNow('miningReport.counts',{support:new Set(support.map(c=>c.path)).size,against:new Set(against.map(c=>c.path)).size});
	const height=nodes.length<=2?270:nodes.length===4?380:nodes.length<=6?480:564;
	const direction=edge.from && edge.to ? `<b>${escape(edge.from.action)} → ${escape(edge.to.action)}</b> · ` : '';
	return `<section class="relation-map" id="diagram-${index}">
	<div class="map-intro">
		<small>${tNow('miningReport.hypothesis')} ${String(index).padStart(2,'0')} · ${stage} · ${kind}</small>
		<small>${counts}</small>
		<h3>${direction}${escape(edge.claim)}</h3>
	</div>
	<div class="plot" style="--height:${height}px" role="group" aria-label="${tNow('mapGraph.choose')}">
		<div class="sky" aria-hidden="true"></div>
		<a class="hub" href="#r${index}" title="${tNow('mapGraph.detail')}">
			<strong>${common?escape(shared):kind}</strong><span>${common?kind:stage} ↘</span>
		</a>
		${nodes.map((node,i)=>branch(node,group+'-'+i,group,positions[i]!,max,i===0)).join('')}
	</div>
	</section>`;
}

/** 只绘制已通过出处检查的判断。主题分布和正文保留完整的独立阅读路径。 */
export function renderReportMap(findings:Finding[], topics:readonly {title:string;paths:ReadonlySet<string>}[]):string {
	const maps=findings.map(f=>reportNodes(f,topics));
	const max=Math.max(1,...maps.flatMap(nodes=>nodes.map(n=>n.coverage??0)));
	return `<div class="map-heading"><h2>${tNow('mapGraph.title')}</h2>
	<span class="map-key"><i></i>${tNow('knowledge.graph.support')} <i></i>${tNow('miningReport.opposing')}</span></div>
	<p class="meta">${tNow('mapGraph.legend')} ${tNow('mapGraph.choose')}</p>
	<div class="maps" role="group" aria-label="${tNow('mapGraph.switch')}">
	${findings.map((finding,i)=>{
		const tab=findings.length===1?'':`<input class="map-choice" type="radio" name="finding" id="select-${i+1}"${i===0?' checked':''}>
		<label for="select-${i+1}">${i+1} · ${tNow(`knowledge.graph.${finding.edge.kind}`)}</label>`;
		return tab+diagram(finding,maps[i]!,i+1,max);
	}).join('')}
	</div>`;
}

export const mapStyles=`
.map-heading,.map-intro,.map-key,.maps{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
.map-heading,.map-intro{justify-content:space-between}
.map-heading{margin-top:1.6rem;padding-bottom:.5rem;border-bottom:1px solid var(--ink)}
.map-heading h2{margin:0;padding:0;border:0}
.map-key{font-size:.87rem}
.map-key i{width:1.85rem;border-top:3px solid var(--accent)}
.map-key i+i{border-top:2px dashed #b84e24;margin-left:.6rem}
.maps{position:relative;margin-top:.8rem}
.map-node,.map-choice{position:absolute;clip-path:inset(50%);width:1px;height:1px;margin:0}
.map-choice{top:0;left:0}
.map-node{top:calc(var(--height)*var(--y));left:var(--x)}
.maps label{cursor:pointer}
.map-choice+label{font-size:.9rem;border:1px solid var(--line);padding:.18rem .8rem;border-radius:2rem}
.map-choice+label:hover{background:var(--wash)}
.map-choice:checked+label{background:var(--ink);color:#fff;border-color:var(--ink)}
.map-choice:focus-visible+label,.map-node:focus-visible+label .node-disc{outline:3px solid #ba701b;outline-offset:5px}
.relation-map{width:100%;order:1;min-width:0;background:#fffef9;border:1px solid var(--line);border-radius:12px}
.map-choice:not(:checked)+label+.relation-map,.node-proof{display:none}
.map-intro{padding:1rem 1.25rem;gap:.25rem .8rem;border-bottom:1px solid var(--line)}
.map-intro h3{width:100%;font-weight:600;line-height:1.55;text-wrap:pretty}
.plot{position:relative;isolation:isolate;--ink2:#13745d;padding-top:var(--height);line-height:1.4}
.sky,.map-line{position:absolute;top:0;left:0;width:100%;height:var(--height);pointer-events:none}
.sky{background:radial-gradient(#cdded6 .85px,transparent 1px) center/17px 17px,#f4f8f3}
.map-line{stroke:var(--tone);opacity:.58}
.against path{stroke-dasharray:7 5}
.against{--tone:#ac411a;--fill:#fff0dd}
.support{--tone:var(--ink2);--fill:#e1f2e8}
.branch label,.hub{display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;text-align:center;position:absolute;z-index:1}
.branch label{top:calc(var(--height)*var(--y));left:var(--x);transform:translateX(-50%);width:29%;max-width:190px}
.node-disc,.hub{border-radius:50%;align-content:center;font-weight:650}
.node-disc{display:grid;place-items:center;width:var(--size);height:var(--size);margin-top:calc(var(--size)*-.5);background:var(--fill);border:1.5px solid currentColor;color:var(--tone);font-size:1.12rem;font-variant-numeric:tabular-nums}
.node-disc.note{border-radius:12px;font-size:.78rem}
.branch label strong,.tally{max-width:100%;background:#f4f8f3;padding-inline:3px}
.branch label strong{margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.98rem;min-width:0}
.tally{color:var(--tone);font-size:.82rem}
.map-node:checked+label .node-disc{background:var(--tone);color:white;border-color:var(--tone);box-shadow:0 0 0 4px #fffef9,0 0 0 6px var(--tone)}
.branch label:hover .node-disc{outline:2px solid var(--tone);outline-offset:4px}
.map-node:checked~svg,.branch label:hover~svg{opacity:1}
.hub{top:calc(var(--height)*.5);left:50%;transform:translate(-50%,-50%);width:clamp(92px,22vw,135px);aspect-ratio:1;color:#fff;background:var(--ink);box-shadow:0 0 0 6px #f4f8f3,0 0 0 7px #7eaa99;text-decoration:none;padding:8px}
.hub strong{font-size:1.24rem;line-height:1.2}
.hub span{color:#c1e3d4;font-size:.81rem;margin-top:4px}
.hub:hover,.hub:focus-visible{background:#00543e;outline:2px solid var(--accent);outline-offset:6px}
.map-node:checked~.node-proof{display:block}
.node-proof{padding:.9rem 1.25rem;border-top:1px solid var(--line);line-height:1.6}
.node-proof div{color:var(--tone)}
.node-proof div span,.node-proof a{font-size:.87rem;color:var(--tone)}
.node-proof p{margin-bottom:0}
.node-proof mark{color:var(--tone);background:var(--fill);font-weight:600}
.node-proof a{white-space:nowrap;margin-right:.35rem}
@media(max-width:600px){
.map-intro,.node-proof{padding:.75rem}
.branch label strong,.tally{font-size:.78rem}
.hub strong{font-size:.95rem}
.hub span{font-size:.72rem}
.node-disc{width:calc(var(--size)*.8);height:calc(var(--size)*.8);font-size:.9rem;margin-top:calc(var(--size)*-.4)}
.node-disc.note{font-size:.7rem}
}
@media print{.map-choice+label{display:none}.relation-map{break-inside:avoid;print-color-adjust:exact}}
`;
