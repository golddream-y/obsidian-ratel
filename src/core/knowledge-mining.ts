/**
 * @file src/core/knowledge-mining.ts
 * @description 在独立线程内抽样代表块、组织主题、发现待核对的联系
 * @module core/knowledge-mining
 * @depends core/knowledge-selection
 */
import type { Census } from './knowledge-atlas';
import { CensusPass } from './knowledge-census-engine';
import { dot, unit, terms } from './knowledge-vectors';
import { representativeCapacity, reviewFamily } from './knowledge-selection';

export interface MiningSource { path: string; inputHash: string; revision: number; chunkCount: number }
export interface MiningRow {
	/** 仅全量统计由宿主补充时段，索引线程不传递实际时间戳。 */
	period?:'previous'|'recent';
	path: string; vector: Float32Array; headingPath: string[]; startOffset: number; chunkIndex: number;
}
/** 起点必须命中当前范围的代表块。排除列表包含已送检的全部来源，可含起点。 */
export interface TraceRequest {
	/** 目标簇使用对外目录中从 1 起的编号，时段仅约束候选，不约束起点。 */
	cluster?:number;
	period?:'previous'|'recent';
	path:string; offset:number; exclude:string[];
	kind:'transfer'|'counterexample'|'boundary';
}
/** 有转接时，相似度对应前面已返回的转接块与本块，不能当成与起点的相似度。 */
export interface TraceHit {path:string; offset:number; similarity:number; via?:string}
export interface MiningLink {
	offsets?:number[];
	a: string;
	b: string;
	kind: 'semantic' | 'crossTopic' | 'explore' | 'practice' | 'contrast';
	/** 本轮选材的局部排序信号。簇号随范围变化，不是概念 ID 或关系权重。 */
	clusters?:[number,number];
	similarity?:number;
	centrality?:number;
	/** 与两端代表块的定位顺序一致。簇内来源不足三篇时，偏离比例留空。 */
	distances?:[number,number];
	peripheral?:[number|null,number|null];
}
export interface MiningTopic { words: string[]; paths: string[] }
export interface MiningResult {
	/** 全量模式才提供。聚合时不回传向量，时间窗在宿主侧用同一份修改快照补齐。 */
	census?:Pick<Census,'clusters'|'links'|'terms'|'votes'>;
	/** 同一篇笔记可有多个代表块进入同一簇，每个簇只登记一次。 */
	files: { path: string; offsets: number[]; clusters?:number[] }[];
	topics: MiningTopic[];
	links: MiningLink[];
}
interface Sample { source: MiningSource; rows: MiningRow[] }
const MAX_REPRESENTATIVES = 3;
const MAX_SAMPLE = 12;
const PAGE_WINDOW = 32;
const MAX_TRACE_HITS = 8;
const DIRECT_BEFORE_TRANSFER = 2;
// 只影响候选次序。语境接近时给同簇轻微优先，找边界时给不同角度留出一个名额。
const SAME_CLUSTER_BONUS = .05;
const BOUNDARY_OVERLAP_PENALTY = .2;

// 统计和并列判定共用四位精度，选材仍按原始得分排序。
function roundSignal(value:number):number {
	return Math.round(value*10000)/10000;
}

function center(rows: MiningRow[], weights?: Map<string, number>): Float32Array {
	const sum = new Float32Array(rows[0]!.vector.length);
	for (const row of rows) {
		const k = weights?.get(row.path) ?? 1;
		for (let i = 0; i < sum.length; i++) sum[i] = sum[i]! + k * row.vector[i]!;
	}
	return dot(sum,sum) ? unit(sum) : rows[0]!.vector;
}

