# Hato

Hato is an app for custom bots. A bot is a Markdown file. One Node process, the core, runs every bot, owns the bots, threads, memory, permissions and routines, and serves a local Unix socket. A client draws the app and talks to that socket; everything a client can do goes through the socket.

## Parts

- `core/` — the Node process. It runs each bot as a pi session (`@earendil-works/pi-coding-agent`), loads bot files from a workspace, keeps threads and messages in a SQLite store, schedules routines, and serves the socket at `<state>/control.sock`. The socket commands are in `core/src/socket.ts`.
- `client/` — the Rust client on the Rune UI framework, for Mac and Linux. Rune is pre-release, so `Cargo.toml` pins one revision of it.
- `core/bin/hato.ts` — a command client for the same socket, for terminal use and scripts.
- `hato/` and `hato.xcodeproj` — the earlier SwiftUI client for Mac. `client/` replaces it.
- A workspace is the folder the core reads: `.agents/bots/<bot>.md`, `.agents/skills/<skill>/SKILL.md`, `.agents/mcp.json`, `.agents/hato/routines/<routine>.md`, `.agents/state/<bot>.md` and the `memory/` folder.

## Run the core from source

Needs Node 22.19 or later and pi's agent files: `models.json` and `auth.json` with a provider signed in. The SwiftUI client keeps them in `~/Library/Application Support/Hato/pi/agent/`.

```sh
cd core
npm ci
mkdir -p "$HOME/Hato/.agents/bots"
STATE="$(mktemp -d)"
P="$HOME/Library/Application Support/Hato/pi/agent"
node src/server.ts --state "$STATE" --workspace "$HOME/Hato" --model relay/claude-haiku-5-5 \
  --models "$P/models.json" --auth "$P/auth.json" \
  --sessions "$STATE/sessions" --runs "$STATE/runs"
```

With `--model`, `--state` and a workspace, the core starts on its own: it loads the workspace's bot files, watches the folder for changes, and serves `<state>/control.sock`.

## Run the client

```sh
cd client
cargo run -p hato -- --socket "<state>/control.sock"
```

Without `--socket` the client uses `$HATO_SOCKET`, then `~/Library/Application Support/Hato/control.sock`.

The command client works the same way:

```sh
node core/bin/hato.ts --socket "<state>/control.sock" bots
```

`hato` subcommands: `bots`, `threads [query]`, `read <thread>`, `search <query>`, `send <thread> <text> [--wait]`, `create <bot[,bot]> <text> [--title t] [--wait]`, `members <thread> [--add a,b] [--remove c]`, `mode <thread> <supervised|auto|full>`, `events`.

## Write a bot file

One file per bot: `.agents/bots/<id>.md`. The file stem is the bot's id and must equal `name`. The top-level frontmatter uses the fields other agent tools also read (`name`, `description`, `model`); everything of Hato's own sits under one `hato:` key. The body is the bot's instructions, at most 8 KB.

| Field | Meaning |
|---|---|
| `name` | required, equal to the file stem |
| `description` | one line, shown in the bot list |
| `model` | `provider/id`; `inherit` or absent uses the core's model |
| `hato.tools` | built-in tool names; absent gives pi's defaults, `[]` gives none |
| `hato.mcp` | server name mapped to the tool names that bot may use from it |
| `hato.model` | `provider/id` for this bot; wins over the top-level field |
| `hato.thinking` | `off`, `minimal`, `low`, `medium`, `high` or `xhigh` |
| `hato.max_mode` | highest access mode a thread with this bot can use: `supervised`, `auto` or `full` |
| `hato.skills` | skill folder names under `.agents/skills/`, loaded for this bot |
| `hato.mentions` | extra names that wake this bot |

```markdown
---
name: mail
description: Sorts mail and drafts replies.
hato:
  model: relay/claude-haiku-5-5
  tools: [read, write]
  mcp:
    notion: [search]
  skills: [mail-triage]
  mentions: [inbox]
---

You keep the inbox at zero. Archive newsletters, draft a reply for anything that
needs one, and flag only what the owner alone can do.
```

The body text above is the bot's instructions; write it for your own bot. A file with only `name` and `description` and a body is valid and takes all defaults.

## Checks

```sh
cd core
npm run check && npm test
node bench/faux-server.ts
node bench/faux-handoff.ts
cd ../client
cargo test
cargo clippy --all-targets -- -D warnings
cargo run -p hato -- --snapshot target/verify
```

The two bench scripts run the real core and core logic against pi's offline scripted model, so they need no network and no key. The snapshot run renders the client's screens off-screen into PNGs and `tree.txt` under `target/verify`; open them to look at the UI.

The crew run uses real bots and a real model, and takes minutes. It needs the
three bot files `luffy.md`, `nami.md` and `jinbei.md` in the workspace's
`.agents/bots/`:

```sh
cd core && HATO_WORKSPACE="$HOME/Hato" node bench/crew.ts <evidence folder>
```

It prints PASS lines, the tokens sent and read from cache per turn, and the core's memory. Evidence lands in the folder given as the argument.

The order to run these in, and what each proves, is in the `verify-hato` skill under `.agents/skills/`.

## Not built yet

- Packaging: no installer or app bundle for the core and the Rust client.
- A Linux run: the client targets Mac and Linux, and only the Mac build is checked.
- Mail and calendar: removed from the core; a bot reaches them through MCP or a skill.
- iMessage: a routine file can set `hato.notify: imessage`, and nothing delivers it.
