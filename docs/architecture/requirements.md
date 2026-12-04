# Requirements

## 1. What Hato is

A general bot platform for one person. The person defines bots in files, talks to them in threads and group chats, lets them hand work to each other, runs them on schedules, and lets them control the app. It is open source: each user runs their own instance, with their own model provider.

The first version is the app, the bots and the agent loop (D25). Mail, calendar and iMessage are not in it.

## 2. Goals

| # | Goal | Test of done |
|---|---|---|
| G1 | A solid core: every state change is typed, stored in one place, and survives a crash | Kill the core during a run and a routine; on restart nothing is lost or done twice (operations.md §3) |
| G2 | No context pollution: a bot's threads never share one context window | Three threads that mention the same bot run as three pi sessions (runtime.md §4) |
| G3 | Continuity anyway: a bot knows its open work and lasting facts in every thread | A fact saved in thread A is used in thread B (context.md) |
| G4 | Low friction: no ask for reads, and asking is a per-thread mode | A sweep that only reads asks nothing; a `full` thread asks nothing (permissions.md) |
| G5 | Nothing other people see, and nothing permanent, happens without a yes in a thread whose mode asks | A `supervised` thread asks before an edit; an `auto` thread asks before an act (permissions.md) |
| G6 | Bring your own model: any pi provider, with Relay as one option | Switching provider is a setting, not code |
| G7 | Open files: bots, skills and routines are readable by other agent tools | A bot file loads in another tool that reads Markdown with YAML frontmatter (bot-files.md §5) |
| G8 | Routines run while the window is closed | A 08:00 routine runs with only the core running (routines.md) |
| G9 | Bots run the app, and outside agents can too | A bot starts a thread with another bot and gets the answer back; `hato send` does the same from a terminal (control.md) |

## 3. Non-goals for the first version

- Mail, calendar and iMessage (D25). No connectors, no mail sync, no channel.
- Windows, an iOS app or a web UI. The core is one Node process; the client is Rune, for Mac and Linux.
- A Hato server, account, sync, telemetry or crash upload.
- Several human users in one instance. A thread has an `audience` of `private` or `shared`, but nothing in the first version creates a shared thread.
- A marketplace or bot sharing service.
- Browser or computer use in the core. A bot's web access is the model's built-in web search.

## 4. Constraints

- pi (`@earendil-works/pi-coding-agent`) and `@earendil-works/pi-ai`, pinned to 1.2.0.
- Node with `node:sqlite` (`DatabaseSync`) for the store.
- The Rune client pins one commit of Rune (`client/Cargo.toml`).
- No dependency on a third-party token broker. Model keys stay in the files the user starts the core with.
- dusk.bot is source-available under PolyForm Noncommercial: read for ideas, never copy code.

## 5. Quality targets

These are the product's edge: the least memory, the fastest replies and the tightest security of any bot app. Every change to the core or the client reports its effect on memory and speed; a change that makes one worse needs a reason.

- **Memory:** one core process for all bots, never one process per chat. The old app started one pi process per chat, about 100 MB each, so 20 chats cost about 2 GB; in one core the same 20 sessions measured 182 MB (A1).
- **Speed:** the model's wait is most of the time, so the core cuts what it sends: stable prompt sections for cache hits (A3), warm sessions, full tool descriptions, and the rules in §7.
- **Security:** no open port, the socket is 0600, the never-list in every mode (security.md).

| What | Target |
|---|---|
| Core start to `snapshot` answered with 500 threads | under 400 ms |
| Send to first `delta`, model time excluded | under 50 ms for a warm session, under 120 ms for a cold one |
| Core memory, 20 sessions after 200 messages each, no MCP | under 250 MB RSS (spike: 182 MB) |
| Client memory, window open, 500 threads | under 80 MB RSS |
| Prompt cache | at least 90% of input tokens read from cache from the second turn of a thread |
| Opening a thread with 2,000 messages | first page of 50 in under 30 ms |
| Data loss on a crash | none for committed state; at most the text of a run in progress |

