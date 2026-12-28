/**
 * @file src/ui/knowledge/report-text.ts
 * @description HTML 报告和关系图共用的纯文本转义
 * @module ui/knowledge/report-text
 */
// 所有材料和模型文字只进入转义后的文本节点。锚点和图表由程序编号，不使用来源名。
export function escape(text: string): string {
	return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
