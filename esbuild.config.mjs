import esbuild from 'esbuild';
import process from 'process';
import { builtinModules } from 'node:module';
import esbuildSvelte from 'esbuild-svelte';
import { sveltePreprocess } from 'svelte-preprocess';
import { mkdirSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));


const EMBEDDING_WORKER_OUT = path.resolve(__dirname, 'dist/embedding-worker.js');
const SKILL_SCRIPT_WORKER_OUT = path.resolve(__dirname, 'dist/skill-script-worker.js');
const RUNTIME_WORKER_OUT = path.resolve(__dirname, 'dist/index-runtime-worker.js');
const GPU_EMBEDDING_WORKER_OUT = path.resolve(__dirname, 'dist/embedding-worker-gpu.js');

/**
 * ONNX 胶水模块 — 直接读仓库内 vendor 版本（已打好补丁）。
 *
 * 关键路径(S-WEBGPU-EMBEDDING):
 * 1. `ort.webgpu.bundle` 内部固定按 asyncify 变体查找胶水,jsep 版会让模块实例缺少
 *    `webgpuInit`(线上报 `webgpuInit is not a function`)。
 * 2. 上游胶水含 Node 环境判定,在 Obsidian 的 Blob Worker 里会误判并
 *    `await import("worker_threads")`,浏览器解析裸模块名直接失败。
 *
 * 改在 vendor 文件里做(而不是构建期字符串替换),补丁可见、可 review、可逐行对照;
 * 下面用哈希守卫保证上游一升级就立刻暴露,不会静默退回旧 bug。
 */
const VENDOR_GLUE_PATH = path.resolve(__dirname, 'src/vendor/ort-wasm-simd-threaded.asyncify.mjs');
const UPSTREAM_GLUE_PATH = path.resolve(
	__dirname,
	'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs',
);
const UPSTREAM_GLUE_SHA256 = '7236653b8565da4046e459cd0e274123419a1d9f1f8f18fd36c28058346ca655';

if (existsSync(UPSTREAM_GLUE_PATH)) {
	const actual = createHash('sha256').update(readFileSync(UPSTREAM_GLUE_PATH)).digest('hex');
	if (actual !== UPSTREAM_GLUE_SHA256) {
		throw new Error(
			`onnxruntime-web 胶水已变化,需要重新 vendor:\n` +
				`  期望 sha256: ${UPSTREAM_GLUE_SHA256}\n` +
				`  实际 sha256: ${actual}\n` +
				`请重新生成 src/vendor/ort-wasm-simd-threaded.asyncify.mjs 并重打 Node 判定补丁。`,
		);
	}
}

const ORT_JSEP_GLUE = readFileSync(VENDOR_GLUE_PATH, 'utf-8');

// 内置 Skill 源目录 — 直接子目录 + SKILL.md,与 SkillFsAdapter 扫描契约一致
const BUILTIN_SKILLS_DIR = path.resolve(__dirname, 'src/skills/builtin');

/**
 * 将 dist/embedding-worker.js 内容作为字符串常量注入 main.js(ADR-006)。
 * 商店 release 只含 main.js,运行时通过 Blob URL 加载 Worker。
 */
/**
 * 将 dist/embedding-worker-gpu.js 内联为字符串常量(GPU 版 ESM Worker)。
 */
function inlineGpuEmbeddingWorkerPlugin() {
	return {
		name: 'inline-gpu-embedding-worker',
		setup(build) {
			build.onResolve({ filter: /^@ratel\/gpu-embedding-worker-code$/ }, () => ({
				path: '@ratel/gpu-embedding-worker-code',
				namespace: 'ratel-gpu-embedding-worker',
			}));
			build.onLoad({ filter: /.*/, namespace: 'ratel-gpu-embedding-worker' }, () => {
				let code = '';
				if (existsSync(GPU_EMBEDDING_WORKER_OUT)) code = readFileSync(GPU_EMBEDDING_WORKER_OUT, 'utf-8');
				return {
					contents: `export const GPU_EMBEDDING_WORKER_CODE = ${JSON.stringify(code)};\n`,
					loader: 'js',
				};
			});
		},
	};
}

