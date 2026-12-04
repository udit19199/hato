# Storage

The core keeps two kinds of state: one SQLite file for everything it owns, and the user's files (bot files, memory repo, state files) outside it.

## 1. The SQLite store

One file: `<state>/hato.db`. Opened with `node:sqlite` `DatabaseSync`, mode 0600, `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`. One connection, one writer; every write is a short transaction. The code is [`core/src/store.ts`](../../core/src/store.ts).

Only these tables exist:

| Table | Columns | Notes |
|---|---|---|
| `threads` | `id`, `kind` (`direct`/`group`/`routine`/`task`), `title`, `audience`, `mode` (default `full`), `parent_thread_id`, `routine_id`, `last_seq`, `last_activity_at`, `created_at` | A `task` thread has a parent; a `routine` thread has a routine id (checked) |
| `thread_members` | `thread_id`, `bot_id`, `position` | Member order; the first is the lead |
| `episodes` | `id`, `thread_id`, `n`, `opened_at`, `closed_at`, `carry_over` (max 600 characters) | One open episode per thread (unique index) |
| `messages` | `id`, `thread_id`, `seq`, `episode_id`, `author` (JSON), `kind` (`chat`/`handoff`/`handoff_result`/`routine_prompt`/`episode_break`), `text`, `created_at` | `seq` is gap-free per thread, taken with `UPDATE … RETURNING` |
| `messages_fts` | FTS5 on `messages.text` | Contentless with `contentless_delete`; the row id is the message's rowid; a trigger removes rows on delete. Indexes `chat`, `handoff` and `handoff_result` |
| `routines` | `id`, `enabled` | Whether the user turned each routine on |
| `routine_runs` | `routine_id`, `scheduled_for`, `outcome` (`ran`/`failed`/`skipped_overlap`/`missed`) | Primary key `(routine_id, scheduled_for)`: a slot fires at most once |

Times are ISO 8601 UTC text. The `author` column holds the tagged union `{kind: "user"} | {kind: "bot", botId} | {kind: "system"}` as JSON.

There is no `bots`, `runs`, `actions`, `handoffs`, `ledger`, `memory`, `connections`, mail or channel table. Those designs were never built; see [schema.sql](schema.sql) for the history.

## 2. Migrations

- `PRAGMA user_version` is the schema version. The core carries an ordered list of migrations in code and runs the missing ones in one transaction at start.
- A database newer than the core refuses to open ("store schema version N is newer than M"). No down migrations.

## 3. The user's files

The workspace and the memory repo are the user's. The core reads and watches them; only bots write to the memory repo and the state files, and only git commits those (context.md §3).

| Where | What |
|---|---|
| `<workspace>/AGENTS.md` | Rules every bot reads (first 4 KB) |
| `<workspace>/.agents/bots/` | One bot per `.md` file (bot-files.md) |
| `<workspace>/.agents/skills/` | Skill folders |
| `<workspace>/.agents/mcp.json` | MCP servers, `mcpServers` format |
| `<workspace>/.agents/hato/routines/` | One routine per `.md` file |
| `<workspace>/.agents/state/<bot>.md` | Each bot's open work |
| `<memory dir>` | The memory repo, a git repo if the user made one |

## 4. The core's other files

| Where | What |
|---|---|
| `<state>/hato.db`, `-wal`, `-shm` | The store (§1) |
| `<state>/control.sock` | The control socket |
| `<runs>/agent/` | pi's agent dir |
| `<runs>/drafts.jsonl` | One line per `save_draft` |
| `<runs>/mcp.log` | The MCP server log |
| `<sessions>/` | pi session files, one JSONL per (thread, bot, episode); see runtime.md §4 |

The state folder is created mode 0700.

## 5. Retention and backups

Nothing is deleted on a schedule. No backup job runs. A thread is deleted only when a client sends `delete`, which cascades to its members, episodes, messages and FTS rows. The user's own files are theirs to back up.

## 6. Without a store

Bench runs start the core without `--state`. Then nothing persists, the control socket and the app-control tools stay off, and the scheduler does not run. Threads live only in memory for the run.
