/**
 * @file site/reference/replay.mjs
 * @description 从固定 Git 提交重放正式版指南案例，--export 同步已审核的两项工具。
 * @module site/reference/replay
 * @depends 仓库根目录的 esbuild、gray-matter、svelte
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path/posix';
import { build } from 'esbuild';

const referenceIndex = JSON.parse(readFileSync(new URL('api/manifest.json', import.meta.url), 'utf8'));
const version = process.argv.includes('--legacy') ? '1.7.0' : referenceIndex.latestStable;
const read = (path) => readFileSync(new URL('api/' + version + '/' + path, import.meta.url), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const commit = manifest.sourceCommit;
const git = (...args) => execFileSync('git', args, { cwd: import.meta.dirname, encoding: 'utf8' });
assert.equal(git('rev-parse', 'refs/tags/' + version + '^{commit}').trim(), commit);

// 关键路径:整个相对导入图从已核验的提交读取，避免误用开发分支上的新定义。
const paths = new Set(git('ls-tree', '-r', '--name-only', '--full-tree', commit, 'src').split('\n'));
const bundle = await build({
	stdin: {
		contents: `
		${manifest.vector ? "export {createVectorTools} from 'src/core/vector-tools';" : ''}
		export {composeToolDefinitions} from 'src/prompts/composer';
		export {createSearchVaultTool} from 'src/tools/search-vault';
		export {createReadNoteTool} from 'src/tools/read-note';
		export {SkillLoader} from 'src/skills/skill-loader';
		export {SkillRegistry} from 'src/skills/skill-registry';
		export {createActivateSkillTool} from 'src/tools/activate-skill';
	`,
	},
	platform: 'node',
	format: 'esm',
	write: false,
	bundle: true,
	plugins: [
		{
			name: 'release',
			setup(context) {
				context.onResolve({ filter: /^(src\/|\.\.?\/)/ }, ({ path, importer }) => {
					const key = join(dirname(importer), path);
					const file = [key + '.ts', key + '/index.ts'].find((p) => paths.has(p));
					assert.ok(file, '找不到发布版源码 ' + key);
					return { path: file, namespace: 'release' };
				});
				context.onLoad({ filter: /.*/, namespace: 'release' }, ({ path }) => ({
					contents: git('show', commit + ':' + path),
					loader: 'ts',
				}));
				context.onResolve({ filter: /^(svelte\/store|gray-matter|marked)$/ }, ({ path }) => ({
					path: import.meta.resolve(path),
					external: true,
				}));
			},
		},
	],
});
const release = await import(
	'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);
const defs = release.composeToolDefinitions({}, ['search_vault', 'read_note', 'activate_skill']);
const catalog = JSON.parse(read('tools.json'));
assert.equal(catalog.sourceCommit, commit);
assert.deepEqual(
	catalog.tools.map(({ name }) => name),
	['search_vault', 'read_note'],
);
if (process.argv.includes('--export')) {
	// 总表只需维护结果和授权说明，输入定义由固定版本导出。分项始终取自同一批数据。
	const write = (file, value) =>
		writeFileSync(new URL('api/' + version + '/' + file, import.meta.url), JSON.stringify(value, null, 2) + '\n');
	catalog.tools = catalog.tools.map((tool, i) => ({ ...tool, ...defs[i] }));
	write('tools.json', catalog);
	for (const tool of catalog.tools) write('tools/' + tool.name + '.json', tool);
}
assert.deepEqual(
	catalog.tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
	defs.slice(0, 2),
);

const guide = read('authoring.md');
const skill = guide.split('```markdown\n')[1].split('\n```')[0];
const loader = new release.SkillLoader([
	{
		rootDir: '.ratel/skills',
		source: 'vault',
		listSkillFolders: async () => ['decision-check'],
		readSkillManifest: async () => skill,
	},
]);
const { skills, warnings } = await loader.loadAll();
assert.deepEqual(warnings, []);
assert.equal(skills.length, 1);
assert.equal(skills[0].manifest.name, 'decision-check');
assert.equal(skills[0].manifest.activation, 'auto');
const registry = new release.SkillRegistry();
registry.reload(skills, warnings);
let injected;
const activate = release.createActivateSkillTool(registry, defs[2], {
	hasInSession: () => false,
	appendToSession: (_, body) => {
		injected = body;
	},
});
await activate.execute({ name: 'decision-check' });
assert.equal(injected, skills[0].instructions);
assert.ok(injected?.length);

const { steps, notes } = JSON.parse(read('examples/search-and-read.json'));
assert.equal(steps.length, Object.keys(notes).length + 1);
const vault = {
	getMetadata: () => null,
	getBacklinks: () => new Map(),
	readFile: async (path) => {
		if (!Object.hasOwn(notes, path)) throw new Error('拒绝读取');
		return notes[path];
	},
};
const hits = Object.keys(notes).map((path, i) => ({ docId: String(i), score: 1 - i / 10, metadata: { path } }));
const search = (data, ready = true, recordsKind = 'known') =>
	release.createSearchVaultTool(
		{
			search: async (q, k) => {
				assert.equal(q, steps[0].arguments.query);
				assert.equal(k, 5);
				return data;
			},
			visibilityDiagnostics: () => ({ recordsKind, denied: 0, recallAttempts: 1 }),
		},
		() => ready,
		defs[0],
		vault,
	);
const reader = release.createReadNoteTool(vault, defs[1]);
assert.ok(reader.readOnly && search(hits).readOnly);
const found = await search(hits).execute(steps[0].arguments);
assert.deepEqual(
	found.map(({ index, metadata }) => ({ index, path: metadata.path })),
	steps[0].matches,
);
for (const [i, match] of found.entries()) {
	const step = steps[i + 1];
	assert.equal(step.arguments.path, match.metadata.path);
	assert.deepEqual(await reader.execute(step.arguments), {
		path: match.metadata.path,
		content: notes[match.metadata.path],
	});
}
const args = { query: steps[0].arguments.query };
assert.deepEqual(await search([]).execute(args), []);
await assert.rejects(search([], false).execute(args), { code: 'INDEX_NOT_READY' });
await assert.rejects(search([], true, 'unjudgeable').execute(args), { code: 'INDEX_UNVERIFIED' });
await assert.rejects(search([]).execute({ query: '' }));
await assert.rejects(reader.execute({}));
await assert.rejects(reader.execute({ path: '无权读取.md' }), /拒绝读取/);
console.log(version, '工具定义、技能加载与正文注入、搜索及读取分支通过。正文字节数', Buffer.byteLength(injected));

// 用正式标签的工具定义核对资料。此检查不读取笔记，不发起模型请求。
if (manifest.vector) {
	const reference = JSON.parse(read(manifest.vector.catalog));
	assert.equal(reference.sourceCommit, commit);
	const neverOpen = () => assert.fail('核对工具定义时不应访问笔记或生成报告');
	const run = release.createVectorTools(neverOpen, neverOpen);
	try {
		assert.deepEqual(
			reference.tools.map(({ name, description, parameters, readOnly }) => ({ name, description, parameters, readOnly })),
			run.tools.map(({ definition, readOnly }) => ({ ...definition, readOnly })),
		);
	} finally {
		run.close();
	}
	const sample = read(manifest.vector.guide).split('```markdown\n')[1].split('\n```')[0];
	const loaded = await new release.SkillLoader([{
		rootDir: '.ratel/skills',
		source: 'vault',
		listSkillFolders: async () => ['release-review'],
		readSkillManifest: async () => sample,
	}]).loadAll();
	assert.deepEqual(loaded.warnings, []);
	assert.equal(loaded.skills[0].manifest.name, 'release-review');
	assert.equal(loaded.skills[0].manifest.activation, 'auto');
	assert.ok(Buffer.byteLength(loaded.skills[0].instructions) <= 8192);
	console.log('正式版向量工具参数与示例加载通过', reference.pluginVersion);
}
