/**
 * @file src/worker/index-runtime-analysis.ts
 * @description 在索引会话的读门内逐片导出已提交且获准的向量副本
 * @module worker/index-runtime-analysis
 * @depends adapters/vector-vectra-sharded, core/index-file-journal, worker/index-runtime-protocol
 */

import { randomUUID } from 'node:crypto';
import type { BorrowedIndexBlock } from '../adapters/vector-vectra';
import type { ShardedVectorStore } from '../adapters/vector-vectra-sharded';
import type { IndexFileJournal } from '../core/index-file-journal';
import type { FileCommit } from '../core/index-persistence-types';
import {
	ANALYSIS_PAGE_BYTES,
	ANALYSIS_PAGE_ROWS,
	estimatePayloadBytes,
	type AnalysisPage,
	type AnalysisSource,
} from './index-runtime-protocol';

interface ShardSelection {
	id: number;
	records: FileCommit[];
}

interface Cursor {
	id: string;
	paths: Set<string>;
	shards: ShardSelection[];
	shard: number;
	file: number;
	chunk: number;
	blocks?: ReadonlyMap<string, readonly BorrowedIndexBlock[]>;
	reading: boolean;
}

// 预留信封与结构化克隆开销，避免大量短键和数组的固定成本挤占载荷。
const FRAME_OVERHEAD = 512;
const ROW_OVERHEAD = 128;

/** RPC 入参来自结构化克隆，必须在与完成记录比对前校验形状。 */
function isSelection(sources: unknown): sources is AnalysisSource[] {
	return Array.isArray(sources) && sources.every((item: Partial<AnalysisSource> | null) =>
		typeof item?.path === 'string' && typeof item.inputHash === 'string' &&
		Number.isSafeInteger(item.revision) && Number.isSafeInteger(item.chunkCount));
}

/** 每个获准文件先核对完整序列，再开始发送其首块，杜绝中断后半套旧块通过。 */
function validateSequence(record: FileCommit, blocks: readonly BorrowedIndexBlock[]): void {
	if (record.chunkCount !== blocks.length) throw new Error('analysis-incomplete');
	for (const [i, block] of blocks.entries()) {
		const meta = block.metadata;
		if (meta['path'] !== record.path || meta['chunkIndex'] !== i ||
			meta['commitId'] !== record.commitId || meta['revision'] !== record.revision ||
			block.id !== record.path + '#chunk-' + String(i)) throw new Error('analysis-inconsistent');
	}
}

/**
 * 同一索引会话至多保留一份游标，页间释放读门，让聊天搜索和提交正常穿插。
 * 仅保存当前分片的条目引用，写入开始前由会话使相关引用失效。
 */
export class IndexAnalysisReader {
	private active?: Cursor;
	private sequence = 0;

	constructor(
		private readonly store: ShardedVectorStore,
		private readonly journal: IndexFileJournal,
		private readonly dimension?: number,
	) {}

	/** 清单和直接开游标共用可见性条件。每次仅预检有候选来源的分片，每片一次。 */
	private async available(requested?: ReadonlySet<string>): Promise<Array<FileCommit & { state: 'present' }>> {
		if (await this.journal.isGenerationQuarantined()) throw new Error('analysis-quarantined');
		const pending = new Set(await this.journal.listPendingPaths());
		// 关键路径:listSearchableReceipts 会排除隔离路径，并在解析时验证代际和配置指纹。
		const candidates = (await this.journal.listSearchableReceipts())
			.filter((record): record is FileCommit & { state: 'present' } => record.state === 'present' &&
				record.chunkCount > 0 && !pending.has(record.path) && (!requested || requested.has(record.path)))
			.map(record => ({ record, id: this.store.shardIdOf(record.path) }));
		const ids = new Set(candidates.map(item => item.id));
		const usable = new Set<number>();
		await Promise.all([...ids].map(async id => {
			if (await this.store.canAnalyzeShard(id)) usable.add(id);
		}));
		return candidates.filter(item => usable.has(item.id)).map(item => item.record);
	}

	/** 保留原始路径顺序，不向宿主暴露超限、缺失分片的来源或内部提交标识。 */
	async list(): Promise<AnalysisSource[]> {
		return (await this.available()).map(({ path, inputHash, revision, chunkCount }) =>
			({ path, inputHash, revision, chunkCount }));
	}

