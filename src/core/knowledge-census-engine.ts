/**
 * @file src/core/knowledge-census-engine.ts
 * @description 分析线程的全量归属、标题特征和跨簇候选，不持有全库向量
 * @module core/knowledge-census-engine
 * @depends core/knowledge-vectors, core/knowledge-selection, core/knowledge-atlas
 */
import type { Census, CensusCandidate, CensusCluster, CensusLink } from './knowledge-atlas';
import type { MiningResult, MiningRow, MiningSource } from './knowledge-mining';
import { reviewFamily } from './knowledge-selection';
import { dot, terms, unit } from './knowledge-vectors';

// 偏离已有主题的块先试作补充分组，须有另一独立来源近似复现才允许计入。
const MIN_MATCH=.55;
const MIN_REPEAT=.85;
const MAX_CLUSTERS=64;
// 单例先留在短期池中，最多保留四倍的补充分组名额，满时只轮换未复现的方向。
const MAX_PROVISIONAL=32;
const KEEP_EACH_END=6;
const MAX_WORDS=4;
const MAX_SOURCE_TERMS=64;
// 全局词频另取一小组高频词。一个词可能在很多簇各出现一次，进不了任一簇的区分词。
const MAX_COMMON_WORDS=12;
const MIN_REPEAT_SOURCES=3;
const ROUTINE_SHARE=.8;

interface Vote {
	index:number;
	path:string;
	group:string;
	count:number;
	totalDistance:number;
	distance:number;
	offset:number;
	words:Set<string>;
	formats:Set<string>;
	pattern:string;
}
interface Representative {vote:Vote; row:MiningRow}
interface Pending {
	source:MiningSource;
	seen:number;
	votes:Map<number,Representative>;
	offsets:Set<number>;
}
interface Bucket {
	members:Vote[];
	near:Representative[];
	far:Representative[];
	previous:Representative[];
	recent:Representative[];
}

const date=/(?:\d{4}[-./年]\d{1,2}[-./月]\d{1,2}日?|\b\d{8}\b)/gu;
const weekday=/(?:(?:星期|周|礼拜)[一二三四五六日天]|\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b)/giu;
const diary=/(?:日记|每日记录|今日记录|本周进展|下周安排|今日总结|待办事项|\bdaily(?: notes?)?\b)/giu;
// 仅剔除整行栏目名。带特定主题的日期标题仍可命中，且正文向量保持原样。
const routine=/^(?:(?:今日|今天|昨日|昨天|明日|明天|本日|每日|本周|下周)(?:的)?(?:工作|任务|安排|计划|清单|待办|进展)?(?:列表|清单)?|(?:last[\s_-]+)?(?:created|modified|updated|touched)(?:[\s_-]+(?:at|on|date))?|today|yesterday|tomorrow|to-do|todo|tasks?)$/iu;

// 性能:同一标题会随各块重复出现。缓存只在本次扫描内使用，且与笔记总量无关。
function headingSplitter() {
	// 工程目标为 ES2021，旧宿主缺少分词器时仅用完整短语，不把任意相邻的字拼成统计词。
	const {Segmenter}=Intl as typeof Intl & {
		Segmenter?:new(locale:string,options:{granularity:'word'})=>{segment(value:string):Iterable<{segment:string}>};
	};
	const segmenter=Segmenter && new Segmenter('zh',{granularity:'word'});
	const cache=new Map<string,string[]>();
	return (word:string)=>{
		const known=cache.get(word);
		if (known) return known;
		if (!segmenter) return [];
		const parts=Array.from(segmenter.segment(word),part=>part.segment);
		if (cache.size>=1024) cache.clear();
		cache.set(word,parts);
		return parts;
	};
}

// 日期标题仍可带有独特记录。只剥离格式字段，保留其余标题和小节中的区分词。
function addLabels(vote:Vote,row:MiningRow,split:ReturnType<typeof headingSplitter>):void {
	const parts=[row.path.split('/').pop()!.replace(/\.md$/i,''),...row.headingPath.slice(-3)];
	const labels=parts.map(label=>label.slice(0,120).normalize('NFKC')
		.replace(date,()=>{vote.formats.add('date');return ' ';})
		.replace(weekday,()=>{vote.formats.add('weekday');return ' ';})
		.replace(diary,()=>{vote.formats.add('repeat');return ' ';})
		.trim().replace(routine,()=>{vote.formats.add('repeat');return ' ';}));
	if (!vote.pattern) vote.pattern=labels.join(' ').replace(/[\s\d._-]+/g,' ').trim().toLowerCase();
	for (const word of terms({path:'',headingPath:labels},split)) {
		if (vote.words.size===MAX_SOURCE_TERMS) break;
		vote.words.add(word);
	}
}

