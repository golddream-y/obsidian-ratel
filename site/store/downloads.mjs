/**
 * @file site/store/downloads.mjs
 * @description 仅打包已审核的官方技能正文、许可和显式列出的参考资料，解压后可直接放入技能目录。
 * @module site/store/downloads
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = fileURLToPath(new URL('../../', import.meta.url));
const downloads = {
	'knowledge-mining': ['analysis.md'],
	'install-diary-plugins': ['daily-note-template.md', 'month-note-template.md'],
	'diary-month-ledger': [],
};

export const downloadableNames = Object.keys(downloads);

/** 只为仍在上架的官方原件保留手动安装方式。 */
export function isOfficialDownload(item) {
	return downloadableNames.includes(item.name) && item.channel === 'official' &&
		item.status === 'active' && item.hasScripts === false &&
		item.package === '@ratel-works/obsidian-skill-' + item.name;
}

/** 生成静态附件，不发布 npm 包，也不把本地校验值写入商店索引。 */
export function writeSkillDownloads(out, entries = []) {
	const indexed = new Map(entries.map(item => [item.name, item]));
	const folder = join(out, 'skills/downloads');
	mkdirSync(folder, { recursive: true });
	for (const [name, refs] of Object.entries(downloads)) {
		if (indexed.has(name) && !isOfficialDownload(indexed.get(name))) continue;
		const files = {};
		for (const file of ['SKILL.md', ...refs.map(ref => 'references/' + ref), 'LICENSE']) {
			const source = file === 'LICENSE' ? join(root, file) : join(root, 'official-skills', name, file);
			if (realpathSync(source) !== source) throw Error('下载包不接受符号链接 ' + name);
			const bytes = readFileSync(source);
			if (file === 'SKILL.md' && (bytes.length > 8192 || !bytes.toString().split('\n').includes('name: ' + name)))
				throw Error('技能名称或长度异常 ' + name);
			files[name + '/' + file] = bytes;
		}
		const data = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
		writeFileSync(join(folder, name + '.zip'), data);
	}
}