function inlineEmbeddingWorkerPlugin() {
	return {
		name: 'inline-embedding-worker',
		setup(build) {
			build.onResolve({ filter: /^@ratel\/embedding-worker-code$/ }, () => ({
				path: '@ratel/embedding-worker-code',
				namespace: 'ratel-embedding-worker',
			}));
			build.onLoad({ filter: /.*/, namespace: 'ratel-embedding-worker' }, () => {
				let code = '';
				if (existsSync(EMBEDDING_WORKER_OUT)) {
					code = readFileSync(EMBEDDING_WORKER_OUT, 'utf-8');
				}
				return {
					contents: `export const EMBEDDING_WORKER_CODE = ${JSON.stringify(code)};\n`,
					loader: 'js',
				};
			});
		},
	};
}

/**
 * 将 dist/skill-script-worker.js 内容作为字符串常量注入 main.js(ADR-017)。
 * 商店 release 只有 main.js 三文件,运行时 new Worker(code, { eval: true })。
 */
function inlineSkillScriptWorkerPlugin() {
	return {
		name: 'inline-skill-script-worker',
		setup(build) {
			build.onResolve({ filter: /^@ratel\/skill-script-worker-code$/ }, () => ({
				path: '@ratel/skill-script-worker-code',
				namespace: 'ratel-skill-script-worker',
			}));
			build.onLoad({ filter: /.*/, namespace: 'ratel-skill-script-worker' }, () => {
				// 关键路径:首次 build 时 dist 尚无产物,注入空串;prod 流程先 rebuild 本 worker(见下方时序)
				let code = '';
				if (existsSync(SKILL_SCRIPT_WORKER_OUT)) {
					code = readFileSync(SKILL_SCRIPT_WORKER_OUT, 'utf-8');
				}
				return {
					contents: `export const SKILL_SCRIPT_WORKER_CODE = ${JSON.stringify(code)};\n`,
					loader: 'js',
				};
			});
		},
	};
}


/**
 * 将 dist/index-runtime-worker.js 内联进 main.js — 运行时以 Blob Worker 常驻加载。
 * 关键路径:商店只发三文件,Worker 代码必须随 main.js 一起走;先构建 Worker 再构建主包。
 */
function inlineRuntimeWorkerPlugin() {
	return {
		name: 'inline-runtime-worker',
		setup(build) {
			build.onResolve({ filter: /^@ratel\/index-runtime-worker-code$/ }, () => ({
				path: '@ratel/index-runtime-worker-code',
				namespace: 'ratel-runtime-worker',
			}));
			build.onLoad({ filter: /.*/, namespace: 'ratel-runtime-worker' }, () => {
				let code = '';
				if (existsSync(RUNTIME_WORKER_OUT)) code = readFileSync(RUNTIME_WORKER_OUT, 'utf-8');
				return {
					contents: `export const INDEX_RUNTIME_WORKER_CODE = ${JSON.stringify(code)};\n`,
					loader: 'js',
				};
			});
		},
	};
}

/**
 * 将 src/skills/builtin 下各 skill 目录内的 SKILL.md 与 manifest version 内联进 main.js。
 * 商店 release 只有 main.js 三文件,内置 skill 靠运行时落盘分发(ADR-006 同思路)。
 */
/**
 * 技能目录里与 SKILL.md 同放的正式配置。草稿不打进发行包。
 *
 * @param fileName - 技能目录内的文件名
 * @returns 是否随内置技能落盘
 */
function isBundledProfileName(fileName) {
	if (fileName.endsWith('.draft.yaml') || fileName.endsWith('.draft.yml') || fileName.endsWith('.draft.json')) {
		return false;
	}
	return fileName.endsWith('.yaml') || fileName.endsWith('.yml') || fileName.endsWith('.json');
}

/**
 * 收集技能 references/ 下的文本资料,键为技能根内相对路径。
 *
 * @param refsDir - 技能目录下的 references/
 * @returns 相对路径 → 原文(不存在时为空对象)
 */
