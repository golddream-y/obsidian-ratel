# S-SKILL-STORE 技能分发 V1 规格

> 状态：Active（实现已合入，待 1.7.0 发布）
> 关联：ADR-009（Skill 机制三源加载）、S-SKILL / S-SKILL-UX（三源加载与技能管理）、ADR-017（技能脚本沙箱与信任门）、ADR-018（生态出站与域名白名单）
> 本文只定契约与流程，不含实现代码。

## 1. 背景与现状事实

用户已确认的分发模型（本规格的直接前提）：

| 决策 | 内容 |
| --- | --- |
| 包源 | npm tarball，不自建包服务器；官方与推荐共用同一下载通道，靠索引里的 `channel` 区分 |
| 完整性 | 不新增自建签名。完整性 = npm `dist.integrity` + 索引固定版本与 sha512；不跑 `npm install` / postinstall |
| 安装位置 | `~/.ratel/skills/<name>`，由托管清单记录版本、hash、来源；不新增加载源，沿用 builtin < global < vault |
| V1 功能 | 已安装列表、检查更新、卸载、脚本授权；不做搜索、分类、评分、详情页运营 |
| 存量 | 只保留 `ratel-config` 内置并留作离线兜底；`install-diary-plugins`、`diary-month-ledger` 迁官方商店（见 §8.4） |

现有实现（下列行为是 V1 必须对齐的硬约束，改动前先读）：

