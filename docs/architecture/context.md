# Context: what a bot sees

The rule (D6, with D17's memory): **a bot's threads never share a context window.** Continuity comes from the memory repo, the state file and the recall tools.

## 1. The layers

| Layer | Holds | Cap | In every run? |
|---|---|---|---|
| Identity | The workspace `AGENTS.md`, the bot file body, skill names and descriptions | 4,096 bytes, 8,192 bytes | Yes, stable |
| Memory | The memory repo's `MEMORY.md` | 4,096 bytes | Yes |
| State | `.agents/state/<bot>.md`, the bot's open work across its threads | 2,048 bytes | Yes |
| Thread | One line: kind, title, members, audience, date and time | — | Yes |
| Carry-over | The previous episode's summary, first run of an episode only | 600 characters | No |
| Recall | Other threads' messages | 10 hits or 30 messages, 4,000 characters | Only on a tool call |

The memory, state, thread and carry-over blocks together are capped at 12,000 bytes. Over the cap, `MEMORY.md` is cut first and the bot is told to grep the repo for the rest.

The rest of the memory repo is read on demand with the ordinary file tools. Only `MEMORY.md` is in every run.

## 2. Assembly

The Hato extension's `before_agent_start` handler writes the bot's instructions and the sections:

```
[system]  pi base prompt + tool declarations
[system]  customPrompt: bot body, the other bots in this conversation, the hato_rules text, the thread id
[section] <memory> MEMORY.md </memory>
[section] <state> the state file </state>
[section] <thread> kind, title, members, audience, now </thread>
[section] <carry_over> the previous episode's summary </carry_over>
...       this session's messages
[user]    the run's prompt: author: text lines
```

The sections go through pi's `systemPromptOptions.sections`, so stable parts stay in the provider's prompt cache. The fixed rules text (`hatoRules` in [`core/src/context.ts`](../../core/src/context.ts)) is the same for every bot:

> Search memory in <memory dir> before you ask the user. Save a fact only if it will still be true and useful in a month. Write one fact per one-line bullet and end it with [source: hato:<thread id>; added: YYYY-MM-DD]. Edit the existing bullet instead of adding a second one. Never store secrets. Day-to-day open work goes in the state file at <state file>, not in memory. Remove a state item when it is done.

## 3. The memory repo

Memory is an Agent Memory Repo: a folder of Markdown files with `MEMORY.md` as the entry point. The folder is the workspace's `memory/` by default, or `--memory <dir>`. The core adds nothing to the format: one fact per one-line bullet, `[[links]]` between files, `source` and `added` at the line end. A fact a bot learned in Hato has `source: hato:<thread id>`.

Reads and writes use pi's ordinary file tools. There are no `memory_*` tools.

**One write at a time.** After a successful `write` or `edit` whose path is inside the memory folder, the core hands the file to one queue ([`core/src/memory-writes.ts`](../../core/src/memory-writes.ts)). The queue runs, in order: `git add`, `git commit -m "memory: <file>"`; if a remote exists, `git pull --rebase` then `git push`. On a rebase conflict it aborts the rebase and posts the conflict back into the bot's thread ("Conflict in <file>: read both versions and write one."). A folder that is not a git repo is left as plain files; nothing fails.

## 4. The state file

`.agents/state/<bot>.md` is the bot's open work: plain Markdown, one-line bullets, edited with the ordinary file tools. It is read into the state section of every private run. It is not committed to git; only the memory repo is.

## 5. Recall

| Tool | Returns |
|---|---|
| `search_threads({ query, limit? })` | Up to 10 hits: message id, thread id and title, date, author, a 200-character snippet |
| `read_thread({ threadId, aroundMessageId?, limit? })` | Up to 30 messages around a point, 4,000 characters in total |

Both work only on threads the bot is a member of. In a shared thread they return only shared threads.

## 6. Audience

- Every thread is `private` or `shared`. Nothing in the first version creates a shared thread; the rules below hold anyway.
- **In a `shared` thread:** the memory and state sections are not built, file tools cannot read the memory folder or the state files, `bash` is refused outright, and recall returns only shared threads.
- The core applies these in code, when it builds the sections, gates the calls and answers the tools. The model is never trusted to filter.

## 7. Carry-over

Only routine threads have carry-over today. When a routine run ends, the thread's episode closes and a new one opens with the last 3 messages as the carry-over, cut to 600 characters (runtime.md §4). The first run of the new episode sees it; later runs have it in their session history.

## 8. Dreaming

Not shipped. The plan is a routine the user writes that reads recent threads with the recall tools and edits memory (build-plan.md).