function representatives(rows: MiningRow[], limit:number): MiningRow[] {
	// 首项靠近均值，后续覆盖其他章节。长文至多占三个名额。
	const mean = center(rows);
	const chosen: MiningRow[] = [];
	while (rows.length && chosen.length < limit) {
		const score = (x: MiningRow) => chosen.length
			? Math.min(...chosen.map(c => 1 - dot(c.vector,x.vector)
				+ (c.headingPath.join('/') === x.headingPath.join('/') ? 0 : 0.1)))
			: dot(mean,x.vector);
		rows.sort((a,b) => score(b)-score(a));
		if (chosen.length && score(rows[0]!) < 0.001) break;
		chosen.push(rows.shift()!);
	}
	return chosen;
}

function bestCenters(v: Float32Array, centers: Float32Array[]): number[] {
	return centers.map((c,i) => ({i, s:dot(v,c)})).sort((a,b) => b.s-a.s).slice(0,2).map(r=>r.i);
}

interface TraceCandidate {row:MiningRow; family:string; similarity:number; rank:number; via?:string}

function* traceRows(samples:Iterable<Sample>,excluded:Set<string>,clusters:WeakMap<MiningRow,number>,request:TraceRequest) {
	for (const {source,rows} of samples) {
		const family=reviewFamily(source.path);
		if (excluded.has(family)) continue;
		for (const row of rows) {
			// 修复:先截断全局近邻会遗漏所选簇或时段。第二跳也必须限定在相同的候选范围。
			if (request.cluster!==undefined && clusters.get(row)!==request.cluster-1) continue;
			if (request.period!==undefined && row.period!==request.period) continue;
			if (Number.isSafeInteger(row.startOffset) && row.startOffset>=0) yield {row,family};
		}
	}
}

function compareTrace(a:TraceCandidate,b:TraceCandidate):number {
	return b.rank-a.rank || a.row.path.localeCompare(b.row.path) || a.row.startOffset-b.row.startOffset;
}

/** 性能:只维护固定长度的已排序候选，同一版本家族只留得分最高的代表块。 */
function offerTrace(best:TraceCandidate[], candidate:TraceCandidate):void {
	if (best.length===MAX_TRACE_HITS && compareTrace(candidate,best[MAX_TRACE_HITS-1]!)>=0) return;
	const index=best.findIndex(b=>b.family===candidate.family);
	if (index>=0) {
		if (compareTrace(candidate,best[index]!)>=0) return;
		best.splice(index,1);
	}
	best.push(candidate);
	best.sort(compareTrace);
	if (best.length>MAX_TRACE_HITS) best.pop();
}

async function cluster(rows: MiningRow[], weights: Map<string,number>, checkpoint: () => Promise<void>, census=false) {
	// 全量模式给偏离中心的小主题留八个空位。小库也要有机会区分不同方向。
	const estimate=Math.round(Math.sqrt(rows.length / 2));
	const k = census ? Math.min(56,Math.max(3,estimate)) : rows.length < 12 ? 1 : Math.min(64,estimate);
	const centers = [rows[0]!.vector];
	const nearest = new Float32Array(rows.length).fill(-Infinity);
	// 每次只比较最新中心，避免形成全量相似度矩阵。
	while (centers.length < k) {
		let far = 0;
		for (let i=0; i<rows.length; i++) {
			const row = rows[i]!;
			nearest[i] = Math.max(nearest[i]!,dot(row.vector,centers[centers.length-1]!));
			if (nearest[i]! < nearest[far]!) far = i;
			if (i%128===0) await checkpoint();
		}
		if (nearest[far]! >= 0.99999) break;
		centers.push(rows[far]!.vector);
	}
	let buckets: MiningRow[][] = [];
	for (let pass=0;pass<3;pass++) {
		buckets = centers.map(()=>[]);
		for (const row of rows) {
			buckets[bestCenters(row.vector,centers)[0]!]!.push(row);
			await checkpoint();
		}
		buckets.forEach((group,i)=>{ if (group.length) centers[i]=center(group,weights); });
	}
	return {centers,buckets};
}

/**
 * 在同一分析线程内保留已完成来源。每次扫描根据白名单裁掉变化和越界的记录。
 * 仅当前文件有临时采样，半页中止不进入下次复用集合。
 */
