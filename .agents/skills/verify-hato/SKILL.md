---
name: verify-hato
description: Prove a change in Hato's core or Rune client with checks that need no window. Use when a core, client, bot-file or snapshot change needs proof in today's system.
---

# Verify Hato

Proof is a command you ran and the output you read in this session. Every check below runs headless.

## Rules

- Run everything inside the worktree. Every core below gets a state folder made for the run; leave `~/Library/Application Support/Hato` and the real workspace alone.
- Name one evidence folder before the first check and keep every log and PNG in it: `EVIDENCE="$(pwd)/client/target/verify"` from the repo root. `client/target/` is ignored by git. Pass `$EVIDENCE` to runs that take a folder and `tee` the rest.
- No window: never open, focus or activate one, no screen capture, no system notifications. The render in step 4 is the way to see the UI.
- A green build or a clean type check is not proof for a UI change. The PNG and `tree.txt` you opened are.
- `core/node_modules` must exist (`npm ci` in `core/`); `cargo` builds from the Rune revision pinned in `client/Cargo.lock`.

## 1. Core: types and tests

```sh
cd core && npm run check && npm test
```

`npm run check` is `tsc --noEmit` over `src`, `bench`, `tests` and `bin`. `npm test` runs `node --test tests/`.

Result: tsc exits 0 and the test run ends with `# fail 0` and every test passing. A failure names the test; read its assertion, fix the cause, rerun.

## 2. Core: scripted model, no network

```sh
cd core
node bench/faux-server.ts
node bench/faux-handoff.ts
```

Both drive the real code against pi's offline faux provider, so they need no network, no key and no model.

- `faux-server.ts` starts `src/server.ts` with `HATO_SERVER_FAUX=1` and checks the protocol: `ready`, `run_start`, streamed `delta`, `run_end` for the mentioned bot, the @mention hand-off, bots reported by key rather than name, `idle` after both runs, no error events, survival of a malformed `thread` op, and the per-bot session folder layout.
- `faux-handoff.ts` builds `Core` directly and checks: two `message_bot` calls batched into one Robin run, hand-offs posted to the thread as `nami: ...`, drafts saved in order, hop count, members limiting mentions, a per-bot model, a clear unknown-model error, `setBots`, `stop`, the repeat-failure block, the three-bad-turn abort, and six failures in one turn followed by success.

Result: each ends with `ALL PASS` and exits 0. A FAIL line names the behaviour; the check's subject is in `core/src/core.ts`.

## 3. Client: tests and lints

```sh
cd client && cargo test
cd client && cargo clippy --all-targets -- -D warnings
```

What each test file proves:

- `tests/protocol.rs` — the wire shapes: the command beside the id, snapshot and message round trips, a response carrying a result or an error, unknown events parsed and ignored.
- `tests/model.rs` — the event reducer: deltas append to one reply, the final reply shows once, run errors clear on the next message or run, idle clears runs, a thread event upserts and a bare one deletes, a sent user message merges with its event, an older page goes in front, a snapshot keeps streamed text, asks arrive once and leave, a bot event replaces the list, a routine switch changes one routine, unknown events change nothing.
- `tests/ui.rs` — the real view tree rendered off-screen and clicked: the down banner, every control's role and label, header mode/members/delete, delete confirm then removal, the members strip, readable ask arguments and a deny note, allow removing the card, routines open and close, a run error with retry, the older-messages loader, strips closing on select.
- `tests/fake_core.rs` — the socket client against a fake Unix-socket server: connect, snapshot, send, stream, end land in the model; a missing core reports down and requests fail plainly.
- `tests/real_core.rs` — `the_client_drives_the_real_core`: starts `core/src/server.ts` with its scripted model in a temp folder and drives create, send, history paging, mode, members, delete, a routine switch and run, and a new bot file. It prints `skipped:` and passes when `node` or `core/node_modules` is missing; a skipped run proves nothing, so install and rerun.

Result: every target ends `test result: ok`, no `skipped:` line, and clippy exits 0 with no warnings.

## 4. Client: headless render

```sh
cd client && cargo run -p hato -- --snapshot target/verify
```

`snapshot.rs::write` renders 15 scenes at 1100x720, scale 2, each dark and light, so 30 PNGs, plus `tree.txt`:

| Scene | Shows |
|---|---|
| `chat` | direct chat with a finished reply |
| `streaming` | a reply arriving with two tool lines |
| `new-chat` | bot picker with a draft |
| `empty` | one bot, no threads |
| `ask` | an approval card for `write` |
| `deny` | the same card with a deny note |
| `delete` | the delete confirmation strip |
| `members` | the members strip |
| `older` | the earlier-messages loader |
| `run-error` | a failed run with Retry |
| `markdown` | headings, list, code and a link in a reply |
| `routines` | two routines, one off |
| `no-routines` | the routines view with none |
| `down` | the core-down banner |
| `down-empty` | core down and no threads |

