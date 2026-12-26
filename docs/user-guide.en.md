# Ratel User Guide

**English** · [简体中文](user-guide.md)

Start with your first search, then use Ratel to organize notes, configure plugins, run a diary workflow, and continue longer tasks. Ratel runs in desktop Obsidian and requires version 1.13.1 or later.

Complete [installation and your first query](#1-install-and-complete-your-first-query) first. If your model is already configured, choose a task:

- [Find notes and write a summary](#2-find-understand-and-organize-notes)
- [Install, configure, and restore plugins](#3-install-and-maintain-your-plugin-setup)
- [Plan today, close out work, and review the month](#4-plan-today-close-out-work-and-review-the-month)
- [Memory and long-running goals](#5-remember-conventions-and-continue-longer-tasks)
- [Chats, images, skills, and MCP](#6-manage-chats-and-use-extensions)
- [Permissions and privacy](#7-control-permissions-and-data-sharing)
- [Troubleshooting, commands, and settings](#8-troubleshooting-and-reference)

## 1. Install and complete your first query

Follow this sequence: install → configure a chat model → review permissions → wait for indexing → ask and verify sources. You do not need to organize tags or links beforehand.

### Install and configure a model

1. In Obsidian, open **Settings → Community plugins → Browse**, search for **Ratel**, install, and enable it.
   The main file is about 9.2 MiB, above Obsidian Sync Standard's 5 MB per-file limit, so `main.js` is not synced; install or update through the community catalog, BRAT, or a manual copy.
2. Open **Settings → Ratel → Chat model** and click the row marked Current under Saved setups. Choose a provider, then a model. Ollama is under On this machine; search Common providers for Volcengine or DeepSeek. For a custom endpoint, enter its API Base and model name. Use a model available from your provider or installed locally.
3. For a remote service, enter the API key in that setup's API key field. It is automatically synced to Obsidian Keychain for encrypted storage; no separate manual entry is needed. Local Ollama usually uses `http://localhost:11434/v1` without a key; start Ollama and prepare the model first.
4. Check the key status in Ratel settings. Your chosen provider charges for model usage.

In Saved setups, choose New setup; after naming it, the setup page opens directly so you can choose a provider and model and enter its key. Nothing is inherited from the previous setup. To reuse an existing setup, open it and choose Copy setup; its model, endpoint, window, and key are copied to an independent setup. Neither action switches the active setup automatically. After configuring it, choose Set as current or switch from the chat top bar.

You can also configure without a network: a new setup defaults to Custom, so you can fill in the endpoint, key, model name, and context window right away; for an existing setup opened offline, provider choice is locked and shown as offline, while the other fields stay editable and save normally. Once back online, choose the provider or model once more to realign with the provider list. Test connection on the setup page sends one minimal request to verify the endpoint, key, and model; on failure it states the reason (invalid key, unknown model, network failure, or timeout) with a troubleshooting hint. A few compatible endpoints also require an extra request header (for example `x-opencode-session` on OpenCode Go); add one "name: value" per line under Custom headers at the bottom of that setup. Official addresses are filled in automatically.

Embeddings run locally by default. First use downloads the model and WASM runtime assets, then indexes your notes. You can keep using Obsidian during this process. The strip above the chat input shows progress and explains why sending is blocked until ready. Indexing completes note by note: once a note has been verified, it is searchable while the strip says “Partially available,” without waiting for the whole vault.

### Review permissions

**Built-in tools default to Allow, including writing and deleting notes and configuring plugins. Safe mode does not ask for each operation when the tool is set to Allow.**

To review changes first, go to **Settings → Ratel → Memory & permissions → Tool permissions**. Set write, append, edit, delete, and plugin-changing tools to Ask, and keep Safe mode selected. See [permissions](#7-control-permissions-and-data-sharing) for the complete rules.

### Run your first search

Open chat using the 🦡 ribbon icon. Choose a topic you know exists in your vault and ask:

> Find my notes about project retrospectives. Briefly describe each one and list the sources. Do not change any files yet.

Click a citation or expand the source list to open the original notes. Check relevance and accuracy. Finding relevant notes and opening their sources completes your first use. If nothing matches, try words from the notes or select a known note with `@` before asking.

## 2. Find, understand, and organize notes

### Find and read

Ask by topic, or specify an active note, file, tag, or property. Use vault-relative paths. Type `@` to select a note, or right-click a Markdown file and choose **Add to Ratel**. Selecting a path does not preload the whole note into the input; the assistant reads it as needed.

| Task | Example | Check |
|---|---|---|
| Recall a topic | Which notes discuss cache invalidation? | Are the sources relevant? |
| Understand the active note | Summarize this note and list unresolved questions. | Does the original support the conclusions? |
| Inspect relationships | What links here? Which outgoing links are unresolved? | Open related notes to check. |
| Filter notes | Find notes tagged project with status draft. | Do tags and properties match? |
| Open a location | Open the second section of `Projects/Plan.md`. | Did it navigate to the right heading or block? |
| Review recent work | Which notes changed recently? | Do files and dates match? |

A citation gives you a source to inspect; it does not guarantee a correct conclusion. Verify important claims in the original. If no note is open, specify a path or use `@` instead of asking about “this note.”

### Find related notes without backlinks

To compare how you handled similar tasks across projects, open the status area in the Ratel sidebar and choose **Explore**, or run **Ratel: Explore my vault** from the command palette.

1. Choose a folder and modification dates, then select **Start exploring**. Ratel uses the existing index locally without embedding your notes again. If the index is unavailable, choose notes manually under **Sources**.
2. **Overview** shows topics and notes worth comparing. In **Discoveries**, choose **Next group** for more suggestions or **Sample practices** to read up to two passages from each of up to 64 notes locally. Exploratory pairs can span unrelated topics. You can also select one to three notes under **Sources** and choose **Compare passages**.
3. Use **Open passage** to check who did what, under which conditions, and whether the outcome actually occurred. Similar wording may describe different people's work.
4. Look for **Practice comparison** when two passages specify the order of steps. For example, “We verified the permit before scheduling” and “We checked the rollback plan after scheduling” show opposite orders. You can confirm, correct, reject, or undo each comparison locally. Ratel recognizes some descriptions of checks, backups, and pilots. Verify who was involved and what happened separately.
5. For help from a model, check the selected passages, model, and destination first. **Send for analysis** sends the selected passages to the configured model service. The passages themselves may contain names, paths, or other private information. Refresh and review the sources again if notes or permissions change.
6. Review each extract separately. For example, you can confirm that you ran a trial while correcting who proposed it. You can also reject an extract or undo a review. Confirmations and rejections return when the note content, quote and its position, action, and interpretation still match. Corrections may mention other notes, so they appear only for the same set of passages and note versions, in any order.

**Keep a discovery in the knowledge model**

Imagine a reading note about closing a book and recalling a chapter, and an interview note about answering from memory before checking the answer key. The model might suggest that the two exercises share a method. Check the quotes, differences, and any counterexamples. Without a later assessment, these passages alone cannot show whether recall improved. The model may return only extracts or no connection at all.

For a dependency, change over time, or counterexample that points the wrong way, choose **Correct**, select **Reverse direction**, check both endpoints, and enter your correction. After you confirm or correct a suggestion, open **Knowledge model** and select an action or concept to see its connections. **Review sources** opens the original passages without another model request. Ratel may read the relevant notes locally to check their versions. **Remove connection** leaves the source notes intact.

Practice reviews also apply only to the same passages and note versions. If a source changes and Ratel finds the same connection again, it asks you to review it again. Correcting or rejecting a model extract also invalidates confirmed or corrected comparisons that rely on overlapping text.

Choose **Append to selection notes** to copy a confirmed connection, a sequence, or your correction into the text box. The preview includes only your selection notes and references. You can create a Markdown note or, when you started from the sidebar, add the text to a chat draft and decide when to send it. Text you already copied stays in place if you undo a review or the evidence changes.

Individual reviews are saved in the plugin folder. Keeping a model suggestion also saves the selected connection, differences, actions or concepts, and source locations. **Remember for this selection** saves your selection notes separately. They return automatically only for matching source versions. Expand older notes to read them if their source versions are unknown. Both may sync with the vault. Model analysis excludes both. **Clear selection notes** keeps individual reviews. To remove both, choose **Clear all notes and reviews** and confirm. Caching across sessions is off by default. Enabling it stores representative vectors, headings, and paths. Clearing the analysis cache keeps the index, notes, and reviews.

### Write a document from several notes

Specify scope, output, and whether to write:

> Use notes under Projects/Example to draft the project background, key decisions, and open questions. Keep sources. Show the draft in chat without modifying files.

Check for missing material, unsupported assumptions, and irrelevant citations. Once satisfied, ask:

> Write this draft to Projects/Example/Background.md. If the file already exists, read it first and explain which sections will change.

Tool execution appears in chat; confirmation depends on permissions. Open the destination afterward and check content, links, and scope. Plugin recovery backups are not note version history. Use your own backup or versioning for ordinary note changes.

For local edits, Ratel replaces a uniquely matching passage. To move or copy a note, specify its source and destination paths. Writing tools return Chinese character and Latin word counts for checking length. AGENTS.md files in the note folder and its parent folders provide writing conventions; changing those files still requires confirmation. Patch editing can apply several changes to one note atomically; format errors identify the line and explain how to correct it. Invalid tool arguments receive corrective feedback and are not executed.

### How the index keeps up with your changes

Ratel maintains the index note by note; you do not need to rebuild it by hand:

- **Only changed notes are processed.** Unchanged notes reuse their existing results and are not embedded again; editing one note does not affect the others.
- **Unfinished content is not exposed to search.** A note you just saved is excluded from search results until its new content is fully written, so you never get stale text back; it re-enters results once that finishes.
- **Partially available.** Verified notes are searchable immediately while the rest are verified one by one in the same session. Verification happens while Obsidian is running and **does not continue after you close Obsidian**; the next launch resumes from the saved completion records without reprocessing finished notes.
- **Occasional re-verification.** If you change embedding settings (model or chunking) within one session, the plugin refuses further writes and asks you to reload the plugin and rebuild the index so old and new parameters are not mixed. Follow that prompt when it appears.

## 3. Install and maintain your plugin setup

### Set up the diary workflow

The built-in setup is for recording work time blocks in daily notes and tracking goals in a monthly ledger. Ask:

> Set up daily notes and monthly reviews.

Or type `/install-diary-plugins`. Selecting a skill puts it in the input; press Enter again to send.

Ratel explains the proposed installation and configuration and asks for a diary root folder, suggesting `Work/Diary`. Check whether the folder fits your existing vault. With an English interface, the skill asks whether to translate the Chinese template headings and prompts.

After confirmation, it installs Templater, Dataview, and Day Planner as needed, writes daily and monthly templates, aligns the core daily-note settings and plugin configuration, and remembers the locations. Existing templates are not overwritten automatically. Existing flat daily notes in the chosen root may be moved into month folders; review the proposed changes.

Check the result:

1. Templates exist and the diary directory matches your convention.
2. Create or open today's note using Obsidian's core Daily notes feature. Check the template and monthly ledger. The installation skill does not create today's note itself.
3. Add a task with start and end times under the configured work-task heading and check that Day Planner displays it. The original Chinese heading is “🧸 今天的任务记录：”; use the translated heading if you chose translation.

**After changing Day Planner's heading, fully quit and reopen Obsidian. Reloading the plugin or app alone is insufficient.** This workflow enables Dataview JS; review that setting when approving the setup.

### Manage other plugins

Describe a need or name a plugin:

> Find a community plugin for project kanban boards and explain the recommendation. Do not install it yet.

> Check Dataview's status and change only the settings I name. Preserve everything else.

Ratel can search, install, update, uninstall, and change individual configuration fields. It uses plugins in the official community catalog, not arbitrary download URLs, and does not fill in secrets. If a plugin cannot be enabled immediately, follow the reload instructions and test the actual feature.

### Inspect and restore changes

Plugin changes keep records and recovery backups. To undo a change, first ask:

> List recent plugin changes and explain what each changed.

Select a specific entry and request restoration. Restoring writes the recorded snapshot back; newer changes to that plugin may be overwritten. Expired backups cannot be restored. These snapshots do not replace a long-term backup of your vault.

Reload the app after restoration and check the plugin's version, settings, and enabled state. A diary setup includes templates, memory, and host settings as well as plugins. Restoring one plugin backup does not undo the entire setup.

## 4. Plan today, close out work, and review the month

Set up the diary environment first, or tell Ratel where your existing daily notes and monthly ledger are. Use `/diary-month-ledger` to invoke the built-in workflow explicitly, or ask for a task below.

| When | Ask | Input and output |
|---|---|---|
| Start work | Plan today's work. | Read monthly goals and yesterday's unfinished tasks; draft today's time blocks. |
| Finish work | Sync today's ledger. | Extract today's work records, append them to the monthly ledger, and update goal progress. |
| End of month | Review this month and draft next month's goals. | Summarize daily notes and the ledger; carry unfinished goals forward after confirmation. |

The skill reads relevant records, explains which files it will change, and waits for confirmation before writing. Time blocks belong under the configured work-task heading, for example `- [ ] 08:50 - 10:50 Organize project material`. You maintain the daily narrative. Closeout synchronization leaves the original detailed tasks intact.

Check dates, time blocks, goal associations, and statuses afterward. The monthly ledger tracks broad progress; daily notes retain the detail. Unfinished goals move to the next month only with your agreement.

If notes cannot be found or conventions are unclear, locate the folders and update memory first. Core daily notes may be organized into year and month folders, so checking only the root can miss today's note. Asking where today's note is only locates it; it does not create it.

You initiate these tasks. Scheduled proactive briefings, an insight inbox, and automatic knowledge maintenance have not been delivered.

## 5. Remember conventions and continue longer tasks

### Record and correct memory

> Remember: project material belongs in Projects. Keep sources in summaries and show a draft first.

Ask what conventions it remembers, change one, or ask it to forget. Open **Settings → Ratel → Memory & permissions → View memory**, or use memory management in the chat status drawer to browse, edit, and clean up entries.

Memory and automatic writing are enabled by default. Disable automatic writing in settings if you do not want it. Memory provides context; it neither replaces tool permissions nor guarantees that a model follows every instruction.

Memory is ordinary Markdown under `.ratel/memory/`: `global.md` stores general conventions, `topics/` stores topic memory, and `index.md` indexes topics. You can edit these files directly. Global injection has a size limit; important headings can include `[pinned]`. Adjust how many related topics are injected automatically in settings; 0 disables automatic topic injection.

### Create and continue a goal

Use a goal for work requiring several rounds:

> /goal Check notes under Projects/Example and fill in missing status properties. Leave existing values unchanged and list modified files when finished.

The assistant agrees completion criteria and a round limit with you before creating it. Only one unfinished goal can exist at a time. `/goal` does not support time-limit prefixes such as `30m` or `2h`.

Goals stay with the vault. The status strip shows running, paused, blocked, or round budget exhausted. In a new chat, click **Take over** to bind the goal there; the new chat does not automatically have the old chat's completion criteria.

Stopping generation and pausing a goal are separate actions. Pause, resume, abandon, or archive through the goal list in the status drawer or **Settings → Ratel → Memory & permissions → View goals**. Pausing revokes the goal's directory grant.

When rounds run out, add rounds to that goal or stop for now. The default round limit in settings affects future goals only. Check completion criteria and files before confirming completion in chat. A goal is not a scheduled task and does not keep running with Obsidian closed.

## 6. Manage chats and use extensions

### Chats and images

The title button at the top right opens history to restore, create, or delete chats. The adjacent edit button changes the title manually or requests an AI title. Switching during generation no longer interrupts it; the session keeps running in the background and you can switch back to check progress or stop it. Sending in a running session queues the message for execution in order. Stop only interrupts the current session. Closing the sidebar or restarting restores the last chat and ends background tasks.

`/new` starts a chat. `/compact` compresses context sent to the model while keeping visible chat history. Automatic compression near the context limit is enabled by default and can be disabled in Chat model settings. Save important conventions in memory and use goals to retain completion criteria for longer work.

Attach images in the input alongside text. They go to the current chat model, which must support vision; text-only models may reject them. Images are stored locally and remain visible in history after restart.

### Use and manage skills

A skill is a reusable method. Built-in skills cover diary setup, daily ledger work, and Ratel configuration. Name one in chat or select it from the `/` menu.

To install your own skill, place its folder containing `SKILL.md` under the vault's `.ratel/skills/`, or under `.ratel/skills/` in your user home directory, then reload the plugin. A vault skill takes precedence over a global skill with the same name. The Skills panel in the status drawer shows sources and supports enabling, disabling, editing, and deleting. Built-in skills are updated with the plugin and cannot be edited directly.

The Skills panel also includes a store. Its right column lists official and recommended skills from the index. Installed skills go to `.ratel/skills/` in your user home directory and share the global source with manually installed skills. Versions are pinned by the index, downloads are verified against the index sha512, and npm lifecycle scripts are never run; non-compliant packages are rejected entirely. Recommended skills are marked “unaudited, unsigned” and are not endorsed by Ratel; the first script run still asks for trust. The plugin reads the index and contacts `registry.npmjs.org` only when you open the store or choose “Check for updates”; there is no background refresh. If the network fails, a disk cache is shown with its fetch date, otherwise an offline message appears. If the managed manifest `state.json` is corrupt, the panel offers “Repair manifest”: the original file is backed up as `state.json.corrupt-<timestamp>`, then an empty manifest is written and no skill folder is deleted. After repair, store-managed skills become “manually installed”; delete their folders and reinstall to restore store management.

The two diary skills (`/install-diary-plugins`, `/diary-month-ledger`) move to the official store. During the overlap release the built-in copies remain, and an installed store version takes precedence. The next release removes the built-in copies; users who have not installed the store versions will lose those built-in skills, so install them in advance.

Skills can include text in `references/` and JavaScript in `scripts/`. Scripts run in a restricted vm context with no default network access or external module loading, and cannot access Obsidian's configuration directory. Enabling host access does not loosen this restriction. Node's vm is not a hard security boundary—only run scripts you trust. First execution asks for trust: allow and remember, allow once, or reject.

Scripts without progress time out after 30 seconds by default. Long tasks reporting progress can keep running, up to 10 minutes. Three consecutive failures block execution until trust is confirmed again. Adjust the unresponsive timeout in Advanced settings. See the [scene skill guide](contributing/scene-skill.md) for authoring details.

### Connect MCP

Open **MCP** management from the status drawer. Add an HTTP or local-command server, or import Claude / Cursor JSON configuration. Review the source, command, and data destination before enabling. Local-command servers may start processes; remote tools send parameters to their servers.

Enabled tools appear in chat and follow their individual permissions. External tools ask by default. Auto mode retains the rules for high-impact tools; Danger mode skips confirmation. To use web search, configure a server providing it. If a connection fails or no tools appear, wait for enabling to finish, then refresh to reconnect.

## 7. Control permissions and data sharing

### Tool permissions

Select a mode below the chat input or in **Settings → Ratel → Memory & permissions**. Set each tool to Allow, Ask, or Deny.

| Mode | Behavior without additional grants |
|---|---|
| Safe | Follow each tool's setting: Allow executes, Ask requests confirmation, Deny blocks. |
| Auto | Ordinary tools may execute directly. High-impact tools such as deletion, plugin changes, host access, and MCP still follow their individual settings. |
| Danger | Skip confirmation; tools set to Deny stay blocked. |

**Most built-in tools default to Allow, including writing, deletion, and plugin changes.** To review these operations each time, set them to Ask and use Safe mode. Auto mode permits ordinary writing tools even when set to Ask.

“Do not ask again in this chat” grants permission by tool name, not by a single path. Switching chats or `/new` clears it. A goal's directory grant can also reduce confirmations; pause the goal to revoke that grant. Deny always takes precedence. A skill's instruction to ask first is a workflow convention; enforced blocking depends on tool permissions. Changes to `AGENTS.md` have a separate mandatory confirmation that Allow, Danger mode, and existing grants do not bypass.

### Outside files and local commands

Host access is off by default and must be enabled manually in settings. Chat-based configuration cannot enable it. Once enabled, Ratel can list outside directories, read outside text files, import files unchanged, and run local commands. These four tools default to Ask. Safe and Auto modes process them according to individual settings and existing grants; Danger mode skips confirmation.

Absolute paths copied from your file manager can be pasted into the input but are not treated as vault notes. Read content may enter model context. Commands run with Obsidian's process privileges and can affect files or access the network; review the actual command when confirming. Turning host access off blocks these tools again.

### Storage and connections

| Activity | Storage or destination |
|---|---|
| Indexes, chats, attachments, and diagnostics | Local plugin directory. No telemetry; diagnostics exclude note bodies. |
| Memory | `.ratel/memory/` in the vault; relevant memory is included in chat context. |
| Chat model | Questions, selected note content, memory, tool results, and attachments may go to the configured endpoint. |
| Remote embeddings or reranking | When enabled, relevant note text or candidate passages go to those endpoints. |
| First local embedding setup | Model download from ModelScope; WASM runtime download from jsDelivr. |
| MCP | Connections to enabled servers and tool-call parameters; boundaries depend on the server. |
| Plugin installation and updates | Official community catalog and the selected plugin's GitHub release. |

Chat model keys entered in model settings are automatically synced to Obsidian Keychain for encrypted storage, not written to Ratel's `data.json`. The assistant does not fill them in. Local embeddings do not make remote chat offline. Local Ollama with downloaded embedding assets and no external tools can process work on this machine.

### After you turn off automatic indexing

When you turn off **Settings → Ratel → Note index → Automatic indexing**, the plugin runs in **read-only** mode: it does not scan the vault, does not embed, and does not write to the index directory (it creates no new index files and changes none of the existing ones). When you edit notes, it only remembers that those paths changed; it does not index them.

- Search uses only the **existing trusted completion records**, after checking that each candidate still exists and is not excluded.
- Results are reported with **unknown** freshness: the plugin does not claim it has verified the vault against the current content.
- When there are no trusted completion records, search is honestly closed (the index state is reported as unknown) rather than pretending the index is empty.
- Turn automatic indexing back on and the plugin verifies and updates the notes that changed.

A vault-wide blacklist has not been delivered. For material that must not reach a remote endpoint, do not rely only on the scope stated in a prompt. Choose a suitable local model or use a separate vault.

## 8. Troubleshooting and reference

### Troubleshoot by symptom

| Symptom | What to check |
|---|---|
| Cannot send | Read the reason above the input; check keys, endpoint, and indexing status. |
| First indexing never finishes | Check downloads and network, then expand the strip for progress. A progressing index may run for more than 10 minutes; 10 minutes without progress produces an error. Inspect diagnostics before clearing the index again. |
| Restarting triggers a full index again | A successfully saved index reuses unchanged notes; only notes that changed are processed again, and completed parts are unaffected. Failed or interrupted work is not complete; the next launch resumes the unfinished verification. |
| Model request fails | Verify Base, model name, key, and provider quota. For Ollama, check the process and installed model. |
| A known note is missing | Try original wording or an `@` path. Only Markdown is indexed. Run “Rebuild current index” from the command palette if needed. |
| Embedding or chunking changes have no effect | Restart Obsidian, check the index, and reload the plugin then run “Rebuild current index” if needed. |
| The strip says “Partially available” or asks to re-verify | The index is still verifying. Committed notes are searchable; unfinished notes become available shortly. |
| The strip says the index state is unknown | There are no trusted completion records (automatic indexing is off, or no index exists yet) and search is closed. Enable automatic indexing or rebuild the index in settings. |
| The strip says the index is unavailable | Run “Retry index setup” from the command palette. If it still fails, check the reason in diagnostics. |
| Indexing is stalled | Expand the strip to see the phase and run “Resume indexing” from the command palette. Do not clear the index repeatedly when there is no progress. |
| Diary template or timeline does not work | Check templates, core daily-note folders, and plugin settings. Fully quit and reopen after changing Day Planner's heading. |
| A plugin behaves incorrectly after a change | Inspect change history, restore the specific backup, reload, and test. |
| No confirmation appeared | Check Allow settings, mode, chat grants, and goal directory grants. |
| A new chat cannot continue the old goal | Take it over and check for pause, blockage, or exhausted rounds. |
| A citation does not open | Hover to check its path, verify the note still exists, and search again. |
| Adding an image breaks the request | Remove the image or switch to a vision-capable model. |
| MCP shows no tools | Wait for enabling to complete, check configuration, and refresh. |

Retries appear at the bottom of chat; Stop interrupts the wait. Expand the status strip to inspect indexing, embeddings, and context usage, and open goals, memory, skills, MCP, or feedback.

For repeated failures, inspect **Settings → Ratel → Advanced → Diagnostics**, including the previous run. Feedback can copy local diagnostics. Review environment information before posting it in an issue, and include reproduction steps and error messages.

### Index status and index commands

Expand the status strip to see progress by phase: verification counts notes; updates count blocks completed in the current round. While the block total is still being calculated, the panel shows only the completed count, without a precise percentage or rate. Once the total is known, it shows completed / total blocks. Reused blocks are excluded from the current write total. Stored, committed, and reused counts remain available in collapsed diagnostics. The diagnostics entry is hidden after a normal completion and retained when failures or index notices need attention. Failures are shown separately and prevent an all-green completion indicator. “Context 7%” at the top right is chat context usage, separate from index progress.

- **Partially available:** committed notes are searchable right away; you do not have to wait for the whole vault. Try pending notes again shortly.
- **Re-verification needed:** a note you just edited is excluded from search until its new version is committed, so stale content is not returned.
- **Stalled / stopping:** when there has been no effective progress for a while the phase shows stalled, and the task and queue are still held; stopping means the plugin is waiting for the current step to finish. Neither loses what is already committed.

Index-related commands in the command palette:

| Command | Purpose and effect |
|---|---|
| Rebuild current index | Verifies each file and updates changed notes without clearing the index first, so the current searchable version stays available. |
| Clean up inactive index generations (dangerous) | Deletes only inactive index generations to free disk space; the active index and searchable content are unaffected. Type `DELETE` to confirm. When the plugin has no writable ownership (for example another window is using the index), it refuses and changes nothing. |
| Retry index setup | Rebuilds the index runtime when the index is unavailable because setup failed; on success verification starts, on failure it states why. |
| Pause indexing / Resume indexing | Pause first cancels in-flight calls and stops scheduling while file events keep queuing; resume continues verification and, if a write is permanently stuck, resets the runtime first. |

**After changing embedding settings:** changing embedding settings (model or chunking) within one session is refused explicitly; the strip says the embedding configuration changed in this session and index writes are paused so old and new parameters are not mixed. **Reload the plugin, then rebuild the index.** Switching to another setup and restarting makes the plugin build a separate index generation for the new configuration; it switches only after verifying every file. The old generation's data is preserved, but a separate search path using the old embedding configuration is not yet implemented. Use “Clean up inactive index generations” to free space; it removes only inactive generations.

**When the index is unavailable:** a failed setup (insufficient disk space, a corrupt control record, another instance holding write ownership, and so on) does not disable the rest of the plugin. Other features keep working, the strip states the reason, and you can recover with “Retry index setup.”

### Commands and settings

| Input | Purpose |
|---|---|
| `/new` | Start a new chat. |
| `/goal objective` | Agree and create a long-running goal. |
| `/compact` | Compress model context while keeping chat history. |
| `/model` | View model configuration. |
| `/reindex` | Verify the current index file by file (without clearing it). |
| `/install-diary-plugins` | Built-in diary setup skill. |
| `/diary-month-ledger` | Built-in planning, closeout, and monthly review skill; add a task description. |

The first five are fixed commands; the last two come from enabled skills. Selecting a skill or `/goal` puts it in the input for completion and sending. Commands without arguments execute on selection. The command palette also opens chat, shows index status, pauses or resumes indexing, rebuilds the current index, cleans up inactive index generations, and retries index setup.

| Settings tab | Purpose |
|---|---|
| Chat model | Language, saved setups (provider, model, address, API key, context length, and custom headers), automatic compression. |
| Note index | Embeddings, token-based chunk size presets, automatic indexing, and reranking source and toggle. |
| Memory & permissions | Memory, diary conventions, goals, tool permissions, host access. |
| Appearance | Colors, accent, message navigation, motion, and mascot. |
| Advanced | Context length, model registry, prompt overrides, script timeout, diagnostics. |

Language can be automatic, Chinese, or English. Restart to refresh command-palette names. Dots along the message area's edge navigate to questions; the down button returns to the latest message.

### Secret storage names (troubleshooting reference)

Enter chat keys in the corresponding Saved setups row. They are automatically synced to Keychain for encrypted storage. Each setup has its own key; the storage name shown on the page is for inspection, not an entry to create again.

Embedding, reranking, and MCP keys still need to be added in Obsidian **Settings → Keychain**, using these names:

| Name | Purpose |
|---|---|
| `ratel-embed-openai-compatible` | Remote API embeddings, when enabled. |
| `ratel-rerank-bailian` | Required only for the dedicated reranking source; not needed when using the chat model. |
| `ratel-mcp-<serverId>` | Secret environment variables for a local-command MCP server; use its ID from management. |

For further help, open a [GitHub issue](https://github.com/golddream-y/obsidian-ratel/issues). For skill development, see the [contribution guide](contributing/scene-skill.md).
