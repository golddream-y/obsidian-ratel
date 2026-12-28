/**
 * @file tests/adapters/knowledge-discovery-offline.test.ts
 * @description 用本地量化模型和 24 篇虚构材料复现跨主题候选，不调用对话服务。
 * @module tests/adapters/knowledge-discovery-offline
 * @depends adapters/embedding-onnx, worker/chunker, core/knowledge-mining, core/knowledge-neighbors
 * @run RATEL_ONNX=1 npm test -- tests/adapters/knowledge-discovery-offline.test.ts
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { EmbeddingOnnx } from '../../src/adapters/embedding-onnx';
import { KnowledgeEngine } from '../../src/core/knowledge-mining';
import { selectReviewLinks } from '../../src/core/knowledge-selection';
import { signalLookup } from '../../src/core/knowledge-signals';
import { signalQuestions } from '../../src/core/knowledge-signal-prompt';
import { relatedToSource } from '../../src/core/knowledge-neighbors';
import { createTokenCounter } from '../../src/core/token-counter';
import { sha256 } from '../../src/utils/hash';
import { chunkMarkdown } from '../../src/worker/chunker';

const model = new URL('../fixtures/bge-small-zh-v1.5/model_quantized.onnx', import.meta.url);
const vocab = new URL('../fixtures/bge-small-zh-v1.5/vocab.txt', import.meta.url);
const wasm = new URL('../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url);

// A、E 沿用官网原句。保留相反顺序、近义改写与同模板周报，避免只在两篇笔记中验证命中。
const notes = [
	['A', '产品上线复盘', '以前排完期才发现没有回滚预案。这次我提议，先确认出了问题怎么退回旧版本，再定上线日期。'],
	['B', '上线复盘', '确定上线日期之前，我建议先核验回退方案，并带队做了试点。'],
	['C', '上线复盘', '我没有提出把回滚预案检查提前到排期前，只负责试行。'],
	['D', '上线复盘', '我提出把回滚预案检查推迟到排期后，并负责试行。'],
	['E', '门店筹备纪要', '上家店因证照没办齐推迟开业。新店开业前，运营团队决定把证照核验放在公布日期之前。'],
	['F', '上线退回登记', '试行前后各 20 次上线申请中，因缺回滚预案被退回的分别有 5 次和 2 次。'],
	['G', '上线退回登记', '预计试行前后各 20 次上线申请中，因缺回滚预案被退回的分别有 5 次和 2 次。'],
	['H', '供应商入驻', '采购部门先核验供应商资质，再承诺入驻日期。'],
	['I', '门店筹备', '营业执照到期后，应前往登记机关办理续期。'],
	['J', '旅行清单', '到机场之前记得带护照和行李。'],
	['K', '每周项目复盘', '本周进展：校验回滚预案。当前风险：暂无。下周安排：跟进。'],
	['L', '每周项目复盘', '本周进展：采购办公桌椅。当前风险：暂无。下周安排：跟进。'],
	['M', '项目小记', '校验回滚预案。'],
	['N', '项目小记', '采购办公桌椅。'],
	['O', '餐食记录', '早餐是燕麦和香蕉。'],
	['P', '基础架构', '异步消息队列的消费者需要保证幂等。'],
	['Q', '阅读笔记', '读完一章，我先合上书复述，再翻书找漏点。'],
	['R', '面试练习', '我先凭记忆作答，再对照标准答案补漏。'],
	['S', '故事修改', '定稿前让没读过前文的人试读，再按他们的疑问补写。'],
	['T', '产品试用', '上线前邀请首次接触产品的人试用，再按卡住的位置补说明。'],
	['U', '阅读方法', '阅读前先翻开课后答案，然后逐段照着念。'],
	['V', '面试准备', '次日面试地点改到了会议中心。'],
	['W', '人物设计', '让角色想要的东西和需要的东西相互矛盾。'],
	['X', '门店收银', '收银机的备件已补齐。'],
] as const;

const offline=it.skipIf(process.env.RATEL_ONNX !== '1' || !existsSync(model) || !existsSync(vocab));

async function loadFixture() {
	const [modelBytes, wasmBytes, vocabContent] = await Promise.all([
		readFile(model), readFile(wasm), readFile(vocab, 'utf8'),
	]);
	const { count } = createTokenCounter(vocabContent);
	const documents = await Promise.all(notes.map(async ([id, title, text]) => {
		const markdown = '## ' + title + '\n' + text;
		const chunks = chunkMarkdown(markdown, { maxTokens: 320, overlapTokens: 100, count });
		expect(chunks, id).toHaveLength(1);
		const source = { path: id + '-' + title + '.md', inputHash: await sha256(markdown), revision: 1, chunkCount: chunks.length };
		return { id, source, chunk: chunks[0]! };
	}));
	const embedding = new EmbeddingOnnx({
		vocabContent, modelBuffer: new Uint8Array(modelBytes).buffer, wasmBinary: new Uint8Array(wasmBytes).buffer,
	}, 512, 16);
	await embedding.init();
	const vectors = await embedding.embed(documents.map(({ chunk }) => chunk.embedText));
	const engine = new KnowledgeEngine();
	engine.prepare(embedding.modelId, documents.map(({ source }) => source), embedding.dimensions);
	engine.add(documents.map(({ source, chunk }, i) => ({
		path: source.path, chunkIndex: chunk.index, startOffset: chunk.startOffset,
		headingPath: chunk.headingPath, vector: Float32Array.from(vectors[i]!),
	})));
	return {engine,documents,vectors};
}

let loaded:ReturnType<typeof loadFixture>|undefined;

offline('延伸追查 - 排除首轮八篇后从阅读笔记出发 - 找到面试练习并经故事试读找到产品试用',async()=>{
	const {engine,documents,vectors}=await (loaded??=loadFixture());
	const seed=documents.find(doc=>doc.id==='Q')!;
	const exclude=documents.filter(doc=>'GFIEQUXB'.includes(doc.id)).map(doc=>doc.source.path);
	const hits=await engine.trace({path:seed.source.path,offset:seed.chunk.startOffset,exclude,kind:'transfer'});
	expect(hits.slice(0,3).map(hit=>hit.path[0])).toEqual(['S','R','T']);
	expect(hits[2]!.via).toBe(hits[0]!.path);
	expect(hits.some(hit=>exclude.includes(hit.path))).toBe(false);
	const byPath=new Map(documents.map(({source},i)=>[source.path,Array.from(vectors[i]!)]));
	for (const hit of hits) {
		const a=byPath.get(hit.via??seed.source.path)!, b=byPath.get(hit.path)!;
		const cosine=a.reduce((sum,v,i)=>sum+v*b[i]!,0)/(Math.hypot(...a)*Math.hypot(...b));
		expect(hit.similarity).toBeCloseTo(cosine,4);
	}
},120_000);

offline(
	'跨主题候选 - 以产品上线复盘为起点 - 前八项包含门店筹备纪要',
	async () => {
		const {engine,documents,vectors}=await (loaded??=loadFixture());
		const result = await engine.discover();
		const { files, links } = result;
		expect(files).toHaveLength(24);
		const anchor = documents.find(doc => doc.id === 'A')!.source.path;
		const target = documents.find(doc => doc.id === 'E')!.source.path;
		// 与面板一样先按起点合并双向候选，再取首批，不依赖精确名次或方向。
		const first = relatedToSource(links.map(link => ({ link })), anchor).slice(0, 8);
		expect(first.map(({ link }) => [link.a, link.b].sort())).toContainEqual([anchor, target].sort());
		// 直接用模型输出复算余弦相似度，确保送审特征来自命中的两块，而非候选排序分。
		const byPath = new Map(documents.map(({source}, i) => [source.path, vectors[i]!]));
		const lookup = signalLookup(result, () => 1, 2);
		const selected = selectReviewLinks(result, 4);
		expect(selected.length).toBeGreaterThan(1);
		for (const link of selected) {
			const pair = lookup(link)!;
			const a = Array.from(byPath.get(link.a)!), b = Array.from(byPath.get(link.b)!);
			const cosine = a.reduce((sum, v, i) => sum + v * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));
			expect(pair.similarity).toBeCloseTo(cosine, 4);
			expect(pair.population).toBe(24);
			const prompt = signalQuestions('核实原文。', [pair]);
			expect(prompt).toContain(JSON.stringify([1, 2, pair.similarity, pair.overlap]));
			expect(prompt).not.toContain('.md');
		}
	},
	120_000,
);
