/**
 * @file scripts/validate-skill-index.mjs
 * @description 技能索引 CI 校验 — 结构、npm 固定版本、integrity、tarball 内容与日记包契约(spec §11.3)
 *
 * 关键路径:解包/白名单/内容校验必须复用插件运行时同一套 TS 模块,
 * 因此先用 esbuild 把 src/skills/store 的共享入口打包到临时文件再动态 import,
 * 禁止在这里复制第二套实现。
 */

import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const REPO_ROOT = process.cwd();
const ARGS = process.argv.slice(2);
const INDEX_ARG = ARGS.indexOf('--index');
const INDEX_PATH = path.join(
	REPO_ROOT,
	INDEX_ARG >= 0 && ARGS[INDEX_ARG + 1] ? ARGS[INDEX_ARG + 1] : 'docs/skill-index.json',
);
const ALLOW_EMPTY = ARGS.includes('--allow-empty');
const OFFLINE = ARGS.includes('--offline');
const MAX_INDEX_BYTES = 512 * 1024;
const MAX_TARBALL_BYTES = 5 * 1024 * 1024;
const MAX_INSTRUCTIONS_BYTES = 8192;
const REGISTRY_HOST = 'registry.npmjs.org';
const DIARY_SKILLS = ['install-diary-plugins', 'diary-month-ledger'];
const MIN_DIARY_VERSION = '1.0.0-beta.1';

const failures = [];

/** 记录失败并继续收集其余问题。 */
function fail(scope, message) {
	failures.push(`${scope}: ${message}`);
}

/** 现场打包共享校验模块。 */
async function loadSharedModule() {
	const outDir = await mkdtemp(path.join(tmpdir(), 'ratel-skill-index-'));
	const outfile = path.join(outDir, 'shared.cjs');
	await build({
		entryPoints: [path.join(REPO_ROOT, 'scripts/skill-index-entry.ts')],
		bundle: true,
		platform: 'node',
		// 关键路径:gray-matter 是 CJS 且含动态 require('fs'),打成 CJS 才能被 Node 直接加载。
		format: 'cjs',
		outfile,
		logLevel: 'silent',
	});
	const require = createRequire(pathToFileURL(outfile));
	const module = require(outfile);
	return { module, cleanup: () => rm(outDir, { recursive: true, force: true }) };
}

/** 带超时的 fetch。 */
async function fetchWithTimeout(url, options = {}) {
	return fetch(url, { ...options, signal: AbortSignal.timeout(20_000) });
}

/** 读取 registry 元数据中固定版本的 dist。 */
async function readRegistryDist(entry) {
	const url = `https://${REGISTRY_HOST}/${encodeURIComponent(entry.package)}`;
	const response = await fetchWithTimeout(url, { headers: { 'user-agent': 'ratel-skill-index-validator' } });
	if (!response.ok) throw new Error(`registry HTTP ${response.status}`);
	const meta = await response.json();
	const versionMeta = meta?.versions?.[entry.version];
	if (!versionMeta) throw new Error(`npm 上不存在 ${entry.version}`);
	const dist = versionMeta.dist;
	if (!dist || typeof dist !== 'object') throw new Error('缺少 dist');
	return dist;
}

