# Build plan

What is built, then what is next.

## 1. Built

| Part | Where | State |
|---|---|---|
| One core on the pi SDK: routing, runs, sessions, hand-offs, asks, limits, code mode, MCP | `core/src/core.ts` | Working; proved with the real crew |
| SQLite store | `core/src/store.ts` | Working |
| Control socket and the `hato` command | `core/src/socket.ts`, `core/bin/hato.ts` | Working |
| Bot files with a folder watch | `core/src/bots.ts`, `core/src/server.ts` | Working |
| Routines and the scheduler | `core/src/routines.ts` | Working; the mail schedule kind is parsed and never fires (no mail in v1) |
| Memory repo writes with the git queue, state files, context sections, recall | `core/src/memory-writes.ts`, `core/src/context.ts` | Working |
| Access modes, the never-list, the ask | `core/src/permissions.ts` | Working |
| App-control tools | `core/src/control.ts` | Working |
| Rune client: sidebar, chat, composer, new chat, routines, ask card, run errors, Markdown replies | `client/src/` | Working on Mac; Linux not checked yet |
| SwiftUI app over stdio | `hato/` | The earlier client; being replaced |
| Tests and the real crew bench | `core/tests/`, `core/bench/`, `client/tests/` | Run per operations.md §1 |

The build order in D19 is done, except for its mail, iMessage and packaging steps, which D25 drops or defers.

## 2. Next

1. **Packaging.** One bundle with Node, the core and the Rune client; code signing; first-run setup for the model and the workspace. Today the core is started by hand or by the SwiftUI app.
2. **Linux check.** Run the Rune client on Linux against a standalone core. The client already picks `$XDG_STATE_HOME/hato/control.sock`; nothing has run it on Linux yet. Prove it with `cargo test` and the headless snapshot mode on a Linux machine.
3. **A Settings screen.** Choose the workspace, the model and the memory folder, and see routine and bot load errors. Today these are start flags and the `config` op.
4. **Dreaming.** Ship a dream routine, off by default, that reads recent threads with the recall tools and edits the memory repo (context.md §8).

## 3. Dropped from the first version

- Mail and calendar on the core (D25).
- The iMessage channel, its episode rules and `notify: imessage` (D25).
- Migrating the old app's JSON chats. The core reads the workspace bot files and its own store; nothing imports `conversations.json`.

## 4. What the Rune client replaces

The SwiftUI app in `hato/` and its pi RPC layer (`hato/Pi/`) stay in the repo until the Rune client ships. After that they are removed in one change.
