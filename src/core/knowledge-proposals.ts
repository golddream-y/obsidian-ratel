/**
 * @file src/core/knowledge-proposals.ts
 * @description 校验模型摘录与关系提议，将请求内编号解析成已定位的事实对象
 * @module core/knowledge-proposals
 */
import type { Excerpt } from './knowledge-evidence';

const MODES=['记录','预期','否定','未知'] as const;
const REFERENCES=['roleIds','conditionIds','resultIds'] as const;
export const PROPOSAL_KINDS=['analogy','contrast','depends_on','evolves_to','counterexample'] as const;
export const PROBE_KINDS=['transfer','counterexample','boundary'] as const;
export const MAX_PROBE_CHARS=120;

/** 旧版没有编号。概念沿用动作的定位与复核入口，保留原字段供展示。 */
export interface Fact {
	source:number;
	quote:string;
	action:string;
	mode:typeof MODES[number];
	concept?:string;
	id?:string;
	roleIds?:string[];
	conditionIds?:string[];
	resultIds?:string[];
}
export interface Proposal {
	kind:typeof PROPOSAL_KINDS[number];
	support:Fact[];
	against:Fact[];
	claim:string;
	difference:string;
	/** 用于下一次决策的建议，不能视作已观察到的收益。 */
	application?:string;
	from?:Fact;
	to?:Fact;
	/** 间接引用的角色、条件和结果也参与过期与撤回判断。 */
	dependencies?:Fact[];
}
export interface ProbeQuestion { kind:typeof PROBE_KINDS[number]; question:string }
export interface Analysis {
	facts:Fact[];
	relations:Proposal[];
	unknowns:string[];
	/** 追问只能指向本轮已定位的事实，模型提供的 id 不跨批次使用。 */
	probe?:ProbeQuestion & {fact:Fact};
}

function check(valid:unknown):asserts valid {
	if (!valid) throw new Error('模型输出无法核对');
}

function fields(value:unknown,keys:string[]):asserts value is Record<string,unknown> {
	check(value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).every(k=>keys.includes(k)));
}

function nonempty(value:unknown):value is string {
	return typeof value==='string' && !!value.trim();
}

function strings(value:unknown):string[] {
	check(Array.isArray(value) && value.every(nonempty));
	return value;
}

function member<T extends string>(value:unknown,choices:readonly T[]):value is T {
	return choices.some(choice=>choice===value);
}

/** 解析建议与派发前共用的校验，不把模型提供的问题当作下一轮指令。 */
export function isProbeQuestion(value:unknown):value is ProbeQuestion {
	return !!value && typeof value==='object' && !Array.isArray(value) &&
		'kind' in value && member(value.kind,PROBE_KINDS) &&
		'question' in value && nonempty(value.question) && value.question.length<=MAX_PROBE_CHARS;
}

function probeOf(value:unknown,usable:Fact[]):Analysis['probe'] {
	// 追问是可选建议。无效编号或额外字段只撤下建议，不连带丢弃已核实的原句。
	if (!isProbeQuestion(value) || !('factId' in value) ||
		Object.keys(value).some(key=>!['factId','kind','question'].includes(key))) return;
	const fact=usable.find(f=>f.id===value.factId);
	return fact ? {fact,kind:value.kind,question:value.question.trim()} : undefined;
}

function factOf(value:unknown,legacy:boolean,count:number):Fact {
	const keys=['source','quote','mode','action'];
	fields(value,legacy?keys:[...keys,'concept','id',...REFERENCES]);
	const {source,quote,mode,id}=value;
	check(typeof source==='number' && Number.isInteger(source) && source>=1 && source<=count);
	check(nonempty(quote) && member(mode,MODES) && ('action' in value)!==('concept' in value));
	const action=value.action??value.concept;
	check(nonempty(action));
	const fact:Fact={source,quote,action,mode};
	if (!legacy) {
		check(nonempty(id));
		fact.id=id;
		if ('concept' in value) fact.concept=action;
		for (const key of REFERENCES) if (key in value) fact[key]=strings(value[key]);
	}
	// 否定只看本分句。前置预期可能限定后续指标，后置预期不应改写之前的动作。
	const clauses=quote.split(/[，,；;。！？!?\n]/).filter(c=>c.includes(action));
	const clause=clauses[0]??'';
	const throughClause=quote.slice(0,quote.indexOf(clause)+clause.length);
	if (clauses.length!==1 || clause.indexOf(action)!==clause.lastIndexOf(action)) fact.mode='未知';
	else if (/没有|并非|未曾|不曾|从未|不是|did not|never/i.test(clause)) fact.mode='否定';
	else if (/预计|预期|目标|计划|有望|拟于|forecast|expect|plan|target/i.test(throughClause)) fact.mode='预期';
	return fact;
}

