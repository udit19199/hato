# Threads and messages

A thread is create, send, history paging, mode, members, delete — all over the socket, so a client can do nothing the socket cannot.

## What proves it

- `client/tests/real_core.rs` `the_client_drives_the_real_core`: against `core/src/server.ts` with the scripted model — a direct chat answers; a group chat with two members answers member by member in mention order; `history` matches the model, a page before seq 3 with limit 1 reassembles the whole thread; `mode` and `members` return the changed thread; `delete` removes the thread and its messages and leaves the group; a new bot file reaches the bot list without a restart.
- `client/tests/protocol.rs`: every command serialises beside its id and round-trips.
- `client/tests/model.rs`: the reducer holds for each event shape above.
- `client/tests/ui.rs`: delete asks first, the members strip opens and closes, the header holds mode, members and delete.
- `core/tests/server.test.ts` and `core/tests/store.test.ts` cover the server ops and the store the socket sits on.

## Driving it

Start the core as in [the skill](../SKILL.md) step 5, then `create` with one bot and with two, `send --wait`, `read`, `members --add`, `mode`, `delete`, and read the thread back after each.

Result: every command prints JSON, and each change shows in the next `threads` or `read`. A thread never loses messages on `delete` of another, and a group's history stays put when members change.