function collectReferenceFiles(refsDir, prefix = 'references') {
	const result = {};
	if (!existsSync(refsDir)) return result;
	for (const entry of readdirSync(refsDir, { withFileTypes: true })) {
		const abs = path.join(refsDir, entry.name);
		const rel = `${prefix}/${entry.name}`;
		if (entry.isDirectory()) {
			Object.assign(result, collectReferenceFiles(abs, rel));
			continue;
		}
		if (!entry.isFile()) continue;
		if (!/\.(md|txt)$/i.test(entry.name)) continue;
		result[rel] = readFileSync(abs, 'utf-8');
	}
	return result;
}

function inlineBuiltinSkillsPlugin() {
	return {
		name: 'inline-builtin-skills',
		setup(build) {
			build.onResolve({ filter: /^@ratel\/builtin-skills-code$/ }, () => ({
				path: '@ratel/builtin-skills-code',
				namespace: 'ratel-builtin-skills',
			}));
			build.onLoad({ filter: /.*/, namespace: 'ratel-builtin-skills' }, () => {
				const skills = {};
				const profiles = {};
				const files = {};
				if (existsSync(BUILTIN_SKILLS_DIR)) {
					for (const entry of readdirSync(BUILTIN_SKILLS_DIR, { withFileTypes: true })) {
						if (!entry.isDirectory()) continue;
						const skillDir = path.join(BUILTIN_SKILLS_DIR, entry.name);
						const skillMd = path.join(skillDir, 'SKILL.md');
						if (existsSync(skillMd)) {
							skills[entry.name] = readFileSync(skillMd, 'utf-8');
						}
						const bundled = {};
						for (const fileName of readdirSync(skillDir)) {
							if (!isBundledProfileName(fileName)) continue;
							bundled[fileName] = readFileSync(path.join(skillDir, fileName), 'utf-8');
						}
						if (Object.keys(bundled).length > 0) profiles[entry.name] = bundled;
						// 关键路径(S-SKILL-STORE §8.4):references/ 随内置技能落盘,
						// 否则正文拆分后的模板在离线内置版里读不到。
						const refs = collectReferenceFiles(path.join(skillDir, 'references'));
						if (Object.keys(refs).length > 0) files[entry.name] = refs;
					}
				}
				const manifest = JSON.parse(readFileSync(path.resolve(__dirname, 'manifest.json'), 'utf-8'));
				return {
					contents:
						`export const BUILTIN_SKILLS = ${JSON.stringify(skills)};\n` +
						`export const BUILTIN_SKILL_PROFILES = ${JSON.stringify(profiles)};\n` +
						`export const BUILTIN_SKILL_FILES = ${JSON.stringify(files)};\n` +
						`export const APP_VERSION = ${JSON.stringify(manifest.version)};\n`,
					loader: 'js',
				};
			});
		},
	};
}

/**
 * 将 onnxruntime-node / @huggingface/transformers 整体替换为空模块,
 * 防止 Node 原生模块被打包进浏览器产物。
 *
 * 关键路径:
 * - Obsidian 渲染进程禁止加载 .node 原生模块;onnxruntime-web 的 Node 回退会引入 onnxruntime-node。
 * - 仅靠 `external` 配置无法拦截包内相对路径(如 `./binding`),需要用 onResolve/onLoad 兜底。
 * - 该插件同时用于主线程与 Worker,防止 vectra 等依赖意外把原生模块带进来。
 * - onnxruntime-web 的入口由顶层 alias 强制指向 wasm bundle,不在本插件中处理。
 */
