# Build plan

From today's app (current-state.md) to this design. Each step is one PR that leaves `main` working.

## 1. Order

Steps 1, 3, 4 and the group part of 5 of the old plan are built on branch `build-perf-calendar` as of 29 Nov 2026: the core process, `CoreClient`, chats, groups and @mention hand-offs. The order from here (decision D19):

Status on 4 Dec 2026, same branch: steps 2 to 4 pass with the real crew (`core/bench/crew.ts`). Step 5 has the mail and calendar tools in the core, tested against a scripted server only; the app password is still read from `mail.json`, not Keychain. Step 6 has the gate in the core and the picker and ask card in the app, with no real asked run yet. Not built: mail-triggered routines, `notify: imessage`, the 12-run cap, dreaming, steps 7 and 8.

| # | Step | Done when |
|---|---|---|
| 1 | **Real bot files**: the app and core load bots from the workspace's `.agents/bots/*.md`; the app's own `definition.json` library is removed after import | Udit's eleven Captains appear in the app and Luffy hands a question to Nami in a group |
| 2 | **App control**: control.md tools, the socket and the `hato` command | Luffy, from one chat, starts a thread with Nami and gets her answer back; `hato send` does the same from a terminal |
| 3 | **Memory**: memory repo sections, file tools scoped to it, the write queue with git, state files | A fact Nami saves in one chat is used by Jinbei in another, and appears as a commit in `~/memory` |
| 4 | **Routines and dreaming** | An 08:00 routine runs with the window closed; the dream routine proposes edits to memory |
| 5 | **Mail and calendar on the core** | App-password sign-in in under 2 minutes; every mail and calendar tool works |
| 6 | **Access modes** | A Supervised thread asks before an edit; a Full thread does not |
| 7 | **iMessage channel** | Self-chat replies and reply-to routing work from an iPhone |
| 8 | **Packaging**: bundled Node, signing, first-run setup | A clean Mac runs the app with no Node installed |

Each "Done when" is checked with the real Captains (decision D20).

## 2. Migrating data

- `conversations.json` → threads (direct or group, by member count) and messages, one episode each, marked imported.
- `bots/<id>/definition.json` → a bot file in the workspace's `.agents/bots/`; the old files are copied to `~/Workspace/hato/backup-<date>/` first. There is no ledger to migrate.
- Old pi session folders are not carried over. The first new message in an imported thread opens a new episode with a carry-over built from the imported transcript.
- `mail.json` app password → Keychain, then the file is removed (after the user's yes).

## 3. What gets deleted from today's code

`PiRPC.swift`, `PiSessions.swift`, `PiProtocol.swift`, `ConversationStore.swift`'s JSON persistence and `hato-pi.ts` once their steps land. `MacCalendar.swift` stays as the EventKit side of host requests.
