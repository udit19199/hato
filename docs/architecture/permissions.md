# Access modes

Decision D16 (replaces D8 and D9): whether a bot asks before it acts is a setting on each thread, not a feature. It works the way T3 Code's Access setting does (`RuntimeMode` in `packages/contracts/src/orchestration.ts` of pingdotgg/t3code: Supervised, Auto-accept edits, Auto, Full access).

## 1. The modes

| Mode | Shown as | The bot asks before |
|---|---|---|
| `supervised` | Supervised | Every `edit` and every `act` |
| `auto` | Auto | Every `act` |
| `full` | Full access | Nothing |

- A thread's mode is picked in the composer and can change at any time. It applies from the next tool call.
- A new thread takes the default from Settings. The default ships as `full`, as in T3 Code.
- A bot file may set `maestro.max_mode`. The thread's mode is then never broader than that for this bot.

## 2. Tool kinds

The mode needs to know what a tool call does. Every tool has one kind, decided in code from the tool and its arguments, never from its name.

| Kind | Meaning | Examples |
|---|---|---|
| `read` | Changes nothing | `mail_search`, `mail_read`, `calendar_list`, `read_thread`, pi `read`, `grep`, `ls`, `find` |
| `edit` | Changes the user's own things, and the change can be reversed | pi `write`/`edit`, memory and state files, `mail_label`, `mail_draft`, calendar events with no guests, every app-control tool (control.md) |
| `act` | Other people see it, or it cannot be reversed, or it runs a command | `mail_send`, calendar events with guests, permanent deletes, pi `bash` |

MCP tools: `read` when the server marks the tool `readOnlyHint: true`, otherwise `act`. The user can change a tool's kind in Settings.

## 3. Asking

- The check is one pi `tool_call` handler in the core (pi `docs/extensions.md` "tool_call").
- When the mode says ask, the run waits. The thread shows the tool, its arguments and three answers: Allow, Allow for this chat, Deny. Deny can carry a note, which the bot receives as the tool's error.
- Other bots and other threads keep running while one run waits.
- Nothing else exists around this: no proposals, no hold timers, no undo list.

## 4. Runs nobody is watching

A run started by a routine or by an incoming message has nobody to answer a question.

- A routine file sets its own `mode` (routines.md §1). The default is `auto`.
- A call that would ask is refused, and the bot is told "Not allowed in this run". The run's last message lists what was refused, so the user can run it from the thread.

## 5. Never allowed

Blocked in every mode, in code:

- pi `bash` commands that delete the home folder, system folders or `/`, `mkfs`, `dd` to a disk, fork bombs and `sudo`. This checks the command text; it is not a sandbox (security.md §5).
- File tools that touch `~/.ssh`, `~/Library/Keychains` or Maestro's state folder.