function externalOnnxruntimeNodePlugin() {
	const emptyModulePath = path.resolve(__dirname, 'src/adapters/empty-module.cjs');
	const emptyTransformersPath = path.resolve(__dirname, 'src/adapters/empty-transformers.cjs');
	const emptyContents = 'module.exports = {};\n';

	return {
		name: 'external-onnxruntime-node',
		setup(build) {
			// 关键路径:任何包含 onnxruntime-node 的导入路径(包括子路径如 onnxruntime-node/dist/binding)
			// 全部替换为空模块,阻止 esbuild 继续解析包内文件。
			build.onResolve({ filter: /onnxruntime-node/ }, () => ({
				path: emptyModulePath,
			}));

			// 关键路径:包内相对导入(如 ./binding)的 path 不含 onnxruntime-node,
			// 但 importer 在该包目录下,此时同样替换为空模块。
			build.onResolve({ filter: /.*/ }, (args) => {
				if (args.importer && args.importer.includes('node_modules/onnxruntime-node')) {
					return { path: emptyModulePath };
				}
			});

			// 关键路径:vectra 的 LocalEmbeddings/TransformersEmbeddings 依赖 @huggingface/transformers,
			// 本项目已改用 onnxruntime-web 自写推理;将 transformers 替换为空模块,避免打包 .node 原生文件。
			build.onResolve({ filter: /@huggingface\/transformers/ }, () => ({
				path: emptyTransformersPath,
			}));

			// 关键路径:.node 原生文件直接标记为 external,避免 esbuild 因无 loader 而报错。
			build.onResolve({ filter: /\.node$/ }, () => ({
				path: 'empty.node',
				external: true,
			}));

			// 关键路径:如果 onnxruntime-node 目录下的任何 JS 文件仍被加载,直接返回空模块。
			// 这是 onResolve 兜底后的第二道防线,防止 binding.js 中的动态 require 触发解析。
			build.onLoad({ filter: /\/onnxruntime-node\//, namespace: 'file' }, (args) => {
				// package.json 等 JSON 文件交给 esbuild 默认处理,不做替换。
				if (args.path.endsWith('.json')) {
					return undefined;
				}
				return { contents: emptyContents, loader: 'js' };
			});

			// 关键路径:若 esbuild 直接尝试加载 .node 二进制,返回空模块内容,
			// 防止 "No loader" 报错中断构建。
			build.onLoad({ filter: /\.node$/, namespace: 'file' }, () => ({
				contents: emptyContents,
				loader: 'js',
			}));
		},
	};
}

// 关键路径:产物统一放 dist/ 下,避免污染仓库根。
// 开发期和发布期的 main.js / worker.js 都从 dist/ 读。
mkdirSync('dist', { recursive: true });

const banner = `/*
THIS IS A GENERATED/BUNDLED FILE BY ESBUILD
if you want to view the source, please visit the github repository of this plugin
*/
`;

const prod = process.argv[2] === 'production';

