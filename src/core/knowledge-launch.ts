/**
 * @file src/core/knowledge-launch.ts
 * @description 本地命令和会话引用的边界。队列只在派发前展开经过复核的引用。
 * @module core/knowledge-launch
 */
import { sha256 } from '../utils/hash';
import { isIndexableMarkdownPath,validateVaultPath } from '../utils/path-safety';

export interface KnowledgeSource { path: string; version: string }
export interface KnowledgeCitation {
	sessionId: string;
	identity: string;
	markdown: string;
	sources: KnowledgeSource[];
	/** 报告引用只在内存中持有。单篇引用按来源逐一验证，整库报告必须复查其完整快照。 */
	checkReport?: () => Promise<boolean>;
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
			(ref.checkReport ? ref.sources.length !== 0 : !ref.sources.length || ref.sources.length > 3))) return false;
		const sources = refs.flatMap(ref => ref.sources);
		const allowed = ({path}: KnowledgeSource) => validateVaultPath(path)===path && isIndexableMarkdownPath(path) && guard.allowed(path);
		if (!sources.every(allowed) || !await guard.current()) return false;
		for (const source of sources) {
			if (!allowed(source) || await sha256(await guard.read(source.path)) !== source.version) return false;
		}
		// 空来源列表不能成为绕过校验的手段。报告还必须有存活的任务、原端点和未变更的整库快照。
		for (const ref of refs) if (ref.checkReport && !await ref.checkReport()) return false;
		return await guard.current() && sources.every(allowed) && refs.every(ref=>!ref.checkReport || !!ref.markdown);
	} catch { return false; }
}
