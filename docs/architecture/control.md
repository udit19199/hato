# App control

A bot can read, message and start other threads from any chat. The same commands are open to outside agents over the control socket.

Example: the user asks Luffy to "get Nami to list this week's applications and have Robin draft follow-ups". Luffy calls `list_threads`, finds Nami's chat, posts there with `send_to_thread`, then opens a `task` thread with Robin through `create_thread`. The answers come back to Luffy's thread.

## 1. The tools

The app-control tools are always on for every bot, whenever a store exists. They are defined in [`core/src/control.ts`](../../core/src/control.ts).

| Tool | Kind | What it does |
|---|---|---|
| `list_bots` | read | The bots: id and description |
| `list_threads({ query? })` | read | Threads the caller is a member of, newest first: id, title, members, last activity |
| `read_thread({ threadId, aroundMessageId?, limit? })` | read | Up to 30 messages, 4,000 characters; member-only |
| `search_threads({ query, limit? })` | read | Up to 10 hits with thread, date, author and snippet |
| `send_to_thread({ threadId, text, wake? })` | edit | Posts as the sending bot and wakes the target thread's bots. `wake: false` posts without waking |
| `create_thread({ bots, title?, text })` | edit | Opens a `task` thread under the caller and posts the first message. Returns the new thread id |
| `set_members({ threadId, add?, remove? })` | edit | Changes the member list; a thread keeps at least one member |
| `set_mode({ threadId, mode })` | edit | Sets the thread's access mode |

Two more tools come from the bot file:

| Tool | Kind | What it does |
|---|---|---|
| `message_bot({ to, text })` | act | Hands work to another bot in the same thread. At most 8 hand-offs per thread |
| `save_draft({ to, channel, role_url, text })` | act | Appends a draft to `<runs>/drafts.jsonl` for the user to review. Sends nothing |

## 2. Reach

- A bot reads and searches only threads it is a member of.
- From a `shared` thread a bot reaches only `shared` threads. `send_to_thread`, `set_members` and `set_mode` refuse a private target with "Thread … is private. A shared chat cannot reach it."
- `set_mode` never sets a mode broader than the mode of the chat the bot is running in.
- `create_thread` copies the caller's audience and mode to the new thread.
- A self-addressed call is allowed; the sender is not woken by its own message.

## 3. Results

When the target thread goes idle, its replies after the sent message are posted in the sender's thread as an `Answer from "<title>":` message, and the sender is woken unless the call passed `wake: false`. Failed runs in the target are listed in the same message (runtime.md §6).

## 4. Limits

| Limit | Value |
|---|---|
| Hand-off mentions by bots in one thread | 8 (`HOP_LIMIT`) |
| `send_to_thread` / `create_thread` chain depth | 4 (`SEND_DEPTH_LIMIT`) |
| Runs caused by one user message in one thread | 12 (`CHAIN_RUN_LIMIT`) |

## 5. Outside agents

The core listens on `<state>/control.sock`, mode 0600, no network port. The `hato` command (`core/bin/hato.ts`) sends the same commands as the user:

```bash
hato bots                          # the bots
hato threads [query]               # threads, newest first
hato read <thread>                 # messages
hato search <query>                # full-text search
hato send <thread> "text" [--wait] # post as the user; --wait prints the bots' replies
hato create <bot[,bot]> "text" [--title t] [--wait]
hato members <thread> [--add a,b] [--remove c]
hato mode <thread> <supervised|auto|full>
hato events                        # every event as one JSON line
```

`--socket <path>` or `HATO_SOCKET` sets the socket. The default is `~/Library/Application Support/Hato/control.sock`. Sending is asynchronous: a client that wants the answer sends `events` before the command, waits for `idle` on that thread, then reads the thread. `--wait` does exactly that.

The same socket is what the Rune client uses; [`client/src/protocol.rs`](../../client/src/protocol.rs) is its typed mirror of protocol.md.
