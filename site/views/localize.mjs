/** 编译时只翻译界面文本和无障碍名称。资源、下载和 API 沿用共享地址。 */
import { readFileSync } from 'node:fs';
import { parse, serialize } from 'parse5';
const messages = JSON.parse(readFileSync(new URL('./en.json', import.meta.url), 'utf8'));
const guideAnchors = {
	'3-安装和维护插件环境': '3-install-and-maintain-your-plugin-setup',
	'使用和管理-skill': 'use-and-manage-skills',
	'安装与模型配置': 'install-and-configure-a-model',
	'从编写到上架': 'publishing-a-skill',
};

function translate(text) {
	const key = text.trim();
	if (key.endsWith(' · Ratel')) return translate(key.slice(0, -8)) + ' · Ratel';
	return Object.hasOwn(messages, key) ? text.replace(key, () => messages[key]) : text;
}

export function localize(html, { base, lang }) {
	const en = lang === 'en';
	const doc = parse(html);
	function visit(el) {
		if (en && el.nodeName === '#text') el.value = translate(el.value);
		for (const attr of el.attrs ?? []) {
			if (en && ['aria-label', 'title', 'alt', 'placeholder', 'content'].includes(attr.name))
				attr.value = translate(attr.value);
			if (attr.name !== 'href' || el.tagName !== 'a' || !attr.value.startsWith(base)) continue;
			if (el.attrs.some(a => a.name === 'hreflang')) continue;
			const path = attr.value.slice(base.length);
			if (!en && /^(?:$|skills\/(?!downloads\/)|developers\/|changelog\/|user-guide\.html|contributing\/)/.test(path))
				attr.value = base + 'zh/' + path;
			if (en) attr.value = attr.value.replace(/#(.+)$/, (_, id) => '#' + (guideAnchors[id] ?? id));
		}
		el.childNodes?.forEach(visit);
		if (el.content) visit(el.content);
	}
	visit(doc);
	return serialize(doc);
}
