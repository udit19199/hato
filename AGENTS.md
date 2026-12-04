# hato

Native macOS SwiftUI app. Bots are the `.agents/bots/*.md` files of the workspace folder (Settings, `workspace_dir`); the app only reads them. All chats run in one Node core process (`core/`, pi SDK); Swift only routes messages and shows them. The model is Relay (127.0.0.1:8317, a separate repo) through pi's `relay` provider.

- Bot tools (hand-offs, Gmail over IMAP/SMTP, calendar requests) live in `hato/Pi/hato-pi.ts`. Calendar requests come back to Swift as a pi `input` request and run on EventKit in `MacCalendar.swift`.
- The redesign (one Node core on the pi SDK, Swift shell) is specified in `docs/architecture/`; start at its README. Approval rules are in `docs/architecture/permissions.md`: anything other people see, or that cannot be undone, asks first.
- Prove changes with the `verify-hato` skill in `.agents/skills/`.

Global coding rules apply (see home directory AGENTS.md).

## Direction and decisions

- Hato is a general, open-source bot platform on open standards: bots are `.agents/bots/<bot>.md` files (common frontmatter plus a `hato:` key), skills live in `.agents/skills/`, rules in `AGENTS.md`. Inference is bring-your-own; never assume Relay is the provider.
- pi is the harness (compaction, sessions, retries and MCP are not rebuilt). The shell is Swift over a typed core protocol. Mac only, local only: no Hato server or account. Hato state is in SQLite and model context in pi JSONL.
- One Node core process runs every chat (`use_core`, default on). A bot's threads never share one context window, yet continuity survives a channel such as iMessage. Skills are invoked by the agent, never pasted into the system prompt.
- The edge is least memory, fastest bots and tightest security of any bot app (28 Nov 2026: one pi process per chat used 116 MB; 20 sessions in the new core used 182 MB). Asking before a send is a per-chat permission mode (ask or bypass), not a feature to advertise.
- Permissions: reads, Hato-only changes and reversible changes to the user's own data run without asking; anything other people see or that is permanent becomes a non-blocking proposal.
- v1 mail is the user's own Gmail over IMAP with an app password; Google OAuth comes later if other users need it.
- Tool rules from tests: bots see full tool descriptions, the bot file lists its tools (`hato.mcp`), hand-off is an `@bot` mention in the reply, MCP writes run in order and reads in parallel, repeated failing calls are cut off. Numbers: `docs/architecture/requirements.md` sections 6 and 7.
- Code mode (model-written scripts for tool calls) is on for every bot (decided 4 Dec 2026). The 28 Nov test (same input, 5 runs each) found it no faster and 30-55 MB heavier; on 4 Dec the core used 194 MB with it against 174 MB without. Sluice is a separate project, not part of the first version.
- Web access for bots is the model's built-in web search only; no paid scraping services.
- UI direction: the Grok Bot layout, with craft after Emil Kowalski.
- Priorities: bot memory across chats and scheduled runs first, on the Agent Memory Repo layout and dreaming so other tools can share it.
- Testing means running real bots from the workspace folder, not many small scripted tests. Drive the app directly, without screenshots or window switching.
