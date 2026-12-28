# 官方技能打包与验证

三份独立技能的首个正式版本均为 `1.0.0`，要求 Ratel `2.0.0` 或更高版本。以下命令在仓库根目录生成本地包，供安装测试，不会发布到 npm。开发社区技能请看[打包和收录指南](../docs/contributing/publish-skill.md)。

```sh
node scripts/pack-official-skills.mjs --out .temp/official-skills --min-app-version 2.0.0
npm test -- tests/skills/official-packages
```

官网构建从同一份正文生成可解压安装的 ZIP。以下 npm 测试流程默认生成三份独立的 `.tgz`。只打一个包时，在打包命令末尾加上表中的技能名。

| 技能名 | 正文及资源的唯一来源 |
| --- | --- |
| `install-diary-plugins` | [安装说明和两个模板](install-diary-plugins/) |
| `diary-month-ledger` | [日记与月度台账](diary-month-ledger/) |
| `knowledge-mining` | [普通 Skill 的知识挖掘说明](knowledge-mining/SKILL.md)和[跨领域选读与归因核对方法](knowledge-mining/references/analysis.md) |

打包命令在临时目录生成每份包的 `package.json`，附上仓库的 [Apache-2.0 许可证](../LICENSE)，离线运行 `npm pack` 并使用商店解包器校验。它会覆盖输出目录中的同名包。输出的 SHA-512 仅对应本地文件，不能当作 npm 发布凭据。打包和测试都不更新商店清单，不发布也不安装到用户目录。

测试为每项技能建立空目录，模拟下载并验证安装后的内容。日记两项在商店清单中应当同批出现并互相推荐，可分别安装。知识挖掘不依赖日记。实际发布前还需核实最低兼容版本、注册表完整性和宿主运行结果。

## 在自己的 Skill 中使用分析工具

一个普通 `SKILL.md` 就能使用这些工具。下面的技能只核对教学材料中的实践依据。模型可以直接回复，省去生成报告的一步。

```markdown
---
name: lesson-review
description: 核对教案里的案例是否来自真实实践，检查哪些结论还需要验证。
---

用 vector_overview 请求获准范围内的统计。需要标题关键词和原文时，分别申请 words 和 excerpts。
根据主题和覆盖缺口选择材料。用 vector_cluster 取不同来源的样本，用 read_evidence 读取返回的候选编号。
逐项比对原始记录、练习要求与实际结果。留意计划和执行的区别，找一份可能推翻判断的反例。
在对话里说明哪项练习值得保留，哪些结果仍需查证。依据不足时说明限制，遵守工具权限和排除规则。
```

如需报告，模型可用 `render_report` 提交带有本轮证据编号的 Markdown 正文，并把返回的 `url` 放进回复的 Markdown 链接。详细参数参见[知识挖掘方法](knowledge-mining/references/analysis.md)，权限与用量见[架构说明](../docs/architecture/rag/vector-index.md#69-向量特征怎样帮助模型提出问题km-04未发布)。
