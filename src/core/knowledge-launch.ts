/**
 * @file src/core/knowledge-launch.ts
 * @description 本地命令和会话引用的边界。队列只在派发前展开经过复核的引用。
 * @module core/knowledge-launch
 */
import { KNOWLEDGE_SKILL_NAME } from '../skills/analysis-manifest';
import { sha256 } from '../utils/hash';
import { isIndexableMarkdownPath } from '../utils/path-safety';

export interface KnowledgeSource { path: string; version: string }
export interface KnowledgeCitation {
	sessionId: string;
	identity: string;
	markdown: string;
	sources: KnowledgeSource[];
}

/** 精确匹配独立命令，带参数的草稿禁止静默发送。 */
export function knowledgeCommand(text: string, hasExtras: boolean): 'open' | 'choose' | undefined {
	const [command, rest] = text.trim().split(/\s+/, 2);
	if (command?.toLowerCase() !== '/' + KNOWLEDGE_SKILL_NAME) return;
	return rest || hasExtras ? 'choose' : 'open';
}

interface CitationGuard {
	identity: string;
	current(): Promise<boolean>;
	read(path: string): Promise<string>;
	allowed(path: string): boolean;
}

/** 无法读取、来源越界或复查期间授权变化时拒绝整个待发组。 */
export async function validateCitations(
	refs: readonly KnowledgeCitation[], sessionId: string, guard: CitationGuard,
): Promise<boolean> {
	try {
		if (!refs.length || refs.some(ref => ref.sessionId !== sessionId || ref.identity !== guard.identity ||
			!ref.sources.length || ref.sources.length > 3)) return false;
		const sources = refs.flatMap(ref => ref.sources);
		const allowed = ({path}: KnowledgeSource) => isIndexableMarkdownPath(path) && guard.allowed(path);
		if (!sources.every(allowed) || !await guard.current()) return false;
		for (const source of sources) {
			if (!allowed(source) || await sha256(await guard.read(source.path)) !== source.version) return false;
		}
		return await guard.current() && sources.every(allowed);
	} catch { return false; }
}