export class KnowledgeEngine {
	private identity = '';
	private population?:MiningSource[];
	private census?:CensusPass;
	private dimensions = 0;
	private perSource = MAX_REPRESENTATIVES;
	private completed = new Map<string,Sample>();
	private clusters = new WeakMap<MiningRow,number>();
	private needed = new Map<string,MiningSource>();
	private pending?: {path:string; count:number; rows:MiningRow[]};

	/** 开始一次扫描，返回尚需向索引线程请求的来源。 */
	prepare(identity: string, sources: MiningSource[], dimensions: number, census=false): MiningSource[] {
		const capacity=representativeCapacity(dimensions);
		if (this.population || census) this.completed.clear();
		this.population=census?sources:undefined;
		this.census=undefined;
		if (census) {
			// 性能:中心样本按内容摘要排序，每篇预留三个名额。容量只约束训练集。
			sources=[...sources].sort((a,b)=>a.inputHash.localeCompare(b.inputHash))
				.slice(0,Math.max(1,Math.floor(capacity/MAX_REPRESENTATIVES)));
		}
		const count=new Set(sources.filter(s=>s.chunkCount>0).map(s=>s.inputHash)).size;
		if (count>capacity) throw new Error('超出分析预算');
		const limit=Math.min(MAX_REPRESENTATIVES,Math.floor(capacity/Math.max(1,count)));
		// 重新选取范围可能改变每篇的配额。旧样本不能挤占新范围的容量，也不能少算新范围。
		if (this.identity !== identity || this.dimensions !== dimensions || this.perSource!==limit) this.completed.clear();
		this.perSource=limit;
		this.identity = identity;
		this.dimensions = dimensions;
		this.clusters=new WeakMap();
		this.pending = undefined;
		this.needed.clear();
		const hashes = new Set<string>();
		const retained = new Map<string,Sample>();
		for (const s of sources) {
			if (hashes.has(s.inputHash) || s.chunkCount < 1) continue;
			hashes.add(s.inputHash);
			const old = this.completed.get(s.path);
			if (old && old.source.revision === s.revision && old.source.inputHash === s.inputHash && old.source.chunkCount===s.chunkCount) {
				retained.set(s.path,old);
			} else this.needed.set(s.path,s);
		}
		this.completed = retained;
		return [...this.needed.values()];
	}

	/** 拟合中心后释放样本向量。即使样本页中断，也只从已完整到达的来源拟合。 */
	async fitCensus():Promise<void> {
		if (!this.population || this.census) throw new Error('分析阶段错误');
		const samples=[...this.completed.values()].sort((a,b)=>a.source.inputHash.localeCompare(b.source.inputHash));
		const weights=new Map(samples.map(s=>[s.source.path,1/s.rows.length]));
		const rows=samples.flatMap(s=>s.rows);
		const centers=rows.length ? (await cluster(rows,weights,async()=>{},true)).centers : [];
		this.completed.clear();
		this.needed.clear();
		this.pending=undefined;
		this.census=new CensusPass(this.population,this.dimensions,centers);
	}

	/** 索引线程按文件连续返回块，完成后才允许复用。 */
	add(rows: MiningRow[]): void {
		if (this.census) return this.census.add(rows);
		for (const row of rows) {
			const source = this.needed.get(row.path);
			const current = this.pending ?? {path:row.path,count:0,rows:[] as MiningRow[]};
			if (!source || current.path!==row.path || current.count!==row.chunkIndex || row.vector.length!==this.dimensions) {
				throw new Error('来源版本不一致');
			}
			const vector = unit(row.vector);
			this.pending = current;
			// 按序号均匀抽取至多十二块，不保留整篇向量或传输页。
			const stride = Math.max(1,source.chunkCount/MAX_SAMPLE);
			if (current.count === Math.round(current.rows.length*stride)) {
				current.rows.push({...row, vector, headingPath:row.headingPath.slice(-3).map(s=>s.slice(0,100))});
			}
			if (++current.count === source.chunkCount) {
				this.completed.set(row.path,{source,rows:representatives(current.rows,this.perSource)});
				this.needed.delete(row.path);
				this.pending=undefined;
			}
		}
	}

