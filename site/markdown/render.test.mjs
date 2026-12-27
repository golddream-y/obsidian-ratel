/**
 * @file site/markdown/render.test.mjs
 * @description 锁定原站章节地址、项目子路径路由和静态内容边界。
 * @module site/markdown
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { renderMarkdown } from './render.mjs';

const version = '1.7.0';
const base = '/obsidian-ratel/';
const render = (source, sourcePath = 'docs/user-guide.md') =>
	renderMarkdown(source, { sourcePath, base, version });

// 三个旧站地址公开的全部标题 id。发布版固定以便将来更新手册时仍可回归。
const oldAnchors = {
	'docs/user-guide.md': `
    ratel-使用手册 1-安装并完成第一次提问 安装与模型配置 检查操作权限 完成第一次检索
    2-查找理解和整理笔记 找回与阅读 从多篇笔记写出文档 索引如何跟上你的改动
    3-安装和维护插件环境 配好日记场景 管理其他插件 查看变更与恢复 4-安排今天收尾和月末复盘
    5-记住工作约定继续长期任务 记录和纠正记忆 建立和继续长期目标
    6-管理会话与使用扩展 会话和图片 使用和管理-skill 连接-mcp
    7-控制权限与数据外发 工具权限 库外文件与本机命令 数据存储和网络连接 索引写入线程与进度
    关闭自动索引之后 8-排障与速查 按现象处理 索引状态与命令 命令与设置 密钥存储名称排障参考`,
	'docs/user-guide.en.md': `
    ratel-user-guide 1-install-and-complete-your-first-query install-and-configure-a-model review-permissions
    run-your-first-search 2-find-understand-and-organize-notes find-and-read write-a-document-from-several-notes
    how-the-index-keeps-up-with-your-changes 3-install-and-maintain-your-plugin-setup set-up-the-diary-workflow
    manage-other-plugins inspect-and-restore-changes 4-plan-today-close-out-work-and-review-the-month
    5-remember-conventions-and-continue-longer-tasks record-and-correct-memory create-and-continue-a-goal
    6-manage-chats-and-use-extensions chats-and-images use-and-manage-skills connect-mcp
    7-control-permissions-and-data-sharing tool-permissions outside-files-and-local-commands storage-and-connections
    after-you-turn-off-automatic-indexing 8-troubleshooting-and-reference troubleshoot-by-symptom
    index-status-and-index-commands commands-and-settings secret-storage-names-troubleshooting-reference`,
	'docs/contributing/scene-skill.md': `
    场景安装技能二开手册 1-交付物 2-安装技能和使用技能分开 3-执行协议 4-工具契约
    5-宿主写盘边界 6-日记场景的路径契约 7-语言 8-对照实现`,
};

for (const [file, expected] of Object.entries(oldAnchors)) {
	test(`历史链接 - ${file} - 章节和正文内跳转保持可用`, () => {
		const source = execFileSync('git', ['show', version + ':' + file], { encoding: 'utf8' });
		const { html, headings } = render(source, file);
		const ids = headings.map((h) => h.id);
		assert.deepEqual(ids, expected.trim().split(/\s+/));
		for (const id of ids) assert.ok(html.includes('id="' + id + '"'), id);
		for (const [, hash] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(decodeURI(hash)), hash);
		assert.doesNotMatch(html, /<(?:img|script|iframe)\b/);
		assert.match(html, /<div class="table-scroll"><table>/);
	});
}

test('标题 - 内联样式与重复章节 - 目录是纯文本且锚点唯一', () => {
	const md = '## **API** Reference\n## API Reference\n### API Reference-1\n## API Reference';
	const { headings } = render(md);
	assert.deepEqual(headings[0], { text: 'API Reference', level: 2, id: 'api-reference' });
	assert.deepEqual(
		headings.map((h) => h.id),
		['api-reference', 'api-reference-1', 'api-reference-1-1', 'api-reference-2'],
	);
	assert.equal(render(md).headings[0].id, 'api-reference');
});

test('手册链接 - 语言、场景和仓库文档 - 只在站内生成公开页面', () => {
	const { html } = render('[English](user-guide.en.md#install) [场景](contributing/scene-skill.md)');
	assert.ok(html.includes('href="/obsidian-ratel/user-guide.en.html#install"'));
	assert.ok(html.includes('href="/obsidian-ratel/contributing/scene-skill.html"'));
	const { html: nested } = render(
		'[中文](../user-guide.md) [架构](../architecture/host/ecosystem.md)',
		'docs/contributing/scene-skill.md',
	);
	assert.ok(nested.includes('href="/obsidian-ratel/user-guide.html"'));
	assert.ok(
		nested.includes(
			'href="https://github.com/golddream-y/obsidian-ratel/blob/1.7.0/docs/architecture/host/ecosystem.md"',
		),
	);
});

test('开发指南 - 支持绝对和相对 API 链接 - 随站点前缀变化', () => {
	const { html } = renderMarkdown(
		'[文档](https://golddream-y.github.io/obsidian-ratel/api/1.7.0/authoring.md) [清单](../manifest.json) [工具](tools/search_vault.json)',
		{ sourcePath: 'api/1.7.0/authoring.md', base: '/preview/', version },
	);
	for (const path of ['1.7.0/authoring.md', 'manifest.json', '1.7.0/tools/search_vault.json']) {
		assert.ok(html.includes('href="/preview/api/' + path + '"'), path);
	}
});

test('静态手册 - 嵌入 HTML、危险链接和远程图片 - 无可执行内容和自动外发请求', () => {
	const { html } = render(
		[
			'<script>alert(1)</script>',
			'<img src="https://example.org/p" onerror="alert(1)">',
			'[危险](javascript:alert(1)) [实体](jav&#x61;script:alert) [错误](//example.org/a) [数据](data:text/html,file)',
			'![远程图片](https://example.org/image.svg) [正常](https://example.org/path?a=1&b=2)',
		].join('\n\n'),
	);
	assert.doesNotMatch(html, /<(?:img|script|iframe)\b|href="(?:javascript:|data:|\/\/)/i);
	assert.match(html, /href="https:\/\/example.org\/path\?a=1&amp;b=2"/);
});

test('1.7.0 官网手册 - 旧链接与行内代码格式 - 仅在发布页纠正', () => {
	const scene = 'docs/contributing/scene-skill.md';
	const html = (file) =>
		render(execFileSync('git', ['show', version + ':' + file], { encoding: 'utf8' }), file).html;
	const manual = html(scene);
	assert.ok(manual.includes('blob/1.7.0/docs/prd/ecosystem.md">prd/ecosystem.md'));
	assert.ok(manual.includes('blob/1.7.0/docs/architecture/host/ecosystem.md">architecture/host/ecosystem.md'));
	const history = html('CHANGELOG.md');
	for (const command of ['/new', '/compact']) {
		assert.ok(history.includes('<strong><code>' + command + '</code>'));
		assert.ok(!history.includes('<code>**' + command + '</code>'));
	}
});

test('日记技能 - 1.7.0 两份手册 - 说明实际加载顺序并链接到当前目录', () => {
	const files = [
		[
			'docs/user-guide.md',
			'1.7.0 已内置',
			'优先使用商店版',
			'库内同名技能优先',
			/建议提前安装|下一版会移除|明确调用内置工作流/,
		],
		[
			'docs/user-guide.en.md',
			'1.7.0 includes',
			'takes precedence over the built-in',
			'vault skill takes precedence',
			/install them in advance|next release removes|invoke the built-in workflow/,
		],
	];
	for (const [file, included, store, vault, obsolete] of files) {
		const source = execFileSync('git', ['show', version + ':' + file], { encoding: 'utf8' });
		const { html } = render(source, file);
		assert.doesNotMatch(html, obsolete);
		for (const text of [included, store, vault, 'href="/obsidian-ratel/skills/"']) {
			assert.ok(html.includes(text), file + ' ' + text);
		}
	}
});

test('手册链接 - 地址含控制字符 - 仅展示文字', () => {
	const { html } = render('[不受支持](https://example.org/a\u0085b)');
	assert.doesNotMatch(html, /href=/);
	assert.match(html, /不受支持/);
});
