# KM-04 实验记录 · 现有向量能支持哪些判断

> 2026-12-26 · [技术设计 S-KM-04](../../superpowers/archive/S-KM-04/2026-12-26-knowledge-mining-design.md) 的验证材料。所有句子均为虚构对照样本，未读取个人库或调用外部服务。

**本次观察支持复用现有向量找线索。** 在 16 条样本中，与 A 表达接近的改写 B 排第 3。排在前面的两条分别改变了操作顺序和提议人。另两条做法相似的跨行业记录只排第 10、11。仅按余弦排序，既会把矛盾放在前面，也会遗漏可迁移的做法。

## 1. 方法与边界

- 基线为 `4f12836` 对应的检出代码，Node.js 24.11.0，`onnxruntime-web` 1.27.0，单线程 WASM。使用仓库 [ONNX 量化模型和词表](../../../tests/fixtures/bge-small-zh-v1.5/)，Git 对象前缀分别为 `4e842df` 和 `ca4f978`。没有下载模型，未测 WebGPU、其他 API 嵌入模型或对话模型。
- 每条样本构成一份只有一个二级标题的短笔记。调用项目的 [chunkMarkdown](../../../src/worker/chunker.ts)，预算 320、重叠 100，词表计数，得到 16 个块。A 的实际输入是 `上线复盘 › ## 上线复盘` 加换行和正文，标题在结构前缀与原文里各出现一次。由此不能推断每个生产块都有两份标题。
- 第一列实验用 [EmbeddingOnnx](../../../src/adapters/embedding-onnx.ts) 的实际输出。第二列观察同一次推理的首 token，使用余弦比较，作为 [BAAI 模型卡](https://huggingface.co/BAAI/bge-small-zh-v1.5) 所示 CLS 池化的对照。第三列只嵌入正文，沿用项目的均值池化。第三列同时去除了标题行和标题前缀，不能分离两者的影响。
- 各组内以样本对的第一个字母为锚点，计算与其余 15 条的余弦，按未舍入得分降序排列，排除自身。全部逐对比较仅用于这个小实验。输出向量为 512 维，现行组的最大单位长度误差小于 10⁻¹²。表中为 **余弦 / 名次**，无量纲，不能当概率。

## 2. 结果

| 配对 | 对照内容 | 现行输入与池化 | 同输入 CLS | 仅正文与均值池化 |
|---|---|---:|---:|---:|
| AB | 相同主张的近义改写 | 0.8224 / 3 | 0.8311 / 3 | 0.6559 / 6 |
| AC | 由本人提出 → 明确否认本人提出 | 0.9534 / 2 | 0.9633 / 2 | 0.9335 / 2 |
| AD | 排期前 → 排期后，顺序相反 | 0.9582 / 1 | 0.9676 / 1 | 0.9340 / 1 |
| AE | 上线与开店，同为先检查再定日期 | 0.4858 / 10 | 0.5087 / 9 | 0.4075 / 14 |
| AH | 上线与供应商入驻，做法相近 | 0.4608 / 11 | 0.4649 / 11 | 0.4645 / 9 |
| AO | 上线与早餐，主题无关 | 0.4119 / 14 | 0.3804 / 15 | 0.4104 / 13 |
| FG | 实录 → 预计，数字相同 | 0.9929 / 1 | 0.9903 / 1 | 0.9859 / 1 |
| KL | 同一周报模板，两件不同的事 | 0.9216 / 1 | 0.8642 / 1 | 0.8437 / 1 |
| MN | 同标题、无周报套话的两件不同的事 | 0.7687 / 1 | 0.6896 / 2 | 0.3407 / 12 |
| KM | 都是校验回滚预案，换了上下文 | 0.6406 / 6 | 0.6932 / 6 | 0.6560 / 8 |
| LN | 都是采购桌椅，换了上下文 | 0.6347 / 6 | 0.7033 / 2 | 0.6599 / 2 |

**模板干扰。** K 的最近邻是同模板、不同工作的 L，同一任务的 M 仅排第 6。即便去掉标题，周报套话仍在。去模板用在关键词、去重和候选核验环节，不改生产索引。重新训练、切换池化或重建索引的收益均未由本实验确立。

**跨领域遗漏。** A 的现行向量前五名依次为 D、C、B、K、G。对原文附加一个“核验动作 + 时间顺序”的短语规则，得到 A、B、C、E、H。排除 A 自身后可补入 E、H，也会命中明确否认提议者角色的 C。规则由样本启发，只演示如何生成候选，不能用于证明召回改善、语义等价或个人归因。见设计稿中的独立盲测要求。

**不要从小样本确定全局阈值。** 切换为 CLS 后，A 的前两名仍是 D、C。F 和 G 在三种处理下都高度相似。单靠分数无法决定谁做了什么、目标是否已经实现。不同输入和池化的向量不能混用。

## 3. 直接把向量分组，能否得到可用的主题

使用现行组的 16 个单位向量，按设计初值取 3 个中心，轮流以每个样本为首个中心，另两个依次选离已有中心最远的点。每轮按最大点积分配成员，对组内向量求和后归一化更新中心，重复 3 遍，再做最终分配。这里全部样本放进一个批次，没有执行大库的抽样、去重、过滤和命名。

以 A 起始时，第一组包含 A、B、C、D、E、F、G、H、I、K、L、M、N、P，另两组分别只有 J 和 O。14 条材料混在一组，甚至把上线复盘、采购桌椅和消息队列放在一起。

| 配对 | 在 16 种初始化下同组的次数 | 观察 |
|---|---:|---|
| AC、AD、FG | 各 16 次 | 否定归因、相反顺序和预计结果没有分开 |
| AB、KL | 各 14 次 | 近义改写和模板干扰的同组次数一样 |
| KM | 7 次 | 相同工作换一种写法后，分组对起点敏感 |
| AE、AH、AP | 12、13、11 次 | 跨行业实践能落入同一大组，无关的消息队列也经常在同组 |

这些次数描述这一组输入对起点的敏感性，不能当作正确率或独立试验的概率。由此在方案中增加了过大分组检查、关键词与来源复核，以及退回到局部相关笔记的条件。实验尚未评估真实中文长文、主题命名效果、端到端提取或大库性能。

## 4. 复现

在项目根目录、开发依赖已安装且上述夹具存在时执行下列命令。示例通过开发依赖 `jiti` 加载现有 TypeScript 文件。仅在该进程中观察底层会话输出，若适配器内部会话结构变化需更新实验。不同运行环境允许微小浮点差异。模型只处理下列合成文本。

```sh
node - <<'NODE'
const { readFileSync: read } = require('node:fs');
const j = require('jiti').createJiti(process.cwd() + '/probe.cjs', { fsCache: false });
const { chunkMarkdown } = j('./src/worker/chunker.ts');
const { createTokenCounter } = j('./src/core/token-counter.ts');
const { EmbeddingOnnx } = j('./src/adapters/embedding-onnx.ts');

const base = 'tests/fixtures/bge-small-zh-v1.5/';
const vocabContent = read(base + 'vocab.txt', 'utf8');
const modelBuffer = new Uint8Array(read(base + 'model_quantized.onnx')).buffer;
const wasmBinary = new Uint8Array(read('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm')).buffer;
const { count } = createTokenCounter(vocabContent);
const samples = [
 ['A','上线复盘','我提出把回滚预案检查提前到排期前，并负责试行。'],
 ['B','上线复盘','确定上线日期之前，我建议先核验回退方案，并带队做了试点。'],
 ['C','上线复盘','我没有提出把回滚预案检查提前到排期前，只负责试行。'],
 ['D','上线复盘','我提出把回滚预案检查推迟到排期后，并负责试行。'],
 ['E','门店筹备','运营团队先核验营业执照，再确定开业日期。'],
 ['F','上线退回登记','试行前后各 20 次上线申请中，因缺回滚预案被退回的分别有 5 次和 2 次。'],
 ['G','上线退回登记','预计试行前后各 20 次上线申请中，因缺回滚预案被退回的分别有 5 次和 2 次。'],
 ['H','供应商入驻','采购部门先核验供应商资质，再承诺入驻日期。'],
 ['I','门店筹备','营业执照到期后，应前往登记机关办理续期。'],
 ['J','旅行清单','到机场之前记得带护照和行李。'],
 ['K','每周项目复盘','本周进展：校验回滚预案。当前风险：暂无。下周安排：跟进。'],
 ['L','每周项目复盘','本周进展：采购办公桌椅。当前风险：暂无。下周安排：跟进。'],
 ['M','项目小记','校验回滚预案。'],
 ['N','项目小记','采购办公桌椅。'],
 ['O','餐食记录','早餐是燕麦和香蕉。'],
 ['P','基础架构','异步消息队列的消费者需要保证幂等。']
];
const texts = samples.map(([,h,s]) => {
 const chunks = chunkMarkdown('## ' + h + '\n' + s, { maxTokens:320, overlapTokens:100, count });
 if (chunks.length !== 1) throw Error(h);
 return chunks[0].embedText;
});
const dot = (x,y) => x.reduce((s,v,i) => s + v*y[i],0);
const norm = x => Math.sqrt(dot(x,x));
const cos = (x,y) => dot(x,y)/norm(x)/norm(y);
(async () => {
 const model = new EmbeddingOnnx({ vocabContent, modelBuffer, wasmBinary },512,16);
 await model.init();
 // 只在本次进程观察同一批输出的第一个 token，不改仓库和正式索引。
 const session = model.session;
 let cls = [];
 model.session = {run: async feeds => {
   const r = await session.run(feeds);
   const {dims:[n,t,d],data} = r.last_hidden_state;
   for(let b=0; b<n; b++) cls.push(Array.from(data.slice(b*t*d,b*t*d+d)));
   return r;
 }};
 const V = await model.embed(texts);
 model.session = session;
 const raw = await model.embed(samples.map(r=>r[2]));
 const keys = samples.map(s=>s[0]);
 const pairs = ['AB','AC','AD','AE','AF','AH','AO','EH','EI','FG','KL','MN','KM','LN','AP'];
 function report(vs) {
   const ranks = vs.map((x,i)=>vs.map((y,k)=>[keys[k],cos(x,y)])
    .filter((_,k)=>i!==k).sort((a,b)=>b[1]-a[1]));
   return Object.fromEntries(pairs.map(([a,b])=>{
     const row = ranks[keys.indexOf(a)];
     const i = row.findIndex(r=>r[0]===b);
     return [a+b,[Number(row[i][1].toFixed(6)),i+1]];
   }));
 }
 // 人工为这组样本指定的对照规则，测试能否补到跨领域候选。
 const bridge = samples.filter(([,h,s]) => /检查|核验|校验/.test(s) &&
    /排期前|日期之前|先.+再.+日期/.test(s)).map(r=>r[0]);
 const nearA = V.map((v,i)=>[keys[i],cos(V[0],v)])
    .filter(([id])=>id!=='A').sort((a,b)=>b[1]-a[1]).slice(0,5).map(r=>r[0]);
 // 小样本只占一个批次。轮流取每份材料作初始中心，其余中心选与现有中心最疏远的点。
 const argmax = values => values.indexOf(Math.max(...values));
 function cluster(seed) {
   const centers = [V[seed]];
   const k = Math.min(64,Math.max(2,Math.round(Math.sqrt(V.length/2))));
   const scores = v => centers.map(c=>dot(c,v));
   while (centers.length < k)
     centers.push(V[argmax(V.map(v=>-Math.max(...scores(v))))]);
   const assign = () => V.map(v=>argmax(scores(v)));
   for(let pass=0;pass<3;pass++){
     const ids=assign();
     for(let c=0;c<k;c++){
       const group=V.filter((_,i)=>ids[i]===c);
       if(!group.length) continue;
       const sum=group.reduce((x,y)=>x.map((v,i)=>v+y[i]));
       const n=norm(sum);
       if (n>0) centers[c]=sum.map(v=>v/n);
     }
   }
   return assign();
 }
 const runs = V.map((_,i)=>cluster(i));
 const grouped = Object.fromEntries(pairs.map(([a,b])=>[a+b,
    runs.filter(run=>run[keys.indexOf(a)]===run[keys.indexOf(b)]).length]));
 const firstRun=[...new Set(runs[0])].map(c=>keys.filter((_,i)=>runs[0][i]===c).join(''));
 console.log(JSON.stringify({nearA,bridge,grouped,firstRun,first:texts[0],len:V.length,dim:V[0].length,
  maxNormError:Math.max(...V.map(x=>Math.abs(norm(x)-1))),
  current:report(V),cls:report(cls),bodyOnly:report(raw)}));
})().catch(e=>{console.error(e);process.exitCode=1});
NODE
```

配套运行 `RATEL_ONNX=1 npm test -- --no-file-parallelism tests/adapters/embedding-onnx.test.ts tests/worker/chunk-options-parity.test.ts`，本次 2 个测试文件、14 项通过。它们覆盖现有嵌入与分块行为，KM-04 尚未实施。
