# System

## 1. Processes

```
hato core (Node, one process: core/src/server.ts)
  runs every bot on the pi SDK (core/src/core.ts)
  owns the SQLite store (core/src/store.ts) and the routine scheduler
  serves a local Unix socket: <state>/control.sock, mode 0600
```

There are two ways to start the core.

**Standalone.** Run it yourself with the model, auth, session and run paths:

```bash
node core/src/server.ts --state <dir> --workspace <dir> --model <provider/id> \
  --models <models.json> --auth <auth.json> --sessions <dir> --runs <dir> [--memory <dir>]
```

It loads every bot from the workspace's `.agents/bots/`, watches that folder (300 ms debounce) and starts the scheduler. `SIGTERM` and `SIGINT` shut it down. This is how the Rune client and the `hato` command find it.

**Under the SwiftUI app.** The app in `hato/` (the earlier Mac client) starts the core as its child and drives it with ops on stdin (§4). It is being replaced by the Rune client.

Clients all talk to the same core over the socket:

| Client | What it is |
|---|---|
| Rune client (`client/`, Rust) | The UI for Mac and Linux. Connects to the socket, paints the snapshot, sends commands, applies events. |
| `hato` command (`core/bin/hato.ts`) | A terminal client for the same commands. |
| Outside agents | Any program that can open the socket (control.md §5). |

## 2. Components inside the core

| File | Owns |
|---|---|
| `server.ts` | Start, the stdio ops, standalone mode, the socket and scheduler wiring |
| `socket.ts` | The control socket: commands in, events out |
| `core.ts` | Routing, runs, sessions, hand-offs, asks, limits, pi session creation |
| `bots.ts` | Parsing and checking bot files |
| `routines.ts` | Parsing routine files, the cron parser, the scheduler |
| `context.ts` | The per-run context blocks and the fixed rules text |
| `permissions.ts` | Tool kinds, the mode decision, the never-allowed list |
| `control.ts` | The app-control tools and the socket command bodies |
| `tools.ts` | The `message_bot` and `save_draft` tools |
| `memory-writes.ts` | The one-at-a-time git writer for the memory repo |
| `store.ts` | The SQLite store: threads, episodes, messages, FTS, routine slots |

## 3. Ownership rules

1. The core is the only writer of `hato.db` and the pi session files.
2. The core never draws the screen. Clients paint from the snapshot and the events (protocol.md).
3. Bot files, skills, routines and the memory repo belong to the user. The core reads and watches them.
4. Events describe runs, not stored state. The store is the record; the event stream is a live view.

## 4. The SwiftUI app over stdio

One JSON object per line on the core's stdin. The core writes protocol events to stdout, one JSON object per line; diagnostics go to stderr. The app keys bots by its own UUIDs; inside the core a bot's id is its name, and `server.ts` translates in both directions.

Ops (the `op` field of each line):

| Op | Fields | Effect |
|---|---|---|
| `config` | `defaultModel` | Creates the core (once). A later `config` keeps the existing core. |
| `bots` | `bots`: list of `{key, file?, name?, description?, instructions?, model?, skills?}` | Loads the bot files. One bad file drops that bot only; the others load. |
| `thread` | `thread`, `members` (keys), `title?`, `cwd?`, `skills?` | Creates or updates the thread in the store and sets its members and working folder. |
| `post` | `thread`, `author?` (key), `text`, `wake?` (keys) | Posts a message and wakes bots (runtime.md §2). |
| `stop` | `thread` | Aborts the thread's running bots and denies its open asks. |
| `mode` | `thread`, `mode` | Sets the thread's access mode. |
| `answer` | `id`, `decision`, `note?` | Answers an ask (permissions.md §4). |
| `routine` | `id`, `enabled` | Turns a routine on or off. |
| `routine_run` | `id` | Runs a routine now. |
| `wake` | — | The scheduler re-checks missed slots (routines.md §4). |
| `drop` | `thread` | Disposes the thread's sessions and deletes it from the store. |
| `shutdown` | — | Stops everything and exits. |

Events on stdout (the `ev` field):

`ready`, `error` (`message`), `routines` (`routines`), `run_start` (`thread`, `run`, `bot`), `run_end` (`thread`, `run`, `bot`, `text`, `error`, `turns`, `usage`), `delta` (`thread`, `run`, `text`), `tool` (`thread`, `run`, `name`, `ms`, `isError`), `idle` (`thread`), `message` (`thread`, `author`, `text`), `thread` (`thread`, `title`, `threadKind`, `mode`, `members`, `parent`), `ask` (`thread`, `run`, `bot`, `id`, `tool`, `input`, `toolKind`).

Stdin closing shuts the core down.

## 5. Paths

| What | Where |
|---|---|
| Store | `<state>/hato.db` (WAL, mode 0600; state folder mode 0700) |
| Control socket | `<state>/control.sock` |
| pi agent dir | `<runs>/agent/` |
| Session files | `<sessions>/<thread>` or `<sessions>/<thread>-<bot>` (runtime.md §4) |
| Run folder | `<runs>/`: `drafts.jsonl`, `mcp.log` |
| Workspace | bots, skills, `mcp.json`, routines, state files, `AGENTS.md` (bot-files.md §1) |
| Memory repo | `<workspace>/memory` by default, or `--memory <dir>` (context.md §4) |

The state folder is `--state <dir>`. The `hato` command and the Rune client default to `~/Library/Application Support/Hato` on macOS and `$XDG_STATE_HOME/hato` on Linux, or `HATO_SOCKET` for the socket path alone.