Open every PNG and `tree.txt`. `tree.txt` repeats each scene as its element list with role, label, key and focus/selected flags; a control with no label or no key is a bug a PNG can hide. Say what each scene shows in the report; a blank or clipped scene is a failure even when the command exits 0.

Result: 30 PNGs and `tree.txt` written, every PNG opened, and `tree.txt` read.

## 5. Drive a running core without a window

`core/bin/hato.ts` is the command client. Start a core it can reach:

```sh
cd core
P="$HOME/Library/Application Support/Hato/pi/agent"
STATE="$(mktemp -d)"
node src/server.ts --state "$STATE" --workspace "$HATO_WORKSPACE" --model relay/claude-haiku-5-5 \
  --models "$P/models.json" --auth "$P/auth.json" \
  --sessions "$STATE/sessions" --runs "$STATE/runs" &
node bin/hato.ts --socket "$STATE/control.sock" bots
```

`--model` with `--state` and a workspace starts standalone: it loads `.agents/bots`, watches the folder and serves `<state>/control.sock`.

Subcommands, from the switch in `core/bin/hato.ts`:

| Command | Does |
|---|---|
| `bots` | prints the bots the core loaded |
| `threads [query]` | prints threads, filtered by a query |
| `read <thread>` | prints that thread's messages |
| `search <query>` | full-text search over messages, up to 10 hits |
| `send <thread> <text> [--wait]` | posts and prints the message; `--wait` also prints the reply |
| `create <bot[,bot]> <text> [--title t] [--wait]` | opens a thread and prints `{thread, message}` |
| `members <thread> [--add a,b] [--remove c]` | changes members and prints the thread |
| `mode <thread> <supervised|auto|full>` | changes the access mode and prints the thread |
| `events` | streams events until stopped |

`--socket` overrides `$HATO_SOCKET` and the default `~/Library/Application Support/Hato/control.sock`.

Result: each command prints JSON and the change is visible in a following `bots`, `threads` or `read`. Stop the core with `kill <pid>` (it handles SIGTERM) and remove `$STATE`.

## 6. Real bots: the crew run

```sh
cd core
HATO_WORKSPACE="<workspace>" node bench/crew.ts "$EVIDENCE/crew"
```

Needs: a provider the core can reach (default `relay/claude-haiku-5-5`, `HATO_MODEL` overrides), pi's `models.json` and `auth.json` in `~/Library/Application Support/Hato/pi/agent`, a workspace whose `.agents/bots/` holds `luffy.md`, `nami.md` and `jinbei.md`, and minutes of model time.

`crew.ts` makes its own temp workspace, state and memory git repo, then checks:

- Luffy opens a task thread with Nami and Nami's answer comes back into Luffy's chat; Luffy wakes and repeats it.
- `hato send --wait` from the terminal gets a reply.
- Nami writes one fact to `MEMORY.md`, the core commits it as `memory: MEMORY.md`, and Jinbei answers with that fact from another chat.
- Three turns in one chat print per turn: tokens sent, tokens read from cache with its share, and tokens out. It fails when fewer than 90% of input tokens come from cache from the second turn.
- A bot runs a code mode script.
- One line reports the core's RSS in MB for its single node process.
- A routine fires at its scheduled time with no client attached, and the routine list comes back after the run.

Evidence in the folder: `events.jsonl`, `check-stdout.log`, `memory-git-log.txt`, plus the temp folder printed last.

Result: PASS lines, exit 0, and the numbers quoted in the report: per-turn tokens sent and cache share, and the RSS line.

## Older client: the SwiftUI app

`hato/` is the earlier client, kept while `client/` replaces it. Use this section only when the change touches `hato/`.

```sh
xcodebuild -project hato.xcodeproj -scheme hato -configuration Release -derivedDataPath build build
build/Build/Products/Release/Hato.app/Contents/MacOS/Hato --snapshot "$EVIDENCE/ui"
bash scripts/check-core-chats.sh "$EVIDENCE/core-chats"
```

Snapshot mode renders the real SwiftUI views with fixture data off-screen and exits; it never orders a window, never activates and never starts the core. `check-core-chats.sh` compiles the app's own sources with `scripts/CoreChatsCheck.swift`, runs them in an isolated home against the real core, and prints `PASS: the core loaded all eleven bot files`. Both need the installed pi runtime under `~/Library/Application Support/Hato/pi` and the crew in `~/Hato`.

Result: the PNGs opened and described, and the PASS line present.

## Evidence and cleanup

- Keep: check logs, render PNGs and `tree.txt`, `events.jsonl`, `check-stdout.log` and `memory-git-log.txt` under `$EVIDENCE`.
- Remove the temp state folders the run made and stop the processes it started. Leave `$EVIDENCE` in place and name it in the report.

## Feature notes

- [Threads and messages](features/threads.md)
- [Hand-offs and mentions](features/handoffs.md)
- [Routines](features/routines.md)
- [Memory and context](features/memory.md)
- [Client screens](features/ui.md)