// Main plugin bundle
const mainContext = await esbuild.context({
	banner: {
		js: banner,
	},
	entryPoints: ['src/main.ts'],
	bundle: true,
	// 关键路径:vectra 等 node-only 依赖使用 `node:fs` / `node:path` 协议,
	// 必须在 `platform: 'node'` 下 esbuild 才识别。
	platform: 'node',
	// 关键路径:Svelte 5 的 `svelte` 包按 condition 导出 client/server 两套运行时,
	// `exports"."` 的 default 指向 server 端(无 `mount`,只有 SSR 的 `render`)。
	// Obsidian 是浏览器宿主,必须显式加 `browser` condition 才能命中 client runtime。
	conditions: ['browser', 'default'],
	// 关键路径:onnxruntime-web 走 wasm bundle;WASM 二进制由 OrtRuntimeAssets 懒下载(ADR-006)。
	// 不能用 ort.webgpu.bundle:它需要在 Worker 里动态 import 配套的 jsep glue 模块,
	// 而本插件是 Blob Worker + 自带 wasm 字节流,拿不到该模块(线上崩 `Sp.$b is not a function`)。
	// 因此本机 GPU 加速改由 API 嵌入服务(如本地 Ollama)承担。
	mainFields: ['browser', 'module', 'main'],
	alias: {
		'onnxruntime-web': path.resolve(__dirname, 'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs'),
		'onnxruntime-node': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'@huggingface/transformers': path.resolve(__dirname, 'src/adapters/empty-transformers.cjs'),
		// 关键路径:vectra 的 Node 入口(index.js)会 re-export server 模块,连带引入 @grpc/grpc-js。
		// Obsidian 渲染进程不需要 server 能力,强制走 browser 入口,只打包纯 JS 索引逻辑。
		'vectra': path.resolve(__dirname, 'node_modules/vectra/lib/browser.js'),
		// 关键路径:vectra 的 BM25 分支会带进英文语言模型(约 3.5MB)。本项目检索只调用
		// `queryItems(vector, '', topK)`,从不传 `isBm25`,BM25 引擎与模型在运行时永远不会被创建;
		// 三个替身只在 setupBm25 里被引用,不会影响向量写入、检索与事务提交。
		'wink-bm25-text-search': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'wink-nlp': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'wink-eng-lite-web-model': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		// 关键路径:主线程只做只读检索与记忆写入(upsertItem),不会调用 vectra 分块;
		// 索引线程是唯一需要 GPT 词表的地方,那边的构建保留真实实现。
		// 主包替换为空模块由 `createVectraTokenizer()` 检测并降级,避免多带 2.6MB 词表。
		'gpt-tokenizer': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
	},
	// 关键路径:本地 Embedding 改走 onnxruntime-web(纯 JS/WASM),
	// 不打包 @huggingface/transformers(已移除依赖)。
	// onnxruntime-node / transformers 由 externalOnnxruntimeNodePlugin 替换为空模块,
	// 不再出现在 external 列表中,避免残留运行时 require。
	external: [
		'obsidian',
		'electron',
		'@codemirror/autocomplete',
		'@codemirror/collab',
		'@codemirror/commands',
		'@codemirror/language',
		'@codemirror/lint',
		'@codemirror/search',
		'@codemirror/state',
		'@codemirror/view',
		'@lezer/common',
		'@lezer/highlight',
		'@lezer/lr',
		...builtinModules,
	],
	format: 'cjs',
	target: 'es2021',
	// 修复:verbose 会把每个 external 匹配打到 stdout，商店审核跑 npm run build 会因日志过长判失败。
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'dist/main.js',
	minify: prod,
	metafile: true,
	// 关键路径:T0 线程实验入口只在显式开启时进包,正常产物不注册该命令。
	define: {
		// 本地预览显式隔离技能与安装记录。普通构建始终使用正式目录。
		__RATEL_SKILL_HOME__: JSON.stringify(process.argv.includes('--preview-skills') ? '.ratel-preview' : '.ratel'),
		__RATEL_INDEX_EXPERIMENT__: JSON.stringify(process.env.RATEL_INDEX_EXPERIMENT === '1'),
		// 关键路径:主包把 gpt-tokenizer 替换为空模块,分块适配改用可逆降级实现。
		__RATEL_VECTRA_GPT_TOKENIZER__: 'false',
	},
	// 关键路径:为 .node 原生文件配置 loader,避免 esbuild 因无 loader 而报错。
	// 这些文件仅来自 onnxruntime-node 的 Node 回退路径,实际在 Obsidian 渲染进程中不会执行。
	loader: { '.node': 'text' },
	plugins: [
		esbuildSvelte({
			compilerOptions: { css: 'injected' },
			preprocess: sveltePreprocess(),
		}),
		externalOnnxruntimeNodePlugin(),
		inlineGpuEmbeddingWorkerPlugin(),
		inlineEmbeddingWorkerPlugin(),
		inlineSkillScriptWorkerPlugin(),
		inlineRuntimeWorkerPlugin(),
		{
			name: 'inline-knowledge-worker',
			setup(build) {
				build.onResolve({ filter: /^@ratel\/knowledge-worker-code$/ }, () => ({
					path: 'knowledge-worker', namespace: 'ratel-analysis',
				}));
				// 分析线程完全在浏览器中运行。只内联，不增加安装文件。
				build.onLoad({ filter: /.*/, namespace: 'ratel-analysis' }, async () => {
					const result = await esbuild.build({
						entryPoints: ['src/worker/knowledge-worker.ts'], bundle: true,
						platform: 'browser', target: 'es2021', write: false, minify: true, metafile: true,
					});
					return {
						contents: 'export const KNOWLEDGE_WORKER_CODE = ' + JSON.stringify(result.outputFiles[0].text),
						watchFiles: Object.keys(result.metafile.inputs).map(file => path.resolve(file)),
					};
				});
			},
		},
		inlineBuiltinSkillsPlugin(),
	],
});