function weakTemplate(v:Vote):boolean {
	return !v.words.size && !!v.formats.size && v.distance<=.005;
}

function repeatedCalendar(v:Vote):boolean {
	return v.formats.has('repeat') && (v.formats.has('date') || v.formats.has('weekday'));
}

function primaryOrder(a:Vote,b:Vote):number {
	return b.count-a.count || a.totalDistance/a.count-b.totalDistance/b.count || a.index-b.index;
}

function order(a:Vote,b:Vote):number {
	return a.distance-b.distance || a.path.localeCompare(b.path);
}

// 性能:每个方向每个版本组只留一个向量，兼顾靠近中心和偏离中心的材料。
function offer(list:Representative[],item:Representative,direction:1|-1):void {
	const compare=(a:Vote,b:Vote)=>Number(weakTemplate(a))-Number(weakTemplate(b)) || direction*order(a,b);
	const old=list.findIndex(r=>r.vote.group===item.vote.group);
	if (old>=0) {
		if (compare(item.vote,list[old]!.vote)>=0) return;
		list.splice(old,1);
	}
	list.push(item);
	list.sort((a,b)=>compare(a.vote,b.vote));
	if (list.length>KEEP_EACH_END) list.pop();
}

function increment(counts:Map<string,number>,word:string):void {
	counts.set(word,(counts.get(word)??0)+1);
}

// 性能:只保留高频词及簇标签的路径集合，不给全库每个短语建倒排表。
function commonWords(counts:Map<string,number>):string[] {
	const best:string[]=[];
	for (const [word,hits] of counts) {
		if (hits<2) continue;
		const at=best.findIndex(other=>hits>counts.get(other)! ||
			(hits===counts.get(other)! && word.length>other.length));
		if (at>=0) best.splice(at,0,word);
		else if (best.length<MAX_COMMON_WORDS) best.push(word);
		if (best.length>MAX_COMMON_WORDS) best.pop();
	}
	return best;
}

function rankWords(members:Vote[],global:Map<string,number>,total:number):string[] {
	const local=new Map<string,number>();
	for (const {words} of members) for (const word of words) increment(local,word);
	// 每个词在一篇内只计一次。全库都常见的词即使在大簇很密集也不帮助区分主题。
	const score=(word:string)=>local.get(word)!*Math.log((total+1)/global.get(word)!);
	const ranked=[...local.keys()].filter(w=>global.has(w) && local.get(w)!>=2 && (members.length===total || global.get(w)!<=total*.8))
		.sort((a,b)=>score(b)-score(a) || b.length-a.length || a.localeCompare(b));
	const words:string[]=[];
	for (const word of ranked) {
		// 修复:短词若在独立来源中出现，必须保留。只在词形和篇数都匹配时核对同一批来源。
		if (!words.some(w=>w.includes(word) && local.get(w)===local.get(word) &&
			members.every(v=>v.words.has(w)===v.words.has(word)))) words.push(word);
		if (words.length===MAX_WORDS) break;
	}
	return words;
}

/**
 * 第一轮中心保持固定，逐篇消费第二轮完整块序列。每个来源只保留归属计数和少量特征，
 * 只有入选中心或边缘样本的向量保留到追查阶段。半页中断时不会登记未完成的来源。
 */
export class CensusPass {
	private readonly split=headingSplitter();
	private readonly sources:Map<string,MiningSource>;
	private readonly base:number;
	private readonly provisional=new Set<number>();
	private readonly buckets:Array<Bucket|undefined>=[];
	private readonly completed=new Map<string,Vote[]>();
	private pending?:Pending;

	constructor(sources:MiningSource[],private readonly dimensions:number,private readonly centers:Float32Array[]) {
		this.sources=new Map(sources.map(source=>[source.path,source]));
		this.base=centers.length;
	}

	/** 在固定中心上归类。低匹配的块另找相近的补充分组，避免噪声挤入主簇。 */
	private nearest(vector:Float32Array):{index:number;distance:number}|undefined {
		let index=-1,best=-Infinity;
		for (let i=0;i<this.base;i++) {
			const score=dot(vector,this.centers[i]!);
			if (score>best) {index=i;best=score;}
		}
		// 基础簇刚好越过阈值时仍比较已发现的近似复现方向，避免漏掉几乎相同的后续记录。
		const matched=best>=MIN_MATCH;
		if (best<1) {
			for (let i=this.base;i<this.centers.length;i++) {
				const score=dot(vector,this.centers[i]!);
				if (score>=MIN_REPEAT && score>best) {index=i;best=score;}
			}
			if (!matched && best<MIN_REPEAT) {
				if (this.centers.length-this.provisional.size>=MAX_CLUSTERS) return;
				// 修复:偶然出现的单篇噪声不占正式中心。复用单例槽时只保留新方向的块计数。
				if (this.provisional.size===MAX_PROVISIONAL) {
					index=this.provisional.values().next().value!;
					this.provisional.delete(index);
					this.pending?.votes.delete(index);
					this.buckets[index]=undefined;
					this.centers[index]=vector;
				} else {
					index=this.centers.push(vector)-1;
				}
				this.provisional.add(index);
				best=1;
			}
		}
		return {index,distance:Math.max(0,1-best)};
	}