### Measured 4 Dec 2026

Same bots, Haiku through Relay, one core, one run each:

| Harness | Memory | Tokens a turn | Read from cache |
|---|---|---|---|
| pi 1.2.0 (locked, D21) | 194 MB | 5.5k | 99% |
| OpenCode SDK 2.4.4 | 524 MB | 14.3k | — |

Code mode on against off, same bots: 194 MB with code mode, 174 MB without (D24).

## 6. Assumptions checked while building

Spikes ran 28 Nov 2026 on pi 1.2.0, Node 26.13.1.

| # | Assumption | Result |
|---|---|---|
| A1 | Many `AgentSession`s in one process stay small after real use | **Held.** 20 sessions × 201 messages (2 KB tool output each, 2,000 faux model calls): 0.66 MB heap per session, 182 MB RSS for the whole process |
| A2 | One MCP server process can serve all sessions | **Held, and built.** By default each session started its own server (3 sessions → 3 processes). One shared transport in `createTransport` gave 1 process and correct results for all 3; the core now gives each session the server's allow-listed tools |
| A3 | A section that changes between runs keeps the prompt cache | **Held as a section, failed as a prompt rewrite.** Haiku through Relay, 11.8k-token prefix, the state section changed before run 3: as `systemPromptOptions.sections`, run 3 read 11,859 tokens from cache; appended to the full prompt, run 3 read 0. Needs Relay `routing.session-affinity: true`; with it off, round-robin over 3 accounts gave 0 cache reads on every run |
| A4 | A child process of `Hato.app` is covered by the app's grants | Not needed: iMessage is out of the first version (D25) |
| A5 | `chat.db` records which message a reply answers | Not needed, same reason |
| A6 | `node:sqlite` handles WAL, FTS5 and one writer with readers | **Held** on Node 26 (SQLite 3.54.1): 10,000 FTS inserts in 643 ms while a reader thread ran 13,300 searches with 0 errors (max 5.5 ms); `contentless_delete` removes rows |

## 7. Core rules that came out of testing

Tested 28 Nov 2026 with two bots (Nami reads two job postings and hands the skill gaps to Jinbei; Jinbei builds a learning plan in Excalidraw over its MCP server), Grok through Relay, each board read back and checked by a program. Code in `core/bench/`. One model and one tool server, so the numbers are a first reading.

| Rule in the core | Why | Measured |
|---|---|---|
| A bot always sees the full description of every tool it may use | With descriptions hidden behind a search step, Jinbei guessed arguments | Hidden: 28 model turns, 10 of 17 calls failed. Shown: 2-3 turns, 0 failed |
| The bot file lists the MCP tools the bot may use (`hato.mcp`); nothing else is reachable | Tool descriptions are sent on every model turn | 14 tools 34.6 KB, 7 tools 23.9 KB per request; small task 35k → 27k tokens read |
| A bot hands off by writing `@bot` in its reply; `message_bot` is the explicit tool | The model sometimes wrote "message sent" without calling the hand-off tool | Tool: 5 of 9 hand-offs arrived, 4 model turns. Reply: 10 of 10, 2 turns |
| MCP tools that change data run in order; read-only tools (`readOnlyHint`) run in parallel | Four writes to one scene at once were rejected ("changed too often") | Large task: 12 → 5 model turns, 252k → 90k tokens read, 128 s → 79 s (medians) |
| An identical call that failed twice is not run a third time; a run stops after 3 turns of only failed calls | One run repeated the same failing calls 36 times | Covered by `core/bench/faux-handoff.ts` |
| Every failed tool call keeps its error text in the run record | The cause of failures could not be found without it | — |
| Code mode is on for every bot (D24; this replaces the earlier opt-in rule) | Scripts buy scriptable tool use for 20 MB | 194 MB with code mode, 174 MB without |

Not built: two bots writing to the same MCP server at once are not queued against each other. The in-order rule holds inside one bot's run.