// Worker bundle (separate entry point)
const workerContext = await esbuild.context({
	entryPoints: ['src/worker/index.ts'],
	bundle: true,
	// 关键路径:Worker 也是 node 环境,vectra 同样依赖 node:fs / node:path。
	platform: 'node',
	// 关键路径:Worker 实际在 Obsidian 渲染进程内运行(InlineWorker 降级),也需要 browser 条件。
	conditions: ['browser', 'default'],
	// 关键路径:同上,Worker 不做 ONNX 推理,但 vectra 仍可能间接携带 onnxruntime-node / transformers,
	// 使用同一插件兜底替换为空模块。
	external: [
		'obsidian',
		'electron',
		...builtinModules,
	],
	format: 'cjs',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'dist/worker.js',
	minify: prod,
	alias: {
		// 关键路径:Worker 同样使用 vectra 的 browser 入口,避免 grpc 等 Node-only 依赖被打包。
		'vectra': path.resolve(__dirname, 'node_modules/vectra/lib/browser.js'),
	},
	// 关键路径:该 Worker 保留真实 GPT 分词,vectra 继续用自带 tokenizer。
	define: { __RATEL_VECTRA_GPT_TOKENIZER__: 'true' },
	plugins: [externalOnnxruntimeNodePlugin()],
});

// GPU 版嵌入 Worker — ESM + webgpu bundle(S-WEBGPU-EMBEDDING)。
// 关键路径:IIFE 会抹掉 import.meta,ORT 用它拼 glue/wasm 路径 → webgpu EP 从未注册。
// 因此 GPU 版必须 ESM;运行时用 new Worker(url, { type: 'module' }) 加载。
const gpuEmbeddingWorkerContext = await esbuild.context({
	entryPoints: ['src/worker/embedding-worker.ts'],
	bundle: true,
	platform: 'browser',
	format: 'esm',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'dist/embedding-worker-gpu.js',
	// 关键路径(研发期):不压缩,让 ORT/胶水初始化失败的堆栈可读;
	// 正式发布前若体积不可接受再改回 prod,届时用 inline sourcemap 兜底。
	minify: false,
	alias: {
		'onnxruntime-web': path.resolve(__dirname, 'node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs'),
		'onnxruntime-node': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'@huggingface/transformers': path.resolve(__dirname, 'src/adapters/empty-transformers.cjs'),
	},
	define: {
		__RATEL_GPU_WORKER__: 'true',
		__RATEL_ORT_GLUE__: JSON.stringify(ORT_JSEP_GLUE),
	},
	external: ['node:fs/promises', 'obsidian'],
	plugins: [externalOnnxruntimeNodePlugin()],
});

// Embedding Worker bundle (Web Worker, browser platform)
// 关键路径:ONNX 推理在 Web Worker 中执行,platform 必须为 browser(不依赖 Node API)。
// format: iife — Web Worker 需要自执行,IIFE 格式最兼容。
const embeddingWorkerContext = await esbuild.context({
	entryPoints: ['src/worker/embedding-worker.ts'],
	bundle: true,
	// 关键路径:Web Worker 运行在浏览器环境,不依赖 node:fs / node:path;
	// platform: browser 让 esbuild 把浏览器内置模块当作外部,不尝试 polyfill。
	platform: 'browser',
	// 关键路径:IIFE 自执行格式,Web Worker 加载脚本后立即执行,兼容性最佳。
	format: 'iife',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'dist/embedding-worker.js',
	// 关键路径:同一份 Worker 源码靠构建期 define 区分 WASM / GPU 两份产物。
	define: {
		__RATEL_GPU_WORKER__: 'false',
		__RATEL_ORT_GLUE__: '""',
	},
	minify: prod,
	// 关键路径:与 mainContext 一致的 alias — onnxruntime-web 强制走 wasm bundle 入口,
	// onnxruntime-node / @huggingface/transformers 替换为空模块,防止原生模块进浏览器产物。
	alias: {
		'onnxruntime-web': path.resolve(__dirname, 'node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs'),
		'onnxruntime-node': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'@huggingface/transformers': path.resolve(__dirname, 'src/adapters/empty-transformers.cjs'),
	},
	// 关键路径:bert-tokenizer 的 loadVocab 动态 import node:fs/promises(仅主线程调用)。
	// Worker 路径用 parseVocab(纯函数),loadVocab 经 tree-shaking 移除;
	// 但 esbuild 在 tree-shaking 前会尝试 resolve 所有 import,标记 external 让扫描阶段跳过。
	// 'obsidian' 防御性 external — Worker 不导入 obsidian,但传递依赖可能意外引入。
	external: ['node:fs/promises', 'obsidian'],
	plugins: [externalOnnxruntimeNodePlugin()],
});

