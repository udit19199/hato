# Control socket protocol

The core serves one local Unix socket. Every client uses it: the Rune client, the `hato` command and outside agents. The code is [`core/src/socket.ts`](../../core/src/socket.ts); the types are [`core/src/domain.ts`](../../core/src/domain.ts); the Rust mirror is [`client/src/protocol.rs`](../../client/src/protocol.rs).

## 1. Transport

- One socket file, `<state>/control.sock`. The server sets its umask to `0o177` before listening, so the socket is mode 0600. There is no network port.
- Lines of JSON, one object per line, both directions.
- A request is `{"id": <number>, "cmd": "<name>", ...fields}`. The `id` is optional; a reply carries it back.
- A reply is `{"id": ..., "ok": true, "result": ...}` or `{"id": ..., "ok": false, "error": "<sentence>"}`.
- An event is `{"event": {...}}`.
- Errors are plain sentences (`Unknown command "x".`, `No thread "thr_…".`) and are shown to the user as is. Invalid JSON gets `Invalid JSON.` with `id: null`.

## 2. Connecting

1. Send any command. There is no handshake and no version check.
2. Send `snapshot` for the whole client state: bots, threads, routines, open asks and running runs.
3. Send `events` to subscribe. The reply comes first, then every event on that connection.
4. After a reconnect, send `snapshot` again. Events carry no sequence number, and run numbers restart with the core.

## 3. Commands

Twenty commands.

| Command | Fields | Result |
|---|---|---|
| `bots` | — | `BotInfo[]`: every loaded bot |
| `snapshot` | — | `{bots, threads, routines, asks, running}` (the five lists below) |
| `threads` | `query?` (title contains, case-insensitive) | `Thread[]`, newest activity first |
| `read` | `threadId`, `aroundMessageId?`, `limit?` (max 30) | `Message[]` around a message or the newest ones, at most 4,000 characters |
| `history` | `threadId`, `beforeSeq?`, `limit?` (default 50) | `Message[]`, oldest to newest |
| `search` | `query`, `limit?` (max 10) | `SearchHit[]` from full-text search |
| `send` | `threadId`, `text` | `Message`: the posted user message. Wakes the thread's bots (runtime.md §2) |
| `create` | `bots` (list), `text`, `title?` | `{thread, message}`. Kind `group` when more than one bot, else `direct`; author `user` |
| `members` | `threadId`, `add?`, `remove?` | `Thread` with the new member list |
| `mode` | `threadId`, `mode` (`supervised`/`auto`/`full`) | `Thread` with the new mode |
| `stop` | `threadId` | `null`. Aborts the thread's running bots and denies its open asks |
| `delete` | `threadId` | `null`. Disposes the thread's sessions and deletes it from the store |
| `answer` | `askId`, `decision` (`allow`/`allow_chat`/`deny`), `note?` | `null`. Wakes the waiting tool call (permissions.md §4) |
| `routines` | — | `RoutineInfo[]` |
| `routine` | `routineId`, `enabled` | `null`. Unknown id is an error |
| `routine_run` | `routineId` | `null`. Starts the routine now |
| `wake` | — | `null`. The scheduler re-checks missed slots, for example after the Mac wakes (routines.md §4) |
| `settings` | — | `SettingsInfo`: `{workspace, model, memory, stateDir, models}` |
| `set` | `key` (`workspace`/`model`/`memory`), `value` | `SettingsInfo` after the change. The value is stored |
| `events` | — | Subscribes this connection to the events below |

`send`, `create`, `members`, `mode`, `routine` and `routine_run` act as the user. A bot's own app-control tools go through the same bodies with the bot as author (control.md §1).

## 4. Events

Every event has `type` and `threadId`. Eleven types, from the `CoreEvent` type and the `emit` function in [`core/src/core.ts`](../../core/src/core.ts).

