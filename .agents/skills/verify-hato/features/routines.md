# Routines

A routine is a prompt on a schedule: one file in `.agents/hato/routines/<id>.md`. Frontmatter is `name` (equal to the file stem), `description`, and `hato:` with `version: 1`, `bots`, and exactly one of `cron` with `tz`, `every_minutes` from 15, `at`, or `mail` with a query. `lead` defaults to the first bot, `mode` to `auto`, `catch_up_hours` to 6, `notify` to `none`. The body is the prompt. Routines start off; switching one on is stored, not written to the file. Each routine keeps one thread and each run adds a new episode to it.

## What proves it

- `core/tests/routines.test.ts`: file loading and every invalid field, `nextFire` across DST edges and for step and list crons, missed slots, a slot firing once even with two schedulers, overlap recorded as skipped, a Mac asleep overnight running only the newest slot, `at` turning itself off, a disabled routine never firing.
- `client/tests/real_core.rs`: switching a routine on, running it now, and the run landing as a routine thread with the bot's reply.
- `client/tests/ui.rs`: the routines view lists each routine with a switch and Run now; choosing a chat closes it.
- `core/bench/crew.ts`: a routine fires at its scheduled time with no client attached, and the routine list comes back after the run.

## Driving it

Start the core as in [the skill](../SKILL.md) step 5 on a workspace with the routine file, then send the socket command the `hato` command does not wrap:

```sh
printf '{"id":1,"cmd":"routine_run","routineId":"<id>"}\n' | nc -U "$STATE/control.sock"
```

Result: the run's messages appear under `read` of the routine thread. Or turn the routine on and wait for its slot, which is what the crew run does.
