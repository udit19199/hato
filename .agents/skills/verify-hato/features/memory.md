# Memory and context

A bot's threads never share one context window. Each first message of a thread assembles the context: the Hato rules naming the memory folder and state file, `MEMORY.md` capped at 4 KB with a grep note for the rest, the bot's state file capped at 2 KB, and a carry-over section only when one exists; the total is capped at 3,000 tokens by cutting memory from the end. A memory write commits the file in the memory repo, rebase-pulls an upstream change and reports a conflict by file name.

## What proves it

- `core/tests/context.test.ts`: both paths named, the 4 KB and 2 KB caps with their cut notes, missing files give no section, a shared thread loads neither, section tags, no carry-over without one, the 3,000-token cap, and private-path resolution.
- `core/tests/memory-writes.test.ts`: the `memory: <file>` commit, ten overlapping writes in call order, a non-git folder committing nothing, pull-rebase-push, and a conflict returned with file names.
- `core/bench/crew.ts`: Nami writes one fact to `MEMORY.md` and it appears as a `memory: MEMORY.md` commit; Jinbei answers with the fact from another chat. `memory-git-log.txt` in the evidence folder holds the commit.

## Driving it

The crew run is the live proof; the tests are the fast one. A change to `core/src/context.ts` or `core/src/memory-writes.ts` runs the two test files, then the crew run when the change ships.

Result: `# fail 0` in both test files and the crew run's two memory PASS lines.
