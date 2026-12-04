# Hand-offs and mentions

A bot reaches another bot two ways: `message_bot` in a tool call, and an @mention in a reply. Both wake the named bot with the text, post the hand-off to the thread as a line from the sender, and count hops; at `HOP_LIMIT` in `core/src/core.ts` nobody wakes.

## What proves it

`core/bench/faux-handoff.ts`, all offline:

- Two `message_bot` calls in one turn become one run of the target bot, with both texts in its first prompt and each posted to the thread authored by the sender.
- A reply ending in `@beta` wakes beta with that text in its prompt and counts a hop; a reply without a mention wakes nobody and counts none.
- At the hop limit a mention wakes nobody.
- A non-member mention wakes nobody; a member mention wakes the member; a thread with no members set wakes any bot.
- The repeat-failure guard: an identical failing call is recorded but not executed a third time; three turns of only failures abort the run with `stopped after 3 turns of only failed tool calls`; six failures in one turn followed by a good turn completes.

`core/bench/faux-server.ts` covers the same hand-off end to end through `src/server.ts`.

## Driving it

Offline only: the two faux benches above are the proof. A real-model hand-off shows in the crew run's `events.jsonl` as a `thread` event of kind `task`.

Result: `ALL PASS` from both, exit 0.
