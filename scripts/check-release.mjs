/**
 * @file scripts/check-release.mjs
 * @description 离线核对生产构建、官网和技能原件。发布后追加 --published 核对稳定 API 快照。
 * @module scripts/check-release
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { transformSync } from 'esbuild';
import { createJiti } from 'jiti';
import { downloadableNames, isOfficialDownload } from '../site/store/downloads.mjs';

const { values } = parseArgs({ options: { published: { type: 'boolean' }, online: { type: 'boolean' } } });
const { unzipSync } = createRequire(new URL('../site/package.json', import.meta.url))('fflate');
const jiti = createJiti(import.meta.url, { fsCache: false });
const { compareSemver, isExactSemver } = await jiti.import('../src/skills/store/skill-index.ts');
const { extractAndValidateSkillPackage } = await jiti.import('../src/skills/store/skill-package.ts');
const text = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(text(path));
const { id, version, minAppVersion } = json('manifest.json');
const lock = json('package-lock.json');
assert.equal(id, 'ratel-vault');
assert.ok(isExactSemver(version));
for (const pkg of [json('package.json'), lock, lock.packages['']]) assert.equal(pkg.version, version);
assert.equal(json('versions.json')[version], minAppVersion);

const heading = text('CHANGELOG.md').match(/^## .+$/m)?.[0];
assert.ok(heading?.startsWith(`## [${version}] - `), '更新日志首条须为本版');
assert.equal(text('site/views/releases.en.md').match(/^## .+$/m)?.[0], heading);
execFileSync(process.execPath, ['scripts/release-changelog.mjs', version]);
for (const lang of ['', 'zh/']) {
	const page = text(`site/dist/${lang}changelog/index.html`);
	assert.ok(page.includes(`>v${version}</a><time datetime="${heading.slice(-10)}"`), lang + '官网日志未同步');
}
const api = json('site/reference/api/manifest.json');
assert.deepEqual(json('site/dist/api/manifest.json'), api);
if (values.published) {
	assert.equal(api.latestStable, version, '请同步正式标签的 API 快照');
	execFileSync(process.execPath, ['site/reference/verify.mjs', '--release'], { stdio: 'inherit' });
	execFileSync(process.execPath, ['site/reference/replay.mjs'], { stdio: 'inherit' });
}

// 构建时由 esbuild 内联原文，运行时按宿主版本注入 version，不给内置技能单独升版。
const bundle = text('dist/main.js');
assert.deepEqual(readdirSync('src/skills/builtin'), ['ratel-config']);
const raw = text('src/skills/builtin/ratel-config/SKILL.md');
assert.ok(raw.startsWith('---\nname: ratel-config\n'));
const literal = transformSync('x=' + JSON.stringify(raw), { minify: true }).code.trim().slice(2, -1);
assert.ok(bundle.includes('"ratel-config":' + literal), '请重新构建内置技能');
assert.ok(bundle.includes(JSON.stringify(version)), '插件构建缺少宿主版本');
console.log(`Ratel / ratel-config ${version}，官网 API ${api.latestStable}`);

const index = json('docs/skill-index.json');
assert.deepEqual(json('site/dist/skill-index.json'), index);
const entries = index.skills.filter(item => item.channel === 'official' && item.status === 'active');
const names = entries.map(item => item.name).sort();
assert.deepEqual(names, [...downloadableNames].sort());
assert.deepEqual(readdirSync('site/dist/skills/downloads').sort(), names.map(name => name + '.zip').sort());
const temp = mkdtempSync(join(tmpdir(), 'ratel-check-'));
try {
	for (const entry of entries) {
		const { name } = entry;
		assert.ok(isOfficialDownload(entry), name);
		assert.ok(isExactSemver(entry.minAppVersion) && compareSemver(version, entry.minAppVersion) >= 0, name);
		// 兼容下限与技能版本独立于插件版本。逐个打包允许不同的最低宿主版本。
		const [pkg] = JSON.parse(execFileSync(process.execPath, [
			'scripts/pack-official-skills.mjs', '--out', temp, '--min-app-version', entry.minAppVersion, name,
		], { encoding: 'utf8' }));
		for (const key of ['name', 'package', 'version', 'minAppVersion']) assert.equal(pkg[key], entry[key], name + ' ' + key);
		const { files } = extractAndValidateSkillPackage(readFileSync(join(temp, pkg.filename)), entry);
		const zip = unzipSync(readFileSync(`site/dist/skills/downloads/${name}.zip`));
		files.delete('package.json');
		assert.deepEqual(Object.keys(zip).sort(), [...files.keys()].map(file => name + '/' + file).sort());
		for (const [file, bytes] of files) {
			const source = file === 'LICENSE' ? file : join('official-skills', name, file);
			assert.ok(readFileSync(source).equals(bytes) && Buffer.from(bytes).equals(zip[name + '/' + file]), source);
		}
		console.log(`${name} ${entry.version}，最低 Ratel ${entry.minAppVersion}，源码、本地包、官网 ZIP 一致`);
	}
} finally {
	rmSync(temp, { recursive: true, force: true });
}

if (values.online) {
	execFileSync(process.execPath, ['scripts/validate-skill-index.mjs', '--compare-site'], { stdio: 'inherit' });
}
