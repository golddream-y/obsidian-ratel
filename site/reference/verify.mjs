/**
 * @file site/reference/verify.mjs
 * @description 只读校验公开的版本、工具分项、示例和指南，--release 另核对 Git 标签。
 * @module site/reference/verify
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const text = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const json = (path) => JSON.parse(text(path));
const git = (...args) => execFileSync('git', args, { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
const site = 'https://golddream-y.github.io/obsidian-ratel/';
const identity = { schemaVersion: 1, pluginId: 'ratel-vault' };
const approved = {
	'1.7.0': {
		commit: '7674dfa6227af12523151b77c2004659aa05e649',
		tools: ['search_vault', 'read_note'],
	},
	'2.0.0': {
		commit: 'e8ed67f0afca9482cca45bc96a397f7ab520ea32',
		tools: ['search_vault', 'read_note'],
		vector: { catalog: 'vector/tools.json', guide: 'vector/authoring.md' },
	},
	'2.1.0': {
		commit: 'eaf3580ea968b0f3d8168b0182b59b689672f018',
		tools: ['search_vault', 'read_note'],
		vector: { catalog: 'vector/tools.json', guide: 'vector/authoring.md' },
	},
	'2.1.1': {
		commit: '88ea4771fb1612b70608e0e8fa260c609ccddf83',
		tools: ['search_vault', 'read_note'],
		vector: { catalog: 'vector/tools.json', guide: 'vector/authoring.md' },
	},
	'2.1.2': {
		commit: 'f089d956d5a0da2a08773974559c194587e16023',
		tools: ['search_vault', 'read_note'],
		vector: { catalog: 'vector/tools.json', guide: 'vector/authoring.md' },
	},
	'2.1.3': {
		commit: '567076fbfaa458384a5bd131bb78c95be1fd66f7',
		tools: ['search_vault', 'read_note'],
		vector: { catalog: 'vector/tools.json', guide: 'vector/authoring.md' },
	},
};
const toc = json('api/manifest.json');
const publicFiles = ['manifest.json'];
const preview = '1.7.1-km.5';
const previewTools = ['vector_overview', 'vector_relations', 'vector_evolution', 'vector_cluster',
	'vector_neighbors', 'read_evidence', 'render_report'];
assert.deepEqual(toc.previews, [{ pluginVersion: preview, manifest: preview + '/manifest.json' }]);

// 只要求首次使用所需的内容。版本核验、分项和回放数据留在清单里，不强制读者逐条浏览。
function checkGuide(version, tools) {
	const base = 'api/' + version + '/';
	const guide = text(base + 'authoring.md');
	const publicBase = site + (version === preview || version.endsWith('/vector') ? 'api/vector/' : 'api/');
	assert.ok(text('llms.txt').includes(publicBase + 'authoring.md'));
	assert.ok(guide.includes(publicBase + 'tools.json'));
	assert.ok(!guide.includes(version));
	assert.equal(guide.match(/^```markdown$/gm)?.length, 1);
	assert.ok(guide.includes('.ratel/skills/') && guide.includes('SKILL.md'));
	// 参数必须与同一行的工具匹配。允许为了窄屏阅读在 JSON 里加空格。
	const rows = [...guide.matchAll(/^\| `(\w+)` \| `(.+?)` \|/gm)];
	assert.deepEqual(Object.fromEntries(rows.map(([, name, args]) => [name, JSON.parse(args)])),
		Object.fromEntries(tools.map((tool) => [tool.name, tool.example])), '调用与指南不符');
	return guide;
}

assert.deepEqual(toc.versions.map((v) => v.pluginVersion).sort(), Object.keys(approved).sort());
assert.ok(Object.hasOwn(approved, toc.latestStable));
assert.equal(toc.pluginId, identity.pluginId);
assert.equal(toc.schemaVersion, identity.schemaVersion);

for (const { pluginVersion, manifest } of toc.versions) {
	const base = 'api/' + pluginVersion + '/';
	const snapshot = approved[pluginVersion];
	assert.equal(manifest, pluginVersion + '/manifest.json');
	const ref = json('api/' + manifest);
	const id = { ...identity, pluginVersion, sourceCommit: ref.sourceCommit };
	assert.equal(id.sourceCommit, snapshot.commit);
	assert.deepEqual(ref, {
		...id,
		...(snapshot.vector ? { vector: snapshot.vector } : {}),
		catalog: 'tools.json',
		guide: 'authoring.md',
		examples: 'examples/search-and-read.json',
		verification: 'verification.json',
		remoteExecution: false,
	});
	if (process.argv.includes('--release')) {
		assert.equal(git('rev-parse', 'refs/tags/' + pluginVersion + '^{commit}'), id.sourceCommit);
		const plugin = JSON.parse(git('show', id.sourceCommit + ':manifest.json'));
		assert.equal(plugin.id, id.pluginId);
		assert.equal(plugin.version, pluginVersion);
	}
	const catalog = json(base + ref.catalog);
	const { tools } = catalog;
	const examples = json(base + ref.examples);
	const verification = json(base + ref.verification);
	for (const entry of [catalog, examples, verification, ...tools]) {
		for (const [field, expected] of Object.entries(id)) assert.equal(entry[field], expected, field);
	}
	assert.deepEqual(
		tools.map((tool) => tool.name),
		snapshot.tools,
	);
	for (const path of ['manifest.json', ref.guide, ref.catalog, ref.examples, ref.verification]) {
		publicFiles.push(pluginVersion + '/' + path);
	}
	const guide = checkGuide(pluginVersion, tools);
	if (snapshot.vector) {
		const { tools: vectorTools, ...header } = json(base + ref.vector.catalog);
		assert.deepEqual(header, { ...id, channel: 'stable', remoteExecution: false });
		checkVector(pluginVersion + '/vector', vectorTools);
		publicFiles.push(pluginVersion + '/' + ref.vector.catalog, pluginVersion + '/' + ref.vector.guide);
	} else {
		assert.ok(!previewTools.some((name) => guide.includes(name)), '早期版本混入了向量工具');
	}
	for (const tool of tools) {
		const file = 'tools/' + tool.name + '.json';
		publicFiles.push(pluginVersion + '/' + file);
		assert.deepEqual(json(base + file), tool);
		assert.equal(tool.verification, site + base + ref.verification);
		assert.equal(tool.readOnly, true);
		const { properties, required } = tool.parameters;
		const calls = examples.steps.filter((step) => step.name === tool.name);
		assert.ok(calls.length);
		assert.deepEqual(tool.example, calls[0].arguments);
		for (const { arguments: args } of calls) {
			for (const key of required) assert.ok(Object.hasOwn(args, key) && args[key]);
			for (const [key, value] of Object.entries(args)) {
				assert.ok(Object.hasOwn(properties, key), '未声明的参数 ' + key);
				assert.equal(typeof value, properties[key].type);
			}
		}
	}
	assert.ok(examples.steps.every((step) => snapshot.tools.includes(step.name)));
	assert.ok(guide.includes(examples.expectedAnswer));
	for (const [path, note] of Object.entries(examples.notes)) assert.ok(guide.includes(path) && guide.includes(note));
	console.log('开发指南、工具和示例校验通过', pluginVersion);
}

// 测试版仅公开经核对的向量工具，不以稳定版提交或发布标签为依据。
const meta = { ...identity, pluginVersion: preview, channel: 'preview', remoteExecution: false };
const manifest = json('api/' + preview + '/manifest.json');
assert.deepEqual(manifest, { ...meta, catalog: 'tools.json', guide: 'authoring.md' });
const { tools, ...header } = json('api/' + preview + '/' + manifest.catalog);
assert.deepEqual(header, meta);
checkVector(preview, tools);
function checkVector(folder, definitions) {
	assert.deepEqual(definitions.map((tool) => tool.name).sort(), [...previewTools].sort());
	assert.match(checkGuide(folder, definitions), /向量/);
	for (const { parameters, example, readOnly } of definitions) {
		assert.equal(readOnly, true);
		for (const key of parameters.required ?? []) assert.ok(Object.hasOwn(example, key));
		for (const key of Object.keys(example)) assert.ok(Object.hasOwn(parameters.properties, key));
	}
}
for (const name of ['manifest.json', manifest.guide, manifest.catalog]) publicFiles.push(preview + '/' + name);

// 发布前复核整个目录，防止把额外的导出内容或未审核工具一并复制到网站。
const api = fileURLToPath(new URL('api/', import.meta.url));
const files = readdirSync(api, { recursive: true, withFileTypes: true });
assert.ok(files.every((file) => file.isFile() || file.isDirectory()));
const published = files
	.filter((file) => file.isFile())
	.map((file) => relative(api, join(file.parentPath, file.name)).split(sep).join('/'));
assert.deepEqual(published.sort(), publicFiles.sort());