function located(quote:string,text:string):boolean {
	const at=text.indexOf(quote);
	if (at<0 || at!==text.lastIndexOf(quote)) return false;
	const left=text.slice(0,at),right=text.slice(at+quote.length);
	// 句界不能落在小数点中间，也不能截掉开头或结尾的限定语。
	if (left.trim() && !/(?:[。！？!?\n]\s*|\.\s+)$/.test(left)) return false;
	return !right.trim() || /[。！？!?]$/.test(quote) || right.startsWith('\n') || (quote.endsWith('.') && /^\s/.test(right));
}

function relationOf(value:unknown,resolve:(id:string)=>Fact):Proposal {
	fields(value,['kind','support','against','claim','difference','from','to','application']);
	const {kind,claim,difference,from,to}=value;
	check(member(kind,PROPOSAL_KINDS) && nonempty(claim) && typeof difference==='string');
	const support=[...new Set(strings(value.support).map(resolve))];
	const against=[...new Set(strings(value.against).map(resolve))];
	// 同一原句换一个事实编号，仍然不能同时用作支持与反例。
	check(!against.some(opposed=>support.some(fact=>fact.source===opposed.source &&
		fact.quote===opposed.quote && fact.action===opposed.action)));
	const edge:Proposal={kind,support,against,claim,difference};
	if ('application' in value) {
		check(typeof value.application==='string' && value.application.length<=400);
		if (value.application.trim()) edge.application=value.application.trim();
	}
	if (kind==='analogy' || kind==='contrast') {
		check(!('from' in value) && !('to' in value));
	} else {
		check(nonempty(from) && nonempty(to) && from!==to);
		edge.from=resolve(from);
		edge.to=resolve(to);
		check(support.includes(edge.from) && support.includes(edge.to));
	}
	return edge;
}

function independent(edge:Proposal,parts:Excerpt[]):boolean {
	// 有向关系只能用两个端点判定独立性，增加旁证不能让同一来源变成两份。
	const points=edge.from && edge.to?[edge.from,edge.to]:edge.support;
	return points.some(a=>points.some(b=>{
		const left=parts[a.source-1]!,right=parts[b.source-1]!;
		return left.path!==right.path && left.text.trim()!==right.text.trim() && a.quote.trim()!==b.quote.trim();
	}));
}

/** 整组结构合法后再筛选位置，编号不存在必须报错，已声明但引文失效只撤下相关判断。 */
export function parseProposals(value:unknown,parts:Excerpt[]):Analysis {
	fields(value,['facts','relations','unknowns','probe']);
	check(Array.isArray(value.facts) && value.facts.length<=8);
	const legacy=!('relations' in value) && !('unknowns' in value);
	const facts=value.facts.map((item:unknown)=>factOf(item,legacy,parts.length));
	const valid=new Set(facts.filter(f=>{
		if (!located(f.quote,parts[f.source-1]!.text)) return false;
		check(f.quote.includes(f.action));
		// 旧版按原有句界核对，新版每个编号只允许引用一句，不能拼接邻句充当单条依据。
		return legacy || !/(?:[。！？!?\n]|\.\s)\s*[^。！？!?\s]/.test(f.quote);
	}));
	if (legacy) {
		check(valid.size===facts.length);
		return {facts,relations:[],unknowns:[]};
	}

	const byId=new Map(facts.map(f=>[f.id,f]));
	check(byId.size===facts.length);
	const resolve=(id:string):Fact=>{
		const fact=byId.get(id);
		check(fact);
		return fact;
	};
	const links=new Map<Fact,Fact[]>();
	for (const fact of facts) {
		const linked=REFERENCES.flatMap(key=>fact[key]??[]).map(resolve);
		check(!linked.includes(fact));
		links.set(fact,linked);
	}
	// 最多八个事实，按对象去重遍历可以处理前向引用及互相引用。
	function closure(roots:Fact[]):Set<Fact> {
		const seen=new Set(roots);
		for (const fact of seen) for (const linked of links.get(fact)!) seen.add(linked);
		return seen;
	}
	const usable=facts.filter(f=>[...closure([f])].every(item=>valid.has(item)));
	check(Array.isArray(value.relations) && value.relations.length<=3);
	const relations:Proposal[]=[];
	for (const item of value.relations) {
		const edge=relationOf(item,resolve);
		const direct=[...edge.support,...edge.against];
		if (!direct.every(f=>usable.includes(f)) || !independent(edge,parts)) continue;
		const dependencies=[...closure(direct)].filter(f=>!direct.includes(f));
		if (dependencies.length) edge.dependencies=dependencies;
		relations.push(edge);
	}
	const probe=probeOf(value.probe,usable);
	return {facts:usable,relations,unknowns:strings(value.unknowns),...(probe && {probe})};
}
