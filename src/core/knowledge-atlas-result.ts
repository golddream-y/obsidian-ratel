/**
 * @file src/core/knowledge-atlas-result.ts
 * @description 在本地重算领域、证据强度和概念覆盖，只接纳能反查原句的模型发现
 * @module core/knowledge-atlas-result
 * @depends marked, core/knowledge-atlas, i18n
 */
import { Lexer, walkTokens } from 'marked';
import { ATLAS_KINDS, type AtlasDomain, type AtlasEvidence, type AtlasFinding, type AtlasKind,
	type AtlasReport, type Census, type Exploration } from './knowledge-atlas';
import { tNow } from '../i18n';

type Row=Record<string,unknown>;
function row(value:unknown):value is Row {
	return !!value && typeof value==='object' && !Array.isArray(value);
}
function label(value:unknown,limit=160):value is string {
	return typeof value==='string' && !!value.trim() && value.length<=limit && !/[\p{Cc}\p{Cf}]/u.test(value);
}

const marker=/\[(e[1-9]\d*)\]/gu;
// 只认独立编号和箭头两端，保留单词、科学计数法、小数和已有 Markdown 标记中的数字。
const bareMarker=/(?<=^|[\p{Script=Han}。\s(（，、；：“‘→←↔])e[1-9]\d*(?=$|[\p{Script=Han}\s)），、；：。！？”’→←↔])/gu;
const currencyBefore=/(?:\p{Sc}|人民币|USD|CNY|RMB)[ \t]*$/iu;
const unitAfter=/^[ \t]*(?:\p{Sc}|[%‰％]|[万亿千]?(?:美元|欧元|港元|日元|元|块钱)|个?(?:小时|分钟|毫秒|秒|工时|人天|天|日|周|月|季度|年)|USD|CNY|RMB)/iu;
// 只允许本地解析器标记自由正文，旧协议的模型字段不能切换核验规则。
const narrative=Symbol();

// 只识别写作材料自带的列名。比较时忽略排版与数值，不要求文章出现任何指定标题或句式。
const projectionLabels=new Set([
	'范围 纳入 缺失 重复 未完成 未归类 前期修改 后期修改',
	'主题 互斥 可重叠 已省略关键词 向量候选 相似只供选材 编号 同源组 修改期 距中心 偏离分位',
	'cluster primary sources neighbor previous recent degree dispersion templateshare formats words date weekday repeat',
	'a b overlap jaccard similarity',
].join(' ').split(' '));

function onlyEcho(body:string,evidence:Iterable<AtlasEvidence>):boolean {
	const letters=(s:string)=>(s.normalize('NFKC').toLowerCase().replace(/\be\d+\b/gu,'').match(/\p{L}+/gu)??[])
		.filter(word=>!projectionLabels.has(word)).join('');
	let rest=letters(body);
	// 逐段照抄、倒序拼接和多次重复都不构成新判断。哪怕短评紧跟大段引用也要保留。
	const originals=Array.from(evidence,e=>letters(e.text)).filter(Boolean).sort((a,b)=>b.length-a.length);
	if (originals.some(original=>original.includes(rest))) return true;
	// 修复:每份材料只摘一句时，拼接结果不会命中任何完整原文。按出处和句界拆开检查，保留另写的短评。
	const excerpts=body.replace(marker,'\n').split(/[\n。！？!?]|\.\s+/u).map(letters).filter(Boolean);
	if (excerpts.every(part=>originals.some(original=>original.includes(part)))) return true;
	for (const original of originals) rest=rest.replaceAll(original,'');
	return !rest;
}

