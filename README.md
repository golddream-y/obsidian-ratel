![Ratel — Let knowledge grow. Let creation happen. A connected note workspace, illustrated.](assets/readme/hero-en-rounded.webp)

**English** · [简体中文](README.zh-CN.md)

[![License](https://img.shields.io/github/license/golddream-y/obsidian-ratel?style=flat-square)](https://github.com/golddream-y/obsidian-ratel/blob/main/LICENSE)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.13.1%2B-7c3aed?style=flat-square)](https://obsidian.md)
[![Desktop only](https://img.shields.io/badge/platform-desktop-0ea5e9?style=flat-square)](https://obsidian.md)

**Building, using, and creating knowledge with AI**

How can what you’ve learned over the years help you solve the next problem?

Ratel is an AI assistant for Obsidian. It helps you spot recurring problems across your vault, check what worked in earlier projects, and use those lessons in your next plan. Follow citations to the original notes or turn your own review method into a skill you can use again.

Your notes stay in Markdown. Ratel builds the index locally by default. Choose DeepSeek, Ollama, or an OpenAI-compatible chat endpoint and control which notes your assistant can read or change.

[Get started](docs/user-guide.en.md#1-install-and-complete-your-first-query) · [User guide](docs/user-guide.en.md) · [Changelog](CHANGELOG.md)

Requires **Obsidian 1.13.1+**. **Desktop only.**

## Find lessons that carry across projects

> Which delivery problems kept coming up across projects? What did we try, and when did it fail?

Install the [knowledge mining skill](https://golddream-y.github.io/obsidian-ratel/skills/knowledge-mining/) and send `/knowledge-mining` in chat. Ratel uses your existing index to identify major topics and recent changes. Your model follows those leads, reads selected passages, and checks for counterexamples. Open the HTML report to verify the figures and sources.

If you use a remote chat model, its provider receives statistics and any keywords and excerpts you allow. [Scope and permissions](docs/user-guide.en.md#explore-topics-and-connections-across-the-vault)

## Turn your review method into a skill

Three project reviews might all say “test recovery after a network outage next time.” If they share a template, those three mentions tell you little about whether anyone ran the test.

Give your AI assistant the [developer guide](https://golddream-y.github.io/obsidian-ratel/api/authoring.md) and describe your review method.

> Look for similar failures in past reviews. Check the acceptance records and separate recommendations, tests performed, and actual results. Turn unverified recommendations into test cases for this release. Cite the original records.

Your assistant can draft a `SKILL.md` file from that description. You set the review criteria. With your permission, the model can search past reviews, follow backlinks to acceptance records, and add test cases to your checklist after you confirm them. Test the skill in your vault, then share its folder with your team.

## Set up a workflow you can actually use

> Set up daily notes and monthly reviews.

A daily-note workflow often needs several plugins to work together: templates create notes, a timeline displays today's plan, and a monthly ledger tracks goals. Installing the plugins still leaves folders and settings to align.

Only Ratel Config is built in. Download the diary setup and monthly review skills you need from the [official skill store](https://golddream-y.github.io/obsidian-ratel/skills/). The setup skill installs Templater, Dataview, and Day Planner, writes daily and monthly templates, and configures the core daily-note folder. The skill explains the changes and asks about your folder convention before proceeding. Existing templates are not overwritten automatically.

Once configured, you can ask:

- **“Plan today's work.”** Draft time blocks from monthly goals and yesterday's unfinished tasks.
- **“Sync today's ledger.”** Extract work records from your daily note and update monthly progress.
- **“Review this month.”** Draft a review and next month's goals from your notes and ledger.

[Set up and use the diary workflow](docs/user-guide.en.md#3-install-and-maintain-your-plugin-setup)

You can package a working setup as a **skill**: plugins, settings, templates, and instructions for ongoing use. Share the skill folder so others can run it in their own vault. [Developer center](https://golddream-y.github.io/obsidian-ratel/developers/) · [Write a scene skill](docs/contributing/scene-skill.md) · [Publish and submit a skill](docs/contributing/publish-skill.md)

## Turn accumulated notes into answers and useful documents

> Turn my notes about this project into a background document. Keep the sources, and show me a draft first.

You do not need to remember the title. Ratel searches using meaning, keywords, and link relationships, reads the relevant notes, and organizes the material into an answer or document. Citations open the original notes so you can check the conclusions.

Ask it to summarize the active note, filter by tags or properties, inspect backlinks, or open a note at a specific heading. When writing back, specify the destination and scope. Tool permissions govern the changes.

Existing notes can be edited by matching a unique passage, moved, or copied without regenerating their content.

[Find, understand, and organize notes](docs/user-guide.en.md#2-find-understand-and-organize-notes)

## Keep your working conventions and continue longer tasks

> Remember: project material belongs in Projects. Show a draft before writing a summary.

Preferences and folder conventions can become memory shared across chats. Memory is stored locally as Markdown you can inspect, edit, or delete.

For work that takes several rounds, use `/goal` to agree on completion criteria. Goals stay with the vault and can be taken over in a new chat. Paused or exhausted goals show their status. This supports ongoing work; it does not promise background execution while Obsidian is closed.

[Memory and long-running goals](docs/user-guide.en.md#5-remember-conventions-and-continue-longer-tasks)

## Get started

1. In Obsidian, open **Settings → Community plugins → Browse**, search for [**Ratel**](https://community.obsidian.md/plugins/ratel-vault), install, and enable it.
   Ratel's main plugin file is about 9.2 MiB. Obsidian Sync Standard limits a single file to 5 MB, so `main.js` is not synced; install or update through the community catalog, BRAT, or a manual copy instead.
2. In **Settings → Ratel → Chat model**, open the current row under Saved setups and select a provider and model. Enter the remote model's API key in that setup's model settings. It is automatically synced to Obsidian Keychain for encrypted storage; local Ollama usually needs no key.
3. Wait for the first index, open chat with the 🦡 ribbon icon, and ask: **“Find notes about a topic in this vault and list the sources.”**

Local embeddings need an initial download of the model and runtime assets. Open the answer's sources to verify the results before trying writing or setup tasks.

**Review tool permissions before first use. Built-in tools default to Allow, including writing, deleting notes, and changing plugins. Safe mode also permits tools set to Allow.** To require confirmation, set the relevant tools to Ask in **Settings → Ratel → Memory & permissions** and use Safe mode. [Permission details](docs/user-guide.en.md#7-control-permissions-and-data-sharing)

**Updating Ratel.** When the Ratel website lists a newer stable release, the chat header shows an up arrow and the version number. Select it to open Obsidian's **Settings → Community plugins**, then select **Check for updates**. If Obsidian offers an update for Ratel, you decide when to install it. Ratel won't install it automatically.

## Control your data and changes

- **Local storage:** indexes, chats, and memory stay on this machine. No telemetry. Embeddings are local by default; remote chat still receives the content needed for the task.
- **Model calls:** chat and its context go to your configured chat endpoint. Remote embedding or reranking, if enabled, sends the relevant text to those endpoints.
- **Release checks.** Three seconds after you first open chat, Ratel sends a GET request for the [public release list](https://golddream-y.github.io/obsidian-ratel/api/manifest.json). The check uses no model and sends no notes, chats, vault name, installed version, or device ID. A successful check resets the failure count and schedules the next check in 6 hours, even if you're up to date. Ratel retries 30 minutes after the first failure, 2 hours after the second consecutive failure, and 6 hours after each further failure. Closing all chat panes pauses checks. When you reopen chat, Ratel waits only for the time remaining. Restarting Obsidian allows a fresh check.
- **Optional connections:** local models and runtime assets are downloaded initially. Enabled MCP tools connect to their servers. Plugin installation and updates access the official catalog and the selected plugin's GitHub release. The skill store reads the published skill index from `raw.githubusercontent.com` and, only when you install or update a skill, fetches that package's metadata and tarball from `registry.npmjs.org`; there is no background refresh.
- **Recorded changes:** plugin installation, updates, removal, and configuration changes keep change records and recovery backups. Ask Ratel to inspect the history and restore a specific change.
- **Host access:** reading or importing outside files and running local commands are off by default. Enable access manually; tool permissions still apply. Danger mode skips confirmation. A tool set to Deny stays blocked.

[Full permission and privacy details](docs/user-guide.en.md#7-control-permissions-and-data-sharing)

## Extend your workflow

Configure chat, embedding, and reranking models independently. Skills store reusable instructions in Markdown, with optional references and JavaScript run in a restricted vm context (not a hard security boundary). MCP can connect external tools such as web search. Subagents can assist with retrieval, review, and organization. Attached images go to the current chat model, which must support vision.

[Use extensions](docs/user-guide.en.md#6-manage-chats-and-use-extensions) · [Product direction and capabilities not yet delivered](docs/prd/overview.md) · [Architecture](docs/architecture/overview.md) · [Repository layout](docs/contributing/project-layout.md) · [Decision records](docs/adr/README.md)

## Support and contribute

See [Troubleshooting and reference](docs/user-guide.en.md#8-troubleshooting-and-reference), or open a [GitHub issue](https://github.com/golddream-y/obsidian-ratel/issues). Sharing a scene skill you have tested helps others use Obsidian too.

Optional sponsorship: [Afdian](https://afdian.com/a/golddream) · [Ko-fi](https://ko-fi.com/golddream_y). Sponsorship does not change any feature. [Details](SPONSOR.md)

License: [Apache-2.0](LICENSE)
