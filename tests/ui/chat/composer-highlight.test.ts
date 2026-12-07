// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('输入框高亮层 - 应用实际样式 - 镜像文字不可见', () => {
	const source = readFileSync(resolve('src/ui/chat/ChatView.svelte'), 'utf8');
	const rule = source.match(/\.ratel-input-hl\s*\{[^}]+\}/)?.[0];
	expect(rule).toBeDefined();

	const style = document.createElement('style');
	style.textContent = rule ?? '';
	const mirror = document.createElement('div');
	mirror.className = 'ratel-input-hl';
	mirror.style.setProperty('--text-normal', 'rgb(28, 28, 28)');
	mirror.textContent = '折行后只保留一层文字';
	document.head.append(style);
	document.body.append(mirror);

	try {
		expect(getComputedStyle(mirror).color).toBe('rgba(0, 0, 0, 0)');
	} finally {
		mirror.remove();
		style.remove();
	}
});
