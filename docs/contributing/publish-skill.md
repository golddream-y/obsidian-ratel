# 发布 Ratel Skill 并申请商店收录

自己用的 Skill 在库里验证通过就可以了。想让其他人从商店安装，作者需要公开源码、发布 npm 包，再向 Ratel 提交收录申请。**GitHub 用来查看源码和跟进申请，商店按索引中指定的版本从 npm 下载。**

```mermaid
flowchart TD
    A["把工作方法写成 SKILL.md"] --> B["在测试库里验证"]
    B --> C{"需要上架吗？"}
    C -->|仅自用| D["留在自己的库里"]
    C -->|申请上架| E["作者在 GitHub 公开源码和许可证"]
    E --> F["检查包内容，发布到公共 npm 注册表"]
    F --> G["查询校验值，提交收录 Issue"]
    G --> H{"维护者核对源码、权限和包"}
    H -->|缺材料| I["作者在原 Issue 补充"]
    I --> H
    H -->|通过| J["维护者提交商店索引 PR"]
    J --> K["CI 通过，审核并合并到 main"]
    K --> L["用户刷新商店，选择安装"]
```

## 1. 把工作方法写成 Skill

以「追问上线延期的原因」为例。把触发条件写进 `description`，把判断方法写进正文。搜索只能找到候选记录。模型还要读周报和评审纪要，核对日期，指出哪些原因尚未确认。遇到权限不足时，说明哪一步没完成。

