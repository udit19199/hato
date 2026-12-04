# Access modes

Decision D16: whether a bot asks before it acts is a mode on each thread, not a feature. It works the way T3 Code's Access setting does.

## 1. The modes

| Mode | The bot asks before |
|---|---|
| `supervised` | Every `edit` and every `act` |
| `auto` | Every `act` |
| `full` | Nothing |

- A thread's mode is stored with the thread and can change at any time (`mode` command, `set_mode` tool). It applies from the next tool call.
- New threads start `full`.
- A bot file may set `hato.max_mode`. The bot's effective mode is then never broader than that cap, whichever mode the thread has.

## 2. Tool kinds

Every tool call gets one kind, from the tool and its arguments, in code (`toolKind` in [`core/src/permissions.ts`](../../core/src/permissions.ts)):

| Kind | Tools |
|---|---|
| `read` | `read`, `grep`, `ls`, `find`, `list_bots`, `list_threads`, `read_thread`, `search_threads`, `codemode` |
| `edit` | `write`, `edit`, `send_to_thread`, `create_thread`, `set_members`, `set_mode` |
| `act` | `bash`, and any tool not named above, including `message_bot` and `save_draft` |

MCP tools are `read` when the server marks the tool `readOnlyHint: true`, otherwise `act`.

## 3. The decision

`decide` runs on every tool call, inside pi's `tool_call` handler:

| Case | Result |
|---|---|
| The kind is `read` | Runs |
| The mode does not ask for this kind | Runs |
| The user answered "Allow for this chat" for this tool name in this thread | Runs |
| The run is unattended and the mode would ask | Refused |
| Otherwise | Asks |

## 4. Asking

- The run waits on a promise. The core emits an `ask` event (protocol.md §4) and the client shows the tool, its arguments and three answers: `allow`, `allow_chat`, `deny`.
- `allow_chat` adds the tool name to the thread's allowed set; later calls of that tool in that thread run without asking.
- `deny` can carry a note. The note (or "The user denied this call.") becomes the tool's error text, so the bot reads it.
- Other bots and other threads keep running while one run waits.
- Stopping or deleting a thread denies its open asks ("The run was stopped." / "The chat was deleted.").

## 5. Unattended runs

A routine run has nobody to answer a question, and so does any thread reached from one. A call that would ask is refused with "Not allowed in this run." Every refused call is listed at the end of the bot's final message, so the user can run it from the thread.

## 6. Never allowed

Blocked in every mode, in code, before the mode check:

| Call | Block |
|---|---|
| `bash` with `sudo`, `mkfs`, `dd` writing to a device, a fork bomb, or `rm` with `-r`/`-R` aimed at the home folder, a system root or `/` | The command never runs |
| File tools (`read`, `write`, `edit`, `ls`, `grep`, `find`) on `~/.ssh`, `~/Library/Keychains` or the state folder | The call never runs |
| `bash` in a shared thread | Refused |
| File tools reading the memory folder or state files in a shared thread | Refused |

The bash block checks the command text. It is not a sandbox; a bot with `bash` runs commands as the user (security.md §4).

## 7. What does not exist

No proposals, no hold timers, no undo list, no ledger, no per-tool settings screen. The mode, the kind and the never-list are the whole gate.