// Skill script worker bundle (Node worker_threads, CJS eval string)
// 关键路径:ADR-017 — 脚本沙箱 Worker;platform node(builtins external,运行时在 Worker 内 require);
// format cjs + eval:true 加载。严禁 import obsidian。
const skillScriptWorkerContext = await esbuild.context({
	entryPoints: ['src/worker/skill-script-worker.ts'],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'dist/skill-script-worker.js',
	minify: prod,
	// 关键路径:node builtins 保持 external — 产物作为字符串在 Worker 线程内 require 真实模块。
	external: [...builtinModules],
	plugins: [],
});


// 索引运行时 Worker bundle(纯浏览器 Worker + Node 集成,由宿主注入 require)
// 关键路径:platform browser 避免 esbuild 尝试 polyfill node:fs;builtins external 交给运行时。
const runtimeWorkerContext = await esbuild.context({
	entryPoints: ['src/worker/index-runtime-entry.ts'],
	bundle: true,
	platform: 'browser',
	format: 'iife',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'dist/index-runtime-worker.js',
	minify: prod,
	// 关键路径:browser 平台不认 `node:` 前缀内置模块,必须两种写法都标 external,
	// 运行时由 Worker 作用域的 Node 集成提供。
	external: [...builtinModules, ...builtinModules.map((name) => `node:${name}`)],
	// 关键路径:与主包同一套替身 —— vectra 会尝试加载 transformers/onnxruntime-node,
	// 索引线程只做纯 JS 向量运算,不需要它们。
	alias: {
		'vectra': path.resolve(__dirname, 'node_modules/vectra/lib/browser.js'),
		// 关键路径:索引线程不做推理,但分块链会间接 import onnxruntime-web;
		// 若不打桩,会把整段 WASM bundle(数 MB)打进 Worker 产物。
		'onnxruntime-web': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'onnxruntime-node': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'@huggingface/transformers': path.resolve(__dirname, 'src/adapters/empty-transformers.cjs'),
		// 关键路径:vectra 的 BM25 全文检索分支会带进 wink 英文模型(约 3.4MB);
		// 索引线程只做向量写入与检索,用不到 BM25。gpt-tokenizer 必须保留 ——
		// `LocalDocumentIndex` 构造时会用它做块切分,替身会让构造直接抛错。
		'wink-bm25-text-search': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
		'wink-eng-lite-web-model': path.resolve(__dirname, 'src/adapters/empty-module.cjs'),
	},
	// 关键路径:索引线程保留真实 GPT 分词,`createVectraTokenizer` 返回 undefined 走默认实现。
	define: { __RATEL_VECTRA_GPT_TOKENIZER__: 'true' },
	plugins: [],
});

if (prod) {
	await gpuEmbeddingWorkerContext.rebuild();
	await embeddingWorkerContext.rebuild();
	await skillScriptWorkerContext.rebuild();
	// 关键路径:主包内联运行时 Worker 代码,必须先产出该 artifact。
	await runtimeWorkerContext.rebuild();
	const mainResult = await mainContext.rebuild();
	await workerContext.rebuild();
	if (mainResult.metafile) {
		await import('node:fs/promises').then(({ writeFile }) =>
			writeFile(path.join(__dirname, 'dist', 'meta-main.json'), JSON.stringify(mainResult.metafile)),
		);
	}
	process.exit(0);
} else {
	await gpuEmbeddingWorkerContext.rebuild();
	await embeddingWorkerContext.rebuild();
	await skillScriptWorkerContext.rebuild();
	await runtimeWorkerContext.rebuild();
	await mainContext.watch();
	await workerContext.watch();
	await embeddingWorkerContext.watch();
	await skillScriptWorkerContext.watch();
}