| 事实 | 位置 |
| --- | --- |
| 三源按 builtin → global → vault 顺序加载，同名后者覆盖前者 | [skill-loader.ts](src/skills/skill-loader.ts#L46-L63) |
| 全局源根目录为 `~/.ratel/skills`，vault 源为 vault 相对路径 `.ratel/skills`，构造时注入、运行时不改 | [main.ts](src/main.ts#L547-L558) |
| 只扫描直接子目录且目录内必须含 `SKILL.md`；不含则整目录跳过 | [skill-fs.ts](src/adapters/skill-fs.ts#L30-L44) |
| `name` 必须匹配 `^[a-z][a-z0-9-]{0,63}$`，`description` 非空，否则整技能跳过并记 warning | [skill-loader.ts](src/skills/skill-loader.ts#L116-L149) |
| `activation` 只认 `auto` / `manual`，`always` 降级 `auto` | [skill-loader.ts](src/skills/skill-loader.ts#L157-L175) |
| `SkillSource` 只有 `builtin` / `global` / `vault` 三值 | [types.ts](src/skills/types.ts#L16) |
| 已安装列表只渲染 `registry.getAll()` 合并后的生效技能，来源决定可用操作；删除为两击确认，删后清 `settings.skillEnabled[name]` 再 reload | [SkillManageModal.ts](src/ui/skills/SkillManageModal.ts#L62-L206) |
| per-skill 开关存 `settings.skillEnabled`；全局源删除走 `rm -rf` | [settings.ts](src/settings.ts#L185-L191) |
| 脚本只允许 `scripts/` 下 `.js/.mjs/.cjs`；路径双保险；首次运行弹信任门，`trustedScripts` 记 `skillName/scriptPath`；连续失败 3 次熔断 | [run-skill-script.ts](src/tools/run-skill-script.ts#L161-L213) |
| 网络请求统一用 Obsidian `requestUrl`（现状先例：models.dev 名单拉取 + 本地文件缓存） | [model-catalog-cache.ts](src/settings/model-catalog-cache.ts#L1-L60) |
| 内置技能只写不删：`syncBuiltinSkills` 按清单写 `SKILL.md` 与同目录 profile 文件，从不删除清单里已移除的旧目录 | [builtin-writer.ts](src/skills/builtin-writer.ts#L31-L66) |
| 构建期只内联 `src/skills/builtin/**/SKILL.md` 与同目录 profile 文件，正文外的其它文件（如 `references/`）不入口令包 | [esbuild.config.mjs](esbuild.config.mjs#L173-L211) |
| 激活注入上限 8 KB：instructions 超 `8192` 字节按 UTF-8 尾部截断并加尾注 | [activate-skill.ts](src/tools/activate-skill.ts#L12-L17) |
| 两个日记技能的正文与斜杠命令同名（`/install-diary-plugins`、`/diary-month-ledger`），且互相引用 | [install-diary-plugins/SKILL.md](src/skills/builtin/install-diary-plugins/SKILL.md)、[diary-month-ledger/SKILL.md](src/skills/builtin/diary-month-ledger/SKILL.md) |
| 用户可见字符串必须进 `zh.ts` / `en.ts` 并落入 `StringKey` | [zh.ts](src/i18n/zh.ts#L1489-L1505) |

结论：商店是「安装方式」，不是第四种来源。装到全局目录后自然属于 `global` 源，加载、覆盖、开关、脚本沙箱全部复用现状，不新增加载分支。

## 2. 目标与非目标

### 2.1 目标

1. 用户能在技能管理里看到商店已发布技能、一键安装到 `~/.ratel/skills/<name>`，装完立即可用（reload 后生效）。
2. 安装可验证：包版本由索引固定，下载内容的 sha512 必须与索引 `integrity` 一致，不匹配即失败且不落盘。
3. 更新与卸载可回退：保留上一版目录与元数据，支持一键回滚；卸载清理干净（目录、清单、开关、脚本信任）。
4. 用户手改过的商店技能不会被静默覆盖；界面如实标「本地已修改」。
5. 推荐技能明确标注「未审核、未签名」，Ratel 不为其背书；安装与首次运行脚本都需用户显式确认。
6. 全流程不执行 npm 生命周期脚本，不存在 `postinstall` 路径。
7. 日记两件从内置迁到官方商店且不漏加载：重叠一个版本后由退役清单清理旧内置目录，用户手改过的目录不删。

### 2.2 非目标

- 不做包搜索、分类、评分、评论、详情页、排行榜、推荐算法。
- 不做自建包服务器、私有 registry、登录凭据、付费。
- 不做自建签名与证书链；不宣称「已验证作者身份」。
- 不做自动更新、后台轮询、静默安装。
- 只保留 `ratel-config` 内置并继续作离线兜底；`install-diary-plugins`、`diary-month-ledger` 迁官方商店（§8.4），当前没有其它内置技能需要迁移。
- 不新增加载源，不改 `SkillSource` 类型，不动 loader 合并顺序。
- 不把商店技能装进 vault（避免随库同步与跨端冲突）。
- 不做依赖解析、不做 semver 区间求解、不支持一个包多个技能。

## 3. npm 包契约

### 3.1 包与目录结构

- 一个 npm 包 = 一个技能。tarball 内必须只有 `package/` 这一层前缀（npm 规范），技能根即 `package/`。
- `package/SKILL.md` 必须存在，且是包内唯一的 `SKILL.md`（`references/` 下也不允许出现同名文件，避免加载歧义）。
- 包内不得出现第二个可加载技能：不允许除根以外任何目录含 `SKILL.md`。

### 3.2 package.json 分发字段

```json
{
  "name": "@acme/ratel-skill-daily-ledger",
  "version": "1.2.0",
  "description": "每日台账：从当天笔记汇总待办与工时",
  "license": "MIT",
  "author": { "name": "Acme" },
  "repository": { "type": "git", "url": "https://github.com/acme/skill-daily-ledger" },
  "files": ["SKILL.md", "references/", "scripts/"],
  "ratel": { "skill": "daily-ledger", "minAppVersion": "1.6.0" }
}
```

| 字段 | 要求 |
| --- | --- |
| `name` | npm 包名，允许 scope；不强制与技能名同名 |
| `version` | 必须是合法 semver，且与索引 `version` 完全一致；不一致整包拒绝 |
| `description` | 非空 |
| `license` | 必填，SPDX 标识；缺省即拒装 |
| `repository` | 必填，指向公开仓库 |
| `files` | 必须显式声明白名单，且实际打包内容必须落在 §3.3 白名单内 |
| `ratel.skill` | 技能名，必须匹配 `^[a-z][a-z0-9-]{0,63}$`，且与索引 `name` 一致 |
| `ratel.minAppVersion` | 技能要求的最低插件版本，semver；必须 ≤ 索引 `minAppVersion`，索引值更严格者优先（避免索引放宽后装到过低版本） |

禁止项（命中任一即整包拒绝，不做「修复后继续」）：

- `dependencies`、`devDependencies` 非空，`optionalDependencies`、`peerDependencies`、`bundleDependencies` 任意出现。
- `scripts` 中包含 `preinstall`、`install`、`postinstall`、`prepare`、`prepack`、`postpack` 任一。
- `bin`、`os`、`cpu`、`engines.npm` 等与安装脚本相关的执行入口。

### 3.3 文件白名单

解包后归一化为 POSIX 相对路径，仅允许：

| 路径 | 允许内容 | 说明 |
| --- | --- | --- |
| `SKILL.md` | Markdown + YAML frontmatter | 必需 |
| `README.md`、`LICENSE`、`LICENSE.md` | 文本 | 可选，不参与加载 |
| `references/**` | `.md`、`.txt` | 供 `read_skill_reference` 读取 |
| `scripts/**` | `.js`、`.mjs`、`.cjs` | 供 `run_skill_script` 执行；其余扩展名一律拒绝 |
| `assets/**` | `.png`、`.jpg`、`.jpeg`、`.svg`、`.webp` | 可选，V1 仅允许存在，不注入上下文 |
| `package.json` | 元数据 | 只用于校验，**不落盘** |
| 目录项 | — | 仅用于容纳上述文件 |

其他一律拒绝：`.yaml/.yml/.json` 配置（含插件 profile 配置）、点文件、嵌套 `node_modules`、压缩包、`.ratel` 目录。落盘不保留 tar 里的权限位，统一按常规文件/目录权限写出。

### 3.4 体积与数量上限

| 项 | 上限 | 超限行为 |
| --- | --- | --- |
| tarball 下载体积 | 5 MiB | 中止下载 |
| 解包后总字节 | 10 MiB | 中止并清理临时目录 |
| 单文件 | 2 MiB | 拒包 |
| `SKILL.md` | 64 KiB | 拒包（正文会进 system prompt） |
| `references/` 单文件 | 512 KiB | 拒包 |
| 文件数（不含目录） | 200 | 拒包 |

## 4. 索引契约

索引是一份静态 JSON，与插件一起在仓库内维护，由插件通过 `requestUrl` 读取。URL 在代码中固定为常量（见开放问题 1），不做用户可配。

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-17T00:00:00Z",
  "skills": [
    {
      "name": "daily-ledger",
      "channel": "official",
      "status": "active",
      "description": "每日台账：从当天笔记汇总待办与工时",
      "descriptionI18n": { "en": "Daily ledger: roll up todos and hours from today's notes" },
      "package": "@acme/ratel-skill-daily-ledger",
      "version": "1.2.0",
      "integrity": "sha512-…",
      "minAppVersion": "1.6.0",
      "author": { "name": "Acme", "url": "https://github.com/acme" },
      "repo": "https://github.com/acme/skill-daily-ledger",
      "license": "MIT",
      "hasScripts": true,
      "publishedAt": "2026-12-01T00:00:00Z"
    }
  ]
}
```

字段规则：

| 字段 | 规则 |
| --- | --- |
| `schemaVersion` | 固定 `1`；不认识的值 → 整份索引视为不可用（不降级猜测） |
| `name` | 技能名，正则同上，全表唯一；作为安装目录名 |
| `channel` | `official`（Ratel 维护者审核发布）/ `recommended`（第三方，未审核、未签名） |
| `status` | `active`（可装可更）/ `deprecated`（可装，界面标「已停止维护」，不再产生更新）/ `removed`（不可安装；已装标「已下架」，只保留卸载） |
| `package` | npm 包名；下载域名不取自索引，最终 URL 必须落在 `registry.npmjs.org` |
| `version` | 精确版本，禁用 `^`/`~`/`latest`/`*`；索引是版本唯一权威 |
| `integrity` | 必须是 npm `dist.integrity` 原值（`sha512-<base64>`）；只接受 sha512 |
| `minAppVersion` | 最低插件版本；高于当前插件版本 → 不可安装/不提示更新 |
| `description`、`descriptionI18n` | 展示用；`descriptionI18n.en` 缺失回落 `description` |
| `author`、`repo`、`license` | 展示与溯源，不参与校验判定 |
| `hasScripts` | 必须与包内实际是否含 `scripts/` 一致，不一致拒装 |
| `peers` | 可选，互相引用的技能名数组（如日记两件）。只用于安装确认提示与 CI 一致性校验；不做依赖解析、不自动安装、不阻止单独安装 |
| `publishedAt` | 展示用，不参与判定 |

约束：

- 索引文件 ≤ 512 KiB，条目 ≤ 200；超出视为索引不可用。
- 索引只描述「当前可安装版本」，不做历史版本列表；降级只能由维护者回改索引并重新发布。
- 官方与推荐共用一个 URL、一份文件，只以 `channel` 区分；插件不得对两者走不同下载逻辑。
- `peers` 指向的名字必须同时存在于索引且 `channel` 相同，否则整份索引判为不一致（见 §11.3）。

## 5. 安装流水线

触发：用户在商店栏点「安装」或「更新」。同一时刻只允许一个安装/更新任务（串行），其余按钮禁用。

### 5.1 步骤

1. **解析索引**：使用已加载的索引（打开商店栏时读取，内存缓存 10 分钟）。找不到条目、`status != active`、`minAppVersion` 高于当前插件版本 → 直接失败并给出原因，不发起下载。索引读取按 ADR-018 的缓存口径：成功响应写 `pluginDir` 下的磁盘缓存（记 `fetchedAt`，原子写），内存 TTL 10 分钟；网络失败时回落磁盘缓存，并在商店栏标注「缓存于 <日期>」；无缓存才判离线。
2. **目标预检**：目标目录 `~/.ratel/skills/<name>`
   - 目录存在且托管清单有条目 → 走更新分支（步骤 8 的更新路径）。
   - 目录存在但清单无条目 → 视为用户手动安装的同名全局技能，拒绝安装，提示「先移走或改名」。
   - 清单有条目但目录不存在 → 视为外部删除，先清该条目再按全新安装处理。
3. **取下载地址**：`GET https://registry.npmjs.org/<encodeURIComponent(package)>`，只读 `versions[version].dist`。要求：
   - 该版本存在，且 `dist.integrity` 与索引 `integrity` 逐字符相同（不同 → 判定索引与 npm 不一致，失败）。
   - `dist.tarball` 的 host 必须是 `registry.npmjs.org`，否则拒用。
4. **下载 tarball**：`GET dist.tarball`，`requestUrl`，超时 30 s，最多跟随 3 次重定向，响应 ≤ 5 MiB，非 200 → 失败。
5. **校验摘要**：对下载字节算 sha512（base64），与索引 `integrity` 的 base64 部分比较；不一致立即失败，临时文件删除，本地状态不变。
6. **解包到临时目录**：`~/.ratel/skills/.store/tmp/<random>/`
   - gunzip 解压上限 10 MiB，超限中止。
   - tar 逐条读取：只接受普通文件与目录；符号链接（typeflag `1`）、硬链接（`2`）、字符/块设备、FIFO 一律整包拒绝。
   - 每条路径归一化后必须：(a) 位于 `package/` 前缀下；(b) 无绝对路径、无 `..` 段、无反斜杠、无 NUL；(c) 命中 §3.3 白名单；(d) 大小与数量不超 §3.4。
   - 声明大小与实际解压字节不一致（tar 头撒谎）→ 中止。
   - 大小写冲突或同路径重复条目 → 中止。
7. **内容校验**（临时目录内）：
   - `SKILL.md` 存在，frontmatter 可解析，`name` 与索引一致且匹配正则，`description` 非空。
   - `scripts/` 是否存在的实际结果与索引 `hasScripts` 一致。
   - `package.json` 的 `version`、`ratel.skill` 与索引一致；禁止项为零。
   - 白名单外文件数为 0。
8. **原子落盘**：
   - 全新安装：`rename(tmp/<name>, ~/.ratel/skills/<name>)`。
   - 更新：先把旧目录 `rename` 到 `~/.ratel/skills/.store/prev/<name>`（已有旧 prev 先删），再把新目录 `rename` 到目标；两次 rename 在同一磁盘内完成。
9. **写托管清单**：先写 `state.json.tmp` 再 `rename` 覆盖 `state.json`（§6）。
10. **收尾**：删除临时目录；调用 `plugin.reloadSkills()`；`settings.skillEnabled` 同名条目保持不变（用户的启停选择不因更新丢失）。

### 5.2 失败回滚矩阵

| 失败点 | 本地结果 |
| --- | --- |
| 索引不可用 / 条目不存在 / 版本过低 | 不下载，无副作用 |
| registry 查询失败、版本缺失、integrity 不一致、tarball host 非法 | 不下载或丢弃响应，无副作用 |
| 下载超时/超限/非 200 | 删临时文件，无副作用 |
| 摘要不匹配 | 删临时文件，无副作用 |
| 解包或内容校验失败 | 删临时目录，未触碰目标目录 |
| 新目录 rename 失败（全新安装） | 删临时目录，目标不存在 |
| 旧目录已移入 prev、新目录 rename 失败 | 把 prev 还原回目标，清临时目录，报错 |
| state.json 写入失败 | 删除新目录、还原 prev，回到安装前状态 |
| 安装成功后 reloadSkills 抛错 | 不回滚文件（内容已校验），提示「已安装，重新扫描后生效」 |

### 5.3 离线与重复安装

- 索引读取失败：先回落磁盘缓存（标注缓存日期，可继续安装/检查更新）；无缓存才进入离线态（§10.4）。已安装列表与卸载/回滚始终可用，离线时不发任何写操作。
- 下载阶段断网：报「网络未连通，未做任何更改」，按钮恢复可点。
- 已装同版本：按钮显示「已安装」，无操作；若检测到 drift，显示「本地已修改」+「覆盖重装」。
- 本地版本高于索引版本：显示「本地较新」，提供「降级到 v<索引版本>」，二次确认文案写明会覆盖。
- 重复点击：任务进行中按钮禁用，空闲前不接受第二个任务。

## 6. 托管清单 store-state.json

位置：`~/.ratel/skills/.store/state.json`。该隐藏目录不含 `SKILL.md`，现有全局扫描会整目录跳过，不产生空技能。清单不写进 vault、不写进 `data.json`、不随插件目录清理。

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-17T02:10:00Z",
  "skills": {
    "daily-ledger": {
      "package": "@acme/ratel-skill-daily-ledger",
      "channel": "official",
      "version": "1.2.0",
      "integrity": "sha512-…",
      "installedAt": "2026-12-10T08:00:00Z",
      "updatedAt": "2026-12-17T02:10:00Z",
      "treeHash": "sha256:…",
      "files": { "SKILL.md": "sha256:…", "references/todo.md": "sha256:…" },
      "scripts": { "scripts/report.js": "sha256:…" },
      "previous": {
        "version": "1.1.0",
        "integrity": "sha512-…",
        "treeHash": "sha256:…",
        "files": { "SKILL.md": "sha256:…" },
        "savedAt": "2026-12-17T02:10:00Z"
      },
      "lastCheckedAt": "2026-12-17T02:12:00Z"
    }
  }
}
```

规则：

- `treeHash` = 对「相对路径 + `\0` + 文件 sha256」按路径字典序拼接后再取 sha256；只统计实际落盘的白名单文件，目录不计。
- `files` 是逐文件指纹，用于定位 drift 到具体文件；`scripts` 是 `files` 中 `scripts/` 子集，用于脚本信任裁决。
- `previous` 只保留一版；`previous` 的目录固定为 `.store/prev/<name>`，被下一次更新覆盖。
- 清单里不记录下载 URL、响应头、token、cookie；`lastCheckedAt` 只记时间戳。
- 写清单必须「临时文件 + rename」；解析失败（JSON 损坏）时视为清单缺失：界面把商店安装的技能降级显示为手动技能并提示清单损坏，不自动删除任何目录。

手动 global 技能与商店技能区分：

| 情形 | 判定 | 界面 |
| --- | --- | --- |
| 目录存在、清单有条目、`treeHash` 一致 | 商店托管 | 显示版本、商店徽标、更新/回滚/卸载 |
| 目录存在、清单有条目、`treeHash` 不一致 | 商店托管 + drift | 显示「本地已修改」，更新前需确认覆盖 |
| 目录存在、清单无条目 | 手动全局技能 | 沿用现状：来源 global、编辑/删除，不显示商店操作 |
| 清单有条目、目录不存在 | 外部删除 | 显示「已不在磁盘」，提供「清理清单条目」 |

## 7. 覆盖与优先级

- 优先级不变：builtin < global < vault。商店安装物在 global 层，被 vault 同名技能覆盖是既有语义，不新增例外。
- 已安装列表的数据来源调整为：`registry` 全部技能 + 托管清单中未被 `registry` 作为 `global` 生效的条目。后者两种成因分开标注：
  - 被 vault 同名覆盖 → 「已被库内同名技能覆盖」，隐藏启停开关（开关作用于生效技能，同名开关仍保留在 `settings.skillEnabled` 上不变），操作只保留「打开库内版本」与「卸载商店版」。
  - 目录被外部删除 → 「已不在磁盘」。
- 更新提示规则：被 vault 覆盖的商店技能不显示更新徽标，也不提供更新按钮；操作只保留「打开库内版本」与「卸载商店版」。
- 同名但来源手动（清单无条目）时，一律不把它算作商店技能，也不允许商店安装同名条目覆盖它（§5.1 第 2 步）。
- 内置技能同名不受影响：vault/global 均可覆盖内置，商店只写 global。

## 8. 更新、回滚与卸载

### 8.1 检查更新

- 入口：技能管理商店栏的「检查更新」按钮，手动触发；只有命中网络请求时联网（打开商店栏读取索引也算一次网络请求，界面上以「商店」分栏的加载态体现）。
- 结果写回 `lastCheckedAt` 与内存态，不自动安装。
- 判定：索引条目 `status=active`、`version` 与本地不同、`minAppVersion` 满足、本地无 drift（有 drift 时标注但允许用户选择覆盖）。
- 展示：
  - `official`：行内显示「可更新 v<版本>」徽标 + 更新按钮，这是「官方可提示更新」的唯一形态（不做弹窗、不做后台轮询）。
  - `recommended`：只显示「商店有 v<版本>（未审核、未签名）」文案 + 更新按钮，用户手动点更新后才安装。
- `status=deprecated` 不产生更新提示；`removed` 只提示「已下架」。
- 检查更新失败（网络/索引不可用）只更新失败提示，不改本地版本与清单。

### 8.2 保留上一版与回滚

- 每次更新把旧目录整体移入 `.store/prev/<name>`，旧元数据写入 `state.previous`。
- 「回滚到 v<上一版>」按钮仅在 `previous` 与 `.store/prev/<name>` 同时存在时显示。
- 回滚 = 交换目录 + 交换元数据（当前版本变成新的 `previous`，仅保留一版）。回滚同样走失败回滚矩阵：rename 失败则两边都保持原样。
- 手动修改过（drift）的当前版本在回滚时直接丢弃，二次确认写明。

### 8.3 卸载

- 入口：已安装行内，与编辑/查看并列；商店技能不提供「编辑」（避免与 drift 语义冲突），只提供「在文件管理器中打开」。
- 前置检查：
  - 有 drift → 二次确认文案写明「该技能有你手动改过的内容，卸载会一并删除」。
  - 正在被会话激活 → 先 `deactivate` 再删，避免 instructions 残留在 system prompt。
- 执行顺序：删目录（`rm -rf`）→ 删 `state.skills[name]` → 删 `settings.skillEnabled[name]` → 从 `settings.trustedScripts` 删除所有 `name/` 前缀条目 → `reloadSkills()` → 提示。
- 任一步失败：目录已删但清单写失败时，保留「清理清单条目」入口；清单已删但目录删失败时，提示路径让用户手动处理，不谎报成功。
- V1 不自动备份 drift 内容（见开放问题 3）。

### 8.4 内置迁移与退役

两个日记技能迁到官方商店，`ratel-config` 继续内置。名字、斜杠命令、frontmatter `name` 一律不变；两个技能互相引用（`install-diary-plugins` 把晨间/收尾/月末交给 `diary-month-ledger`，`diary-month-ledger` 把安装交回 `/install-diary-plugins`），**必须同批迁移**，不允许只迁一个。

**包与版本**

| 技能 | npm 包（最终名） | channel | 版本（beta 快照） | scripts |
| --- | --- | --- | --- | --- |
| `install-diary-plugins` | `@ratel-works/obsidian-skill-install-diary-plugins` | official | `1.0.0-beta.1` | 无 |
| `diary-month-ledger` | `@ratel-works/obsidian-skill-diary-month-ledger` | official | `1.0.0-beta.1` | 无 |

两个索引条目互填 `peers`，`hasScripts: false`；`minAppVersion` 填首个带商店的插件版本。

**正文改造（只改 `install-diary-plugins`）**

- 当前 `SKILL.md` 为 8,186 B，instructions 已贴着 8 KB 激活上限（超限会被尾部截断，流程末尾直接消失）。改造后正文只留流程与读取指引，日/月两个模板正文移到 `references/daily-note-template.md`、`references/month-note-template.md`，正文改成「模板见 `references/…`，需要时用 `read_skill_reference` 读取」。
- 删掉正文里「不要调用 `read_skill_reference`」这类与新结构矛盾的句子；模板路径、替换规则、编码约定保持原意。
- `diary-month-ledger` 正文不动（5.4 KB，本来就没有 `references/`），其「安装是 `install-diary-plugins` 的事」表述继续成立。
- 验收口径：改造后 `install-diary-plugins` 的 instructions ≤ 8 KB（不再触发截断），两个模板都能通过 `read_skill_reference` 读到原文。

**重叠与退役时间线**

| 版本 | 内置 | 商店 | 用户可见 |
| --- | --- | --- | --- |
| N（首个带商店的版本） | 两个旧技能仍在 `src/skills/builtin/`，照旧落盘 | 两个官方包 `1.0.0` 已在索引 | 已安装列表出现同名「内置旧版」，商店栏出现两个日记条目；装商店版后 global 覆盖 builtin，同名 `settings.skillEnabled` 直接继承，无迁移动作 |
| N+1（下一个版本） | 从 `src/skills/builtin/` 移除两个目录，构建期清单只剩 `ratel-config` | 索引不变 | 启动时执行退役清理；已装商店版的不受影响，未装的用户失去内置版（N 阶段必须提前提示） |

- 重叠期是「一个版本」，不跨多个版本：N 发版即开始，N+1 发版即清理。
- 重叠期 UI 与 Release notes 必须写明「日记两件已迁到官方商店，下一版移除内置版」，并在内置旧版行提供安装按钮。
- 界面判定口径：`registry` 中来源为 `builtin` 且索引里存在同名 official 条目 → 标「内置旧版」；清理例程返回 `{ removed, retained: [{ name, reason }] }`，`retained` 即「待清理」，由 `main` 持有供 Modal 读取，不落盘。
- 不允许跳过重叠直接删内置：老用户升级到 N+1 会同时失去内置版与生效技能。

**为什么不能只删 builtin 文件**

`src/skills/builtin/` 删掉目录只影响构建期清单；`syncBuiltinSkills` 只增不删（[builtin-writer.ts](src/skills/builtin-writer.ts#L31-L66)），上一版已写到 `<pluginDir>/skills/<name>/SKILL.md` 的旧目录会继续被 builtin 源扫描加载——用户在已安装列表里仍会看到一个已迁移的 builtin 技能。因此退役必须由**退役清单 + 启动清理**完成，且清理后该条目才会从列表消失。

**退役清单**

```text
BUILTIN_SKILL_RETIRED = [
  { name: "install-diary-plugins", lastBuiltinVersion: "<N 的版本号>", expectedBodySha256: "<规范化内容的 sha256>" },
  { name: "diary-month-ledger",    lastBuiltinVersion: "<N 的版本号>", expectedBodySha256: "<同上的 sha256>" }
]
```

- 比对对象是**去掉 `version` 后的规范化内容**：用 gray-matter 解析磁盘 `SKILL.md`，删除 frontmatter 的 `version`，重建文本后算 sha256；快照文件走同一函数。正文或其它 frontmatter 字段有任何改动都视为用户改写。
- 不能按落盘全文比对：内置写出会强制写入当前插件版本（[builtin-writer.ts](src/skills/builtin-writer.ts#L102-L109)），跳过 N 直接升级（如 1.5 → 1.7）时 `version` 不同，全文 hash 永远不匹配，清理会永久失败。
- 清单是代码常量 + 最后内置版快照文件；单测用快照重新计算并断言与常量一致，防止手抄漂移。
- 清单随 N+1 一起发布；发版后不再改动，下一轮迁移另起条目。

**清理执行顺序**（同一次 `onload`，必须在 `reloadSkills()` 之前）

1. 遍历退役清单；`<pluginDir>/skills/<name>` 不存在 → 跳过。
2. 检查目录内容：必须**只有** `SKILL.md`。存在其它文件（profile、用户新增、临时文件）→ 不删，标「待清理（有本地改动）」。
3. 读 `SKILL.md`，按「去掉 `version` 后重建」算 sha256，与 `expectedBodySha256` 比较；不一致（用户手改）→ 不删，标「待清理（有本地改动）」。
4. 一致 → 删除整个目录；删除失败 → 标「待清理（删除失败）」，下次启动重试。
5. 之后照常 `syncBuiltinSkills`（清单只剩 `ratel-config`）→ `reloadSkills()`。
6. 日志只记技能名与结果，不打印全文；「待清理」不阻断启动、不自动降级删除。

**与其它机制的关系**

- 清理只动 `<pluginDir>/skills/`，不碰 `~/.ratel/skills/` 与 vault；商店版与内置版同名不冲突，清理后商店版继续生效。
- 退役目录有本地改动时长期保留，仍以 builtin 源参与合并（vault/global 同名仍可覆盖）；界面持续标「待清理」，不会偷偷删。
- `settings.skillEnabled`、`trustedScripts` 按名字记录，迁移不改名，无需迁移数据。

## 9. 安全边界

| 边界 | 约束 |
| --- | --- |
| 路径穿越 | 解包前归一化，拒绝绝对路径、`..`、反斜杠、NUL、Windows 保留名；落盘前二次校验 resolve 后仍在目标根内 |
| 软链/硬链 | tar typeflag 为链接或特殊设备直接整包拒绝，不尝试「忽略后继续」 |
| 文件白名单 | §3.3 之外的文件一律拒包；不做逐文件过滤后安装 |
| 大小上限 | §3.4 全部在解包过程中边读边判，不等解包完成 |
| 安装脚本 | 不执行 npm 生命周期脚本；CI 与运行时双重拒绝含安装脚本的包 |
| 脚本执行 | 沿用 ADR-017：只允许 `scripts/` 下 `.js/.mjs/.cjs`，vm 沙箱，无网络无外部模块，首次运行信任门三态 |
| 脚本信任 | 安装/更新后，`scripts` 指纹发生变化的脚本从 `settings.trustedScripts` 移除（`name/scriptPath` 前缀匹配），必须重新授权；新增脚本天然未受信 |
| 配置注入 | 商店技能不得携带插件 profile 配置（`.yaml/.yml/.json`），避免安装即改插件配置 |
| 密钥 | V1 只用公开 registry，无 token；`state.json`、日志、Notice 均不记录凭据、URL 查询串、响应体 |
| 网络边界 | 新增出站主机 `registry.npmjs.org`（ADR-018 域名白名单之外），只经 `requestUrl`；无后台刷新，仅用户打开商店栏或点检查更新时出站。须同步 README 隐私表并修订 ADR-018 或新开 ADR，不得只在代码里加域名 |
| 失败关闭 | 索引 schema 不认识、完整性校验失败、内容校验失败均停止安装，不猜测、不降级安装 |

## 10. V1 界面

### 10.1 管理 Modal 结构

入口沿用状态抽屉的「技能」按钮与现有 `SkillManageModal`（不新增二级 Modal）。布局为**单列 + Tab**，默认「已安装」：

```text
技能
共 N 个生效技能 · 优先级 个人 > 官方/推荐 · 内置兜底 ratel-config
────────────────────────────────────────────────────────────
[已安装  N]   [商店]
────────────────────────────────────────────────────────────
名称 [来源徽章] [可更新 vX] [未审核 · 未签名]           [开关] [更新] [卸载]
描述（manifest.description / 索引 description）
vX · 激活：自动/仅手动 · 使用 N 次 · N 个脚本 · 来源路径 · [查看全文]
────────────────────────────────────────────────────────────
技能目录：~/.ratel/skills · 库内 .ratel/skills · 内置只读   [检查更新] [重新扫描]
```

- 「已安装」Tab：来源、版本、商店徽标（仅商店安装项）、覆盖/缺失/drift 标注、激活模式、使用次数、开关、查看全文、更新、回滚、卸载。Tab 数字 = `skillRegistry.getAll().length`（含禁用项与内置旧版）；「清单孤儿」与「待清理」单独分区，不计入数字。
- 「商店」Tab：按官方/推荐分区；条目名称、channel 徽标（「官方」/「推荐 · 未审核、未签名」）、版本、描述、`status` 徽标（已停止维护/已下架）、安装状态按钮（安装/已安装/更新/不可用及原因）。错误态区分索引 404/未发布、网络不可达与超时，均保留「看已安装 / 重试加载商店」。
- 底栏固定不随列表滚动，两屏都在：左侧技能目录提示，右侧「检查更新 / 重新扫描」。
- 已安装项的脚本授权：展开区列出 `scripts/` 文件与授权状态（已授权/未授权），提供「撤销授权」按钮（仅从 `settings.trustedScripts` 删除，不删文件）。
- 官方栏初始内容就是索引里的两个日记条目（`install-diary-plugins`、`diary-month-ledger`，均 official，版本 `1.0.0` 或首发预发布 `1.0.0-beta.1`），按索引顺序展示；预发布版本在商店与安装确认里标「测试版」。
- 不伪造体积、脚本清单或加载警告：索引/视图拿不到的数据不显示。
- 不做：搜索框、分类筛选、评分、详情页、截图、README 渲染。

### 10.2 信息与操作矩阵

| 场景 | 展示 | 可操作 |
| --- | --- | --- |
| 商店托管、无更新 | 版本 + 来源 global + 商店徽标 | 开关、查看全文、检查更新、卸载、打开目录 |
| 商店托管、官方有更新 | 「可更新 vX」徽标 | 更新、卸载、回滚（若有 previous） |
| 商店托管、推荐有更新 | 「商店有 vX（未审核、未签名）」 | 更新、卸载 |
| 商店托管、drift | 「本地已修改」 | 覆盖重装、卸载（带确认）、打开目录 |
| 被 vault 覆盖 | 「已被库内同名技能覆盖」 | 打开库内版本、卸载商店版（隐藏开关、不显示更新） |
| 目录被外部删除 | 「已不在磁盘」 | 清理清单条目 |
| 手动 global 技能 | 沿用现状 | 编辑、删除、开关、查看全文 |
| 内置技能 | 沿用现状（只读） | 开关、查看全文 |
| 内置旧版（N 阶段，已迁商店） | 「内置旧版 · 已迁移到商店，下一版移除」+ 官方版本号 | 安装官方版、开关、查看全文 |
| 待清理（退役目录有本地改动或删除失败） | 「待清理 · 检测到本地改动」 | 打开目录、手动删除；文案说明不会自动清理 |
| vault 技能 | 沿用现状 | 编辑、删除、开关、查看全文 |

### 10.3 安装确认

点安装后弹确认，内容包含：技能名、channel、版本、npm 包名、仓库地址、license、「含 N 个脚本，首次运行需授权」（`hasScripts` 时）、「推荐技能未审核、未签名，Ratel 不背书」（`recommended` 时）、「该技能与 <peers> 互相引用，建议一并安装」（`peers` 命中未安装条目时，不阻止单独安装）。版本为预发布（如 `1.0.0-beta.1`）时追加「测试版」提示。确认按钮为「安装」。

### 10.4 状态与空态

| 状态 | 表现 |
| --- | --- |
| 商店加载中 | 商店 Tab 显示「正在读取技能索引…」，安装按钮禁用；已安装 Tab 仍可切换 |
| 索引为空 | 「商店暂无可安装技能」+ 说明索引只收录审核通过的技能 |
| 离线/索引读取失败 | 有磁盘缓存：正常展示并标「缓存于 <日期>」；无缓存按原因分开：索引 404/未发布、网络不可达、读取超时。均保留「看已安装 / 重试加载商店」，已安装 Tab 完全可用，不把失败说成「商店暂无可安装技能」 |
| 检查更新失败 | 顶部错误横幅说明原因；底栏「检查更新」保持可点，可直接重试 |
| 安装中 | 该行按钮「安装中…」并禁用，其余安装/更新按钮禁用 |
| 安装失败 | 行内错误文案（原因分类：网络、完整性、内容不合规、同名占用、清单写入）+ 「重试」；不弹独立错误窗 |
| 已安装且同版本 | 按钮「已安装」禁用 |
| `minAppVersion` 不满足 | 按钮「需要 Ratel ≥ x.y.z」禁用 |
| `removed` | 按钮「已下架」禁用；已安装行显示同文案 |
| `deprecated` | 「已停止维护」徽标，仍可安装 |

所有新增文案必须同时进 `zh.ts` 与 `en.ts`，并落入 `StringKey`；界面不得出现英文硬编码或拼接句。

## 11. 提交流程与 CI

### 11.1 Issue 模板

`.github/ISSUE_TEMPLATE/skill-submission.yml`，字段：

- 技能名（kebab-case）、一句话描述、中文/英文描述（可选）
- npm 包名、精确版本、`dist.integrity`
- 公开仓库地址、license
- 申请的 channel（official / recommended）与理由
- 是否含 `scripts/`，脚本用途说明
- 作者声明：无安装脚本、无依赖、内容不含密钥与私人数据

### 11.2 PR 模板与人工审核

`.github/pull_request_template.md` 增加技能提交分支检查项：

- 只修改索引文件与必要的说明，不改插件源码
- 索引条目字段齐全、`version` 与 npm 一致、`integrity` 与 `dist.integrity` 一致
- 已确认包内无安装脚本、无依赖、无第二技能
- `channel` 由维护者最终确认（提交者只能申请）

### 11.3 CI 校验（工作流 `skill-index.yml`）

在现有 lint / index-reliability / release 之外新增一条，触发条件：改动索引文件或 `scripts/validate-skill-index.mjs`。

校验项：

1. JSON 可解析，`schemaVersion` 受支持，条目数 ≤ 200，文件 ≤ 512 KiB。
2. 字段齐备与类型正确；`name` 唯一且匹配正则；`version` 为精确 semver；`integrity` 以 `sha512-` 开头。
3. `channel` ∈ {official, recommended}，`status` ∈ {active, deprecated, removed}。
4. 对每个条目：npm 上该包该版本存在；`dist.integrity` 与索引一致；`dist.tarball` host 为 `registry.npmjs.org`。
5. 下载 tarball 并用与运行时同一套解包/白名单/体积/内容校验（共享模块，CI 与插件不能两套实现）。
6. `SKILL.md` frontmatter 名称与索引一致；`package.json` 的 `ratel.skill`、`version` 一致；无安装脚本、无依赖。
7. `repo` 为可访问的公开仓库；`license` 非空。
8. 同一 `package` 不得被两个 `name` 引用。
9. `peers` 引用的条目必须存在且 `channel` 相同；日记两件（`install-diary-plugins`、`diary-month-ledger`）必须同时存在、同为 official，版本不低于首发预发布 `1.0.0-beta.1`，缺一即失败。索引为空时发布校验必须失败（仅迁移期可显式 `--allow-empty` 放行）。
10. 两个日记包的 instructions 均 ≤ 8 KB；`install-diary-plugins` 的 `references/` 内必须有两个模板文件。

校验脚本失败时 PR 阻塞；不允许「先合并后补」。

## 12. 验收标准

均可被单测或 Sandbox 手工验证，逐条给证据。

单元测试（vitest，新增模块级）：

1. 索引解析：缺字段、`schemaVersion` 未知、`version` 带 `^`、`integrity` 非 sha512、`name` 非法 → 全部判为不可用/该条目不可安装，且不发起下载。
2. 完整性：篡改字节后 sha512 不匹配 → 失败，目标目录不存在，`state.json` 无新增条目。
3. 解包安全：含 `../evil`、绝对路径、符号链接、硬链接、`.yaml`、`scripts/x.py`、大小超限、文件数超限、重复路径、声明大小与实际不符的 tar 头 → 逐一拒包并清理临时目录。
4. 包契约：`dependencies` 非空、含 `postinstall`、`version` 与索引不一致、`hasScripts` 与内容不一致、包内两个 `SKILL.md` → 拒包。
5. 原子落盘：mock rename 在「旧目录已移入 prev、新目录 rename」处失败 → 旧版本完整还原，`state.json` 保持旧值。
6. 清单：写 `state.json` 失败 → 目录与元数据恢复到安装前；`state.json` 损坏 → 商店项降级为手动且不删目录。
7. drift：安装后改 `SKILL.md` → `treeHash` 不一致；改 `scripts/report.js` → 该脚本信任被移除，其他脚本不受影响。
8. 卸载：目录、清单、`skillEnabled`、`trustedScripts` 四类残留均为零。
9. 覆盖展示：vault 存在同名技能时，左栏该商店项仍出现且标「已被库内同名技能覆盖」，点更新后 `registry` 生效来源仍为 `vault`。
10. 上一版：更新后 `previous` 指向旧版本，回滚后版本与 `treeHash` 与更新前一致，`previous` 变成新版本。
11. 手动同名占用：`~/.ratel/skills/<name>` 存在但清单无条目时安装被拒，目录内容未被改动。
12. 离线性：索引读取失败且有磁盘缓存 → 展示缓存内容并标缓存日期，可安装；无缓存 → 离线态；两种情况卸载/回滚均可用，无写操作。

Sandbox 手工验证（`obsidian-vault-preview` 流程）：

13. 安装一个官方测试技能 → 出现在左栏、来源 global、开关可用；重启 Obsidian 后仍在且版本正确。
14. 安装一个含脚本的推荐技能 → 确认弹窗含「未审核、未签名」与脚本数量；首次运行弹信任窗；「撤销授权」后再次运行重新弹窗。
15. 更新一次 → 有「回滚」；回滚后版本回落；再次更新的失败注入（断网）不破坏现有安装。
16. 卸载 → 目录消失、重启后不再出现，`settings.skillEnabled` 与 `trustedScripts` 中无残留（检查 `data.json`）。
17. 退役清理：目录仅含 `SKILL.md` 且规范化 hash 匹配 → 目录被删；用户改过 `SKILL.md` 或目录多出文件 → 保留并标「待清理（有本地改动）」；删除失败 → 下次启动重试；从 N-2 版本直接升级（`version` 字段不同、正文相同）仍能匹配并清理。
18. 不重复加载：清理完成后 `reloadSkills()` 结果里不再有该 builtin 条目；未清理（有本地改动）时仍以 builtin 来源加载，且 vault/global 同名可覆盖。
19. 迁移包内容：`install-diary-plugins` 1.0.0 的 instructions ≤ 8 KB、两个模板经 `read_skill_reference` 可读；`diary-month-ledger` 1.0.0 正文与迁移前内置版一致（5.4 KB，未改）。
20. 重叠期：N 版本同时存在内置旧版与商店 1.0.0，生效来源为 global；卸载商店版后回落内置旧版；升级到 N+1 后 builtin 目录被清理、商店版继续生效。
21. 命名与命令：迁移前后 `name` 与 `/install-diary-plugins`、`/diary-month-ledger` 命令不变，两技能互相引用仍能解析到对方。

发布的交付边界不变：仍只交付 `main.js`、`manifest.json`、`styles.css`，索引文件与 CI 脚本不进发布产物。

## 13. 影响面与实施顺序

新增（建议按此顺序实施，可分批提交；阶段 2 必须等官方包与索引先上线）：

| 顺序 | 阶段 | 文件/模块 | 内容 |
| --- | --- | --- | --- |
| 1 | 商店 V1 | `src/skills/store/skill-index.ts` | 索引类型、解析校验与抓取缓存（`requestUrl` 注入，磁盘缓存原子写） |
| 2 | 商店 V1 | `src/skills/store/skill-package.ts` | tar/gzip 解包 + 白名单 + 体积内容校验（纯逻辑，可被 CI 复用） |
| 3 | 商店 V1 | `src/skills/store/store-state.ts` | 清单读写、treeHash、drift 判定 |
| 4 | 商店 V1 | `src/skills/store/skill-installer.ts` | 流水线编排；`requestUrl` 与根目录均注入，便于单测 |
| 5 | 商店 V1 | `src/ui/skills/SkillManageModal.ts` | 两栏布局、状态与操作、安装确认 |
| 6 | 商店 V1 | `src/i18n/zh.ts`、`src/i18n/en.ts`、`src/i18n/types.ts` | 新增文案 key（含「内置旧版」「待清理」） |
| 7 | 商店 V1 | `docs/skill-index.json`、`.github/workflows/skill-index.yml`、`scripts/validate-skill-index.mjs`、Issue/PR 模板 | 索引与门禁；索引先登记两个日记包 |
| 8 | 商店 V1 | `docs/user-guide.md`、`docs/user-guide.en.md` | 技能商店、网络边界、日记迁移说明 |
| 9 | 迁移 A（版本 N 前，仓库外） | 两个 npm 包仓库 | 按 §8.4 改造 `install-diary-plugins`（模板进 `references/`、正文压到 8 KB 内）、`diary-month-ledger` 原样，发 `1.0.0` 并过 CI |
| 10 | 迁移 A（版本 N） | 索引条目 | 两个 official 条目上线，`peers` 互填；内置两件保持不动，界面标「内置旧版」 |
| 11 | 迁移 B（版本 N+1） | `src/skills/builtin-retired.ts`、`src/skills/builtin-retired/<name>.SKILL.md` | 退役清单常量（去 `version` 的规范化 hash）+ 最后内置版快照；单测按快照复算并断言 |
| 12 | 迁移 B（版本 N+1） | `src/skills/builtin-retirement.ts` + `main.ts` 接线 | 清理例程（只删「仅含 SKILL.md 且 hash 匹配」的目录），在 `reloadSkills()` 前执行；同期删除 `src/skills/builtin/` 下两个目录 |
| 13 | 迁移 B（版本 N+1） | 测试与文档 | 退役清理用例、重复加载回归、Release notes 写明内置版移除 |

只读/预计不改：`src/skills/skill-loader.ts`、`src/skills/skill-registry.ts`、`src/adapters/skill-fs.ts`、`src/ports/skill-port.ts`、`src/tools/run-skill-script.ts`、`src/skills/builtin-writer.ts`（退役清理是新增例程，不改写入语义）。若发现必须改动其中之一，先回到本规格调整并说明理由。

其他影响：

- `main.ts` 只增加商店模块装配、退役清理调用与 Modal 依赖注入，不承载业务判断。
- `settings.ts` 不新增字段（`skillEnabled` / `trustedScripts` 复用）；若确需新增，须单独说明迁移与默认值。
- 产物体积：解包器与索引逻辑预计 < 100 KiB（压缩前）；阶段 2 移除两个内置正文后内联文本减少约 13 KB，净增仍在 9.2 MiB 量级内。若选择引入第三方 tar 解析库，需在评审记录里写明增量。
- 文档：需同步用户手册中「安装自己的技能」与日记相关段落，明确商店与手动两种途径、迁移时间线、网络外发与「未审核」含义。
- 若本规格后续移入 `docs/superpowers/specs/`，须在 [STATUS.md](docs/superpowers/STATUS.md) 登记并按项目管理 Skill 走后续 plan。

## 14. 开放问题

| # | 问题 | 默认建议 |
| --- | --- | --- |
| 1 | 索引文件托管在哪里、多久刷新 | 放在本仓库 `docs/skill-index.json`，插件从 `raw.githubusercontent.com` 读取，URL 写死常量；内存缓存 10 分钟，磁盘缓存记 `fetchedAt` 供离线回落，不做后台轮询 |
| 2 | 安装确认是否需要预览 SKILL.md 全文 | 不预览。只给描述、文件清单、脚本数量与来源链接；全文留给安装后的「查看全文」，避免确认框变成审核门槛的假象 |
| 3 | 卸载带 drift 的技能是否自动备份 | 不备份。仅用二次确认写明「会一并删除你的改动」；需要保留的用户可先用「打开目录」自行复制 |
| 4 | 推荐技能的 npm 发布者身份如何核对 | 只做三项人工核对：npm 包 `repository` 与提交仓库一致、仓库为公开且非空、发布历史无异常；不做域名验证、不做签名，界面统一标「未审核、未签名」 |
| 5 | 商店技能是否允许携带插件 profile 配置（纪要里的 `.yaml` 配置） | V1 禁止。配置注入等价于安装即改插件行为，超出「一个技能一份说明 + 参考资料 + 脚本」的边界；需要时另立规格 |
| 6 | 内置迁移是否保留一个版本的重叠（内置旧版 + 商店官方包同存） | 保留。N 版本双份共存、global 覆盖 builtin，N+1 再按退役清单清理；不保留会让未安装的用户在两个版本之间直接失去日记技能 |

## 15. 参考

- [Skill 机制 ADR](docs/adr/2026-07-06-skill-mechanism.md)
- [ADR-018 生态出站](docs/adr/2026-09-18-ecosystem-outbound.md)（域名白名单、无后台刷新、缓存与失败文案的既有口径）
- [技能管理 UX 归档](docs/superpowers/archive/S-SKILL-UX/2026-08-17-skill-ux-v2.md)
- [ADR-017 Skill 脚本沙箱](docs/adr/2026-08-19-skill-script-sandbox-worker-vm.md)（实现细节见 [run-skill-script.ts](src/tools/run-skill-script.ts)）
- [内置技能写出](src/skills/builtin-writer.ts)（只增不删，退役清理的对照实现）
- [激活注入上限](src/tools/activate-skill.ts#L12-L17)（8 KB 截断）
- [用户手册：使用和管理 Skill](docs/user-guide.md#L185-L193)
