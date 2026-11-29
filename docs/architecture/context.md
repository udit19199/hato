# Context: what a bot sees

The rule (decision D6, memory and ledger part replaced by D17): **a bot's threads never share a context window.** Continuity comes from the memory repo, the state file and recall, never from copying transcripts between threads.

## 1. The problem, with an example

Mail is in three threads: the Desk (a group with Calendar), a direct chat about a job offer, and an iMessage channel.

- If all three fed one session (the way some bots work), the Desk sweep would carry the offer negotiation in its context. Every turn costs more, compaction throws away the wrong things, and text from one chat can leak into another.
- If the three were fully separate, Mail in the Desk would not know it promised Priya a reply in the iMessage chat an hour ago.

Maestro keeps the sessions separate and passes only what matters across.

## 2. The layers

| Layer | Holds | Size cap | In every run? | Store |
|---|---|---|---|---|
| **Identity** | Workspace `AGENTS.md`, the bot file body, skill names and descriptions | AGENTS.md 4 KB, bot body 8 KB | Yes, stable | Files |
| **Memory** | The memory repo's `MEMORY.md`: lasting facts, one per bullet | 4 KB | Yes | Files |
| **State** | `.agents/state/<bot>.md`: the bot's open work across all its threads | 2 KB | Yes | File |
| **Thread** | This thread's own history, in its own pi session | pi's compaction | Yes, it is the session | pi JSONL |
| **Recall** | Other threads' messages | Tool result, 4,000 chars | Only when the bot calls a tool | `messages` + FTS |

The rest of the memory repo is read on demand with the ordinary file tools (`read`, `grep`); only `MEMORY.md` is in every run.

## 3. Assembly order

Stable parts first, so the provider's prompt cache holds across runs and threads:

```
[system]  pi base prompt + tool declarations                         (pi)
[system]  Workspace AGENTS.md                                       (context file)
[system]  Bot body                                                  (context file)
[system]  Skills list                                               (pi)
[system]  <maestro_rules> how to use memory and the state file </maestro_rules>   (fixed text)
[section] <memory> MEMORY.md </memory>                              (changes rarely)
[section] <state> the bot's state file </state>                     (changes often)
[section] <thread> kind, members, audience, channel, today's date and time </thread>
[section] <carry_over> summary of the previous episode </carry_over> (first run of an episode only)
...       this session's messages (pi)
[user]    the new input
```

- The `<memory>`, `<state>`, `<thread>` and `<carry_over>` blocks are set in the Maestro extension's `before_agent_start` handler through `systemPromptOptions.sections`. pi diffs the sections against what the model already has and appends one system message patching only the changed ones, so the earlier prefix stays cached on models that accept mid-conversation system messages (pi `docs/extensions.md` "before_agent_start"; assumption A3).
- The total of these blocks is capped at 3,000 tokens. Over the cap, MEMORY.md is cut from the end and the bot is told; the rest of the repo is still a `grep` away.

Example of the blocks for Nami's run in a group with Luffy:

```
<memory>
# Memory
- Udit works in Jaipur, IST [source: user; added: 2026-10-04]
- Priya Shah is a recruiter at Acme [source: maestro:th_384; added: 2026-11-12]
- See [[people]] for contacts and [[money]] for accounts
</memory>
<state>
# Open work
- Reply to Priya with Tue/Wed slots, promised in iMessage 1 h ago
- HDFC KYC upload due 30 Nov, only Udit can do it
</state>
<thread>group "Desk Fri 27 Nov" · members: Nami (lead), Luffy · private · now Fri 27 Nov 09:02 IST</thread>
```

## 4. The memory repo

Memory is an Agent Memory Repo (decision D17; the open spec is at https://cognition.com/agent-memory-repo): a folder of Markdown files with `MEMORY.md` as the entry point. Location is a setting (`memory_dir`, default `<workspace>/memory`; Udit's is `~/memory`). The format is exactly the spec:

- `MEMORY.md` is the entry point, with an index of `[[links]]` to the other files.
- One fact per one-line bullet. Metadata at the line end: `[source: ...; added: YYYY-MM-DD]`.
- `[[path]]` links are written from the repo root without `.md`.
- One fact in one place.

Maestro adds no keys or files of its own. `source` for a fact a bot learned in Maestro is `maestro:<thread id>`.

**Reads and writes** use pi's file tools scoped to the memory folder. There are no `memory_*` tools. The fixed rules text tells bots: search memory before asking the user; save a fact only if it will still be true and useful in a month; edit the existing bullet instead of adding a second one; never store secrets.

**One write at a time.** Writes from all sessions go through one queue in the core, so two bots never write the same file at once. If the folder is a git repo, the core commits after each write with message `memory: <file>` and, if a remote exists, pulls with rebase and pushes. A conflict is given back to the bot that wrote, which reads both versions and writes one (this is the spec's loop: clone, search, update, push).

## 4a. The state file

`.agents/state/<bot>.md` is the bot's open work across all its threads: plain Markdown the bot edits with the ordinary file tools, open items as one-line bullets. The bot removes an item when it is done. The rules text says: day-to-day state goes here, not in memory.

## 4b. Dreaming

Dreaming is a routine shipped with Maestro (off until the user turns it on, like every routine), default nightly, run by one bot the user picks. It does the two jobs from the spec: add memory from patterns across recent threads, and clean memory (merge duplicates, remove outdated entries, check sources to settle conflicts). It reads recent threads through the recall tools. In `supervised` mode it posts the proposed edits and waits; otherwise it applies them and posts a summary. The procedure is a skill (`dream`), not core code.

## 5. Recall

| Tool | Returns |
|---|---|
| `search_threads({ query, limit? })` | Up to 10 hits: thread title, date, author, a 200-character snippet, message id |
| `read_thread({ threadId, aroundMessageId?, limit? })` | Up to 30 messages around a point, 4,000 characters in total |

Both search only threads the bot is or was a member of, and obey the audience rule (§6). They read the transcript, not other sessions' model context.

## 6. Audience rule

- Every thread has an audience: `private` (only the owner and bots read it) or `shared` (other people are in it: an iMessage group with friends).
- **In a `shared` thread the memory and state sections are not loaded, file tools cannot read the memory folder or the state files, and recall returns only shared threads.**
- The core applies this when it builds the blocks, scopes the file tools and answers recall tools. The model is never trusted to filter.

## 7. Episodes and carry-over

When an episode closes (runtime.md §4), the core writes a carry-over: at most 600 characters, made by a small model call over the episode's transcript with the instruction "What would this bot need to continue, if this chat picked up tomorrow? Facts and open threads only." If the model call fails, the carry-over is the last three messages, cut.

The next episode's first run gets it in `<carry_over>`. Later runs in the episode do not; by then it is in the session's history.

Desktop threads rarely close episodes, so the carry-over matters mostly for iMessage and routines.
</content>
