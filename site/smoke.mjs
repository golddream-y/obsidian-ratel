/** 从 HTTP 入口复查项目子路径、版本参考和真实 404。仅访问显式指定的预览或正式站点。 */
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('./dist/', import.meta.url);
const origin = new URL(process.argv[2] ?? 'http://127.0.0.1:4173/obsidian-ratel/');
assert.equal(origin.pathname, '/obsidian-ratel/');
const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
for (const file of files) {
	const local = pathToFileURL(join(file.parentPath, file.name));
	const name = local.href.slice(root.href.length);
	const url = new URL(name.replace(/index\.html$/, ''), origin);
	const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
	assert.equal(result.status, 200, name);
	if (name.endsWith('.json')) assert.match(result.headers.get('content-type'), /application\/json/);
	// GitHub Pages 将 ZIP 标为 x-zip-compressed，下面仍须逐字节核对附件。
	if (name.endsWith('.zip')) assert.match(result.headers.get('content-type'), /^application\/(?:zip|x-zip-compressed|octet-stream)(?:;|$)/i);
	const actual = Buffer.from(await result.arrayBuffer());
	assert.ok(actual.equals(readFileSync(local)), name + ' 与本地构建不一致');
}
const response = await fetch(new URL('api/0.0.0/manifest.json', origin), {
	redirect: 'error',
	signal: AbortSignal.timeout(12000),
});
assert.equal(response.status, 404, '未发布的版本不能回退到首页');
console.log(files.length + ' 个公开文件与本地构建一致，未知版本返回 404。');