	/** 接续上页尚未结束的来源，在最后一块到达时才允许该篇参与统计。 */
	add(rows:MiningRow[]):void {
		for (const row of rows) {
			const source=this.sources.get(row.path);
			if (!source || this.completed.has(row.path) || row.vector.length!==this.dimensions ||
				!Number.isSafeInteger(row.startOffset) || row.startOffset<0) throw new Error('分析来源无效');
			const item:Pending=this.pending??{source,seen:0,votes:new Map(),offsets:new Set()};
			if (item.source!==source || row.chunkIndex!==item.seen) throw new Error('分析序列无效');
			this.pending=item;
			if (!item.offsets.has(row.startOffset)) {
				item.offsets.add(row.startOffset);
				const vector=unit(row.vector);
				const match=this.nearest(vector);
				if (match) this.observe(item,{...row,vector},match.index,match.distance);
			}
			if (++item.seen!==source.chunkCount) continue;
			const votes:Vote[]=[];
			const reps=[...item.votes.values()].sort((a,b)=>primaryOrder(a.vote,b.vote));
			for (const rep of reps) {
				const {vote}=rep;
				votes.push(vote);
				const bucket=this.buckets[vote.index]??={members:[],near:[],far:[],recent:[],previous:[]};
				// 同版本的多篇复述不占独立来源名额，未读完的来源也不参加确认。
				if (this.provisional.has(vote.index) && bucket.members.length && bucket.members[0]!.group!==vote.group &&
					this.centers.length-this.provisional.size<MAX_CLUSTERS) this.provisional.delete(vote.index);
				bucket.members.push(vote);
				offer(bucket.near,rep,1);
				offer(bucket.far,rep,-1);
				// 避免两个窗口中只有一个恰好落在中心和边缘样本里。
				if (rep===reps[0] && row.period) offer(bucket[row.period],rep,1);
			}
			this.completed.set(row.path,votes);
			this.pending=undefined;
		}
	}

	private observe(item:Pending,row:MiningRow,index:number,distance:number):void {
		const rep:Representative=item.votes.get(index)??{row,vote:{
			index,path:row.path,group:reviewFamily(row.path),offset:row.startOffset,distance,
			count:0,totalDistance:0,words:new Set(),formats:new Set(),pattern:'',
		}};
		const {vote}=rep;
		vote.count++;
		vote.totalDistance+=distance;
		addLabels(vote,row,this.split);
		if (distance<vote.distance) {
			rep.row=row;
			vote.distance=distance;
			vote.offset=row.startOffset;
		}
		item.votes.set(index,rep);
	}

