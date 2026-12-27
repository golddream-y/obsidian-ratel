/**
 * @file src/skills/skill-frontmatter.ts
 * @description 统一安装校验和本地加载对技能文件头的解析方式。
 * @module skills/skill-frontmatter
 * @depends gray-matter
 */

import matter from 'gray-matter';

/** 技能文件头只读取数据。禁用脚本解析器，防止尚未核对来源时执行文件头。 */
export function parseSkillFrontmatter(raw: string): { data: Record<string, unknown>; content: string } {
	return matter(raw, {
		engines: {
			javascript: () => { throw new SyntaxError('技能文件头不支持 JavaScript'); },
		},
	});
}