	/** 与完成记录取交集，已删除、隔离、未决或版本不一致的来源拒绝导出。 */
	async open(sources: unknown): Promise<string> {
		if (!isSelection(sources)) throw new Error('analysis-invalid-scope');
		this.close();
		const sequence = this.sequence;
		const eligible = await this.available(new Set(sources.map(source => source.path)));
		const receipts = new Map(eligible.map(item => [item.path, item]));
		const paths = new Set<string>();
		const selections = new Map<number, ShardSelection>();
		for (const source of sources) {
			const record = receipts.get(source.path);
			if (!record || paths.has(record.path) ||
				record.revision !== source.revision || record.inputHash !== source.inputHash || record.chunkCount !== source.chunkCount) {
				throw new Error('analysis-outdated');
			}
			paths.add(record.path);
			const id = this.store.shardIdOf(record.path);
			const shard = selections.get(id) ?? { id, records: [] };
			shard.records.push(record);
			selections.set(id, shard);
		}
		if (sequence !== this.sequence) throw new Error('analysis-closed');
		const id = randomUUID();
		this.active = { id, paths, shards: [...selections.values()], shard: 0, file: 0, chunk: 0, reading: false };
		return id;
	}

	/** 幂等关闭，迟到的旧任务清理不得关闭新游标。 */
	close(id?: string): void {
		if (id !== undefined && this.active?.id !== id) return;
		this.sequence++;
		this.active = undefined;
	}

	/** 在提交门内、任何读者退出后执行。失败或被中断的写入也要丢弃相关借用。 */
	beforeWrite(paths: readonly string[]): void {
		const cursor = this.active;
		if (!cursor) return;
		for (const filePath of paths) {
			if (cursor.paths.has(filePath)) {
				this.close();
				return;
			}
			if (cursor.shards[cursor.shard]?.id === this.store.shardIdOf(filePath)) {
				cursor.blocks = undefined;
			}
		}
	}

	/** 当页失败立即废弃游标，阻止后续继续消费残缺的结果。 */
	async page(id: string): Promise<AnalysisPage> {
		const cursor = this.active;
		if (!cursor || cursor.id !== id || cursor.reading) throw new Error('analysis-cursor-invalid');
		cursor.reading = true;
		try {
			const page = await this.readShardPage(cursor);
			if (this.active !== cursor) throw new Error('analysis-closed');
			if (page.done) this.close(id);
			return page;
		} catch (error) {
			this.close(id);
			throw error;
		} finally {
			cursor.reading = false;
		}
	}

	/** 性能:一次读门只处理一片，短页也直接返回，不长时间占用读锁。 */
	private async readShardPage(cursor: Cursor): Promise<AnalysisPage> {
		const page: AnalysisPage = { cursor: cursor.id, rows: [], done: false };
		const shard = cursor.shards[cursor.shard];
		if (!shard) return { ...page, done: true };
		if (!cursor.blocks) {
			cursor.blocks = await this.store.borrowAnalysisShard(shard.id, shard.records.map(record => record.path));
			if (this.active !== cursor) throw new Error('analysis-closed');
			for (const record of shard.records) validateSequence(record, cursor.blocks.get(record.path) ?? []);
		}

		let bytes = FRAME_OVERHEAD + estimatePayloadBytes(page);
		for (; cursor.file < shard.records.length; cursor.file++) {
			const record = shard.records[cursor.file]!;
			const blocks = cursor.blocks.get(record.path)!;
			for (; cursor.chunk < blocks.length; cursor.chunk++) {
				if (page.rows.length === ANALYSIS_PAGE_ROWS) return page;
				const block = blocks[cursor.chunk]!;
				const startOffset = block.metadata['startOffset'];
				const headingPath = block.metadata['headingPath'];
				if (typeof startOffset !== 'number' || !Number.isSafeInteger(startOffset) || startOffset < 0 ||
					!Array.isArray(headingPath) || !headingPath.every(part => typeof part === 'string')) {
					throw new Error('analysis-location-invalid');
				}
				// 关键路径:Float32Array 会把 null、布尔值和数字字符串隐式转成数，先查原始元素。
				if (!Array.isArray(block.vector) || !block.vector.length ||
					(this.dimension !== undefined && block.vector.length !== this.dimension) ||
					!block.vector.every(Number.isFinite)) {
					throw new Error('analysis-vector-invalid');
				}
				const metadata = { path: record.path, revision: record.revision, chunkIndex: cursor.chunk, startOffset, headingPath };
				const cost = ROW_OVERHEAD + estimatePayloadBytes(metadata) + block.vector.length * Float32Array.BYTES_PER_ELEMENT;
				if (bytes + cost > ANALYSIS_PAGE_BYTES) {
					if (!page.rows.length) throw new Error('analysis-row-limit');
					return page;
				}
				// 关键路径:只有副本交给宿主，向量不能因转移缓冲而从正在检索的分片中脱离。
				const vector = new Float32Array(block.vector);
				if (!vector.every(Number.isFinite) || !vector.some(value => value !== 0)) throw new Error('analysis-vector-invalid');
				page.rows.push({ ...metadata, headingPath: [...headingPath], vector });
				bytes += cost;
			}
			cursor.chunk = 0;
		}
		cursor.blocks = undefined;
		cursor.file = 0;
		cursor.shard++;
		page.done = cursor.shard === cursor.shards.length;
		return page;
	}
}