	/** 仅编码代表向量和定位信息，避免把原始正文、整库向量或聊天内容写入缓存。 */
	encode(paths:string[]):string {
		const samples=paths.map(path=>{
			const {source,rows}=this.completed.get(path)!;
			return {source,rows:rows.map(({chunkIndex,startOffset,headingPath,vector})=>({
				chunkIndex,startOffset,headingPath,bytes:btoa(String.fromCharCode(...new Uint8Array(vector.buffer,vector.byteOffset,vector.byteLength))),
			}))};
		});
		return JSON.stringify({identity:this.identity,perSource:this.perSource,samples});
	}

	/** 缓存仅作加速，必须与当前获准来源的内容、分块和代际完全一致。 */
	restore(page:string):string[] {
		const accepted:string[]=[];
		try {
			const data=JSON.parse(page) as {identity:string;perSource?:number;samples:{source:MiningSource;rows:Array<Pick<MiningRow,'headingPath'|'chunkIndex'|'startOffset'> & {bytes:string}>}[]};
			if (data.identity!==this.identity || (data.perSource??MAX_REPRESENTATIVES)!==this.perSource ||
				!Array.isArray(data.samples) || data.samples.length>12) return [];
			for (const {source,rows} of data.samples) {
				const s=this.needed.get(source.path);
				if (!s || s.revision!==source.revision || s.inputHash!==source.inputHash || s.chunkCount!==source.chunkCount
					|| !Array.isArray(rows) || !rows.length || rows.length>this.perSource) continue;
				const restored=rows.map(({headingPath,startOffset,chunkIndex,bytes})=>{
					if (!Array.isArray(headingPath) || headingPath.length>3 || !headingPath.every(v=>typeof v==='string' && v.length<=100)
						|| !Number.isSafeInteger(startOffset) || startOffset<0 || !Number.isSafeInteger(chunkIndex) || chunkIndex<0
						|| chunkIndex>=s.chunkCount || typeof bytes!=='string') throw new Error('代表块损坏');
					const decoded=Uint8Array.from(atob(bytes),x=>x.charCodeAt(0));
					if (decoded.byteLength!==this.dimensions*4) throw new Error('缓存维度不匹配');
					return {path:s.path,headingPath,startOffset,chunkIndex,vector:unit(new Float32Array(decoded.buffer))};
				});
				this.completed.set(s.path,{source:s,rows:restored});
				this.needed.delete(s.path);
				accepted.push(s.path);
			}
		} catch { /* 仅复用本页已经验证的来源，其余按正常索引流程补齐。 */ }
		return accepted;
	}

