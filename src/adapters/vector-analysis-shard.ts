/**
 * @file src/adapters/vector-analysis-shard.ts
 * @description 分片分析只读视图。大分片按块建立临时字节索引，逐页按序取回获准向量
 * @module adapters/vector-analysis-shard
 * @depends node:fs/promises、core/index-persistence-types、adapters/vector-vectra
 */

import type { Stats } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import type { FileCommit } from '../core/index-persistence-types';
import type { BorrowedIndexBlock } from './vector-vectra';

/** 限制整片引用或大分片临时位置表的条目数。 */
export const ANALYSIS_SHARD_ITEM_LIMIT = 131_072;
const WINDOW_BYTES = 256 * 1024;
// 向量和定位信息单独解析。坏文件里未闭合的字符串不能让缓冲区增长到整片大小。
const MAX_ITEM_BYTES = 1024 * 1024;

// JSON 结构符均为单字节 ASCII，UTF-8 的多字节内容不会误命中这些值。
const OPEN_OBJECT = 123, CLOSE_OBJECT = 125, OPEN_ARRAY = 91, CLOSE_ARRAY = 93;
const QUOTE = 34, ESCAPE = 92, COMMA = 44;
function isSpace(byte: number): boolean {
	return byte === 32 || byte === 9 || byte === 10 || byte === 13;
}

interface Span { start: number; length: number }
export type ReadAnalysisBlock = (record: FileCommit, index: number) => BorrowedIndexBlock | Promise<BorrowedIndexBlock>;

/** 读取函数只在单次读门内有效。页间仅持有小分片引用或大分片字节位置，不保留文件句柄。 */
export interface AnalysisShard {
	withPage<T>(consume: (read: ReadAnalysisBlock) => Promise<T>): Promise<T>;
}

function checkBlock(record: FileCommit, i: number, block: BorrowedIndexBlock): void {
	const meta = block.metadata;
	if (meta['path'] !== record.path || meta['chunkIndex'] !== i ||
		meta['commitId'] !== record.commitId || meta['revision'] !== record.revision ||
		block.id !== record.path + '#chunk-' + String(i)) throw new Error('analysis-inconsistent');
}

/** 小分片沿用已排序的内存块。发送第一块之前核对全部授权文件，避免中断后半套旧块通过。 */
export function borrowedShard(records: readonly FileCommit[], groups: ReadonlyMap<string, readonly BorrowedIndexBlock[]>): AnalysisShard {
	for (const record of records) {
		const blocks = groups.get(record.path);
		if (record.chunkCount !== blocks?.length) throw new Error('analysis-incomplete');
		for (const [i, block] of blocks.entries()) checkBlock(record, i, block);
	}
	return { withPage: consume => consume((record, i) => groups.get(record.path)![i]!) };
}

function invalid(): never { throw new Error('analysis-shard-invalid'); }

function parseBlock(bytes: Buffer): BorrowedIndexBlock {
	try {
		const block = JSON.parse(bytes.toString('utf8')) as BorrowedIndexBlock;
		if (typeof block?.metadata?.['path'] !== 'string') invalid();
		return block;
	} catch {
		// JSON.parse 的原始异常可能带有笔记文本，不允许随 RPC 返回。
		invalid();
	}
}

// 只做 Vectra JSON 顶层 items 数组的分帧，语法校验仍交给 JSON.parse。
// 按字节定位，等完整对象到齐才解码，中文、转义和嵌套字段可跨窗口。
async function scan(file: FileHandle, size: number, active: () => boolean,
	visit: (block: BorrowedIndexBlock, span: Span) => void): Promise<void> {
	const buffer = Buffer.allocUnsafe(WINDOW_BYTES);
	const frame = Buffer.allocUnsafe(MAX_ITEM_BYTES);
	const envelope = Buffer.allocUnsafe(WINDOW_BYTES);
	let depth = 0, quoted = false, escaped = false, used = 0, outer = 0, count = 0;
	let items = false, ended = false, separator = false;
	for (let position = 0; position < size;) {
		if (!active()) throw new Error('analysis-closed');
		const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - position), position);
		if (!bytesRead) invalid();
		for (let i = 0; i < bytesRead; i++) {
			const byte = buffer[i]!;
			if (items && !used) {
				if (isSpace(byte)) continue;
				if (byte === CLOSE_ARRAY && (separator || !count)) { // 数组结束，拒绝尾随逗号。
					items = false;
					ended = true;
				} else if (separator && byte === COMMA) {
					separator = false;
					continue;
				} else if (separator || byte !== OPEN_OBJECT) invalid();
			}
			if (items) {
				if (used === frame.length) throw new Error('analysis-shard-limit');
				frame[used++] = byte;
			} else {
				// 根对象只保留空数组外壳，允许完整文件前后的空白填充。
				if (!quoted && !depth && isSpace(byte)) continue;
				if (outer === envelope.length) throw new Error('analysis-shard-limit');
				envelope[outer++] = byte;
			}
			if (quoted) {
				if (escaped) escaped = false;
				else if (byte === ESCAPE) escaped = true;
				else if (byte === QUOTE) quoted = false;
				continue;
			}
			if (byte === QUOTE) quoted = true;
			else if (byte === OPEN_OBJECT || byte === OPEN_ARRAY) {
				// Vectra 根对象中只有 items 为数组，metadata_config 中允许嵌套数组。
				if (byte === OPEN_ARRAY && depth === 1) {
					if (ended) invalid();
					items = true;
				}
				depth++;
			} else if (byte === CLOSE_OBJECT || byte === CLOSE_ARRAY) {
				if (--depth < 0) invalid();
				if (items && depth === 2) {
					if (++count > ANALYSIS_SHARD_ITEM_LIMIT) throw new Error('analysis-shard-limit');
					visit(parseBlock(frame.subarray(0, used)), { start: position + i + 1 - used, length: used });
					used = 0;
					separator = true;
				}
			}
		}
		position += bytesRead;
	}
	if (!ended || depth || quoted) invalid();
	try {
		const header = JSON.parse(envelope.toString('utf8', 0, outer)) as { items?: unknown };
		if (!Array.isArray(header.items) || header.items.length) invalid();
	} catch {
		invalid();
	}
}

