# System

## 1. Processes

```
hato core (Node, one process: core/src/server.ts)
  runs every bot on the pi SDK (core/src/core.ts)
  owns the SQLite store (core/src/store.ts) and the routine scheduler
  serves a local Unix socket: <state>/control.sock, mode 0600
```

Start the core with its paths. Every flag is optional:

```bash
node core/src/server.ts --state <dir> --workspace <dir> --model <provider/id> \
  --models <models.json> --auth <auth.json> --sessions <dir> --runs <dir> [--memory <dir>]
```

It loads every bot from the workspace's `.agents/bots/`, watches that folder (300 ms debounce) and starts the scheduler. `SIGTERM` and `SIGINT` shut it down. The Rune client starts it when no core answers on the socket.

The socket is the only way in. Clients all talk to the same core over the socket:

| Client | What it is |
|---|---|
| Rune client (`client/`, Rust) | The UI for Mac and Linux. Connects to the socket, paints the snapshot, sends commands, applies events. |
| `hato` command (`core/bin/hato.ts`) | A terminal client for the same commands. |
| Outside agents | Any program that can open the socket (control.md §5). |

## 2. Components inside the core

| File | Owns |
|---|---|
| `server.ts`, `serve.ts` | Start, flags and settings, bot and routine loading, the socket and scheduler wiring |
| `socket.ts` | The control socket: commands in, events out |
| `core.ts` | Routing, runs, sessions, hand-offs, asks, limits, pi session creation |
| `bots.ts` | Parsing and checking bot files |
| `routines.ts` | Parsing routine files, the cron parser, the scheduler |
| `context.ts` | The per-run context blocks and the fixed rules text |
| `permissions.ts` | Tool kinds, the mode decision, the never-allowed list |
| `control.ts` | The app-control tools and the socket command bodies |
| `memory-writes.ts` | The one-at-a-time git writer for the memory repo |
| `store.ts` | The SQLite store: threads, episodes, messages, FTS, routine slots |

## 3. Ownership rules

1. The core is the only writer of `hato.db` and the pi session files.
2. The core never draws the screen. Clients paint from the snapshot and the events (protocol.md).
3. Bot files, skills, routines and the memory repo belong to the user. The core reads and watches them.
4. Events describe runs, not stored state. The store is the record; the event stream is a live view.

## 4. Output

The core reads nothing from stdin. A bad bot file, routine file or `mcp.json`, and a missing workspace folder, are written to stdout as one line each: `{"ev":"error","message":"..."}`. Diagnostics go to stderr. The Rune client sends both to `<state>/logs/core.log`.

## 5. Paths

| What | Where |
|---|---|
| Store | `<state>/hato.db` (WAL, mode 0600; state folder mode 0700) |
| Control socket | `<state>/control.sock` |
| pi agent dir | `<runs>/agent/` |
| Session files | `<sessions>/<thread>-<bot>`, with `-e<n>` from the second episode (runtime.md §4) |
| Run folder | `<runs>/`: `mcp.log` |
| Workspace | bots, skills, `mcp.json`, routines, state files, `AGENTS.md` (bot-files.md §1) |
| Memory repo | `<workspace>/memory` by default, or `--memory <dir>` (context.md §4) |

The state folder is `--state <dir>`. The `hato` command and the Rune client default to `~/Library/Application Support/Hato` on macOS and `$XDG_STATE_HOME/hato` on Linux, or `HATO_SOCKET` for the socket path alone.
