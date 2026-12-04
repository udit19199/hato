# Runtime

How an input becomes runs, how runs use pi, and how bots work together.

## 1. Inputs

| Input | From | Thread |
|---|---|---|
| User message | Socket `send`/`create`, stdio `post` | The given thread |
| Routine fire | The scheduler (routines.md) | The routine's thread, new episode |
| Hand-off | `@bot` in a bot's reply, `message_bot`, `send_to_thread` or `create_thread` | The same thread, or another one |
| Hand-off result | A hand-off's target thread went idle | The sender's thread |

## 2. Who answers

A thread has an ordered member list; the first member is the lead.

1. Mentions are matched against each member's id and its `hato.mentions` names, at word boundaries, case-insensitive.
2. **User message with mentions:** those members run, in any order.
3. **User message without mentions:** the lead runs.
4. **Bot message with mentions:** those members run. These are hand-offs and count against the hop limit (§6).
5. Nobody is woken by a mention of a bot that is not a member.

Bots that answer the same message run in parallel, each in its own session. Each bot's prompt is every thread message it has not seen yet, written as `author: text` lines. The bot marks those messages as seen when the run starts. A wake that arrives during a run does not start a second run: the bot gets one follow-up run after the current one, with every message posted in the meantime.

A user message resets the thread's hop count, send depth and run chain.

## 3. Runs

- A run belongs to one bot in one thread. A bot runs one run at a time. There is no queue of runs per bot: waking a busy bot sets one pending follow-up.
- **Stop** (`stop`/`delete`) aborts the running bots with `session.abort()` and denies their open asks.
- **Final text:** the text parts of the last assistant message, plus the refused-calls note (permissions.md §5). It is posted as the bot's message when the run has no error.
- **Errors:** `run.error` is the thrown error's message, or the assistant message's `errorMessage` when its `stopReason` is `error`, or `model error`.

| Limit | Value | On the limit |
|---|---|---|
| Tool calls per run | 40 (`RUN_TOOL_LIMIT`) | Aborts: "Stopped after 40 tool calls" |
| Wall time per run | 15 minutes (`RUN_TIME_LIMIT_MS`) | Aborts: "Stopped after 15 minutes" |
| Identical call that already failed twice | — | The call is blocked with its earlier error |
| Turns where every tool call failed | 3 in a row | Aborts: "stopped after 3 turns of only failed tool calls" |
| Concurrent runs | 8 (`CONCURRENT_RUNS`) | Later runs wait for a slot |

The repeat guard keys on the exact tool name and JSON arguments, per run. It covers nested calls a script makes through code mode.

## 4. Sessions and episodes

- A session is one bot's `AgentSession` in one thread. Bots in a thread have separate sessions; the same bot in three threads has three sessions.
- A session's store is a pi JSONL file: `<sessions>/<thread>` for a one-bot thread, `<sessions>/<thread>-<bot>` for a multi-bot thread, and `-e<n>` appended when the thread is in episode n greater than 1. The core opens it with `SessionManager.continueRecent(cwd, dir)`.
- Compaction is pi's, enabled in the server's `SettingsManager`. It happens inside one session and does not close the episode.
- Sessions are disposed after 10 minutes idle (`SESSION_IDLE_MS`), or least recently used first when more than 24 are live (`LIVE_SESSIONS`); the check runs every 60 seconds. A disposed session reopens from its JSONL on the next run.
- A bot whose file changed gets its sessions disposed: at once when idle, after the current run when busy.
- **Episodes.** A thread gets its first episode on its first message. Only a routine run closes the open episode and opens a new one; the new episode's carry-over is the thread's last 3 messages, cut to 600 characters. There is no other command that starts an episode.

## 5. pi inside the core

One `ModelRuntime` for the whole core, built from `--models` and `--auth`. A bot's own `model` overrides the core default through `runtime.getModel(provider, id)`; an unknown model is an error for that bot's session.

Each session is created with:

| Option | Value |
|---|---|
| `cwd` | The thread's folder, the workspace by default |
| `agentDir` | `<runs>/agent` |
| `model`, `thinkingLevel` | The bot's model or the core default; `hato.thinking`, default `off` |
| `modelRuntime` | The core's one runtime |
| `resourceLoader` | The workspace `AGENTS.md` (first 4,096 bytes, the only context file), the bot's skills and the thread's skill paths, no prompt templates |
| `customTools` | `message_bot` and `save_draft` when the bot lists them, plus the app-control tools when a store exists |
| `sessionManager` | `continueRecent` on the session folder (§4) |
| `settingsManager` | Compaction on |

