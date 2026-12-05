# Hato architecture

Status: built. Rewritten 4 Dec 2026 from the code in `core/` and `client/`. The code is the source of truth. `AGENTS.md` at the repo root holds the decisions; this folder explains the system as it is.

Hato is an app for custom bots. One Node core runs every bot in one process. Clients talk to it over a local Unix socket. Each user runs their own copy. There is no Hato server and no Hato account.

## How to read this

Each file owns one concern. Files link to each other instead of repeating.

| # | File | Owns |
|---|---|---|
| 1 | [requirements.md](requirements.md) | Goals, non-goals, constraints, measured numbers |
| 2 | [system.md](system.md) | Processes, components, paths |
| 3 | [protocol.md](protocol.md) | The control socket protocol: commands, events, types |
| 4 | [runtime.md](runtime.md) | Routing, runs, sessions, hand-offs, limits, pi SDK use |
| 5 | [context.md](context.md) | What a bot sees: identity, memory repo, state file, recall |
| 6 | [permissions.md](permissions.md) | Access modes, tool kinds, asking, never-allowed calls |
| 7 | [control.md](control.md) | How bots and outside agents control the app |
| 8 | [routines.md](routines.md) | Routine files, schedules, missed runs, unattended rules |
| 9 | [bot-files.md](bot-files.md) | The `.agents/` folder and the bot file format |
| 10 | [storage.md](storage.md) | The SQLite store and the files on disk |
| 11 | [security.md](security.md) | Trust boundaries, never-list, secrets |
| 12 | [operations.md](operations.md) | Crash handling, logs, how a change is proved |
| 13 | [build-plan.md](build-plan.md) | What is built, what is next |

## Not built

[channels.md](channels.md), [connectors.md](connectors.md), [domain.md](domain.md), [current-state.md](current-state.md), [schema.sql](schema.sql) and [types/](types/) describe designs that were never built or were replaced. Each is marked at the top. Keep them for history.

## Words used everywhere

| Word | Meaning |
|---|---|
| **Core** | The Node process started with `node core/src/server.ts`. It runs every bot on the pi SDK, owns the SQLite store and serves the control socket. |
| **Client** | Any program talking to the core over the socket: the Rune client, the `hato` command, an outside agent. |
| **Bot** | A named agent defined by one file, `.agents/bots/<bot>.md`. |
| **Thread** | One conversation: `direct` (one bot), `group` (several), `routine` or `task`. |
| **Session** | One pi `AgentSession`: the model context of one bot in one thread. |
| **Episode** | A stretch of a thread with its own sessions. Only routine threads roll episodes today. |
| **Run** | One bot working on one input until the session settles. |
| **Ask** | A tool call waiting for the user's answer. |
| **Mode** | How much a thread's bots may do without asking: `supervised`, `auto`, `full`. |
| **Memory repo** | The folder of Markdown memory files, entry point `MEMORY.md`. |
| **State file** | `.agents/state/<bot>.md`, a bot's open work. |
| **Routine** | A prompt that runs on a schedule, from `.agents/hato/routines/<id>.md`. |

## Decisions

Each line is settled. A change needs a new line, not an edit.

