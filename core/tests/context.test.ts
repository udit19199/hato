import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { HATO_RULES, contextSections, hatoRules, pathIsPrivate } from "../src/context.ts";
import { tempDir } from "./helpers.ts";
import type { Thread } from "../src/domain.ts";

const thread: Thread = {
  id: "th_384",
  kind: "group",
  title: "Desk Fri 27 Nov",
  audience: "private",
  mode: "auto",
  members: ["nami", "luffy"],
  parentThreadId: null,
  routineId: null,
  lastSeq: 0,
  lastActivityAt: "",
  createdAt: "",
};

const now = new Date("2026-11-27T03:32:00Z");

function workspace(t: TestContext): { dir: string; memoryDir: string; stateFile: string } {
  const dir = tempDir(t, "hato-ctx-");
  return { dir, memoryDir: join(dir, "memory"), stateFile: join(dir, ".agents", "state", "nami.md") };
}

test("rules name both paths", () => {
  const text = hatoRules({ memoryDir: "/w/memory", stateFile: "/w/.agents/state/nami.md" });
  assert.equal(text, HATO_RULES.replaceAll("{memory_dir}", "/w/memory").replaceAll("{state_file}", "/w/.agents/state/nami.md"));
  assert.match(text, /<hato_rules>/);
  assert.match(text, /never store secrets/i);
  assert.doesNotMatch(text, /\{memory_dir\}/);
});

test("memory is capped at 4 KB and says grep reaches the rest", (t) => {
  const { memoryDir, stateFile } = workspace(t);
  mkdirSync(memoryDir);
  writeFileSync(join(memoryDir, "MEMORY.md"), "# Memory\n" + "- a fact that is fairly long to fill the file quickly\n".repeat(200));
  const { sections, notes } = contextSections({ memoryDir, stateFile, thread, botId: "nami", now, timeZone: "Asia/Kolkata" });
  const memory = sections.memory;
  assert.ok(!memory.includes("<memory>"));
  assert.ok(Buffer.byteLength(memory) < 4096 + 160);
  assert.match(memory, /cut here/);
  assert.match(memory, /grep in .*memory/);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /cut here/);
});

test("missing files give no memory or state section", (t) => {
  const { memoryDir, stateFile } = workspace(t);
  const { sections, notes } = contextSections({ memoryDir, stateFile, thread, botId: "nami", now, timeZone: "Asia/Kolkata" });
  assert.deepEqual(Object.keys(sections), ["thread"]);
  assert.deepEqual(notes, []);
});

test("a shared thread loads neither memory nor state", (t) => {
  const { memoryDir, stateFile } = workspace(t);
  mkdirSync(memoryDir);
  mkdirSync(join(stateFile, ".."), { recursive: true });
  writeFileSync(join(memoryDir, "MEMORY.md"), "# Memory\n- Udit works in Jaipur\n");
  writeFileSync(stateFile, "# Open work\n- Reply to Priya\n");
  const { sections } = contextSections({
    memoryDir,
    stateFile,
    thread: { ...thread, audience: "shared" },
    botId: "nami",
    now,
    timeZone: "Asia/Kolkata",
  });
  assert.deepEqual(Object.keys(sections), ["thread"]);
});

test("sections carry their tags and the thread line has members and local time", (t) => {
  const { memoryDir, stateFile } = workspace(t);
  mkdirSync(memoryDir);
  mkdirSync(join(stateFile, ".."), { recursive: true });
  writeFileSync(join(memoryDir, "MEMORY.md"), "# Memory\n- Udit works in Jaipur [source: user; added: 2026-10-04]\n");
  writeFileSync(stateFile, "# Open work\n- Reply to Priya with Tue/Wed slots\n");
  const { sections } = contextSections({ memoryDir, stateFile, thread, botId: "nami", now, timeZone: "Asia/Kolkata", carryOver: "Priya asked for slots." });
  assert.deepEqual(Object.keys(sections), ["memory", "state", "thread", "carry_over"]);
  assert.equal(
    sections.thread,
    'group "Desk Fri 27 Nov" · members: nami (lead), luffy · private · now Fri 27 Nov 09:02 GMT+5:30',
  );
  assert.equal(sections.memory, "# Memory\n- Udit works in Jaipur [source: user; added: 2026-10-04]");
  assert.equal(sections.state, "# Open work\n- Reply to Priya with Tue/Wed slots");
  assert.equal(sections.carry_over, "Priya asked for slots.");
});

test("no carry_over section without a carry-over", (t) => {
  const { memoryDir, stateFile } = workspace(t);
  const { sections } = contextSections({ memoryDir, stateFile, thread, botId: "nami", now, timeZone: "Asia/Kolkata" });
  assert.equal(sections.carry_over, undefined);
});

test("the total is capped at 3,000 tokens by cutting memory from the end", (t) => {
  const { memoryDir, stateFile } = workspace(t);
  mkdirSync(memoryDir);
  mkdirSync(join(stateFile, ".."), { recursive: true });
  writeFileSync(join(memoryDir, "MEMORY.md"), "# Memory\n" + "- a fact\n".repeat(400));
  writeFileSync(stateFile, "# Open work\n" + "- an item\n".repeat(100));
  const carryOver = "x".repeat(9000);
  const { sections, notes } = contextSections({ memoryDir, stateFile, thread, botId: "nami", now, timeZone: "Asia/Kolkata", carryOver });
  const total = Object.values(sections).reduce((n, s) => n + Buffer.byteLength(s), 0);
  assert.ok(total <= 12000, `total ${total}`);
  assert.match(sections.memory, /cut here/);
  assert.ok(notes.some((n) => /cut here/.test(n)));
});

test("state is capped at 2 KB", (t) => {
  const { memoryDir, stateFile } = workspace(t);
  mkdirSync(join(stateFile, ".."), { recursive: true });
  writeFileSync(stateFile, "# Open work\n" + "- an item\n".repeat(400));
  const { sections, notes } = contextSections({ memoryDir, stateFile, thread, botId: "nami", now, timeZone: "Asia/Kolkata" });
  const body = sections.state;
  assert.ok(Buffer.byteLength(body) <= 2048);
  assert.ok(notes.some((n) => /state file/.test(n)));
});

test("pathIsPrivate resolves .. and relative paths against cwd", () => {
  const dir = join(tmpdir(), "hato-context-path");
  const paths = { memoryDir: join(dir, "memory"), stateDir: join(dir, ".agents", "state") };
  assert.equal(pathIsPrivate("MEMORY.md", paths, paths.memoryDir), true);
  assert.equal(pathIsPrivate("people.md", paths, paths.memoryDir), true);
  assert.equal(pathIsPrivate("../memory/people.md", paths, join(dir, "work")), true);
  assert.equal(pathIsPrivate("../../memory/people.md", paths, join(dir, "work", "nami")), true);
  assert.equal(pathIsPrivate("../work/nami.md", paths, join(dir, ".agents", "work")), false);
  assert.equal(pathIsPrivate(join(dir, ".agents", "state", "nami.md"), paths, dir), true);
  assert.equal(pathIsPrivate("../notes.md", paths, paths.memoryDir), false);
  assert.equal(pathIsPrivate("/etc/passwd", paths, dir), false);
  assert.equal(pathIsPrivate(dir, paths, dir), false);
});