	/**
	 * 按已核实的代表块追查新来源，最多沿首个近邻再走一跳。
	 * @param request 起点定位、已有来源及追查方向
	 * @returns 最多八个按预览顺序排列的定位，失效的起点不产生候选
	 */
	async trace(request:TraceRequest):Promise<TraceHit[]> {
		if (this.needed.size || this.pending) throw new Error('数据尚不完整');
		const seed=this.completed.get(request.path)?.rows.find(r=>r.startOffset===request.offset);
		if (!seed || !Number.isSafeInteger(request.offset) || request.offset<0) return [];
		const excluded=new Set([request.path,...request.exclude].map(reviewFamily));
		const home=this.clusters.get(seed);
		const best:TraceCandidate[]=[];
		// 性能:只扫描本轮已有的代表块，第二次扫描也只和一个选定的近邻比较。
		for (const {row,family} of traceRows(this.completed.values(),excluded,this.clusters,request)) {
			const similarity=dot(seed.vector,row.vector);
			if (roundSignal(similarity)<=0) continue;
			const same=request.kind==='counterexample' && home!==undefined && home===this.clusters.get(row);
			offerTrace(best,{row,family,similarity,rank:similarity+(same ? SAME_CLUSTER_BONUS : 0)});
		}
		const first=best[0];
		if (first && request.kind!=='counterexample') {
			const transfer=request.kind==='transfer';
			const keep=transfer && best.length>DIRECT_BEFORE_TRANSFER ? DIRECT_BEFORE_TRANSFER : 1;
			for (const item of best.slice(0,keep)) excluded.add(item.family);
			let extra:TraceCandidate|undefined;
			for (const {row,family} of traceRows(this.completed.values(),excluded,this.clusters,request)) {
				const overlap=dot(first.row.vector,row.vector);
				const similarity=transfer ? overlap : dot(seed.vector,row.vector);
				if (roundSignal(similarity)<=0) continue;
				// 迁移只提升比下一条直接候选更强的转接。边界则适度降低与首篇雷同材料的优先级。
				if (transfer && roundSignal(similarity)<=roundSignal(best[keep]?.similarity??0)) continue;
				const rank=transfer ? similarity : similarity-BOUNDARY_OVERLAP_PENALTY*Math.max(0,overlap);
				const candidate={row,family,rank,similarity};
				if (!extra || compareTrace(candidate,extra)<0) extra=candidate;
			}
			if (extra) {
				if (transfer) extra.via=first.row.path;
				const prior=best.findIndex(item=>item.family===extra.family);
				if (prior>=0) best.splice(prior,1);
				best.splice(keep,0,extra);
			}
		}
		return best.slice(0,MAX_TRACE_HITS).map(({row,similarity,via})=>({
			path:row.path,offset:row.startOffset,similarity:roundSignal(similarity),...(via ? {via} : {}),
		}));
	}