1. 将[完整 SKILL.md 示例](../../site/reference/api/1.7.0/authoring.md#写一个-skill)保存到测试库的 `.ratel/skills/decision-check/SKILL.md`。文件开头用两行 `---` 包住 YAML，必填 `name` 和非空的 `description`。默认允许自动选择，只手动调用时加 `activation: manual`。
2. 目录名、`name` 和后面的 `ratel.skill` 用同一个技能名。名称以小写英文字母开头，只含小写英文字母、数字和短横线，最多 64 个字符，符合 `^[a-z][a-z0-9-]{0,63}$`。
3. 在 Ratel 的「技能」里重新扫描，确认已启用。在聊天里选中 `/decision-check`，用[开发者中心](https://golddream-y.github.io/obsidian-ratel/developers/)的示例笔记试问「为什么延后上线？」。核对引用能否打开原文。换成没有记录的问题，再试一次拒绝读取，检查回答有没有编造原因或绕过权限。

只用虚构材料做公开示例。使用远端模型时，查询和原文可能发给模型服务商。**仅供自用到这里就完成了。**

## 2. 公开源码，准备一个技能包

在自己的 GitHub 公开仓库放入同一份 `SKILL.md`、`package.json`、使用说明和许可证。README 写明调用示例、预期输出、所需工具，以及读取、写入和联网范围。记录对应的提交或标签，便于维护者核对。无需创建 GitHub Release。

在技能根目录新建 `package.json`。将示例里的 npm 作用域、仓库、许可证和版本替换为自己的实际值。

```json
{
  "name": "@acme/ratel-skill-decision-check",
  "version": "1.0.0",
  "description": "核对周报与评审纪要中关于上线延期的记录。",
  "license": "MIT",
  "repository": { "type": "git", "url": "git+https://github.com/acme/decision-check.git" },
  "files": ["SKILL.md"],
  "ratel": { "skill": "decision-check", "minAppVersion": "2.0.0" }
}
```

- `name` 是你有权发布的 npm 包名。包名和可选的作用域都以小写字母或数字开头，后面只用小写字母、数字、点、短横线、下划线或波浪号。申请时保留作用域。`ratel.skill` 是用户在 Ratel 里看到的技能名。
- `version` 是这次发布的包版本。`ratel.minAppVersion` 填实际验证过的最低 **Ratel 插件**版本。两者都写精确版本，不能填范围、`latest` 或 Obsidian 客户端版本。
- `description`、`repository`、`license` 和非空的 `files` 数组都要保留。许可证用对应的 SPDX 标识。需要附带材料时，在 `files` 里逐项列出目录或文件，打包后再核对清单。

### 包里能放什么

一个包只放一个技能。压缩包最多 5 MiB，解压后最多 10 MiB，最多 200 个文件。除下表另有说明，单个文件最多 2 MiB。

| 位置 | 允许内容 | 特别限制 |
| --- | --- | --- |
| 根目录 | 必须有 `SKILL.md`、`package.json`，可选 `README.md`、`LICENSE` 或 `LICENSE.md` | 只能有一份 `SKILL.md`，含 YAML 最多 64 KiB。激活时只取正文前 8 KiB，按 UTF-8 计算。必要步骤放在前面。 |
| `references/` | `.md`、`.txt` | 安装时每份最多 512 KiB。`read_skill_reference` 只能读取不超过 100 KiB 的文件，长文按主题拆开，传相对于该目录的路径。 |
| `scripts/` | `.js`、`.mjs`、`.cjs` | 申请时声明脚本用途与权限。调用 `run_skill_script` 仍须通过信任检查。 |
| `assets/` | `.png`、`.jpg`、`.jpeg`、`.svg`、`.webp` | 仅放发布所需的资源。 |

保留 npm 生成的 `package/` 前缀。禁止绝对路径、`..`、隐藏文件或目录、Windows 保留名、软硬链接、`node_modules` 和嵌套的 `SKILL.md`。不要打包整个库、`.ratel/`、私有配置、令牌或真实笔记。

**分发包禁止携带依赖和安装脚本。** 省略 `dependencies`、`devDependencies` 或留空对象。不要设置 `optionalDependencies`、`peerDependencies`、`bundleDependencies`、`bundledDependencies`、`bin`、`os`、`cpu`、`engines.npm`。禁止 `preinstall`、`install`、`postinstall`、`prepare`、`prepack`、`postpack`。即使用了 `--ignore-scripts`，包里保留这些字段也会被拒绝。

## 3. 核对文件，发布到 npm

在包含 `package.json` 的目录运行 [npm pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/)。先看预览，再生成本地包。以下命令里的文件名以自己的打包输出为准。

```sh
npm pack --dry-run --ignore-scripts
npm pack --ignore-scripts
tar -tzf acme-ratel-skill-decision-check-1.0.0.tgz
```

确认清单包含 `package/SKILL.md`、`package/package.json` 和所需材料，且只有上表允许的文件。若缺文件，检查 `files` 和忽略规则，重新打包。若有隐私信息，停止发布，检查源码仓库和包内文件。

**下一步会公开发布。** 确认有发布权限且内容可公开后，登录公共 npm 注册表，用 [npm publish](https://docs.npmjs.com/cli/v11/commands/npm-publish/) 发布刚检查过的文件。

```sh
npm login --registry=https://registry.npmjs.org/
npm publish ./acme-ratel-skill-decision-check-1.0.0.tgz --access public --ignore-scripts --registry=https://registry.npmjs.org/
```

用 [npm view](https://docs.npmjs.com/cli/v11/commands/npm-view/) 查这个**精确版本**，保存以 `sha512-` 开头的完整输出。查不到时先核对作用域、版本和公开访问权限。不要填本地文件名、下载链接或示例校验值。

```sh
npm view @acme/ratel-skill-decision-check@1.0.0 dist.integrity --registry=https://registry.npmjs.org/
```

## 4. 提交收录 Issue，跟进审核

登录 GitHub，打开 [Ratel 技能收录表单](https://github.com/golddream-y/obsidian-ratel/issues/new?template=skill-submission.yml)。标题可写 `[Skill] decision-check — 核对延期原因`。如不熟悉操作，可参考 [GitHub 创建 Issue 说明](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-an-issue)。

| 表单项 | 怎么填 |
| --- | --- |
| 技能名、简介、中文描述 | 写明触发方式、输入、输出、需要的工具、读写和联网范围。英文描述可选。 |
| npm 包名、精确版本、最低 Ratel 版本、校验值 | 依次取自 `name`、`version`、`ratel.minAppVersion` 和上一步的 `dist.integrity`。 |
| 公开仓库、许可证 | 提供能公开访问的源码地址和对应许可证。建议附上该版本的提交或标签。 |
| 申请渠道、申请理由 | 社区作者选 `recommended`，写清谁会用、示例请求和预期结果。`official` 供 Ratel 维护的技能使用。维护者决定最终渠道，社区收录不代表官方签名或安全担保。 |
| 是否含脚本、脚本用途 | 按实际包填写。有 `scripts/` 时逐个说明文件、用途、输入输出、读写和联网范围，以及用户如何确认。 |
| 作者声明 | 对照实际包逐项核对单一技能、无安装脚本、无依赖、不含私人数据和凭据，再勾选提交。 |

申请理由可以这样写。

> 项目负责人每周都要解释排期变化。输入「为什么延后上线？」，技能会搜索周报和评审纪要。若周报写了原因，评审纪要仍写着待核实，回答应引用两份记录、指出分歧，不把周报的说法当作最终结论。全程只读，不含脚本。

提交后在原 Issue 补充材料。若需修改已发布的包，递增版本后重新发布，回复新的版本和校验值。同名同版本不能覆盖。已收录技能发布更新时，使用同一表单申请更新，附原 Issue、改动和新增权限。商店只安装索引指定的版本，发布 npm 包不会自动更新商店。

## 5. 维护者核验与上架

作者到提交申请这一步就可以等待回复。维护者按[收录表单](../../.github/ISSUE_TEMPLATE/skill-submission.yml)和 [PR 检查项](../../.github/pull_request_template.md)完成以下工作。

1. 对照公开源码、复现示例和 npm 包，核对声明、脚本、许可证和数据范围。需要补充时回到原 Issue 说明差异。
2. 新建关联该 Issue 的索引 PR，只改[商店索引](../skill-index.json)和必要说明。更新 `updatedAt`，新上架条目用 `status: active`。技能名和包名各自唯一，`hasScripts` 与实包一致，索引的 `minAppVersion` 不得低于包内要求，`peers` 必须存在且同渠道。
3. 在 Ratel 仓库运行 `node scripts/validate-skill-index.mjs`。[索引检查](../../scripts/validate-skill-index.mjs)核对指定版本、公共 npm 注册表 HTTPS 下载地址、元数据和包字节的 SHA-512，并复用[插件安装校验](../../src/skills/store/skill-package.ts)。离线检查不能代替[线上 CI](../../.github/workflows/skill-index.yml)。
4. CI 通过并审核合并到 `main` 后，在 Issue 回复结果。用户刷新商店，查找技能名并选择安装。官网提供的官方 ZIP 可供手动安装，不能用来代替社区 npm 收录流程。

**当前索引迁移限制**　`--allow-empty` 只放行空索引。首个非空索引必须同时包含 `install-diary-plugins` 和 `diary-month-ledger`，均为 `official`，版本至少为 `1.0.0-beta.1`。前者还需带日记和月记模板。此项由维护者处理，社区作者无需打包这两个技能。
