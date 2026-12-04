# Operations

## 1. Proving a change

From `AGENTS.md`:

| Change | Check |
|---|---|
| Core | `cd core && npm run check && npm test`, then `HATO_WORKSPACE=<workspace> node bench/crew.ts <evidence folder>` |
| Client | `cd client && cargo test`, then the headless snapshot mode; look at every PNG |

The crew bench runs real bots against a real workspace and prints memory, tokens per turn and cache reads. A core change reports those three numbers. Never open or focus a window to check the UI; the snapshot mode writes PNGs from the Rune client's own rendering.

## 2. Tests

- `core/tests/`: `bots.test.ts`, `context.test.ts`, `control.test.ts`, `core.test.ts`, `memory-writes.test.ts`, `permissions.test.ts`, `routines.test.ts`, `server.test.ts`, `store.test.ts`.
- `core/bench/`: the real and scripted runs. `crew.ts` is the real one; `faux-handoff.ts`, `faux-server.ts`, `handoff.ts`, `probe-exposure.ts`, `test-resume.ts` and the `learning/` folder cover cases a real run cannot force.
- `client/tests/`: `protocol.rs`, `model.rs`, `ui.rs`, `fake_core.rs` (a scripted socket) and `real_core.rs` (drives a real core).
- Test hook: `HATO_SERVER_FAUX=1` registers an offline faux provider, so the server and the socket can be exercised without a network or a real model.

## 3. Crash and restart

What is in memory and what is in the store:

| State | On a crash | On restart |
|---|---|---|
| A run in flight | Only its posted messages are stored; the streamed text is lost | No run is resumed. The pi session file may hold part of the exchange, and the next run sees it |
| A finished message | Committed in its transaction | Kept |
| An open ask | In memory only | Gone with its run |
| A claimed routine slot | The `routine_runs` row exists | The slot never fires again; the next slot is computed from it |
| Session files | Written by pi | Reopened by `continueRecent` |
| The socket file | Left behind | The next start unlinks it and listens again |

Rule: anything that reaches outside runs at most once; anything inside may be redone.

## 4. Logs

- The core writes operational lines to stderr: `[server] …`, `[server] uncaught: …`, `[server] unhandled rejection: …`. It does not write message text.
- The MCP server log is `<runs>/mcp.log`.
- `save_draft` appends one JSON line per draft to `<runs>/drafts.jsonl`.
- The core does not rotate logs. Under the SwiftUI app, stderr is the app's to keep.

## 5. Reading the state by hand

- The store is a normal SQLite file. Open it read-only with `sqlite3 <state>/hato.db` while the core runs; WAL allows readers.
- The socket speaks one JSON object per line: `{"id":1,"cmd":"snapshot"}`. The `hato` command is the easy way (control.md §5).
- Session files are pi's JSONL. Delete nothing by hand; a missing session file just starts a new one.

## 6. Known gaps

- No backup job, no retention job, no log rotation (storage.md §5).
- No crash-loop guard in the core; the SwiftUI app owns its child's restarts.