// 和报告渲染使用相同的 Markdown 分词，链接目标、代码和注释里的编号不能充当可回查的出处。
function visibleCitations(article:string,evidence:Iterable<AtlasEvidence>):Set<string>|undefined {
	const ids=Array.from(article.matchAll(marker),m=>m[1]!);
	if (!ids.length) return;
	// 排除嵌套、候选编号、伪造的显示序号以及模型自行拼出的复合编号。
	const rest=article.replace(/(?<!\[)\[e[1-9]\d*\](?!\])/gu,'').normalize('NFKC');
	if (/[[【]\s*\^?\s*(?:[ep]\s*)?\d/iu.test(rest)) return;
	const visible:string[]=[];
	try {
		void walkTokens(Lexer.lex(article),token=>{
			if (token.type==='text' && !token.tokens && typeof token.text==='string') visible.push(token.text);
		});
	} catch {
		return;
	}
	const body=visible.join(' ');
	// 排除只有标记、符号或简短失败回执的输出。
	const plain=body.replace(marker,'');
	if (body.match(marker)?.length!==ids.length || (plain.match(/\p{L}/gu)?.length??0)<6 || onlyEcho(body,evidence)) return;
	return new Set(ids);
}

/**
 * 将自由正文中的证据编号绑定到实际送达的完整片段，交给既有的引文与数值核验。
 * @param text 最终综合返回的 Markdown
 * @param evidence 本轮发给模型的原文
 * @param draft 取证结束时可选的领域与关系
 * @returns 待核验的综合结果，缺少可核实依据时不交稿
 */
export function parseNarrative(text:string,evidence:readonly AtlasEvidence[],draft?:unknown):unknown {
	const original=text.trim().replace(/\[[ \t]*(e[1-9]\d*)[ \t]*\]/gu,'[$1]');
	// 修复:推理中复述已正式引用的编号时，不把编号当作统计。金额和时长仍须核对原句。
	const cited=new Set(evidence.filter(p=>original.includes('['+p.id+']')).map(p=>p.id));
	const article=original.replace(bareMarker,(id:string,offset:number)=>{
		if (!cited.has(id) || currencyBefore.test(original.slice(0,offset)) || unitAfter.test(original.slice(offset+id.length))) return id;
		return '['+id+']';
	});
	// 修复:旧格式截断、解析失败时，不能把其中残存的正文片段当成作者收到的成稿。
	if (!evidence.length || /^(?:\{|\[\s*["{]|")|"(?:article|citations|findings|domains)"\s*:/u.test(article)) return;
	const ids=visibleCitations(article,evidence);
	if (!ids) return;
	const citations=evidence.filter(p=>ids.has(p.id)).map(p=>({id:p.id,quote:p.text}));
	if (!citations.length || new Set(citations.map(c=>c.id)).size!==citations.length) return;
	const appendix=row(draft)?draft:{};
	return {[narrative]:true,article,citations,domains:appendix.domains,findings:appendix.findings};
}

// 领域名不能代替统计结论。保留 3D、ISO 27001 等正常主题用语。
function validName(value:unknown):value is string {
	return label(value,48) && !/[%‰↑↓↗↘¥$€£]|占比|百分之|增长|下降|降低|提高|翻倍|涨幅|跌幅|同比|环比|增加|减少|[0-9一二三四五六七八九十百千万亿两]\s*(?:[万亿元篇次人倍份项块条]|pp\b|percent)|\b(?:grew|rose|fell|growth|increase[d]?|decrease[d]?|decline[d]?|percent)\b/iu.test(value.normalize('NFKC'));
}

function partition(census:Census, raw:unknown):AtlasDomain[] {
	const byId=new Map(census.clusters.map(cluster=>[cluster.id,cluster]));
	const mapped=new Set<number>();
	const domains:AtlasDomain[]=[];
	function add(name:string,ids:number[]) {
		const clusters=ids.map(id=>byId.get(id)!);
		const paths=new Set(clusters.flatMap(cluster=>cluster.paths));
		domains.push({
			id:ids[0]!,name,clusters:ids,words:[...new Set(clusters.flatMap(c=>c.words))],
			primary:clusters.reduce((n,c)=>n+c.primaryPaths.length,0),coverage:paths.size,
			previous:clusters.reduce((n,c)=>n+c.previous,0),recent:clusters.reduce((n,c)=>n+c.recent,0),
		});
	}
	if (Array.isArray(raw)) {
		for (const value of raw) {
			if (!row(value) || !validName(value.name) || !Array.isArray(value.clusters) || !value.clusters.length) return partition(census,null);
			const ids:number[]=[];
			for (const id of value.clusters as unknown[]) {
				if (typeof id!=='number' || !byId.has(id) || mapped.has(id)) return partition(census,null);
				mapped.add(id);
				ids.push(id);
			}
			add(value.name,ids.sort((a,b)=>a-b));
		}
	}
	for (const c of census.clusters) if (!mapped.has(c.id)) {
		add(c.words.slice(0,3).join(' · ') || tNow('discovery.cluster',{n:c.id}),[c.id]);
	}
	// 一个来源的多个小簇合并后，原先得票最多的单簇不一定仍是主领域。
	if (census.votes && domains.some(d=>d.clusters.length>1)) {
		const lookup=new Map(domains.flatMap(d=>d.clusters.map(id=>[id,d] as const)));
		for (const domain of domains) domain.primary=domain.previous=domain.recent=0;
		for (const {members,period} of census.votes) {
			const totals=new Map<AtlasDomain,{count:number;distance:number}>();
			for (const member of members) {
				const domain=lookup.get(member.cluster);
				if (!domain) continue;
				const total=totals.get(domain)??{count:0,distance:0};
				total.count+=member.count;
				total.distance+=member.distance;
				totals.set(domain,total);
			}
			const winner=[...totals].sort(([a,x],[b,y])=>y.count-x.count ||
				x.distance/x.count-y.distance/y.count || a.id-b.id)[0]?.[0];
			if (!winner) continue;
			winner.primary++;
			if (period) winner[period]++;
		}
	}
	return domains.sort((a,b)=>b.primary-a.primary || a.id-b.id);
}

interface Reference {part:AtlasEvidence;quote:string;event?:string}
// 修复:唯一子串仍能截掉否定或条件。所有出处统一核验句界，只允许省略行首的列表标记。
function completeQuote(text:string,quote:string):boolean {
	quote=quote.trim();
	const start=text.indexOf(quote);
	if (start<0 || start!==text.lastIndexOf(quote)) return false;
	const prefix=text.slice(0,start);
	const suffix=text.slice(start+quote.length);
	const line=prefix.slice(prefix.lastIndexOf('\n')+1);
	// Markdown 段内单换行不能切断否定或条件。空行、列表项和标题才允许独立成段。
	const nextBlock=/^[ \t]*\r?\n[ \t]*(?:\r?\n|(?:[-+*]|\d+[.)]|#{1,6})[ \t]+)/u;
	const begins=!prefix.trim() || /^[ \t]*(?:[-+*]|\d+[.)])[ \t]+$/u.test(line) ||
		/(?:[。！？!?][”’」』"]?\s*|\.\s+|\n[ \t]*\r?\n[ \t]*|(?:^|\n)#{1,6}[ \t]+[^\n]*\n[ \t]*)$/u.test(prefix) ||
		(!line.trim() && /^(?:[-+*]|\d+[.)])[ \t]+/u.test(quote));
	const ends=!suffix.trim() || nextBlock.test(suffix) ||
		/[。！？!?][”’」』"]?$/u.test(quote) || (quote.endsWith('.') && /^\s/u.test(suffix));
	return begins && ends;
}

function quotes(raw:unknown,parts:Map<string,AtlasEvidence>):Reference[]|undefined {
	if (!Array.isArray(raw) || raw.length>parts.size) return;
	const seen=new Set<string>();
	const found:Reference[]=[];
	for (const value of raw) {
		if (!row(value) || typeof value.id!=='string' || seen.has(value.id) ||
			typeof value.quote!=='string' || value.quote.trim().length<3) return;
		const part=parts.get(value.id);
		if (!part || !completeQuote(part.text,value.quote)) return;
		seen.add(value.id);
		found.push({part,quote:value.quote,event:label(value.event,48)?value.event:undefined});
	}
	return found;
}

// 先隔开中文句读，再归一化全角字符。只移除完整的千位分组，避免把两项数字拼成一项。
// 正文与关系共用单位核验，不能借用统计中的同值篇数为金额或时长作证。
function numbers(s:string):string[] {
	return (s.replaceAll('，','、').normalize('NFKC').match(
		/(?:[¥$€£]\s*|(?:人民币|USD|CNY|RMB)\s*)?\d+(?:,\d+)*(?:\.\d+)?(?:\s*(?:%|[万亿千]?(?:美元|欧元|港元|日元|元|块钱)|小时|分钟|毫秒|秒|工时|人天|天|USD|CNY|RMB))?/giu,
	)??[]).map(n=>n.replace(/\s+/gu,'').toUpperCase()
		.replace(/\d+(?:,\d+)+/u,group=>/^\d{1,3}(?:,\d{3})+$/u.test(group)?group.replaceAll(',',''):group));
}

// 只初筛找不到出处的数字。数值吻合不能证明模型对分母、对象或因果的解读正确。
function numberFilter(census:Census,domains:AtlasDomain[],isNarrative:boolean,observed:readonly number[]=[]) {
	const {previous,recent,start,split,end}=census.windows;
	const days=(split-start)/86_400_000;
	const known=new Set([census.indexed,census.total,census.unclassified,census.missing,census.duplicates,
		census.incomplete,previous,recent,domains.length,census.clusters.length].map(String));
	function add(count:number,base:number) {
		known.add(String(count));
		const percent=base ? Math.round(1000*count/base)/10 : 0;
		if (base) known.add(percent+'%');
		return percent;
	}
	if (isNarrative) for (const metric of observed) if (Number.isFinite(metric)) known.add(String(metric));
	function distribution(d:{previous:number;recent:number},primary:number,coverage:number) {
		add(primary,census.indexed);
		known.add(String(coverage));
		const before=add(d.previous,previous), after=add(d.recent,recent);
		if (previous && recent) known.add(String(Math.round(Math.abs(after-before)*10)/10));
	}
	for (const d of domains) distribution(d,d.primary,d.coverage);
	// 修复:正文写作依据原簇，图谱归并后仍须按原簇分母核实当时看到的数值。
	if (isNarrative) for (const c of census.clusters) distribution(c,c.primaryPaths.length,c.paths.length);
	return (paragraph:string,refs:Reference[])=>{
		// 未获正式引用的裸编号即使碰巧等于某一项统计，也不能据此通过核验。
		if (isNarrative && paragraph.match(bareMarker)) return false;
		// 原句中的数字只供引用它的段落使用。领域名、引用编号和列表序号不当成统计。
		let text=paragraph.replace(/\[e\d+\]|^\s*\d+[.)]\s/gmu,'');
		// 修复:模型已知统计窗口长度。只核销明确描述窗口的数字，不能把周期当作事件耗时。
		if (isNarrative && days>0 && split-start===end-split) {
			text=text.replace(/(?:前后(?:两期)?各|两期各|每期|最近|过去|此前)\s*(\d+)\s*天|(?<![\d.])(\d+)\s*天(?=\s*(?:窗口|统计期))/gu,
				(label:string,period?:string,window?:string)=>Number(period??window)===days?'':label);
		}
		for (const d of domains) if (/\d/u.test(d.name)) text=text.replaceAll(d.name,'');
		const local=refs.flatMap(ref=>numbers(ref.quote));
		return numbers(text).every(n=>known.has(n) || local.includes(n));
	};
}

// 工具只反馈段落位置和问题类型，不把原文、路径或数值复制到报错和日志中。
type ReportIssue = (kind:'citation'|'number'|'finding',paragraph:number)=>void;

// 单独校验正文引用。伪造或无法定位的编号不能变成页内链接，其他已核实出处仍可回查。
function manuscript(payload:Row,parts:Map<string,AtlasEvidence>,census:Census,domains:AtlasDomain[],observed?:readonly number[],issue?:ReportIssue) {
	const refs=new Map<string,Reference>();
	let invalid=false;
	const raw=payload.article;
	if (typeof raw!=='string' || !raw.trim()) return {refs,invalid:raw!==undefined};
	if (Array.isArray(payload.citations)) {
		const seen=new Set<string>();
		for (const item of payload.citations as unknown[]) {
			const ref=quotes([item],parts)?.[0];
			if (!ref) {invalid=true;continue;}
			const id=ref.part.id;
			if (seen.has(id)) {
				refs.delete(id);
				invalid=true;
			} else refs.set(id,ref);
			seen.add(id);
		}
	}
	// 不能悄悄删掉引用标记却留下失去依据的断言。按段剔除，保留其余正文与原有顺序。
	const supported=numberFilter(census,domains,narrative in payload,observed);
	const article=raw.trim().split(/\r?\n(?:[ \t]*\r?\n)+/u).filter((paragraph,index)=>{
		const ids=Array.from(paragraph.matchAll(/\[(e\d+)\]/gu),match=>match[1]!);
		const cited=ids.flatMap(id=>refs.get(id)??[]);
		const validIds=ids.length===cited.length && (!(narrative in payload) || !paragraph.match(bareMarker));
		if (validIds && supported(paragraph,cited)) return true;
		issue?.(validIds?'number':'citation',index+1);
		invalid=true;
		return false;
	}).join('\n\n');
	// 修复:核验后某些编号只在被剔除的段落中出现，不能用它们支持剩余推断或先前的关系。
	if (narrative in payload && invalid) {
		const remaining=visibleCitations(article,parts.values());
		for (const id of refs.keys()) if (!remaining?.has(id)) refs.delete(id);
	}
	if (!article || (narrative in payload && !refs.size)) {
		refs.clear();
		return {refs,invalid:true};
	}
	return {article,refs,invalid};
}

// 场景和同源版本均去重。未知不增加实践次数，同一来源转述两次不能算两次独立支持。
function eventCount(refs:Reference[]) {
	const sets=new Map<string,Set<string>>();
	for (const ref of refs) {
		if (!ref.event) continue;
		const key='event:'+ref.event;
		const group='group:'+ref.part.group;
		const joined=new Set([key,group,...sets.get(key)??[],...sets.get(group)??[]]);
		for (const id of joined) sets.set(id,joined);
	}
	return new Set(sets.values()).size;
}

function finding(raw:unknown,parts:Map<string,AtlasEvidence>,map:Map<number,number>,cite:(ref:Reference)=>string,
	refs?:Map<string,Reference>):AtlasFinding|undefined {
	if (!row(raw) || typeof raw.from!=='number' || typeof raw.to!=='number' ||
		!ATLAS_KINDS.some(kind=>kind===raw.kind) || !label(raw.phenomenon)) return;
	// 旧协议逐项校验。已有主文时，图只需关系与两端证据，不向作者索取固定栏目。
	const optional=(value:unknown)=>label(value)?value:refs && value===undefined?'':undefined;
	const alternative=optional(raw.alternative),boundary=optional(raw.boundary),next=optional(raw.next);
	if (alternative===undefined || boundary===undefined || next===undefined) return;
	const from=map.get(raw.from), to=map.get(raw.to);
	if (from===undefined || to===undefined) return;
	const resolve=(list:unknown)=>quotes(refs && Array.isArray(list) ? list.map((x:unknown)=>{
		if (typeof x!=='string') return x;
		const ref=refs.get(x);
		return ref && {id:x,quote:ref.quote,event:ref.event};
	}) : list,parts);
	const support=resolve(raw.support);
	const against=resolve(refs && raw.against===undefined?[]:raw.against);
	if (!support || !against || support.some(r=>against.some(a=>a.part.id===r.part.id))) return;
	// 支持必须同时触及两端。多主题同一笔记、同版本组不能独立证明跨领域关系。
	if (support.some(r=>r.part.cluster!==raw.from && r.part.cluster!==raw.to)) return;
	const left=support.filter(r=>r.part.cluster===raw.from);
	const right=support.filter(r=>r.part.cluster===raw.to);
	if (!left.some(a=>right.some(b=>a.part.group!==b.part.group && a.part.path!==b.part.path))) return;
	const evidence=[...support,...against];
	let attribution:AtlasFinding['attribution']='unknown';
	let explanation:string|undefined;
	const reason=raw.explanation;
	if (label(reason) && (raw.attribution==='hypothesis' ||
		(raw.attribution==='recorded' && reason.length>=3 && support.some(s=>s.quote===reason)))) {
		attribution=raw.attribution;
		explanation=reason;
	}
	// 修复:关系文字也必须连同单位核对，不能把原文的元改成万元。
	const quoted=new Set(evidence.flatMap(ref=>numbers(ref.quote)));
	for (const phrase of [raw.phenomenon,explanation??'',alternative,boundary,next]) {
		if (numbers(phrase).some(n=>!quoted.has(n))) return;
	}
	return {from,to,kind:raw.kind as AtlasKind,phenomenon:raw.phenomenon,attribution,explanation,
		alternative,boundary,next,events:eventCount(support),
		support:support.map(cite),against:against.map(cite)};
}

/**
 * 按本地来源和引用重建交付结果。拒绝的关系不会改变统计或污染其余已核实关系。
 * @param census 本次范围内的全量统计
 * @param run 受限工具循环返回的证据与未验证综合
 * @param issue 可选的定位回调，段落从 1 开始，关系错误用 0
 */
export function assembleAtlas(census:Census,run:Exploration,issue?:ReportIssue):AtlasReport {
	const payload=row(run.payload)?run.payload:{};
	const domains=partition(census,payload.domains);
	const map=new Map(domains.flatMap(d=>d.clusters.map(id=>[id,d.id] as const)));
	const parts=new Map(run.evidence.map(p=>[p.id,p]));
	// 本地为不同原句分别编号，同一段的阅读成本仍只计一次。
	const used=new Map<string,Map<string,AtlasEvidence>>();
	function cite({part,quote}:Reference) {
		const byQuote=used.get(part.id)??new Map<string,AtlasEvidence>();
		const prior=byQuote.get(quote);
		if (prior) return prior.id;
		const id=byQuote.size ? part.id+'-'+(byQuote.size+1) : part.id;
		byQuote.set(quote,{...part,quote,id,passageId:part.id});
		used.set(part.id,byQuote);
		return id;
	}
	// 先为正文编号，避免同一片段在附图引用另一句话时打乱正文标记。
	const {article,refs,invalid:invalidArticle}=manuscript(payload,parts,census,domains,run.observed,issue);
	const articleCitations=[...refs.values()].filter(ref=>article?.includes('['+ref.part.id+']')).map(cite);
	// 阶段关系可用编号或独立引句。两者均限于最终正文仍引用的原文，不能另借未引用的片段。
	const graphParts=narrative in payload ? new Map([...refs].map(([id,ref])=>[id,ref.part])) : parts;
	const findings:AtlasFinding[]=[];
	if (Array.isArray(payload.findings)) for (const raw of payload.findings as unknown[]) {
		const item=finding(raw,graphParts,map,cite,article?refs:undefined);
		if (item && !findings.some(f=>f.kind===item.kind && f.phenomenon===item.phenomenon && f.from===item.from && f.to===item.to)) findings.push(item);
	}
	const cited=new Set([...articleCitations,...findings.flatMap(f=>[...f.support,...f.against])]);
	const evidence=run.evidence.flatMap(part=>{
		const refs=Array.from(used.get(part.id)?.values()??[]).filter(q=>cited.has(q.id));
		return refs.length?refs:[part];
	});
	const concepts=(census.terms??[]).map(({word,paths})=>{
		const support=evidence.filter(e=>e.quote?.toLowerCase().includes(word.toLowerCase()));
		return {word,coverage:new Set(paths).size,domains:[...new Set(support.map(p=>map.get(p.cluster)!))],support:support.map(p=>p.id)};
	}).sort((a,b)=>b.domains.length-a.domains.length || b.coverage-a.coverage);
	const noValidFinding=Array.isArray(payload.findings) && payload.findings.length>0 && !findings.length;
	if (noValidFinding) issue?.('finding',0);
	const invalid=invalidArticle || (!article && run.payload!==undefined && !Array.isArray(payload.findings)) || noValidFinding;
	return {article,articleCitations,census,domains,findings,evidence,concepts,usage:run.usage,
		stopped:run.stopped??(invalid?'invalid':undefined)};
}
