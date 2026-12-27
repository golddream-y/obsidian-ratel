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
};
const toc = json('api/manifest.json');
const publicFiles = ['manifest.json'];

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
	const guide = text(base + ref.guide);
	assert.ok(text('llms.txt').includes(site + base + ref.guide));
	assert.ok(guide.includes(id.sourceCommit) && guide.includes(pluginVersion));
	assert.deepEqual(
		[...guide.matchAll(/^## (.*)$/gm)].map((m) => m[1]),
		['快速开始', 'Skill 开发规范', 'API Reference', '示例与模板', '测试与调试', '发布到技能商店'],
	);
	for (const path of ['manifest.json', ref.catalog, ref.examples, ref.verification]) {
		assert.ok(guide.includes(site + base + path), '指南缺少版本内链接 ' + path);
	}
	for (const tool of tools) {
		const file = 'tools/' + tool.name + '.json';
		publicFiles.push(pluginVersion + '/' + file);
		assert.deepEqual(json(base + file), tool);
		assert.ok(guide.includes(site + base + file));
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
			assert.ok(guide.includes(JSON.stringify(args)), '调用与指南不符');
		}
	}
	assert.ok(examples.steps.every((step) => snapshot.tools.includes(step.name)));
	assert.ok(guide.includes(examples.expectedAnswer));
	assert.ok(Object.values(examples.notes).every((note) => guide.includes(note)));
	console.log('开发指南、工具和示例校验通过', pluginVersion);
}

// 发布前复核整个目录，防止把额外的导出内容或未审核工具一并复制到网站。
const api = fileURLToPath(new URL('api/', import.meta.url));
const files = readdirSync(api, { recursive: true, withFileTypes: true });
assert.ok(files.every((file) => file.isFile() || file.isDirectory()));
const published = files
	.filter((file) => file.isFile())
	.map((file) => relative(api, join(file.parentPath, file.name)).split(sep).join('/'));
assert.deepEqual(published.sort(), publicFiles.sort());
