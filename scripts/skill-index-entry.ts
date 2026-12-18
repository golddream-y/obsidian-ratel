/**
 * @file scripts/skill-index-entry.ts
 * @description CI 校验脚本的共享入口 — 由 esbuild 现场打包,保证与插件运行时同一套解析/解包实现
 * @module scripts/skill-index-entry
 */

export { compareSemver, isPrereleaseVersion, parseSkillIndex } from '../src/skills/store/skill-index';
export {
	SkillPackageError,
	extractAndValidateSkillPackage,
} from '../src/skills/store/skill-package';
