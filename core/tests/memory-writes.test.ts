import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryWriter } from "../src/memory-writes.ts";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_SYSTEM = "/dev/null";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function configure(dir: string): void {
  git(dir, "config", "user.name", "Hato Test");
  git(dir, "config", "user.email", "hato@example.com");
  git(dir, "config", "commit.gpgsign", "false");
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "hato-memory-"));
  execFileSync("git", ["init", "-b", "main", dir], { encoding: "utf8", stdio: "ignore" });
  configure(dir);
  mkdirSync(join(dir, "memory"));
  return dir;
}

function withRemote(): { base: string; remote: string; work: string } {
  const base = mkdtempSync(join(tmpdir(), "hato-memory-"));
  const remote = join(base, "remote.git");
  const work = join(base, "work");
  execFileSync("git", ["init", "--bare", "-b", "main", remote], { encoding: "utf8", stdio: "ignore" });
  execFileSync("git", ["clone", remote, work], { encoding: "utf8", stdio: "ignore" });
  configure(work);
  mkdirSync(join(work, "memory"));
  writeFileSync(join(work, "memory", "MEMORY.md"), "# Memory\n- one\n");
  git(work, "add", ".");
  git(work, "commit", "-m", "init");
  git(work, "push", "-u", "origin", "main");
  return { base, remote, work };
}

function clone(remote: string, dir: string): string {
  execFileSync("git", ["clone", remote, dir], { encoding: "utf8", stdio: "ignore" });
  configure(dir);
  return dir;
}

test("commits the written file with the memory message", async () => {
  const dir = repo();
  const file = join(dir, "memory", "MEMORY.md");
  writeFileSync(file, "# Memory\n- one\n");
  const writer = createMemoryWriter(join(dir, "memory"));
  assert.deepEqual(await writer.wrote(file), { committed: true });
  assert.equal(git(dir, "log", "-1", "--format=%s"), "memory: memory/MEMORY.md");
  assert.deepEqual(await writer.wrote(file), { committed: false });
});

test("ten overlapping writes commit in call order with no lost write", async () => {
  const dir = repo();
  const writer = createMemoryWriter(join(dir, "memory"));
  const calls = [];
  for (let i = 0; i < 10; i += 1) {
    const file = join(dir, "memory", `f${i}.md`);
    writeFileSync(file, `- fact ${i}\n`);
    calls.push(writer.wrote(file));
  }
  const results = await Promise.all(calls);
  assert.ok(results.every((r) => r.committed));
  const log = git(dir, "log", "--format=%s").split("\n").reverse();
  assert.deepEqual(log, Array.from({ length: 10 }, (_, i) => `memory: memory/f${i}.md`));
  for (let i = 0; i < 10; i += 1) {
    assert.equal(readFileSync(join(dir, "memory", `f${i}.md`), "utf8"), `- fact ${i}\n`);
  }
});

test("a folder outside git reports no commit and no error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hato-memory-"));
  const file = join(dir, "MEMORY.md");
  writeFileSync(file, "# Memory\n");
  assert.deepEqual(await createMemoryWriter(dir).wrote(file), { committed: false });
});

test("pulls an upstream change, rebases and pushes", async () => {
  const { base, remote, work } = withRemote();
  const other = clone(remote, join(base, "other"));
  writeFileSync(join(other, "memory", "people.md"), "- Priya is a recruiter\n");
  git(other, "add", ".");
  git(other, "commit", "-m", "other: add people");
  git(other, "push");

  const file = join(work, "memory", "MEMORY.md");
  writeFileSync(file, "# Memory\n- one\n- two\n");
  const result = await createMemoryWriter(join(work, "memory")).wrote(file);
  assert.deepEqual(result, { committed: true });

  const remoteLog = git(remote, "log", "--format=%s", "main");
  assert.match(remoteLog, /other: add people/);
  assert.match(remoteLog, /memory: memory\/MEMORY\.md/);
  assert.equal(readFileSync(join(work, "memory", "people.md"), "utf8"), "- Priya is a recruiter\n");
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("a rebase conflict comes back with the file names and aborts the rebase", async () => {
  const { base, remote, work } = withRemote();
  const other = clone(remote, join(base, "other"));
  writeFileSync(join(other, "memory", "MEMORY.md"), "# Memory\n- theirs\n");
  git(other, "add", ".");
  git(other, "commit", "-m", "other: change memory");
  git(other, "push");

  const file = join(work, "memory", "MEMORY.md");
  writeFileSync(file, "# Memory\n- ours\n");
  const result = await createMemoryWriter(join(work, "memory")).wrote(file);
  assert.equal(result.committed, true);
  assert.match(result.conflict ?? "", /memory\/MEMORY\.md/);
  assert.match(result.conflict ?? "", /read both versions and write one/);
  assert.equal(readFileSync(file, "utf8"), "# Memory\n- ours\n");
  assert.equal(git(work, "log", "-1", "--format=%s"), "memory: memory/MEMORY.md");
  assert.doesNotMatch(git(work, "status"), /rebase/);
});
