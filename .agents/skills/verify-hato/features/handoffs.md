# Hand-offs and mentions

A bot hands work to another bot in the same thread by starting a sentence of its reply with an @mention. The named member wakes with the reply in its prompt, and each woken bot counts a hop; at `HOP_LIMIT` in `core/src/core.ts` nobody wakes. `send_to_thread` and `create_thread` reach other threads.

## What proves it

`core/tests/core.test.ts`, all offline:

- Two hand-offs posted back to back become one run of the target bot, with both texts in its prompt as `nami: ...` lines, and two hops.
- A reply that starts with `@beta` wakes beta once with that text in its prompt and counts a hop; a reply without a mention wakes nobody and counts none.
- At the hop limit a mention wakes nobody.
- A mention inside a sentence wakes nobody.
- A mention of a bot that is not a member wakes nobody; a member mention wakes the member.
- A bot runs on its own model; an unknown model is a clear run error.
- The repeat-failure guard: an identical call that failed twice is blocked the third time; three turns of only failures stop the run with `stopped after 3 turns of only failed tool calls`; six failures in one turn followed by a good call finishes.
- MCP calls that write run one after another.

`core/tests/server.test.ts` covers the same hand-off end to end through `src/server.ts` over the socket.

## Driving it

Offline, the tests above are the proof. A real-model hand-off shows in the crew run's `events.jsonl` as a `thread` event of kind `task`.

Result: `# fail 0` from `npm test`.
