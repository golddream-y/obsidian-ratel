# Setup skills for Obsidian

For general skills, start with the [developer guide](https://golddream-y.github.io/obsidian-ratel/developers/). Follow the [packaging requirements](https://github.com/golddream-y/obsidian-ratel/blob/main/docs/contributing/publish-skill.md) before submission. Keep vault-specific configuration out of npm packages.

## 1. Files

Include `SKILL.md` with a matching directory and `name`, a trigger in `description`, `activation: auto` for the slash menu and optional `tags`. Put the procedure and confirmation checklist first. The UTF-8 body is truncated at 8 KiB. Wrap examples containing triple backticks in four tildes.

An optional sibling YAML profile describes plugin settings. Only files in `references/` are available to `read_skill_reference`.

## 2. Separate setup and daily use

A setup skill installs plugins, configures settings, creates required folders and adds missing templates. Leave daily content to a separate skill using `read_note` and `write_note`. If setup is incomplete, direct users to the setup skill. End setup with the daily command and a natural-language example.

## 3. Execution

Confirm changes, paths and translation preferences together. Once approved, complete the list, skipping existing plugins, templates and keys. Preserve existing templates. Tool permissions still apply and may prompt separately.

## 4. Tool contracts

- `install_plugin` requires a community plugin ID. Skip installed plugins and never install Ratel itself.
- `configure_plugin` supports read-only `inspect` and leaf-level `apply` under `plugins/{id}/data.json`. List new keys in `confirmedNewKeys`. Limit each call to 20 keys and paths to six segments. Avoid array indices and sensitive keys. Running plugins may overwrite changes from memory. Use the appropriate host tool when immediate changes are needed.
- Use `write_note` only for missing templates. Read language and daily note settings with `get_app_config`. Ratel supports YYYY, MM and DD substitutions. Obsidian’s core daily notes use Moment formats.
- Use `update_app_config` only for allowed Ratel settings. Reserve `apply_diary_host` for diary setup.

## 5. Host settings

Only edit allowed leaf settings for known plugins and approved core daily note fields. Keep app settings, appearance, hotkeys, themes, secrets, shell paths and user scripts out of automated edits. Confirm destinations before creating folders.

## 6. Diary paths

Daily notes follow `{folder}/{format}.md`. When missing or still set to `YYYY-MM-DD`, the host tool uses `YYYY/MM-MMMM/YYYY-MM-DD-dddd`. Keep other custom formats. Use the same localized Moment month for monthly ledgers. Confirm migration of existing flat files into monthly folders and update the format to avoid duplicates.

Store both confirmed paths together with `remember` using global scope and the pinned diary section. Check existing memory first.

## 7. Language

Use Chinese headings for zh. For en, ask about English headings and prompts in the initial confirmation. For auto, follow the current request. Preserve template code, paths, file names and existing content.

## 8. Examples

Download `install-diary-plugins` for setup and `diary-month-ledger` for daily planning and monthly reviews from the [Skill Store](https://golddream-y.github.io/obsidian-ratel/skills/). Only `ratel-config` ships with Ratel. See `src/adapters/diary-host.ts` for host writes and `plugin-profiles/calendar-week-start.yaml` for a single setting.
