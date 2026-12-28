/**
 * @file scripts/release-changelog.mjs
 * @description 从仓库根目录运行 node scripts/release-changelog.mjs <标签>，向标准输出写入本版发布说明。
 * @module scripts/release-changelog
 */
import { readFileSync } from 'node:fs';

const tag = process.argv[2];
const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
if (!tag || tag !== version) {
	throw new Error(`发布标签 ${tag ?? '（未提供）'} 与 manifest.json 版本 ${version} 不一致`);
}

// 修复: 代码示例里的二级标题不能截断发布说明。只记录围栏外的标题位置，按原文切片。
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const headings = [];
let fence = '';
for (const { 0: line, index } of changelog.matchAll(/^.+$/gm)) {
	const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
	if (fence) {
		// 结束围栏必须同字符、不短于开头，且后面只有空白。
		if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = '';
	} else if (marker) {
		fence = marker[1];
	} else if (/^##[ \t]/.test(line)) {
		const version = /^## \[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}[ \t]*$/.exec(line)?.[1];
		headings.push({ version, index });
	}
}
if (fence) throw new Error('CHANGELOG.md 有未闭合的代码围栏');
const matches = headings.flatMap(({ version, index }, i) =>
	version === tag ? [changelog.slice(index, headings[i + 1]?.index)] : [],
);
if (matches.length !== 1) {
	throw new Error(`CHANGELOG.md 应有且仅有一个带日期的 [${tag}] 版本标题，找到 ${matches.length} 个`);
}
const [notes] = matches;
if (!notes.split(/\r?\n/).some(line => line.trim() && !line.startsWith('##'))) {
	throw new Error(`CHANGELOG.md 中 [${tag}] 的正文为空`);
}
process.stdout.write(notes);
