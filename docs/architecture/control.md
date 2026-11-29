# App control

The benchmark is T3 Code, where an agent in one thread can read other threads, message them, start new ones and schedule work. Maestro's bots can do the same from any chat, and the same commands are open to outside agents over a local socket.

Example: Udit asks Luffy in one chat to "get Nami to list this week's applications and have Robin draft follow-ups". Luffy calls `list_threads`, finds Nami's chat, `send_to_thread` there, then `create_thread` with Robin and a task. The replies come back to Luffy's chat.

## 1. The tools

Always on for every bot. The kind of each is in permissions.md §2.

| Tool | Kind | What it does |
|---|---|---|
| `list_bots` | read | The workspace's bots: name, description, mention names |
| `list_threads({ query? })` | read | Threads, newest first, with title, members, last message time |
| `read_thread` | read | context.md §5 |
| `search_threads` | read | context.md §5 |
| `send_to_thread({ threadId, text, wake? })` | edit | Posts a message marked as from the sending bot and runs the thread's bots per runtime.md §2. `wake: false` posts without waking |
| `create_thread({ bots, title?, text })` | edit | Opens a thread with these bots and the first message; returns the id |
| `set_members({ threadId, add?, remove? })` | edit | Changes a thread's member list |
| `set_mode({ threadId, mode })` | edit | Sets the thread's access mode; never broader than the mode of the thread the caller is running in |

`reply_here` is not needed: a bot's reply already lands in the thread it runs in.

**Results.** When a message sent to another thread finishes its run there, that run's final text is posted back in the sender's thread and the sender is woken (same as hand-off results, runtime.md §6). With `wake: false` the result is posted but the sender is not woken.

## 2. Bots and routines are files

Bots live in `.agents/agents/<bot>.md` and routines in `routines.md` files, so a bot creates or changes a bot or a routine by writing the file with the ordinary file tools; the loader picks it up (bot-files.md §4). A routine a bot writes arrives off, like any routine, unless the thread's mode is `full`.

## 3. Hand-offs

Hand-offs inside a group stay an `@bot` mention in the reply (requirements.md §7). `message_bot` is replaced by `send_to_thread` and `create_thread`.

## 4. Limits

- A chain of bot-started runs is at most 4 hops and 12 runs from one user message (invariant 8).
- A bot cannot read or message threads whose audience is narrower than its current thread's (context.md §6).

## 5. Outside agents

The running app listens on a Unix socket in the state folder: file mode 0600, no network port. A small `maestro` command sends the same commands plus `thread.send` as the user and `events` (a stream of run events) as JSON lines. Used by other agent tools (Claude Code, T3 Code) and by the tests (operations.md §5).

```
maestro threads
maestro send <thread> "text"
maestro read <thread>
```
