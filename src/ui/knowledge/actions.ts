/**
 * @file src/ui/knowledge/actions.ts
 * @description 梳理面板可用的操作。宿主核对权限后才能发布、写回和调用模型
 * @module ui/knowledge/actions
 */
import type { BudgetLimits, BudgetPreview } from '../../core/knowledge-budget';
import type { Excerpt } from '../../core/knowledge-evidence';
import type { FactReview, ReviewedFact } from '../../core/knowledge-review';
import type { ReviewedRelation } from '../../core/knowledge-relations';
import type { Discovery, KnowledgeItem } from '../../core/knowledge-discoveries';
export type { Discovery, KnowledgeItem } from '../../core/knowledge-discoveries';
export type { FactReview, ReviewedFact } from '../../core/knowledge-review';
export type { ReviewedRelation } from '../../core/knowledge-relations';
import type { MiningScope, Overview } from '../../core/knowledge-session';
import type { MiningLink } from '../../core/knowledge-mining';

export interface Comparison {
	excerpts: Excerpt[];
	model: string;
	estimated: number;
	questions?: string;
	outputLimit?: number;
	decision: string;
	/** 旧版整组判断没有全文版本，只供用户单独核对。 */
	legacyDecision?: string;
	retained?:KnowledgeItem;
}
export interface KnowledgeActions {
	scan(scope: MiningScope, progress:(done:number,total:number)=>void):Promise<Overview>;
	pause(value:boolean):void;
	cancel():void;
	onInvalidated(fn:()=>void):()=>void;
	sample():Promise<{links:MiningLink[]; count:number}>;
	compare(paths:string[],offsets?:number[]):Promise<Comparison>;
	relations():ReviewedRelation[];
	reviewRelation(relation:ReviewedRelation,review:FactReview | null):Promise<void>;
	previewBudget?(limits:BudgetLimits):BudgetPreview|undefined;
	analyze(limits?:BudgetLimits):Promise<ReviewedFact[]>;
	discoveries():Discovery[];
	unknowns():string[];
	reviewDiscovery(row:Discovery,review:FactReview|null):Promise<void>;
	knowledge():Promise<KnowledgeItem[]>;
	inspect(item:KnowledgeItem):Promise<Comparison>;
	removeKnowledge(item:KnowledgeItem):Promise<void>;
	/** 撤销本组纠正后，返回仍适用于当前动作的单项判断。 */
	reviewFact(fact:ReviewedFact,review:FactReview | null):Promise<void | FactReview>;
	open(part:Excerpt):Promise<void>;
	remember(decision:string):Promise<void>;
	forget():Promise<void>;
	clearCache?():Promise<void>;
	previewSave?():string;
	save(markdown:string,target?:string):Promise<void>;
	insert?: (markdown:string)=>Promise<void>;
}