| `type` | Other fields | Meaning |
|---|---|---|
| `run_start` | `bot`, `run` | A bot started a run |
| `delta` | `bot`, `run`, `text` | New text from the model, one piece at a time |
| `tool` | `bot`, `run`, `name`, `ms?`, `isError?` | A tool call ended, with its duration and whether it failed |
| `run_end` | `bot`, `run`, `text?`, `error?`, `turns`, `usage` | The run ended. `usage` is `{input, output, cacheRead, cacheWrite}` |
| `message` | `author`, `text`, `message?` | A message was appended. `message` is the stored `Message` |
| `thread` | `thread?` | A thread changed. `thread` is the stored `Thread` |
| `bots` | `threadId: ""`, `bots` | The bot list changed |
| `routines` | `threadId: ""`, `routines` | The routine list or a switch changed |
| `settings` | `threadId: ""`, `settings` | A setting changed |
| `ask` | `bot`, `run`, `id`, `tool`, `input`, `toolKind` | A tool call waits for the user's answer |
| `idle` | — | Nothing runs or waits in the thread |

`run` is the index of the run in the core's list for this process. It is not stored and restarts at 0 when the core starts.

A client that misses an event recovers by sending `snapshot` again. `delta` text is not stored while streaming; `run_end.text` is the final text, and the stored `message` is the record.

## 5. Types

The shapes below are the JSON on the wire. They are the same shapes the core stores.

### Thread

| Field | Type | Notes |
|---|---|---|
| `id` | string | `thr_<ulid>` |
| `kind` | `direct` \| `group` \| `routine` \| `task` | |
| `title` | string | |
| `audience` | `private` \| `shared` | |
| `mode` | `supervised` \| `auto` \| `full` | |
| `members` | string[] | Bot ids, in order. The first is the lead |
| `parentThreadId` | string \| null | Set on `task` threads |
| `routineId` | string \| null | Set on `routine` threads |
| `lastSeq` | number | Last message sequence in the thread |
| `lastActivityAt` | ISO 8601 | |
| `createdAt` | ISO 8601 | |

### Message

| Field | Type | Notes |
|---|---|---|
| `id` | string | `msg_<ulid>` |
| `threadId` | string | |
| `seq` | number | Starts at 1, gap-free per thread |
| `episodeId` | string | `ep_<ulid>` |
| `author` | `{kind: "user"}` \| `{kind: "bot", botId}` \| `{kind: "system"}` | |
| `kind` | `chat` \| `handoff` \| `handoff_result` \| `routine_prompt` \| `episode_break` | |
| `text` | string | |
| `createdAt` | ISO 8601 | |

### Other shapes

| Shape | Fields |
|---|---|
| `BotInfo` | `id`, `description` |
| `RoutineInfo` | `id`, `description`, `enabled` |
| `Ask` | `id`, `threadId`, `bot`, `tool`, `input` (any JSON), `toolKind` |
| `Running` | `threadId`, `botId`, `run` |
| `SearchHit` | `messageId`, `threadId`, `threadTitle`, `author`, `createdAt`, `snippet` (200 characters) |
| `toolKind` | `read` \| `edit` \| `act` (permissions.md §2) |

## 6. Example

```
→ {"id":1,"cmd":"snapshot"}
← {"id":1,"ok":true,"result":{"bots":[…],"threads":[…],"routines":[],"asks":[],"running":[]}}
→ {"id":2,"cmd":"events"}
← {"id":2,"ok":true}
→ {"id":3,"cmd":"send","threadId":"thr_01JD…","text":"@mail any replies from Priya?"}
← {"event":{"type":"thread","threadId":"thr_01JD…","thread":{…}}}
← {"event":{"type":"message","threadId":"thr_01JD…","author":"user","text":"@mail any replies from Priya?","message":{…}}}
← {"id":3,"ok":true,"result":{"id":"msg_01JD…","seq":12,…}}
← {"event":{"type":"run_start","threadId":"thr_01JD…","bot":"mail","run":7}}
← {"event":{"type":"tool","threadId":"thr_01JD…","bot":"mail","run":7,"name":"search_threads","ms":12,"isError":false}}
← {"event":{"type":"delta","threadId":"thr_01JD…","bot":"mail","run":7,"text":"No replies"}}
← {"event":{"type":"message","threadId":"thr_01JD…","author":"mail","text":"No replies yet.","message":{…}}}
← {"event":{"type":"run_end","threadId":"thr_01JD…","bot":"mail","run":7,"text":"No replies yet.","turns":1,"usage":{…}}}
← {"event":{"type":"idle","threadId":"thr_01JD…"}}
```

The reply to `send` can arrive before the events its message caused, because the core writes the message first and then runs the bots.
