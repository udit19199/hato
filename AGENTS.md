# hato

An app for custom bots, built as a server and its clients.

- **Core** (`core/`, TypeScript on the pi SDK): one Node process that runs every bot, owns all state and serves a local Unix socket. Start it alone with `node core/src/server.ts`; every flag (`--state`, `--workspace`, `--model`, `--memory`, `--models`, `--auth`, `--sessions`, `--runs`) is optional and beats the stored setting. Workspace, model and memory folder are settings in the store, read and changed over the socket (`settings`, `set`). A parent app that sends JSON ops on stdin passes `--stdio`.
- **Clients** talk to the core over that socket: the Rune client (`client/`, Rust, Mac and Linux), the `hato` command (`core/bin/hato.ts`) and any outside agent. The socket commands are in `core/src/socket.ts`; a client can do nothing the socket cannot.
- **SwiftUI app** (`hato/`): the earlier Mac client, which starts the core as its child over stdio. It is being replaced by the Rune client.
- **Bots** are the workspace's `.agents/bots/<bot>.md` files; the core loads and watches them. Skills live in `.agents/skills/`, MCP servers in `.agents/mcp.json`, routines in `.agents/hato/routines/`.

`docs/architecture/` holds the design; where it disagrees with this file, this file wins. Global coding rules apply (see the home directory AGENTS.md).

## Decisions

- **pi is the core's harness** (locked 4 Dec 2026). Same bots, Haiku through Relay: the pi core used 194 MB and sent 5.5k tokens a turn with 99% read from cache; OpenCode's SDK 2.4.4 used 524 MB and sent 14.3k. The hand-off, memory and prompt code was Hato's own on both, so OpenCode saved no code. Compaction, sessions, retries and MCP come from pi and are not rebuilt.
- **Rune is the UI** (4 Dec 2026): one Rust client for Mac and Linux. Rune is pre-release, so `client/` pins one commit of it.
- **Hato owns its code**: routing, memory, permissions and routines live in the core, not in third-party plugins.
- **Operable by agents**: every action goes through the socket, and the client gives every control a role and a label.
- **First version**: the app, the bots and the agent loop. Mail, calendar and iMessage are out.
- Open standards and bring-your-own inference: bot files use the common frontmatter plus one `hato:` key; never assume Relay is the provider. Local only: no Hato server or account.
- A bot's threads never share one context window. Continuity comes from the memory folder (`MEMORY.md` as entry point), the bot's state file and the recall tools. Skills are invoked by the bot, never pasted into the prompt.
- The edge is least memory, fastest bots and tightest security of any bot app. A change to the core reports its effect on memory and tokens per turn.
- Access is a mode per thread (`supervised`, `auto`, `full`; default `full`), not a feature to advertise.
- Tool rules from tests: bots see full tool descriptions, a bot file lists its MCP tools (`hato.mcp`), a hand-off is an `@bot` mention in the reply, MCP writes run in order and reads in parallel, repeated failing calls are cut off. Numbers: `docs/architecture/requirements.md` sections 6 and 7.
- Code mode is on for every bot (4 Dec 2026): 194 MB with it against 174 MB without.
- Web access for bots is the model's built-in web search only.
- UI direction: the Grok Bot layout, with craft after Emil Kowalski.

## Proving a change

- Core: `cd core && npm run check && npm test`, then `HATO_WORKSPACE=<workspace> node bench/crew.ts <evidence folder>`, which runs real bots and prints memory, tokens and cache reads.
- Client: `cd client && cargo test`, then the headless snapshot mode, and look at every PNG. Never open or focus a window to check the UI.