Tool selection depends on the bot file:

- `hato.tools` absent: pi's default built-in tools. The names are `read`, `bash`, `edit`, `write`, `ls`, `grep`, `find` and `powershell`.
- `hato.tools` a list, no MCP servers: those tools, plus the control tools and `codemode`.
- `hato.tools` a list, with MCP servers: `excludeTools` removes the built-ins the bot did not list. An empty list would also hide MCP tools, so this path uses the denylist form.

**MCP.** Servers come from `.agents/mcp.json` (`mcpServers` format). A bot's `hato.mcp` maps a server to the tool names it may use; every other tool of that server stays hidden. An unknown server name fails that bot's session. MCP tools the server does not mark `readOnlyHint: true` run one at a time; read-only tools run in parallel. The core sets this on every `turn_start`, because MCP tools register after the session starts. The server log is `<runs>/mcp.log`.

**Code mode.** On for every bot. The core adds pi's code-mode extension in `on` mode and activates the `codemode` tool. A script's tool calls pass the same `tool_call` gate as direct calls.

**The Hato extension** is one factory given to every session. It registers:

- `before_agent_start`: the bot's instructions (plus a list of the other bots and how to mention them), the fixed rules text, and the context sections (context.md §2).
- `tool_call`: the never-allowed check, the repeat guard, the shared-thread blocks, the mode decision and the ask (permissions.md).
- `turn_start`: MCP write ordering.
- `before_provider_request`: records the size of the tool declarations on the session's first request.

## 6. Hand-offs and messages to other threads

| Way | Where the work runs |
|---|---|
| `@bot` in a bot's reply | The mentioned member, in the same thread |
| `message_bot` | The named bot, in the same thread, even when it is not a member |
| `send_to_thread` | Another thread, as the sending bot |
| `create_thread` | A new `task` thread under the caller, with the given bots |

- **Mention hops:** a thread runs at most 8 hand-off runs from mentions in bot messages (`HOP_LIMIT`). At the limit, a mention wakes nobody.
- **Send depth:** a chain of `send_to_thread` and `create_thread` calls is at most 4 deep (`SEND_DEPTH_LIMIT`). Deeper is an error: "Hop limit reached (4). Answer with what you have."
- **Run chain:** one user message causes at most 12 runs in a thread (`CHAIN_RUN_LIMIT`).
- **Results:** when the target thread goes idle, the core posts its replies after the sent message as a `handoff_result` message in the sender's thread: `Answer from "<title>":` and the replies and failures, one per line. The sender is woken unless the call passed `wake: false`.
- A bot's message is marked `handoff` when it was sent from another thread.

## 7. Tools

| Tool | On when | Kind |
|---|---|---|
| `list_bots`, `list_threads`, `read_thread`, `search_threads`, `send_to_thread`, `create_thread`, `set_members`, `set_mode` | A store exists, for every bot | read or edit (control.md §1) |
| `message_bot`, `save_draft` | The bot's `hato.tools` lists them | `act` |
| pi built-ins (`read`, `write`, `edit`, `bash`, `ls`, `grep`, `find`) | Per `hato.tools` (§5) | per permissions.md §2 |
| MCP tools | Listed in `hato.mcp` | `read` when `readOnlyHint`, else `act` |
| `codemode` | Every session | `read` |

`save_draft` appends one draft to `<runs>/drafts.jsonl` and returns its number; it sends nothing.

## 8. Events

`CoreEvent` in [`core/src/core.ts`](../../core/src/core.ts) is mapped to the socket events in protocol.md §4:

| pi | Core |
|---|---|
| `message_update` with a text delta | `delta` |
| `tool_execution_start`, `tool_execution_end` | The run's tool record, then `tool` |
| `turn_start`, `turn_end` | Per-turn call and failure counts, usage, the repeat-failure guard |
| `prompt` resolves | The final text is posted, then `run_end` |

A run that fails before its session starts (unknown model, unknown MCP server) still produces `run_start` and `run_end` with the error.

## 9. Concurrency

One Node event loop. SQLite writes are short and synchronous; model, MCP and subprocess work is async. At most 8 runs at once; the rest wait for a slot. A slow tool never holds the writer.
