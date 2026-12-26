/**
 * @file src/core/knowledge-mining.ts
 * @description 在独立线程内抽样代表块、组织主题、发现待核对的联系
 * @module core/knowledge-mining
 */
export interface MiningSource { path: string; inputHash: string; revision: number; chunkCount: number }
export interface MiningRow {
	path: string; vector: Float32Array; headingPath: string[]; startOffset: number; chunkIndex: number;
}
export interface MiningLink { offsets?:number[]; a: string; b: string; kind: 'semantic' | 'practice' | 'contrast' }
export interface MiningTopic { words: string[]; paths: string[] }
export interface MiningResult {
	files: { path: string; offsets: number[] }[];
	topics: MiningTopic[];
	links: MiningLink[];
}
interface Sample { source: MiningSource; rows: MiningRow[] }
const MAX_REPRESENTATIVES = 3;
const MAX_SAMPLE = 12;
const PAGE_WINDOW = 32;

function dot(a: Float32Array, b: Float32Array): number {
	let sum = 0;
	for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
	return sum;
}
function unit(v: Float32Array): Float32Array {
	const n = Math.sqrt(dot(v,v));
	if (!Number.isFinite(n) || !n) throw new Error('无效的分析向量');
	return v.map(x => x / n);
}
function center(rows: MiningRow[], weights?: Map<string, number>): Float32Array {
	const sum = new Float32Array(rows[0]!.vector.length);
	for (const row of rows) {
		const k = weights?.get(row.path) ?? 1;
		for (let i = 0; i < sum.length; i++) sum[i] = sum[i]! + k * row.vector[i]!;
	}
	return dot(sum,sum) ? unit(sum) : rows[0]!.vector;
}

