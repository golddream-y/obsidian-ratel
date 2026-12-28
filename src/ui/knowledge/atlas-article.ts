/**
 * @file src/ui/knowledge/atlas-article.ts
 * @description 只解析正文排版，禁止模型创建可执行内容、网络资源和跳转目标
 * @module ui/knowledge/atlas-article
 * @depends marked, ui/knowledge/atlas-view
 */
import { Lexer, Marked, Parser, TextRenderer, type Tokens } from 'marked';
import { serial, type AtlasView } from './atlas-view';
import { escape } from './report-text';

const SUMMARY_LENGTH = 160;
const marker = /\[(e\d+)\]/gu;

/** 摘出正文首段的纯文本，不将原句标识、图表或整份长文放进消息。 */
export function articleSummary(markdown: string): string {
	try {
		const blocks = Lexer.lex(markdown);
		const opening = blocks.find((b): b is Tokens.Paragraph => b.type === 'paragraph') ??
			blocks.find((b): b is Tokens.List => b.type === 'list')?.items[0]?.tokens[0] ??
			blocks.find((b): b is Tokens.Heading => b.type === 'heading');
		if (!opening || !('tokens' in opening) || !opening.tokens) return '';
		const plain = new Parser().parseInline(opening.tokens, new TextRenderer())
			.replace(marker, '').replace(/\s+/gu, ' ').trim();
		const chars = Array.from(plain);
		return chars.length > SUMMARY_LENGTH ? chars.slice(0, SUMMARY_LENGTH).join('') + '…' : plain;
	} catch {
		// 异常嵌套的 Markdown 可能超过调用栈，摘要可回退到统计结果。
		return '';
	}
}

/**
 * 用独立解析器生成离线正文，文字逐处转义，模型提供的链接与图片只保留标签文本。
 * @param view 含原句核验结果与本地锚点的报告
 * @returns 安全正文片段，解析失败时返回已转义的原文
 */
export function articleHtml({ report, refs }: AtlasView): string {
	const allowed = new Set(report.articleCitations);
	const markdown = report.article ?? '';
	const parser = new Marked({
		renderer: {
			html: ({ text }) => escape(text),
			image: ({ text }) => escape(text),
			link({ tokens }) { return this.parser.parseInline(tokens); },
			checkbox: ({ checked }) => checked ? '☑ ' : '☐ ',
			code: ({ text }) => `<pre><code>${escape(text)}</code></pre>`,
			text(token) {
				if ('tokens' in token && token.tokens) return this.parser.parseInline(token.tokens);
				// 原生 HTML 内的文本可能自带 escaped 标志，仍一律当作不可信文字。
				return escape(token.text).replace(marker, (_, id: string) => allowed.has(id) ? refs([id]) : '');
			},
		},
	});
	try {
		return parser.parse(markdown, { async: false });
	} catch {
		return '<pre>' + escape(markdown) + '</pre>';
	}
}

/**
 * 追问复用安全排版的可见正文，序号与报告一致。模型原始链接、图片地址及宿主生成的路径都不进入消息。
 * @param view 与预览共用的报告视图
 * @returns 正文纯文本及方括号内的显示编号
 */
export function articleText(view: AtlasView): string {
	const labels = new Map(view.citations.map(c => [c.id, '[' + serial(c.n) + ']']));
	const html = articleHtml({ ...view, refs: ids => ids.map(id => labels.get(id)).join('') });
	// 这里仅移除本模块生成的排版标签。模型输入的尖括号已转义，最后才还原为纯文本。
	return html.replace(/<br\s*\/?>/gu, '\n').replace(/<\/t[dh]>/gu, '\t').replace(/<[^>]*>/gu, '')
		.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'").replaceAll('&amp;', '&').trim();
}

/** 阅读栏独立于数据图宽度，支持窄屏长词和代码片段。 */
export const articleStyles = `
.prose{max-width:46rem;margin:clamp(30px,5vw,70px) auto 28px;font:clamp(16px,1.4vw,18px)/1.95 var(--ui);color:var(--body);overflow-wrap:anywhere}
.prose :is(h1,h2,h3,h4,h5,h6){color:var(--ink);font-family:var(--head);line-height:1.42;margin:1.6em 0 .65em;text-wrap:pretty;break-after:avoid}
.prose h1{font-size:clamp(30px,3vw,42px);letter-spacing:-.025em}
.prose h2{font-size:1.44em}.prose :first-child{margin-top:0}
.prose p,.prose ul,.prose ol{margin:0 0 1em}.prose strong{color:var(--ink)}
.prose li::marker{color:var(--accent)}.prose blockquote{border-left:2px solid var(--orange);padding:0 1em;margin:1em 0}
.prose pre,.prose code{white-space:pre-wrap;overflow-wrap:anywhere;font: .9em/1.6 var(--mono)}
.prose table{border-collapse:collapse;display:block;overflow-x:auto;font-size:.9em}
.prose td,.prose th{padding:6px 12px;border-bottom:1px solid var(--line);text-align:start}
.prose-note{max-width:46rem;margin:0 auto 45px;color:var(--muted);font-size:14px;line-height:1.9}
.prose-note strong{color:var(--accent)}
`;
