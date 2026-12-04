import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadBot } from "../src/bots.ts";

test("a bot file with an unknown max_mode does not load", () => {
  const dir = mkdtempSync(join(tmpdir(), "hato-bots-"));
  const file = (mode: string) => {
    const path = join(dir, `${mode}.md`);
    writeFileSync(path, `---\nname: mail\ndescription: Mail.\nhato:\n  max_mode: ${mode}\n---\n\nYou are Mail.\n`);
    return path;
  };
  assert.equal(loadBot(file("auto")).maxMode, "auto");
  assert.throws(() => loadBot(file("strict")), /hato\.max_mode/);
});
