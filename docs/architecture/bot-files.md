# Workspace files

## 1. Layout

```
<workspace>/
  AGENTS.md                        rules every bot reads
  .agents/
    bots/<bot>.md                   one bot per file
    skills/<skill>/                 Agent Skills folders
    mcp.json                        MCP servers (mcpServers format)
    hato/routines/<id>.md           one routine per file (routines.md)
    state/<bot>.md                  the bot's open work (context.md §4)
  memory/                           the default memory repo (context.md §3)
```

The workspace is set with `--workspace` on the core. It can be any folder with `.agents/bots/`, for example an existing dotfiles repo.

There is no standard for agent files across tools. Claude Code, Cursor, OpenCode, Codex, Copilot and Antigravity all differ. They agree on Markdown with YAML frontmatter, `name`, `description` and the body as the system prompt. Hato uses that shared part and puts its own fields under one `hato:` key.

## 2. A bot file

```markdown
---
name: mail
description: Handles the user's mail. Use for inbox sweeps and follow-ups.
model: inherit
hato:
  model: relay/claude-sonnet-5-5
  thinking: medium
  tools: [read, grep, ls, search_threads]
  mcp: { notion: [search, fetch] }
  skills: [mail-triage]
  mentions: [inbox]
  max_mode: full
---

You are Mail. You keep the inbox at zero without the user reading it.

- Archive newsletters and receipts. Draft replies for anything that needs one.
- Flag only what the user alone can do, with the deadline.
```

| Field | Default | Meaning |
|---|---|---|
| `name` | required | The bot id. Must equal the file stem. Used in `@mentions`, thread members and routines |
| `description` | `""` | One line, shown to other bots and in `list_bots` |
| `model` | — | `"provider/model"`, or `"inherit"` for the core default |
| `hato.model` | core default | `"provider/model"`, overrides the core default for this bot |
| `hato.thinking` | `off` | `off`, `minimal`, `low`, `medium`, `high` or `xhigh` |
| `hato.tools` | pi's built-ins | The tool names the bot gets. Built-in names are `read`, `bash`, `edit`, `write`, `ls`, `grep`, `find`, `powershell`; `message_bot` and `save_draft` are Hato's |
| `hato.mcp` | `{}` | Server name to the tool names of that server the bot may use. Every other tool of the server stays hidden |
| `hato.skills` | `[]` | Skill folder names under `.agents/skills/` |
| `hato.mentions` | `[]` | Extra names that wake the bot, besides its id. Matched case-insensitive |
| `hato.max_mode` | none | Caps the bot's access mode: `supervised`, `auto` or `full` |

The loader is [`core/src/bots.ts`](../../core/src/bots.ts). A file with only `name`, `description` and a body is valid and takes every default.

## 3. Rules

1. `name` equals the file stem and is the bot's id. Renaming the file makes a new bot.
2. The body is the bot's instructions, at most 8 KB (8,192 bytes). A longer body is an error, so detail goes in a skill.
3. Secrets never go in these files. The model keys live in the files the core is started with (security.md §5).
4. Skills are referenced by name, never pasted in. The core resolves each to `<workspace>/.agents/skills/<name>`.
5. An `@name` in a bot's reply hands work to that bot (runtime.md §6).
6. Bot files have no version field. Routine files carry `hato.version: 1` (routines.md §1).

## 4. Loading

- **Standalone core:** it reads every `.md` file in the bots folder at start and watches the folder. A change reloads the folder after 300 ms.
- **Under the SwiftUI app:** the app sends a `bots` op with the file paths (system.md §4).
- Each file is read and checked. An error names the file and the field: `bot file <path>: <field>: <message>`. A file that fails for the first time drops that bot only; a bot that loaded before keeps its last good definition until the file parses again. The others load, and an `error` event carries the message.
- A changed bot file applies from its next run. Its sessions are disposed at once when idle, or after the current run. An unknown bot in a thread is an error for that bot's run; the thread and its history stay.

## 5. Other tools

The same folders are plain files, so other agent tools can read them: any tool that reads Markdown with YAML frontmatter and a body. Skills are Agent Skills folders and work as they are. Links under `.claude/` are the user's to make; the core does not create them.
