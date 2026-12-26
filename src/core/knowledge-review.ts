/**
 * @file src/core/knowledge-review.ts
 * @description 将逐条复核绑定到已定位的原句与动作，持久化时只留下摘要和用户决定
 * @module core/knowledge-review
 */
import { sha256 } from '../utils/hash';
import type { Excerpt, Fact } from './knowledge-evidence';

export type FactReview = {kind:'confirmed'} | {kind:'rejected'} | {kind:'corrected';text:string;reverse?:boolean};
export interface ReviewedFact extends Fact { readonly review?: FactReview }
export interface ReviewKeys {
	fact:string;
	correction:string;
	selected?:string;
	underlying?:Exclude<FactReview,{kind:'corrected'}>;
}

const REVIEW_VERSION = 1;
export const MAX_CORRECTION_LENGTH = 1000;

/** 片段序号是请求内的别名。跨次复核使用文件版本与原句在文件内的绝对位置。 */
export async function reviewKeys(fact:Fact, part:Excerpt, version:string, scope:string):Promise<ReviewKeys> {
	const at=part.text.indexOf(fact.quote);
	if (at<0 || !version || at!==part.text.lastIndexOf(fact.quote)) throw new Error('无法唯一定位原句');
	const key=await sha256(JSON.stringify([
		'knowledge-fact',REVIEW_VERSION,part.path,version,part.offset+at,fact.quote,fact.action,fact.mode,
		...(fact.concept?['concept']:[]),
	]));
	// 同一动作在不同对照组中的纠正可以并存，不能用较新的组覆盖原有文字。
	return {fact:key,correction:await sha256(JSON.stringify(['knowledge-correction',key,scope]))};
}

function normalize(value:unknown):FactReview | undefined {
	if (!value || typeof value!=='object' || !('kind' in value)) return;
	const {kind}=value;
	if (kind==='confirmed' || kind==='rejected') return {kind};
	if (kind==='corrected' && 'text' in value && typeof value.text==='string') {
		const text=value.text.trim();
		if ('reverse' in value && typeof value.reverse!=='boolean') return;
		if (text && text.length<=MAX_CORRECTION_LENGTH) {
			return 'reverse' in value && value.reverse ? {kind,text,reverse:true} : {kind,text};
		}
	}
	return undefined;
}

/** 用户撤销用空串删除当前键。只序列化约定字段，避免带入原句或模型返回。 */
export function encodeReview(review:FactReview | null,scope:string):string {
	if (review===null) return '';
	const decision=normalize(review);
	if (!decision) throw new Error('无效的逐条复核');
	// 关键路径:纠正文案可以引用同组其他原文，必须限制在这组资料的同一版本内。
	const group=decision.kind==='corrected' ? scope : undefined;
	return JSON.stringify({version:REVIEW_VERSION,updatedAt:Date.now(),group,...decision});
}

/** 兼容旧版整组决定，未知版本或损坏内容不能视作用户确认。 */
export function decodeReview(raw:string | undefined,scope:string):FactReview | undefined {
	if (!raw) return;
	try {
		const row:unknown=JSON.parse(raw);
		if (!row || typeof row!=='object' || !('version' in row) || row.version!==REVIEW_VERSION ||
			!('updatedAt' in row) || !Number.isSafeInteger(row.updatedAt)) return;
		const review=normalize(row);
		if (review?.kind==='corrected' && (!('group' in row) || row.group!==scope)) return;
		return review;
	} catch {
		// 单条损坏不阻塞其他可独立复核的动作。
		return undefined;
	}
}

/** 优先使用本组的明确纠正。撤销只移除当前展示的决定。 */
export function restoreReview(keys:ReviewKeys,stored:Map<string,string>,scope:string):FactReview | undefined {
	const correction=decodeReview(stored.get(keys.correction),scope);
	const general=decodeReview(stored.get(keys.fact),scope);
	if (correction?.kind==='corrected') {
		keys.selected=keys.correction;
		if (general && general.kind!=='corrected') keys.underlying=general;
		return correction;
	}
	if (general && general.kind!=='corrected') {
		keys.selected=keys.fact;
		return general;
	}
	return undefined;
}
