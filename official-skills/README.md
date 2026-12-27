# 官方技能的本地测试包

在已安装项目依赖的仓库根目录执行以下命令。示例中的 `2.0.0-test.1` 仅用于模拟宿主，未确定正式兼容版本。Ratel 1.7.0 不支持知识挖掘的 `analysis` 声明。

```sh
node scripts/pack-official-skills.mjs --out .temp/official-skills --min-app-version 2.0.0-test.1
npm test -- tests/skills/official-packages
```

默认生成三份独立的 `.tgz`。只打一个包时，在打包命令末尾加上表中的技能名。

| 技能名 | 正文及资源的唯一来源 |
| --- | --- |
| `install-diary-plugins` | [内置安装说明和两个模板](../src/skills/builtin/install-diary-plugins/) |
| `diary-month-ledger` | [内置日记与月度台账](../src/skills/builtin/diary-month-ledger/) |
| `knowledge-mining` | [梳理说明](knowledge-mining/SKILL.md)和[单组对照问题](knowledge-mining/references/analysis.md) |

打包命令在临时目录生成每份包的 `package.json`，附上仓库的 [Apache-2.0 许可证](../LICENSE)，离线运行 `npm pack` 并使用商店解包器校验。它会覆盖输出目录中的同名包。输出的 SHA-512 仅对应本地文件，不能当作 npm 发布凭据。打包和测试都不更新商店清单，不发布也不安装到用户目录。

测试为每项技能建立空目录，模拟下载并验证安装后的内容。日记两项在商店清单中应当同批出现并互相推荐，可分别安装。知识挖掘不依赖日记。实际发布前还需核实最低兼容版本、注册表完整性和宿主运行结果。
