/** 模拟 Pages 项目路径。只提供构建后的文件，错误路径不返回首页。 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve, sep } from 'node:path';
const root = fileURLToPath(new URL('./dist/', import.meta.url));
const base = '/obsidian-ratel/';
const types = {
	'.html': 'text/html',
	'.css': 'text/css',
	'.js': 'text/javascript',
	'.md': 'text/markdown',
	'.json': 'application/json',
	'.txt': 'text/plain',
	'.svg': 'image/svg+xml',
	'.webp': 'image/webp',
	'.zip': 'application/zip',
};
const app = createServer(async (req, res) => {
	try {
		const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
		if (path === '/' || path === base.slice(0, -1)) {
			res.writeHead(302, { Location: base });
			res.end();
			return;
		}
		const file = resolve(root, path.slice(base.length) + (path.endsWith('/') ? 'index.html' : ''));
		const type = types[extname(file)];
		if (!path.startsWith(base) || !file.startsWith(resolve(root) + sep) || !type) throw Error();
		const data = await readFile(file);
		res.writeHead(200, {
			'Content-Type': type + (type.startsWith('text/') || type === 'application/json' ? '; charset=utf-8' : ''),
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
		});
		res.end(data);
	} catch {
		res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
		res.end(await readFile(resolve(root, '404.html')).catch(() => '404'));
	}
});
app.listen(Number(process.env.PORT || 4173), '127.0.0.1', () =>
	console.log('http://localhost:' + app.address().port + base),
);