/** 主流程。 */
async function main() {
	const raw = await readFile(INDEX_PATH, 'utf-8');
	if (Buffer.byteLength(raw, 'utf-8') > MAX_INDEX_BYTES) fail('index', '文件超过 512 KiB');

	const { module, cleanup } = await loadSharedModule();
	try {
		// 1/2/3. 结构、字段、schema、条目数、peers(与运行时解析同一实现)
		const parsed = module.parseSkillIndex(raw);
		if (!parsed.ok) {
			fail('index', `解析失败: ${parsed.code}${parsed.detail ? ` (${parsed.detail})` : ''}`);
			return;
		}
		const entries = parsed.index.skills;
		if (entries.length === 0) {
			// 关键路径:空索引意味着商店不可用,发布必须阻断;仅迁移期允许显式放行。
			if (!ALLOW_EMPTY) {
				fail('index', '索引为空:发布前必须登记官方技能(仅迁移期可用 --allow-empty)');
			} else {
				console.log('索引为空:--allow-empty 已放行,不执行商店校验。');
			}
			return;
		}

		// 8. 同一 package 不得被两个 name 引用
		const packages = new Set();
		for (const entry of entries) {
			if (packages.has(entry.package)) fail(entry.name, `package ${entry.package} 被重复引用`);
			packages.add(entry.package);
			if (!entry.license) fail(entry.name, 'license 为空');
			if (!entry.repo) fail(entry.name, 'repo 为空');
		}

		// 9. 日记两件必须同时存在、同为 official、版本不低于首发预发布
		const presentDiary = DIARY_SKILLS.filter((name) => entries.some((entry) => entry.name === name));
		if (presentDiary.length !== DIARY_SKILLS.length) {
			const missing = DIARY_SKILLS.filter((name) => !presentDiary.includes(name));
			fail('index', `日记两件必须同时存在,缺少 ${missing.join('、')}`);
		}

		for (const entry of entries) {
			// 10. 日记包约束(不依赖网络,离线模式同样执行)
			if (DIARY_SKILLS.includes(entry.name)) {
				if (entry.channel !== 'official') fail(entry.name, '日记包必须为 official');
				if (module.compareSemver(entry.version, MIN_DIARY_VERSION) < 0) {
					fail(entry.name, `日记包版本必须不低于 ${MIN_DIARY_VERSION}`);
				}
			}

			if (OFFLINE) continue;
			try {
				// 4. npm 固定版本、integrity、tarball host
				const dist = await readRegistryDist(entry);
				if (dist.integrity !== entry.integrity) {
					fail(entry.name, `integrity 与 dist.integrity 不一致`);
					continue;
				}
				const tarballUrl = new URL(dist.tarball);
				if (tarballUrl.protocol !== 'https:' || tarballUrl.hostname !== REGISTRY_HOST) {
					fail(entry.name, `tarball host 非 ${REGISTRY_HOST}`);
					continue;
				}

				// 5/6. 下载并与运行时同一套解包/白名单/内容校验
				const response = await fetchWithTimeout(tarballUrl.toString());
				if (!response.ok) {
					fail(entry.name, `tarball HTTP ${response.status}`);
					continue;
				}
				const bytes = Buffer.from(await response.arrayBuffer());
				if (bytes.byteLength > MAX_TARBALL_BYTES) {
					fail(entry.name, 'tarball 超过 5 MiB');
					continue;
				}
				const actual = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
				if (actual !== entry.integrity) {
					fail(entry.name, 'tarball sha512 与 integrity 不一致');
					continue;
				}
				const extracted = module.extractAndValidateSkillPackage(bytes, entry);
				// 联合发版时核对 npm 实际安装的内容，避免仅有版本号一致。
				if (ARGS.includes('--compare-site') && entry.channel === 'official' && entry.status === 'active') {
					const { unzipSync } = createRequire(path.join(REPO_ROOT, 'site/package.json'))('fflate');
					const zip = unzipSync(await readFile(path.join(REPO_ROOT, 'site/dist/skills/downloads', entry.name + '.zip')));
					const files = new Map(extracted.files);
					const pkg = JSON.parse(Buffer.from(files.get('package.json')).toString('utf8'));
					if (pkg.ratel.minAppVersion !== entry.minAppVersion) fail(entry.name, 'npm 与索引的最低 Ratel 版本不一致');
					files.delete('package.json');
					if (files.size !== Object.keys(zip).length) fail(entry.name, 'npm 和官网下载包的文件数不同');
					for (const [name, content] of files) {
						const file = zip[entry.name + '/' + name];
						if (!file || !Buffer.from(content).equals(file)) fail(entry.name, 'npm 与官网内容不一致: ' + name);
					}
				}
				const skillMd = extracted.files.get('SKILL.md') ?? new Uint8Array();
				if (skillMd.byteLength > MAX_INSTRUCTIONS_BYTES) {
					fail(entry.name, `SKILL.md 超过 ${MAX_INSTRUCTIONS_BYTES} 字节`);
				}

				// 7. repo 可访问且公开
				if (entry.repo) {
					const repoResponse = await fetchWithTimeout(entry.repo, { method: 'HEAD' });
					if (repoResponse.status >= 400) fail(entry.name, `repo 不可访问: ${repoResponse.status}`);
				}

				// 10b. 日记包模板文件(tarball 内容,离线模式跳过)
				if (entry.name === 'install-diary-plugins') {
					for (const rel of ['references/daily-note-template.md', 'references/month-note-template.md']) {
						if (!extracted.files.has(rel)) fail(entry.name, `缺少 ${rel}`);
					}
				}
			} catch (err) {
				fail(entry.name, err instanceof Error ? err.message : String(err));
			}
		}
	} finally {
		await cleanup();
	}
}

try {
	await main();
} catch (err) {
	fail('index', err instanceof Error ? err.message : String(err));
}

if (failures.length > 0) {
	for (const message of failures) console.error(`::error::${message}`);
	process.exit(1);
}
console.log('skill index validation passed');
