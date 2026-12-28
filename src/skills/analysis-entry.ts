/**
 * @file src/skills/analysis-entry.ts
 * @description 离线核对知识挖掘技能的有效来源和安装凭据。
 * @module skills/analysis-entry
 * @depends skills/skill-registry, skills/store/skill-installer
 */

import {
	KNOWLEDGE_QUESTIONS_PATH, KNOWLEDGE_SKILL_NAME, isKnowledgePackage,
	knowledgeQuestions, parseSkillAnalysis,
} from './analysis-manifest';
import type { SkillRegistry } from './skill-registry';
import type { SkillInstaller } from './store/skill-installer';
import { compareSemver, isExactSemver } from './store/skill-index';
import { hashBytes } from './store/store-state';

export { KNOWLEDGE_SKILL_NAME };
export type KnowledgeEntry =
	| { ok: true; identity: string; installIdentity: string; questions: string }
	| { ok: false; reason: 'missing' | 'disabled' | 'shadowed' | 'incompatible' | 'modified' | 'invalid' };

/**
 * 核对本地安装记录，失败只返回可供界面处理的分类。仅用于兼容旧版来源，不参与普通技能激活。
 * @param registry - 已按来源优先级合并并应用用户开关的注册表
 * @param installer - 与全局技能共用根目录的安装器
 * @param appVersion - 当前 Ratel 插件版本
 * @returns 有效入口的授权标识和对照问题，或阻止进入的原因
 */
export async function resolveKnowledgeEntry(
	registry: SkillRegistry, installer: SkillInstaller, appVersion: string,
): Promise<KnowledgeEntry> {
	const name = KNOWLEDGE_SKILL_NAME;
	try {
		const skill = registry.get(name);
		if (skill && skill.source !== 'global') return { ok: false, reason: 'shadowed' };
		if (skill && !registry.isEnabled(name)) return { ok: false, reason: 'disabled' };
		const revision = registry.getEntryRevision(name);
		const result = await installer.readVerifiedFile(name, skill?.dir, KNOWLEDGE_QUESTIONS_PATH);
		if (!result.ok) return result;

		// 关键路径:读取文件期间可能重新加载或停用，不能交出此前那次检查的授权。
		const current = registry.get(name);
		if (!current) return { ok: false, reason: 'missing' };
		if (current.source !== 'global' || current.dir !== skill?.dir) return { ok: false, reason: 'shadowed' };
		if (!registry.isEnabled(name)) return { ok: false, reason: 'disabled' };
		const { record, bytes } = result;
		const { channel, version, minAppVersion, integrity, treeHash, updatedAt } = record;
		if (revision !== registry.getEntryRevision(name) || !parseSkillAnalysis(current.manifest.analysis) ||
			!current.manifestHash || current.manifestHash !== record.files['SKILL.md'] ||
			!isKnowledgePackage(record) || Object.keys(record.scripts).length ||
			!minAppVersion || !isExactSemver(minAppVersion) || !isExactSemver(version) ||
			!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) {
			return { ok: false, reason: 'invalid' };
		}
		if (current.manifest.analysis?.version !== 2 || !isExactSemver(appVersion) || compareSemver(appVersion, minAppVersion) < 0) {
			return { ok: false, reason: 'incompatible' };
		}
		const questions = knowledgeQuestions(bytes);
		if (!questions) return { ok: false, reason: 'invalid' };
		// 本地出处只绑定已核验的安装。运行权限另含进程内的开关代次，重启不会恢复授权。
		const installation=[record.package,channel,version,minAppVersion,integrity,treeHash,updatedAt];
		const installIdentity=hashBytes(Buffer.from(JSON.stringify(installation)));
		const identity=hashBytes(Buffer.from(JSON.stringify([...installation,revision])));
		// 修复:取证和综合都需要已核验的技能正文。仅引用方法文件会丢掉技能本身的写作指导。
		return { ok: true, identity, installIdentity, questions: [current.instructions, questions].filter(Boolean).join('\n\n') };
	} catch {
		// 目录被移除、文件不可读等情况均拒绝启动，不向用户暴露路径或底层错误。
		return { ok: false, reason: 'invalid' };
	}
}
