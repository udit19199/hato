import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadBot } from "../src/bots.ts";

test("a bot file loads its hato fields and reports a bad one by field path", () => {
  const dir = mkdtempSync(join(tmpdir(), "hato-bots-"));
  const file = (hato: string, body = "You are Mail.") => {
    const path = join(dir, "mail.md");
    writeFileSync(path, `---\nname: mail\ndescription: Mail.\nhato:\n${hato}\n---\n\n${body}\n`);
    return path;
  };
  assert.equal(loadBot(file("  max_mode: auto")).maxMode, "auto");
  assert.throws(() => loadBot(file("  max_mode: strict")), /hato\.max_mode/);
  assert.throws(() => loadBot(file("  thinking: lots")), /hato\.thinking/);
  assert.throws(() => loadBot(file("  skills: mail-triage")), /hato\.skills/);
  assert.throws(() => loadBot(file("  max_mode: auto", "x".repeat(9000))), /8 KB/);
  const full = loadBot(file("  thinking: low\n  skills: [mail-triage]\n  mentions: [Inbox]"));
  assert.deepEqual([full.thinking, full.skillNames, full.mentions], ["low", ["mail-triage"], ["inbox"]]);
  writeFileSync(join(dir, "other.md"), "---\nname: mail\ndescription: Mail.\n---\n\nHi.\n");
  assert.throws(() => loadBot(join(dir, "other.md")), /must equal the file name/);
});
