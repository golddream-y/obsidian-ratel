/**
 * @file tests/worker/knowledge-index.test.ts
 * @description 通过真实会话、分片及文件日志验证知识发现的授权分页
 * @module tests/worker/knowledge-index
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { IndexRuntimeClient } from '../../src/worker/index-runtime-client';
import { createIndexSessionHandlers } from '../../src/worker/index-runtime-session';
import { serveRuntime, type RuntimeServerPort } from '../../src/worker/index-runtime-worker';
import type { RuntimeWorkerLike } from '../../src/worker/index-runtime-host';
import { estimatePayloadBytes } from '../../src/worker/index-runtime-protocol';
import { VectraStore } from '../../src/adapters/vector-vectra';
import { streamedShard } from '../../src/adapters/vector-analysis-shard';
import { AtomicIndexStorage } from '../../src/adapters/atomic-index-storage';
import { MIN_SHARDS, shardDirectoryName, shardIdForPath } from '../../src/core/index-shard-routing';
import { JOURNAL_PENDING_DIRNAME, JOURNAL_PREPARED_FILENAME } from '../../src/core/index-file-journal';

let root: string;
let client: IndexRuntimeClient;
let dimension: number;
const embed = vi.fn(async (texts: readonly string[]) => texts.map(() => Array<number>(dimension).fill(0.25)));

beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), 'ratel-knowledge-'));
	dimension = 8;
	let epoch = 0;
	client = new IndexRuntimeClient({
		createWorker: () => {
			const port: RuntimeServerPort = {
				onmessage: null,
				postMessage: (message, transfer) => {
					worker.onmessage?.({ data: structuredClone(message, { transfer }) });
				},
			};
			const worker: RuntimeWorkerLike = {
				onmessage: null, onerror: null,
				postMessage: message => port.onmessage?.({ data: structuredClone(message) }),
				terminate: () => {},
			};
			const handlers = createIndexSessionHandlers({
				root, epoch: ++epoch, chunkOptions: { maxTokens: 32, overlapTokens: 0, count: t => t.length },
			});
			serveRuntime({ port, grant: { runtimeId: client.runtimeId, epoch }, handlers: { ping: () => 'pong', ...handlers } });
			return worker;
		},
		embed,
	});
});

afterEach(async () => {
	await client.close();
	vi.restoreAllMocks();
	await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function start(dim = 8) {
	dimension = dim;
	await client.start({ root, generationId: 'gen-a', configFingerprint: 'a'.repeat(64), expectedDimension: dim });
}

async function source(content = '一'.repeat(32 * 130)) {
	await client.indexFile('notes/a.md', content);
	const record = (await client.listCommitted()).find(entry => entry.path === 'notes/a.md')!;
	return { ...record, inputHash: record.inputHash! };
}

function shardFile(filePath: string): string {
	return path.join(root, 'shards', shardDirectoryName(shardIdForPath(filePath, MIN_SHARDS)), 'index.json');
}

// 用未获准的条目把索引撑过整片加载预算，含嵌套数组、中文、转义和跨缓冲边界的字符串。
async function largeShard(file: string, corruptLast = false) {
	const { items } = JSON.parse(await fs.readFile(file, 'utf8')) as {
		items: { metadata: { commitId: string; headingPath: string[] } }[];
	};
	if (corruptLast) items.at(-1)!.metadata.commitId = 'stale';
	for (const item of items) item.metadata.headingPath = ['测试标题 】}],"\\{'];
	const padding = JSON.stringify({
		id: 'private.md#chunk-0', metadata: { path: 'private.md', headingPath: ['非授权 }],"\\{'.repeat(4096)] },
		vector: [0.5, 0.125],
	}) + ',';
	const handle = await fs.open(file, 'w');
	try {
		await handle.writeFile('{"version":1,"metadata_config":{"fields":[]},"items":[');
		const batch = padding.repeat(16);
		for (let i = 0; i < 25 * 1024 * 1024; i += Buffer.byteLength(batch)) await handle.writeFile(batch);
		await handle.writeFile(items.reverse().map(item => JSON.stringify(item)).join(',') + ']}');
	} finally {
		await handle.close();
	}
}

describe('知识发现只读索引页', () => {
	it('冷分片 - 只有 index.json - 读取授权块不补写目录文件且不驻留分片', async () => {
		const storage = new AtomicIndexStorage({ generationRoot: root });
		const target = path.join(root, 'index.json');
		const write = (value: number) => fs.writeFile(target, JSON.stringify({
			version: 1, metadata_config: {}, items: [
				{ id: 'a.md#chunk-0', metadata: { path: 'a.md', chunkIndex: 0 }, vector: [value, 1] },
				{ id: 'b.md#chunk-0', metadata: { path: 'b.md', chunkIndex: 0 }, vector: [0, 1] },
			],
		}));
		await write(1);
		const store = new VectraStore(root, { autoInit: false, storage });
		await store.init();
		const writes = vi.spyOn(storage, 'upsertFile');
		const groups = await store.borrowAnalysisBlocks(['a.md']);
		expect([...groups.keys()]).toEqual(['a.md']);
		expect(groups.get('a.md')?.[0]?.vector).toEqual([1, 1]);
		expect(writes).not.toHaveBeenCalled();
		expect(await fs.readdir(root)).toEqual(['index.json']);
		await write(2);
		expect((await store.borrowAnalysisBlocks(['a.md'])).get('a.md')?.[0]?.vector).toEqual([2, 1]);
	});

	it('冷分片 - 常规 32 片布局的 21 MiB 文件 - 允许读取', async () => {
		// 只用 JSON 允许的尾随空白模拟磁盘占用，不在测试中创建数百万个浮点数。
		await fs.writeFile(path.join(root, 'index.json'), '{"version":1,"items":[]}'.padEnd(21 * 1024 * 1024));
		const storage = new AtomicIndexStorage({ generationRoot: root });
		const store = new VectraStore(root, { autoInit: false, storage });
		expect((await store.borrowAnalysisBlocks(['a.md'])).get('a.md')).toEqual([]);
	});

	it.each([25, 90])('冷分片 - 单片 %i MiB - 在读取内容前拒绝且不写磁盘', async size => {
		const target = path.join(root, 'index.json');
		await fs.writeFile(target, '');
		await fs.truncate(target, size * 1024 * 1024);
		const storage = new AtomicIndexStorage({ generationRoot: root });
		const read = vi.spyOn(storage, 'readFile').mockRejectedValue(new Error('不应读取超额分片'));
		const store = new VectraStore(root, { autoInit: false, storage });
		await expect(store.borrowAnalysisBlocks(['a.md'])).rejects.toThrow('analysis-shard-limit');
		expect(read).not.toHaveBeenCalled();
		expect(await fs.readdir(root)).toEqual(['index.json']);
	});

	it('分析清单 - 分片空文件或缺失 - 每片仅预检一次，保留健康分片，直接打开旧清单也拒绝', async () => {
		await start();
		// 1、7 路由到同一片，其余两份各占一片。
		const docs = ['doc-0.md', 'doc-1.md', 'doc-2.md', 'doc-7.md'];
		await client.indexFiles(docs.map(file => ({ path: file, content: '样例' })));
		const before = await client.listAnalyzable();
		expect(before).toHaveLength(4);
		await fs.truncate(shardFile('doc-0.md'), 0);
		await fs.unlink(shardFile('doc-2.md'));
		const stat = vi.spyOn(fs, 'lstat');
		const read = vi.spyOn(AtomicIndexStorage.prototype, 'readFile');
		const after = await client.listAnalyzable();
		expect(after.map(item => item.path)).toEqual(['doc-1.md', 'doc-7.md']);
		const inspected = stat.mock.calls.map(([file]) => String(file)).filter(file => file.endsWith('index.json'));
		expect(inspected.sort()).toEqual([...new Set(docs.map(shardFile))].sort());
		for (const record of before.filter(item => !after.some(next => next.path === item.path))) {
			await expect(client.openAnalysis([record])).rejects.toThrow();
		}
		expect(read).not.toHaveBeenCalled();
		const good = await client.pageAnalysis(await client.openAnalysis(after));
		expect(good.rows.map(row => row.path)).toEqual(['doc-1.md', 'doc-7.md']);
		expect(good.done).toBe(true);
	});

	it('大分片 - 乱序、多页、混有未获准路径 - 不读取整片，按序返回全部授权块', async () => {
		await start();
		const item = await source();
		const file = shardFile(item.path);
		await largeShard(file);
		const read = vi.spyOn(AtomicIndexStorage.prototype, 'readFile');
		const whole = vi.spyOn(fs, 'readFile');
		const calls = embed.mock.calls.length;
		const open = fs.open;
		const handles: Array<() => { fd: number; requested: number }> = [];
		vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
			const handle = await open(...args);
			if (args[0] === file) {
				const event = vi.spyOn(handle, 'read');
				handles.push(() => ({
					fd: handle.fd,
					requested: event.mock.calls.reduce((sum, call) => sum + Number((call as unknown[])[2]), 0),
				}));
			}
			return handle;
		});
		const sources = await client.listAnalyzable();
		expect(sources).toEqual([expect.objectContaining({ path: item.path })]);
		const id = await client.openAnalysis(sources);
		const first = await client.pageAnalysis(id);
		expect(first.rows).toHaveLength(128);
		expect(first.done).toBe(false);
		const second = await client.pageAnalysis(id);
		expect(second.done).toBe(true);
		const rows = [...first.rows, ...second.rows];
		expect(rows.map(row => row.chunkIndex)).toEqual(Array.from({ length: item.chunkCount }, (_, i) => i));
		expect(rows.every(row => row.path === item.path && row.headingPath[0] === '测试标题 】}],"\\{' && row.vector[0] === 0.25)).toBe(true);
		expect(whole.mock.calls.some(([target]) => target === file)).toBe(false);
		expect(read).not.toHaveBeenCalled();
		expect(handles).toHaveLength(3);
		expect(handles.every(state => state().fd === -1)).toBe(true);
		expect(handles[0]!().requested).toBe((await fs.stat(file)).size);
		expect(handles.slice(1).every(state => state().requested < 512 * 1024)).toBe(true);
		expect(embed.mock.calls.length).toBe(calls);
	});

	it('大分片 - 扫描中途撤销 - 窗口间检查，不继续读取损坏的后半段', async () => {
		const file = path.join(root, 'index.json');
		await fs.writeFile(file, ' '.repeat(256 * 1024) + '无效');
		const active = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
		await expect(streamedShard(file, await fs.stat(file), [], active)).rejects.toThrow('analysis-closed');
		expect(active).toHaveBeenCalledTimes(2);
	});

	it('大分片 - 末块提交标识过期 - 首次分页前拒绝，游标失效', async () => {
		await start();
		const item = await source();
		await largeShard(shardFile(item.path), true);
		const id = await client.openAnalysis([item]);
		await expect(client.pageAnalysis(id)).rejects.toThrow('analysis-inconsistent');
		await expect(client.pageAnalysis(id)).rejects.toThrow('analysis-cursor-invalid');
	});

	it('大分片 - 结构截断 - 不返回部分结果', async () => {
		await start();
		const item = await source();
		const file = shardFile(item.path);
		await largeShard(file);
		await fs.truncate(file, (await fs.stat(file)).size - 1);
		const id = await client.openAnalysis([item]);
		await expect(client.pageAnalysis(id)).rejects.toThrow('analysis-shard-invalid');
	});

	it.each([null, true, '2'])('向量 - 数组中掺入 %j - 转换前拒绝非数值数据', async invalid => {
		await start();
		const item = await source('正文');
		const file = shardFile(item.path);
		const raw = JSON.parse(await fs.readFile(file, 'utf8')) as { items: Array<{ vector: unknown[] }> };
		raw.items[0]!.vector[1] = invalid;
		await fs.writeFile(file, JSON.stringify(raw));
		const cursor = await client.openAnalysis([item]);
		await expect(client.pageAnalysis(cursor)).rejects.toThrow('analysis-vector-invalid');
	});

	it('分页 - 单文件超过 128 块 - 只传授权块且跨页不重复、不复制整份向量', async () => {
		await start();
		await client.indexFile('private.md', '排除文档');
		const item = await source();
		const calls = embed.mock.calls.length;
		const scan = vi.spyOn(VectraStore.prototype, 'inspectFiles');
		const id = await client.openAnalysis([item]);
		const first = await client.pageAnalysis(id);
		expect(first.done).toBe(false);
		expect(first.rows).toHaveLength(128);
		expect(first.rows[0]).toMatchObject({ path: item.path, chunkIndex: 0, startOffset: 0, revision: item.revision, headingPath: [] });
		expect(first.rows[0]?.vector).toBeInstanceOf(Float32Array);
		first.rows[0]!.vector.fill(9);
		const second = await client.pageAnalysis(id);
		expect(second.done).toBe(true);
		expect([...first.rows, ...second.rows].map(row => row.chunkIndex)).toEqual(Array.from({ length: item.chunkCount }, (_, i) => i));
		expect([...first.rows, ...second.rows].every(row => row.path === item.path)).toBe(true);
		await client.closeAnalysis(id);
		await expect(client.pageAnalysis(id)).rejects.toThrow();
		const again = await client.openAnalysis([item]);
		expect((await client.pageAnalysis(again)).rows[0]?.vector[0]).toBe(0.25);
		expect(scan).not.toHaveBeenCalled();
		expect(embed.mock.calls.length).toBe(calls);
	});

	it('预算 - 1024 维向量与元数据 - 512KiB 先于条数上限生效', async () => {
		await start(1024);
		const id = await client.openAnalysis([await source()]);
		const first = await client.pageAnalysis(id);
		expect(first.rows.length).toBeLessThan(128);
		expect(first.rows.length).toBeGreaterThan(100);
		expect(estimatePayloadBytes(first)).toBeLessThanOrEqual(512 * 1024);
		expect(estimatePayloadBytes(new Float32Array(1024))).toBe(4096);
	});

	it('版本 - 页间改写 - 释放读门允许提交且旧页不可接续', async () => {
		await start();
		const old = await source();
		const id = await client.openAnalysis([old]);
		await client.pageAnalysis(id);
		await client.indexFile(old.path, '新版本');
		await expect(client.pageAnalysis(id)).rejects.toThrow();
		await client.closeAnalysis(id);
	});

	it('版本 - 线程重启或文件删除 - 游标失效且旧记录不再可读', async () => {
		await start();
		const old = await source('## 小节\n正文');
		const id = await client.openAnalysis([old]);
		await client.restart();
		await expect(client.pageAnalysis(id)).rejects.toThrow();
		const next = await client.openAnalysis([old]);
		expect((await client.pageAnalysis(next)).rows[0]?.headingPath).toEqual(['小节']);
		await client.deleteFile(old.path);
		await expect(client.openAnalysis([old]).then(cursor => client.pageAnalysis(cursor))).rejects.toThrow();
	});

	it('授权 - 空范围、伪造哈希或块数 - 不泄露未授权数据', async () => {
		await start();
		const old = await source('正文');
		expect(await client.pageAnalysis(await client.openAnalysis([]))).toMatchObject({ rows: [], done: true });
		for (const fake of [{ ...old, inputHash: 'b'.repeat(64) }, { ...old, chunkCount: 2 }, { ...old, revision: old.revision + 1 }]) {
			await expect(client.openAnalysis([fake]).then(cursor => client.pageAnalysis(cursor))).rejects.toThrow();
		}
	});

	it('并发 - 同一游标同时请求两页 - 只允许一页在途', async () => {
		await start();
		const id = await client.openAnalysis([await source()]);
		const results = await Promise.allSettled([client.pageAnalysis(id), client.pageAnalysis(id)]);
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
	});

	it('分片 - 多个获准文件跨片 - 每片只枚举一次且无未授权来源', async () => {
		await start();
		const docs = Array.from({ length: 11 }, (_, i) => ({ path: 'doc-' + String(i) + '.md', content: '已有内容' }));
		await client.indexFiles([...docs, { path: 'denied.md', content: '不读取' }]);
		const selection = (await client.listCommitted()).filter(item => item.path !== 'denied.md')
			.map(item => ({ ...item, inputHash: item.inputHash! }));
		const read = vi.spyOn(VectraStore.prototype, 'borrowAnalysisBlocks');
		const id = await client.openAnalysis(selection);
		const paths: string[] = [];
		for (;;) {
			const page = await client.pageAnalysis(id);
			paths.push(...page.rows.map(row => row.path));
			if (page.done) break;
		}
		expect(paths.sort()).toEqual(docs.map(item => item.path).sort());
		expect(read).toHaveBeenCalledTimes(new Set(paths.map(p => shardIdForPath(p, MIN_SHARDS))).size);
	});

	it('完成记录 - 路径仍有未决事务 - 不导出旧版本', async () => {
		await start();
		const old = await source('旧内容');
		const dir = path.join(root, JOURNAL_PENDING_DIRNAME, 'tx-001');
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(path.join(dir, JOURNAL_PREPARED_FILENAME), JSON.stringify({ next: { path: old.path } }));
		await expect(client.openAnalysis([old])).rejects.toThrow('analysis-outdated');
		expect(await client.listAnalyzable()).toEqual([]);
	});

	it.each(['commitId', 'revision', 'chunkIndex'])('一致性 - 末块 %s 错误 - 在第一页前拒绝文件', async key => {
		await start();
		const item = await source();
		const read = VectraStore.prototype.borrowAnalysisBlocks;
		vi.spyOn(VectraStore.prototype, 'borrowAnalysisBlocks').mockImplementationOnce(async function (this: VectraStore, paths) {
			const groups = new Map(await read.call(this, paths));
			const blocks = [...groups.get(item.path)!];
			const last = blocks[blocks.length - 1]!;
			blocks[blocks.length - 1] = { ...last, metadata: { ...last.metadata, [key]: 'wrong' } };
			groups.set(item.path, blocks);
			return groups;
		});
		const id = await client.openAnalysis([item]);
		await expect(client.pageAnalysis(id)).rejects.toThrow('analysis-inconsistent');
		await expect(client.pageAnalysis(id)).rejects.toThrow('analysis-cursor-invalid');
	});
});
