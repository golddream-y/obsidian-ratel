/**
 * @file src/skills/analysis-manifest.ts
 * @description 商店、加载器和本地入口共用的知识挖掘能力声明与官方身份。
 * @module skills/analysis-manifest
 */

export const KNOWLEDGE_SKILL_NAME = 'knowledge-mining';
export const KNOWLEDGE_QUESTIONS_PATH = 'references/analysis.md';
export const KNOWLEDGE_MANIFEST_BYTES = 8192;
const KNOWLEDGE_PACKAGE = '@ratel-works/obsidian-skill-knowledge-mining';

const supported = Object.freeze({ version: 1, selection: 'cross-topic', view: 'relations' } as const);
export type SkillAnalysis = typeof supported;

/** 声明必须与宿主支持的字段和值完全相同，不能携带额外的路径、额度或工具。 */
export function parseSkillAnalysis(value: unknown): SkillAnalysis | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const fields = new Map(Object.entries(value));
	const expected = Object.entries(supported);
	return fields.size === expected.length && expected.every(([key, field]) => fields.get(key) === field)
		? supported : undefined;
}

/** 仅官方渠道的指定包可申请本地入口，声明本身不赋予权限。 */
export function isKnowledgePackage(record: { channel: string; package: string }): boolean {
	return record.channel === 'official' && record.package === KNOWLEDGE_PACKAGE;
}

/** 仅返回合法且非空的 UTF-8 对照问题，安装和启动共用相同的解码规则。 */
export function knowledgeQuestions(bytes: Uint8Array | undefined): string | undefined {
	if (!bytes) return undefined;
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim() || undefined;
	} catch {
		return undefined;
	}
}