| # | Date | Decision | Why | Where |
|---|---|---|---|---|
| D1 | 2026-11-05 | pi is the agent harness (comparison basis replaced by D21) | Its compaction, sessions, retries and MCP are better than a home-made one | runtime.md |
| D2 | 2026-11-27 | One core process embeds pi through the SDK, one `AgentSession` per thread × bot | 116 MB per pi process in the old app vs about 2 MB per SDK session (measured, pi 1.6.1) | system.md |
| D3 | 2026-11-27 | Mac only (replaced by D23) | One user, one platform | requirements.md |
| D4 | 2026-11-27 | Local only: no Hato server, no Hato account | Each user is their own instance | requirements.md |
| D5 | 2026-11-27 | The shell is the parent of the core and talks over stdio (as the only transport, replaced by D22; stdio remains for the SwiftUI app) | The app owns the macOS permissions | system.md |
| D6 | 2026-11-27 | A bot's threads never share a context window (memory and ledger part replaced by D17) | No context pollution, yet continuity | context.md |
| D7 | 2026-11-27 | SQLite is the store for everything Hato owns (memory and open work moved to files by D17) | One writer, transactions, FTS | storage.md |
| D8 | 2026-11-27 | Reversible changes run without asking (replaced by D16) | No approval friction | permissions.md |
| D9 | 2026-11-27 | Asking never blocks: outward actions become proposals (replaced by D16) | One sweep leaves five proposals | permissions.md |
| D10 | 2026-11-27 | v1 mail is Gmail over IMAP with an app password (dropped from v1 by D25) | Works without a backend | connectors.md |
| D11 | 2026-11-27 | Bots, skills and routines are open-standard files under one workspace folder | Users and other tools can read and edit them | bot-files.md |
| D12 | 2026-11-27 | Types defined once in TypeBox, JSON Schema and Swift generated from them (not built; the Rust client mirrors the types by hand in `client/src/protocol.rs`) | One source for wire types | protocol.md |
| D13 | 2026-11-28 | dusk.bot code is read, never copied (PolyForm Noncommercial) | License | — |
| D14 | 2026-11-28 | v1 has no MCP servers (superseded: MCP servers load from `.agents/mcp.json` through pi's MCP extension; see runtime.md §5) | Hato must work soon | runtime.md |
| D15 | 2026-11-28 | iMessage uses the owner's self-chat, a new episode after a 2-hour gap, Node bundled in the app (iMessage part dropped by D25; bundled Node is still planned, build-plan.md) | Design frozen so building could start | build-plan.md |
| D16 | 2026-11-29 | Asking is a mode per thread (`supervised`, `auto`, `full`), as T3 Code's Access setting. Default `full`. No proposals, holds or undo | Asking is a user preference, not a feature | permissions.md |
| D17 | 2026-11-29 | Memory is an Agent Memory Repo; each bot's open work is `.agents/state/<bot>.md`. Neither lives in SQLite | Open formats any agent tool can read | context.md |
| D18 | 2026-11-29 | Bots control the app from a chat, and the same commands are open to outside agents over a local socket | Benchmark: T3 Code | control.md |
| D19 | 2026-11-29 | Build order: bot files, app control, memory, routines, then mail, modes, iMessage, packaging (superseded by the built state; see build-plan.md) | Prove the design soonest first | build-plan.md |
| D20 | 2026-11-29 | Testing is real bots doing real work, driven through the control commands | Scripted faux runs proved little | operations.md |
| D21 | 2026-12-04 | pi is locked as the core's harness. Measured with the same bots on Haiku through Relay: the pi core used 194 MB and sent 5.5k tokens a turn, 99% read from cache; OpenCode's SDK 2.4.4 used 524 MB and sent 14.3k (replaces D1's comparison) | Same bots, a quarter of the memory and the tokens; the hand-off, memory and prompt code was Hato's own on both | system.md, requirements.md |
| D22 | 2026-12-04 | The server and its clients talk over a local Unix socket. The core starts alone (standalone) or under the SwiftUI app over stdio (replaces D5 as the transport story) | One core, any client, no parent required | protocol.md |
| D23 | 2026-12-04 | Rune is the UI: one Rust client for Mac and Linux; `client/` pins one commit of Rune (replaces D3) | One client codebase, pre-release Rune pinned | system.md |
| D24 | 2026-12-04 | Code mode is on for every bot: 194 MB with it against 174 MB without (replaces the opt-in rule in requirements.md §7) | Scripts through code mode cost 20 MB and buy scriptable tool use | runtime.md |
| D25 | 2026-12-04 | The first version is the app, the bots and the agent loop. Mail, calendar and iMessage are out (replaces D10, the iMessage part of D15, and build-plan steps 5 and 7) | Ship the loop first | requirements.md, build-plan.md |
| D26 | 2026-12-05 | The SwiftUI app and the stdio mode are removed; the socket is the only interface (replaces the stdio parts of D5 and D22) | One way into the core | system.md, protocol.md |
