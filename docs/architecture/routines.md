# Routines

A routine is a prompt that runs by itself: on a schedule, or, later, when mail arrives. Example: "Weekdays at 08:00, Mail sweeps the inbox and posts a brief."

## 1. The file

One file per routine: `.agents/hato/routines/<id>.md`. The frontmatter is the setup; the body is the prompt. The loader is [`core/src/routines.ts`](../../core/src/routines.ts).

```markdown
---
name: morning-sweep
description: Inbox sweep and brief before work.
hato:
  version: 1
  bots: [mail, calendar]
  lead: mail
  schedule: { cron: "0 8 * * 1-5", tz: "Asia/Kolkata" }
  mode: auto
  catch_up_hours: 3
  notify: none
---

Sweep unread mail from the last 24 hours. Label newsletters and draft replies that need one.
End with a 5-line brief.
```

| Field | Required | Default | Check |
|---|---|---|---|
| `name` | yes | — | Must equal the file stem; the stem is the routine id |
| `description` | yes | — | Non-empty |
| `hato.version` | yes | — | Must be `1` |
| `hato.bots` | yes | — | Non-empty list of bot ids |
| `hato.lead` | no | The first of `hato.bots` | Must be one of `hato.bots` |
| `hato.schedule` | yes | — | Exactly one of the four kinds below |
| `hato.mode` | no | `auto` | `supervised`, `auto` or `full` |
| `hato.catch_up_hours` | no | `6` | A number, 0 or more |
| `hato.notify` | no | `none` | `none` or `imessage` (nothing sends today; iMessage is out of the first version) |

## 2. Schedules

| Kind | Frontmatter | Fires |
|---|---|---|
| `cron` | `{ cron: "0 8 * * 1-5", tz: "Asia/Kolkata" }` | Five fields: minute, hour, day of month, month, day of week. `*`, values, `a-b` ranges, `/step` and comma lists. The zone is required and must be a known time zone |
| `every` | `{ every_minutes: 60 }` | Every N minutes from when the routine was turned on. Minimum 15 |
| `at` | `{ at: "2026-12-01T09:00:00+05:30" }` | Once, with a time offset; turns itself off after it fires |
| `mail` | `{ mail: { query: "from:hdfcbank.com is:unread" } }` | The file parses, but nothing fires it: the core has no mail sync |

## 3. Turning on and off

- Routines arrive **off**. The user turns each one on from a client (`routine` command) and that state lives in the store (`routines.enabled`), not in the file. A copied routine never starts by itself.
- The routines folder is watched with a 300 ms debounce. A changed file is reloaded; a broken file is skipped with an `error` event and the other routines keep running.
- One routine has one thread, kind `routine`, titled with the routine id. Every run gets a new episode, so runs do not pile up context.

## 4. Firing

1. The scheduler keeps one timer for the earliest next fire among the enabled routines.
2. At fire time it claims the slot with a row in `routine_runs` keyed by `(routine_id, scheduled_for)`. That key is unique, so a slot fires at most once, even after a crash.
3. If the routine's previous run is still going, the outcome is `skipped_overlap`.
4. Otherwise it updates the thread's members and mode from the file, closes the open episode, opens a new one with the last 3 messages as carry-over, and posts the body as a `routine_prompt` from the user. The lead and any mentioned bots run.
5. When the thread is idle the outcome is `ran`, or `failed` if any run reported an error.

Routines fire only while the core runs. At start, on `wake` (the SwiftUI app sends it when the Mac wakes) and after every tick, the scheduler looks for slots between the last one and now. All but the newest are recorded as `missed`; the newest runs if it is within `catch_up_hours`, otherwise it is `missed` too. At most 100 missed slots are examined per routine. So a Mac asleep all night runs the 08:00 sweep once when the core starts at 09:30, and does not run a 02:00 check at 14:00.

## 5. Unattended rules

Every routine run is unattended and uses the file's `mode`. A call that would ask is refused with "Not allowed in this run", and the bot's final message lists every refused call. A thread reached from a routine run is unattended too.

## 6. Running one now

`routine_run` (socket) or `routine_run` (stdio op) runs a routine immediately, outside its schedule. A thread started that way runs the same steps as §4.

## 7. Dreaming

Not shipped. A dream routine would be an ordinary routine file that reads recent threads with the recall tools and edits the memory repo (context.md §8). The work is listed in build-plan.md.