// 每页重开并复验，避免页间原子替换、更名或截断后继续套用旧位置表。
async function withFile<T>(path: string, snapshot: Stats, consume: (handle: FileHandle) => Promise<T>): Promise<T> {
	const file = await fs.open(path, 'r');
	const verify = async () => {
		const now = await file.stat();
		if (now.dev !== snapshot.dev || now.ino !== snapshot.ino || now.size !== snapshot.size ||
			now.mtimeMs !== snapshot.mtimeMs || now.ctimeMs !== snapshot.ctimeMs) throw new Error('analysis-outdated');
	};
	try {
		await verify();
		const result = await consume(file);
		await verify();
		return result;
	} finally {
		await file.close();
	}
}

/**
 * 按获准路径建立一次性块位置表。每块只定位一次，读取一页无需从头扫描。
 * @param path 当前分片的 index.json
 * @param snapshot 读门内预检取得的文件身份
 * @param records 本次允许读取的提交记录
 * @param active 每个 IO 窗口检查游标是否仍有效
 * @returns 仅包含授权位置的分页读取视图
 * @throws 分片结构损坏、版本失效或块序不连续时拒绝导出
 */
export async function streamedShard(path: string, snapshot: Stats, records: readonly FileCommit[], active: () => boolean): Promise<AnalysisShard> {
	const selected = new Map(records.map(record => [record.path, { record, spans: new Map<number, Span>() }]));
	await withFile(path, snapshot, file => scan(file, snapshot.size, active, (block, span) => {
		const entry = selected.get(block.metadata['path'] as string);
		if (!entry) return;
		const index = block.metadata['chunkIndex'];
		if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 ||
			index >= entry.record.chunkCount || entry.spans.has(index)) throw new Error('analysis-inconsistent');
		checkBlock(entry.record, index, block);
		entry.spans.set(index, span);
	}));
	for (const { record, spans } of selected.values()) {
		if (record.chunkCount !== spans.size) throw new Error('analysis-incomplete');
	}
	return {
		withPage: consume => withFile(path, snapshot, file => {
			// 同一页复用缓冲，顺序存放的块共用一次 IO，乱序块按精确位置跳读。
			let start = -1, end = -1;
			let bytes = Buffer.allocUnsafe(WINDOW_BYTES);
			return consume(async (record, i) => {
				if (!active()) throw new Error('analysis-closed');
				const spans = selected.get(record.path)!.spans;
				const span = spans.get(i)!;
				if (span.start < start || span.start + span.length > end) {
					if (span.length > bytes.length) bytes = Buffer.allocUnsafe(span.length);
					start = span.start;
					let limit = start + span.length;
					// 仅合并紧邻条目，避免随机分布的每一个小块都触发整窗预读。
					for (let j = i + 1; j < record.chunkCount; j++) {
						const next = spans.get(j)!;
						if (next.start === limit + 1 && next.start + next.length - start <= WINDOW_BYTES) {
							limit = next.start + next.length;
						} else if (next.start + next.length + 1 === start && limit - next.start <= WINDOW_BYTES) {
							start = next.start;
						} else break;
					}
					end = start;
					while (end < limit) {
						const { bytesRead } = await file.read(bytes, end - start, limit - end, end);
						if (!bytesRead) invalid();
						end += bytesRead;
					}
				}
				const block = parseBlock(bytes.subarray(span.start - start, span.start - start + span.length));
				checkBlock(record, i, block);
				return block;
			});
		}),
	};
}