	/** 按独立来源权重生成可读主题，候选匹配仅查看邻近桶的有限代表。 */
	async discover(): Promise<MiningResult> {
		if (this.census) {
			const pass=this.census;
			this.census=undefined;
			return pass.finish((source,row,cluster)=>{
				const sample=this.completed.get(source.path)??{source,rows:[] as MiningRow[]};
				sample.rows.push(row);
				this.clusters.set(row,cluster);
				this.completed.set(source.path,sample);
			});
		}
		if (this.needed.size || this.pending) throw new Error('数据尚不完整');
		const samples=[...this.completed.values()].sort((a,b)=>a.source.path.localeCompare(b.source.path));
		const files = samples.map(s=>({path:s.source.path, offsets:s.rows.map(r=>r.startOffset),clusters:[] as number[]}));
		// 修复:路径排序会让第一份清单决定初始中心，向量并列时改用稳定的内容摘要顺序。
		const rows = samples.sort((a,b)=>a.source.inputHash.localeCompare(b.source.inputHash)).flatMap(s=>s.rows);
		const topics: MiningTopic[] = [];
		const links: MiningLink[] = [];
		if (!rows.length) return {files,topics,links};
		let start=performance.now();
		const checkpoint = async () => {
			if (performance.now()-start < 8) return;
			// 通过消息任务让出独立线程，避免依赖 Window 定时器和后台窗口节流。
			await new Promise<void>(resolve => {
				const {port1,port2}=new MessageChannel();
				port1.onmessage=()=>{port1.close();port2.close();resolve();};
				port2.postMessage(null);
			});
			start=performance.now();
		};
		const weights = new Map(samples.map(s=>[s.source.path,1/s.rows.length]));
		const {centers,buckets}=await cluster(rows,weights,checkpoint);
		const freq=new Map<string,number>();
		for (const sample of samples) {
			for (const word of new Set(sample.rows.flatMap(row=>[...terms(row)]))) freq.set(word,(freq.get(word)??0)+1);
		}
		const pools: MiningRow[][]=[];
		const memberships=new Map(files.map(f=>[f.path,f.clusters]));
		const representative=new Map<MiningRow,{cluster:number;score:number;distance:number;closer:number}>();
		const clusterSizes:number[]=[];
		function peripheral(point:{cluster:number;closer:number}):number|null {
			const count=clusterSizes[point.cluster]!;
			return count<3 ? null : roundSignal(point.closer/count);
		}
		const families=new Map(samples.map(s=>[s.source.path,reviewFamily(s.source.path)]));
		for (const [i,bucket] of buckets.entries()) {
			for (const row of bucket) this.clusters.set(row,i);
			const scores = bucket.map(r=>({r,s:dot(r.vector,centers[i]!)})).sort((a,b)=>b.s-a.s);
			const members = new Map<string,MiningRow>();
			const versions=new Set<string>();
			const distinct:MiningRow[]=[];
			let previousDistance=-1, closer=0;
			for (const {r,s} of scores) {
				if (members.has(r.path)) continue;
				// 性能:按距中心从近到远遍历，首次遇到新距离时已有的独立来源就是严格更近的篇数。
				const distance=roundSignal(Math.max(0,Math.min(2,1-s)));
				if (distance!==previousDistance) {
					closer=members.size;
					previousDistance=distance;
				}
				memberships.get(r.path)!.push(i);
				members.set(r.path,r);
				const family=families.get(r.path)!;
				if (versions.has(family)) continue;
				versions.add(family);
				distinct.push(r);
				representative.set(r,{cluster:i,score:s,distance,closer});
			}
			clusterSizes.push(members.size);
			// 修复:只在选材时折叠手册版本，原文件和主题覆盖统计仍按实际来源保留。
			buckets[i]=distinct;
			const unique=[...members.values()];
			pools.push(distinct.length<=PAGE_WINDOW ? distinct : Array.from({length:PAGE_WINDOW},(_,n)=>distinct[Math.floor(n*distinct.length/PAGE_WINDOW)]!));
			const counts = new Map<string,number>();
			for (const row of unique) for (const word of terms(row)) counts.set(word,(counts.get(word)??0)+1);
			const rank = (word:string) => counts.get(word)!*Math.log((files.length+1)/freq.get(word)!);
			const ranked = [...counts.keys()].filter(w=>counts.get(w)!>=2 && (rows.length<12 || freq.get(w)!<=files.length/2))
				.sort((a,b)=>rank(b)-rank(a) || b.length-a.length);
			// 性能:宽簇可能包含数万个短语，只与已选的四个词做包含性比较。
			const words:string[]=[];
			for (const word of ranked) {
				if (!words.some(x=>x.includes(word))) words.push(word);
				if (words.length===4) break;
			}
			if (rows.length<12 || unique.length>Math.max(PAGE_WINDOW,files.length/4)) {
				// 大库中占到四分之一的宽簇按具体词组拆开，避免把无关笔记都算进弱标签。
				const used=new Set<string>();
				for (const word of words) {
					const subset=unique.filter(r=>terms(r).has(word)).map(r=>r.path);
					const id=subset.join('\0');
					if (used.has(id)) continue;
					used.add(id);
					topics.push({words:[word],paths:subset});
				}
			} else if (words.length) {
				// 主题覆盖只统计实际出现代表词的来源。其他近邻仍可作为对照，不冒充标题依据。
				const paths=unique.filter(row=>{
					const labels=terms(row);
					return words.some(word=>labels.has(word));
				}).map(row=>row.path);
				topics.push({words,paths});
			}
			await checkpoint();
		}
		// 每篇只作为一次起点，各主题轮换。限制起点数，避免为不会展示的候选做全量相似度计算。
		const anchors=new Map<string,MiningRow>();
		const bySize=buckets.filter(b=>b.length).sort((a,b)=>a.length-b.length);
		for (let i=0; i<(bySize[bySize.length-1]?.length??0); i++) {
			for (const bucket of bySize) {
				const row=bucket[i];
				if (row && !anchors.has(row.path)) anchors.set(row.path,row);
			}
		}
		const ordered=Array.from(anchors.values());
		const classified=new Set(topics.flatMap(topic=>topic.paths));
		const explore=ordered.filter(r=>!classified.has(r.path)).concat(ordered.filter(r=>classified.has(r.path)));
		const pairs=new Set<string>();
		const count=Math.min(64,ordered.length);
		const first=Math.min(bySize.length,count);
		for (let i=0;i<count;i++) {
			const index=i<first ? i : first+Math.floor((i-first)*(ordered.length-first)/(count-first));
			const row=ordered[index]!;
			const home=representative.get(row)!.cluster;
			const nearest=bestCenters(row.vector,centers).find(c=>c!==home && pools[c]!.length);
			const rank=(pool:MiningRow[],limit:number)=>{
				const seen=new Set<string>();
				const ranked=pool.filter(r=>families.get(r.path)!==families.get(row.path))
					.map(r=>({r,score:dot(row.vector,r.vector)})).filter(v=>v.score>0)
					.sort((a,b)=>b.score-a.score);
				// 先按来源保留排名最高的片段，再剔除已展示的对照。不能用低排名条目补成近邻。
				const best:MiningRow[]=[];
				for (const {r} of ranked) {
					if (seen.has(r.path)) continue;
					seen.add(r.path);
					best.push(r);
					if (best.length===limit) break;
				}
				return best;
			};
			// 修复:只在实际所属簇中取同主题近邻。把第二近的簇也算作同主题会排空两簇库的跨主题名额。
			const neighbors=rank(pools[home]!,5);
			const adjacent=nearest===undefined ? [] : pools[nearest]!;
			// 最近异簇仍取至多一页，并列时轮换起点。其他主题各取一个代表，共用原有比较上限。
			const offset=adjacent.length ? i%adjacent.length : 0;
			const other:MiningRow[]=[];
			for (let j=0;j<pools.length && other.length<PAGE_WINDOW;j++) {
				const index=(i+j)%pools.length;
				const pool=pools[index]!;
				if (index!==home && index!==nearest && pool.length) other.push(pool[i%pool.length]!);
			}
			const cross=rank([...adjacent.slice(offset),...adjacent.slice(0,offset),...other],3);
			const rotate:MiningRow[]=[];
			for (let j=0;j<Math.min(PAGE_WINDOW,explore.length);j++) {
				rotate.push(explore[(i*7+j)%explore.length]!);
			}
			const start=links.length;
			function take(rows:MiningRow[],kind:MiningLink['kind'],max:number):void {
				for (const candidate of rows) {
					if (links.length-start>=8 || max<=0) break;
					if (families.get(candidate.path)===families.get(row.path)) continue;
					const key=[row.path,candidate.path].sort().join('\0');
					if (pairs.has(key)) continue;
					pairs.add(key);
					const link:MiningLink={a:row.path,b:candidate.path,offsets:[row.startOffset,candidate.startOffset],kind};
					if (kind!=='explore') {
						const left=representative.get(row)!,right=representative.get(candidate)!;
						link.clusters=[left.cluster,right.cluster];
						link.similarity=dot(row.vector,candidate.vector);
						link.centrality=Math.min(left.score,right.score);
						link.distances=[left.distance,right.distance];
						link.peripheral=[peripheral(left),peripheral(right)];
					}
					links.push(link);
					max--;
				}
			}
			take(neighbors,'semantic',4);
			take(cross,'crossTopic',2);
			take(rotate,'explore',2);
			take(neighbors,'semantic',8);
			take(cross,'crossTopic',8);
			// 补位仍须明确标成抽样，不能把低排名来源宣传为语义近邻。
			take(rotate,'explore',8);
			await checkpoint();
		}
		return {files,topics,links};
	}
}

export { practiceLinks } from './knowledge-practice';
