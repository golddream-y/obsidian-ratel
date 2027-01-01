# Changelog

[Full release notes and earlier releases in Chinese](https://github.com/golddream-y/obsidian-ratel/blob/main/CHANGELOG.md)

## [2.1.3] - 2027-01-01

### Added

- **Copy a model profile directly from the list.** Choose **⋯ → Copy setup** on a profile and name the copy. You can still copy a profile from its details page.

### Fixed

- **New and copied model profiles now appear when you return to the list.**
- **Fixed an issue that prevented other profiles from opening after you deleted a model profile.**

## [2.1.2] - 2026-12-29

### Added

- **New Ratel releases appear in the chat header.** When you open chat, Ratel checks its website for new releases. Select the version number to open Community plugins in Obsidian, where you can check for updates and choose when to install them.

### Changed

- **Simplified the chat header and welcome screen.** Removed the `graph-native` tagline. New chats now open with “What would you like to do with your vault today?”

### Fixed

- **Fixed overlapping chat history and model buttons in narrow sidebars.** Long chat titles and model names are shortened to keep both buttons accessible.

## [2.1.1] - 2026-12-29

### Fixed

- **Fixed inflated context estimates in long chats.** Ratel counts and sends reasoning once when a step calls several tools. When a reply ends or you reopen a chat, the status bar estimates how much context the next turn will carry over.
- **Restored automatic compression checks after replies.** If compression starts before you send a message, you can stop it and keep the unsent draft in the input box.
- **Prevented repeated tool calls when context exceeds the limit.** Each request reserves room for a reply. If required content still exceeds the limit, Ratel stops sending requests and shows the reason even when you return to a background chat.

## [2.1.0] - 2026-12-29

### Changed

- **Skills · Connectors.** Manage skills, browse the store and configure MCP servers in one panel. Update skills installed from the store directly in My skills.
- **Bilingual website.** Open the website from the status drawer or settings. The site defaults to English. Switching between English and Simplified Chinese keeps you on the same page and saves your preference.

### Fixed

- **Chat history.** Returning to a running chat now preserves previous tool calls, the step count and incoming replies.

## [2.0.0] - 2026-12-29

- The Skill developer platform lets authors combine search, editing, links, properties, memory, MCP and vault analysis in SKILL.md. The new website includes a guide, skill store, developer center and searchable release history.
- Install Knowledge Mining to explore recurring themes and connections across your vault. The model checks selected passages and produces an HTML report with a relationship graph and citations.
- Install the two diary skills separately from the store. Ratel Config remains built in. Upgrades no longer open release notes automatically.

## [1.7.0] - 2026-12-20

- Browse official and recommended skills in the new store. Check for updates to installed packages.

## [1.6.0] - 2026-12-07

- Run multiple conversations at once and switch between them while replies continue.

## [1.5.7] - 2026-11-20

- Later turns now use the summary produced by context compression. Stopping a reply no longer immediately triggers compression.

## [1.5.6] - 2026-11-17

- Stopping compression cancels the summary request. Switching chats clears the previous conversation’s compression indicator.

## [1.5.5] - 2026-11-15

- Configure custom request headers for chat providers that require them.

## [1.5.4] - 2026-11-14

- Follow internal note links and external links directly from chat replies.

## [1.5.3] - 2026-11-10

- A lightning bolt indicates GPU inference and a chip indicates CPU inference.

## [1.5.2] - 2026-11-09

- Fixed slow indexing caused by competing CPU and GPU inference sessions.

## [1.5.1] - 2026-11-08

- Fixed semantic search timeouts for small queries during GPU inference.

## [1.5.0] - 2026-11-08

- Local embeddings use WebGPU by default on supported devices and fall back to CPU when needed.

## [1.4.0] - 2026-11-07

- Index writes run on a separate thread by default to keep the editor responsive.

## [1.3.0] - 2026-11-02

- Resume interrupted indexing after a restart. Ratel checks completed notes and reuses unchanged work.

## [1.2.1] - 2026-10-29

- Fixed unnecessary rebuilds, progress moving backwards and failed indexing jobs appearing complete.

## [1.2.0] - 2026-10-28

- Use the current chat model for reranking without a separate key. Small result sets skip reranking.

## [1.1.1] - 2026-10-16

- The status bar shows short lines of poetry while you wait for a reply.

## [1.1.0] - 2026-10-11

- Create and edit model profiles offline by entering a custom endpoint.

## [1.0.3] - 2026-10-11

- Folder-specific writing conventions remain in effect for the conversation after you read or edit a note in that folder.

## [1.0.2] - 2026-10-08

- Opening chat model settings refreshes the model catalog if the local copy is more than a day old.

## [1.0.1] - 2026-10-04

- New profiles start blank and leave the active model unchanged.

## [1.0.0] - 2026-10-04

- Apply several targeted edits to a note in one patch. Ratel writes only after all matches succeed.