	/** 核对重复格式与补充分组，再按有效块重排主归属，保留各簇独立来源。 */
	finish(retain:(source:MiningSource,row:MiningRow,cluster:number)=>void):MiningResult {
		const valid=new Set<Vote>();
		const retained=this.buckets.slice(0,this.base);
		for (const [index,bucket] of this.buckets.entries()) {
			if (!bucket || this.provisional.has(index)) continue;
			const patterns=new Map<string,number>();
			for (const v of bucket.members) if (v.pattern) increment(patterns,v.pattern);
			bucket.members=bucket.members.filter(v=>{
				if (v.pattern && (patterns.get(v.pattern)??0)>=MIN_REPEAT_SOURCES) v.formats.add('repeat');
				// 只有反复出现、缺少任何实词且向量几乎重合的格式材料才单列。
				return !weakTemplate(v) || bucket.members.length<3;
			});
			if (index>=this.base) {
				if (new Set(bucket.members.map(m=>m.group)).size<2) continue;
				// 临时槽位可能超过 64。只给稳定位分配紧凑的正式编号，再统计主归属和交集。
				for (const vote of bucket.members) vote.index=retained.length;
				retained.push(bucket);
			}
			for (const vote of bucket.members) valid.add(vote);
		}

		const files:MiningResult['files']=[];
		const sourceVotes:NonNullable<Census['votes']>=[];
		const global=new Map<string,number>();
		const calendarTerms=new Map<string,number>();
		let calendars=0;
		const primary=new Set<Vote>();
		const intersections=new Map<number,number>();
		let multiObserved=false;
		for (const [path,raw] of this.completed) {
			const votes=raw.filter(v=>valid.has(v)).sort(primaryOrder);
			if (votes.length) primary.add(votes[0]!);
			if (votes.length>1 || votes.some(v=>v.count>1)) multiObserved=true;
			const calendar=raw.some(repeatedCalendar);
			if (calendar) calendars++;
			for (const word of new Set(votes.flatMap(v=>[...v.words]))) {
				increment(global,word);
				if (calendar) increment(calendarTerms,word);
			}
			const indices=votes.map(v=>v.index).sort((a,b)=>a-b);
			for (let i=0;i<indices.length;i++) for (let j=i+1;j<indices.length;j++) {
				const key=indices[i]!*MAX_CLUSTERS+indices[j]!;
				intersections.set(key,(intersections.get(key)??0)+1);
			}
			files.push({path,offsets:votes.map(v=>v.offset),clusters:votes.map(v=>v.index)});
			// 修复:合并多个簇后原主归属可能改变，须保留每一簇的票数与总距离供宿主重排。
			sourceVotes.push({path,members:votes.map(v=>({cluster:v.index+1,count:v.count,distance:v.totalDistance}))});
		}

		// 固定栏目不依赖特定日记模板的名字。只降掉几乎每篇重复日历都含有、其他来源均未用到的词。
		// 仅影响推荐词，不抹去原有归属、时段、向量和可回查的候选。
		for (const [word,count] of calendarTerms) {
			if (count>=MIN_REPEAT_SOURCES && count>=calendars*ROUTINE_SHARE && count===global.get(word)) global.delete(word);
		}
		const clusters:CensusCluster[]=[];
		const vectors=new Map<CensusCandidate,Float32Array>();
		for (const [index,bucket] of retained.entries()) {
			if (!bucket?.members.length) continue;
			const members=bucket.members.sort(order);
			const words=rankWords(members,global,files.length);
			const selected=new Map([...bucket.near,...bucket.far,...bucket.previous,...bucket.recent].map(rep=>[rep.vote,rep.row]));
			const candidates:CensusCandidate[]=[];
			const kinds=new Set<string>();
			let sum=0,closer=0,templates=0,repeatedCalendars=0;
			for (const [i,vote] of members.entries()) {
				if (vote.distance!==members[i-1]?.distance) closer=i;
				sum+=vote.totalDistance/vote.count;
				if (vote.formats.size) templates++;
				if (repeatedCalendar(vote)) repeatedCalendars++;
				for (const kind of vote.formats) kinds.add(kind);
				const row=selected.get(vote);
				if (!row) continue;
				const candidate:CensusCandidate={path:vote.path,offset:vote.offset,group:vote.group,
					distance:vote.distance,peripheral:members.length<3?null:closer/members.length,
					words:words.filter(w=>vote.words.has(w))};
				candidates.push(candidate);
				vectors.set(candidate,row.vector);
				retain(this.sources.get(vote.path)!,row,index);
			}
			clusters.push({id:index+1,words,candidates,paths:members.map(v=>v.path),
				primaryPaths:members.filter(v=>primary.has(v)).map(v=>v.path),
				templateShare:templates/members.length,templateKinds:[...kinds],
				repeatedCalendarShare:repeatedCalendars/members.length,
				dispersion:sum/members.length,recent:0,previous:0});
		}

		// 词的命中范围覆盖所有簇，同一来源提到多次仍计一次。
		const labels=new Map([...commonWords(global),...clusters.flatMap(c=>c.words)].map(word=>[word,new Set<string>()]));
		for (const vote of valid) for (const word of vote.words) labels.get(word)?.add(vote.path);
		const terms=[...labels].map(([word,paths])=>({word,paths:[...paths]}));
		const links:CensusLink[]=[];
		for (const [i,a] of clusters.entries()) for (const b of clusters.slice(i+1)) {
			const overlap=multiObserved ? intersections.get((a.id-1)*MAX_CLUSTERS+b.id-1)??0 : null;
			const jaccard=overlap===null ? null : overlap/(a.paths.length+b.paths.length-overlap);
			const link:CensusLink={a:a.id,b:b.id,overlap,jaccard,similarity:null};
			// 性能:最多 2016 对簇，每对仅比较有限代表块，不创建来源两两矩阵。
			for (const x of a.candidates) for (const y of b.candidates) {
				if (x.group===y.group) continue;
				const similarity=Math.max(-1,Math.min(1,dot(vectors.get(x)!,vectors.get(y)!)));
				if (link.similarity===null || similarity>link.similarity) {
					link.similarity=similarity;
					link.pair=[x,y];
				}
			}
			links.push(link);
		}
		return {files,topics:[],links:[],census:{clusters,links,terms,votes:sourceVotes}};
	}
}