function representatives(rows: MiningRow[]): MiningRow[] {
	// 首项靠近均值，后续覆盖其他章节。长文至多占三个名额。
	const mean = center(rows);
	const chosen: MiningRow[] = [];
	while (rows.length && chosen.length < MAX_REPRESENTATIVES) {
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

const stop = /^(?:工作|周报|月报|日报|记录|笔记|总结|本周|下周|项目|目录|内容|章节|起点|the|note|notes|weekly|report|and|for|[年月日])$/i;
function terms(row: MiningRow): Set<string> {
	const title = row.path.split('/').pop()!.replace(/\.md$/i,'');
	const words = new Set<string>();
	for (const part of [title,...row.headingPath].join(' ').match(/[\p{Script=Han}]+|[a-z][a-z0-9+#-]*/giu) ?? []) {
		const w = part.toLowerCase();
		if (w.length < 2 || stop.test(w)) continue;
		if (w.length <= 20) words.add(w);
		// 中文标题常没有分隔符，补充双字词。单个章节重复出现仍只算一个来源。
		if (/^\p{Script=Han}/u.test(w)) for (let i=0; i<w.length-1 && words.size<64; i++) {
			const pair = w.slice(i,i+2);
			if (!stop.test(pair)) words.add(pair);
		}
		if (words.size >= 64) break;
	}
	return words;
}

function bestCenters(v: Float32Array, centers: Float32Array[]): number[] {
	return centers.map((c,i) => ({i, s:dot(v,c)})).sort((a,b) => b.s-a.s).slice(0,2).map(r=>r.i);
}

async function cluster(rows: MiningRow[], weights: Map<string,number>, checkpoint: () => Promise<void>) {
	const k = rows.length < 12 ? 1 : Math.min(64, Math.round(Math.sqrt(rows.length / 2)));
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
	private dimensions = 0;
	private completed = new Map<string,Sample>();
	private needed = new Map<string,MiningSource>();
	private pending?: {path:string; count:number; rows:MiningRow[]};

	/** 开始一次扫描，返回尚需向索引线程请求的来源。 */
	prepare(identity: string, sources: MiningSource[], dimensions: number): MiningSource[] {
		if (this.identity !== identity || this.dimensions !== dimensions) this.completed.clear();
		this.identity = identity;
		this.dimensions = dimensions;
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
		if (hashes.size * (dimensions*4+2048)*MAX_REPRESENTATIVES > 56*1024*1024) throw new Error('超出分析预算');
		return [...this.needed.values()];
	}

	/** 索引线程按文件连续返回块，完成后才允许复用。 */
	add(rows: MiningRow[]): void {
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
				this.completed.set(row.path,{source,rows:representatives(current.rows)});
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
		return JSON.stringify({identity:this.identity,samples});
	}

	/** 缓存仅作加速，必须与当前获准来源的内容、分块和代际完全一致。 */
	restore(page:string):string[] {
		const accepted:string[]=[];
		try {
			const data=JSON.parse(page) as {identity:string;samples:{source:MiningSource;rows:Array<Pick<MiningRow,'headingPath'|'chunkIndex'|'startOffset'> & {bytes:string}>}[]};
			if (data.identity!==this.identity || !Array.isArray(data.samples) || data.samples.length>12) return [];
			for (const {source,rows} of data.samples) {
				const s=this.needed.get(source.path);
				if (!s || s.revision!==source.revision || s.inputHash!==source.inputHash || s.chunkCount!==source.chunkCount
					|| !Array.isArray(rows) || !rows.length || rows.length>MAX_REPRESENTATIVES) continue;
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

	/** 按独立来源权重生成可读主题，候选匹配仅查看邻近桶的有限代表。 */
	async discover(): Promise<MiningResult> {
		if (this.needed.size || this.pending) throw new Error('数据尚不完整');
		const samples=[...this.completed.values()].sort((a,b)=>a.source.path.localeCompare(b.source.path));
		const files = samples.map(s=>({path:s.source.path, offsets:s.rows.map(r=>r.startOffset)}));
		const rows = samples.flatMap(s=>s.rows);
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
		for (const [i,bucket] of buckets.entries()) {
			const scores = bucket.map(r=>({r,s:dot(r.vector,centers[i]!)})).sort((a,b)=>b.s-a.s);
			const members = new Map<string,MiningRow>();
			for (const {r} of scores) if (!members.has(r.path)) members.set(r.path,r);
			const paths=[...members.keys()];
			const unique=[...members.values()];
			pools.push(unique.length<=PAGE_WINDOW ? unique : Array.from({length:PAGE_WINDOW},(_,n)=>unique[Math.floor(n*unique.length/PAGE_WINDOW)]!));
			const counts = new Map<string,number>();
			for (const row of unique) for (const word of terms(row)) counts.set(word,(counts.get(word)??0)+1);
			const rank = (word:string) => counts.get(word)!*Math.log((files.length+1)/freq.get(word)!);
			const words = [...counts.keys()].filter(w=>counts.get(w)!>=2)
				.sort((a,b)=>rank(b)-rank(a) || b.length-a.length).filter((w,j,all)=>!all.slice(0,j).some(x=>x.includes(w))).slice(0,4);
			if (rows.length<12 || paths.length>files.length/2) {
				// 小集合和异常大簇以词组的实际支持者为准，避免将其他笔记强行绑到首个标题。
				const used=new Set<string>();
				for (const word of words) {
					const subset=unique.filter(r=>terms(r).has(word)).map(r=>r.path);
					const id=subset.join('\0');
					if (used.has(id)) continue;
					used.add(id);
					topics.push({words:[word],paths:subset});
				}
			} else if (words.length && paths.length>=2) topics.push({words,paths});
			await checkpoint();
		}
		const pairs=new Set<string>();
		// 各主题轮流获得展示名额，不能按文件名顺序耗尽整个预算。
		const ordered:MiningRow[]=[];
		for (let i=0; ordered.length<rows.length;i++) {
			for (const bucket of buckets) if (bucket[i]) ordered.push(bucket[i]!);
		}
		const pending:MiningLink[][]=[];
		for (const row of ordered) {
			const neighbors=bestCenters(row.vector,centers).flatMap(i=>pools[i]!)
				.filter(r=>r.path!==row.path).map(r=>({b:r.path,start:r.startOffset,score:dot(row.vector,r.vector)}))
				.filter(v=>v.score>0).sort((a,b)=>b.score-a.score);
			const choices:MiningLink[]=[];
			for (const {b,start:match} of neighbors.slice(0,5)) {
				const id=[row.path,b].sort().join('\0');
				if (pairs.has(id)) continue;
				pairs.add(id);
				choices.push({a:row.path,b,offsets:[row.startOffset,match],kind:'semantic'});
			}
			pending.push(choices);
			await checkpoint();
		}
		for (let j=0; j<5 && links.length<512; j++) {
			const layer=pending.flatMap(group=>group[j]?[group[j]!]:[]);
			const n=Math.min(layer.length,512-links.length);
			for(let i=0;i<n;i++) links.push(layer[Math.floor(i*layer.length/n)]!);
		}
		return {files,topics,links};
	}
}

const patterns = [
	/检查|核验|校验|审核|验证|评审|核对|verify|review|check/i,
	/备份|快照|backup|snapshot/i,
	/试点|试行|灰度|小范围|pilot|canary/i,
];

/** 按动作和时间顺序生成跨领域候选。是否真的一致须回到原文核对。 */
export function practiceLinks(snippets: {path:string;text:string;start?:number;offset?:number}[]): MiningLink[] {
	const matches: MiningLink[]=[];
	const seen=new Set<string>();
	const buckets=patterns.map(()=>new Map<string,{before:boolean;offset:number}>());
	for (const {path,text,start,offset} of snippets) {
		for (const sentence of text.split(/[。！？\n]/)) {
			const before=/排期前|之前|提前|先.{1,50}再|before|prior to/i.test(sentence);
			const after=/排期后|之后|事后|after/i.test(sentence);
			if (before===after) continue;
			const group=buckets[patterns.findIndex(re=>re.test(sentence))];
			if (!group) continue;
			for (const [a,order] of group) {
				const id=[a,path].sort().join('\0');
				if (a===path || seen.has(id)) continue;
				matches.push({a,b:path,offsets:[order.offset,start??offset??0],kind:order.before===before?'practice':'contrast'});
				seen.add(id);
				if (matches.length>=192) return matches;
			}
			if (group.size<PAGE_WINDOW) group.set(path,{before,offset:start??offset??0});
		}
	}
	return matches;
}
