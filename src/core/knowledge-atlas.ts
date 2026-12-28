/**
 * @file src/core/knowledge-atlas.ts
 * @description 全库分析在本地持有的统计、受限探索输入与报告契约。不得直接序列化为模型消息。
 * @module core/knowledge-atlas
 */
import type { Excerpt } from './knowledge-evidence';
import type { KnowledgeSession, AnalysisWorker } from './knowledge-session';

export interface CensusCandidate {
	path:string;
	offset:number;
	distance:number;
	peripheral:number|null;
	group:string;
	words:string[];
}
export interface CensusCluster {
	id:number;
	words:string[];
	primaryPaths:string[];
	paths:string[];
	candidates:CensusCandidate[];
	dispersion:number|null;
	templateShare:number;
	templateKinds?:string[];
	/** 仅供本地取证排序。分子为同一来源在本簇同时命中重复格式与日期或星期的篇数。 */
	repeatedCalendarShare?:number;
	previous:number;
	recent:number;
}
export interface CensusLink {
	a:number;
	b:number;
	overlap:number|null;
	jaccard:number|null;
	similarity:number|null;
	pair?:[CensusCandidate,CensusCandidate];
}
export interface Census {
	/** 仅供本地合并同义簇后重算主归属。distance 是各内容块到所属簇中心的距离之和。 */
	votes?:{path:string;period?:'previous'|'recent';members:{cluster:number;count:number;distance:number}[]}[];
	terms?:{word:string;paths:string[]}[];
	total:number;
	missing:number;
	duplicates:number;
	incomplete:number;
	indexed:number;
	unclassified:number;
	clusters:CensusCluster[];
	links:CensusLink[];
	/** 等长的两个窗口，均左闭右开。 */
	windows:{start:number;split:number;end:number;previous:number;recent:number};
}
export interface AtlasEvidence extends Excerpt {
	/** 同一精读片段可以分别引用多句。 */
	passageId?:string;
	quote?:string;
	id:string;
	cluster:number;
	/** 本地同源组，不用路径充当远端短期标识。 */
	group:string;
}
export interface ExploreInput {
	census:Census;
	session:KnowledgeSession;
	worker:AnalysisWorker;
	allowWords:boolean;
	allowExcerpts:boolean;
	check:(parts:Excerpt[])=>Promise<void>;
}
export interface Exploration {
	/** 工具实际返回过的向量统计值，只能核对无单位数字。 */
	observed?:readonly number[];
	payload?:unknown;
	evidence:AtlasEvidence[];
	usage:{tools?:number;requests:number;input:number;output:number;unknown:number;used?:string};
	stopped?:'budget'|'invalid'|'unsupported'|'failed'|'incomplete'|'limited'|'local';
}
export const ATLAS_KINDS=['reuse','analogy','conflict','revision','dependency'] as const;
export type AtlasKind=typeof ATLAS_KINDS[number];
export interface AtlasDomain {
	id:number;
	name:string;
	clusters:number[];
	words:string[];
	primary:number;
	coverage:number;
	previous:number;
	recent:number;
}
export interface AtlasFinding {
	from:number;
	to:number;
	kind:AtlasKind;
	phenomenon:string;
	/** 原文自述原因仍只代表记录者的解释。不能证明时可提供可证伪的假设。 */
	explanation?:string;
	attribution:'recorded'|'hypothesis'|'unknown';
	alternative:string;
	boundary:string;
	next:string;
	support:string[];
	against:string[];
	events:number;
}
export interface AtlasReport {
	/** 模型写作的 Markdown 原稿。仅在最终综合成功后保留，绝不能作为 HTML 注入。 */
	article?:string;
	/** 正文引用的本地原句编号，与图谱共用同一份核验结果。 */
	articleCitations?:string[];
	concepts?:{word:string;coverage:number;domains:number[];support:string[]}[];
	census:Census;
	domains:AtlasDomain[];
	findings:AtlasFinding[];
	evidence:AtlasEvidence[];
	usage:Exploration['usage'];
	stopped?:Exploration['stopped'];
	scope?:{folder?:string;since?:number;until?:number};
}
