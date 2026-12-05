import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryWriter } from "../src/memory-writes.ts";
import { tempDir } from "./helpers.ts";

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

function repo(t: TestContext): string {
  const dir = tempDir(t, "hato-mem-");
  execFileSync("git", ["init", "-b", "main", dir], { encoding: "utf8", stdio: "ignore" });
  configure(dir);
  return dir;
}

function withRemote(t: TestContext): { base: string; remote: string; work: string } {
  const base = tempDir(t, "hato-mem-");
  const remote = join(base, "remote.git");
  const work = join(base, "work");
  execFileSync("git", ["init", "--bare", "-b", "main", remote], { encoding: "utf8", stdio: "ignore" });
  execFileSync("git", ["clone", remote, work], { encoding: "utf8", stdio: "ignore" });
  configure(work);
  writeFileSync(join(work, "MEMORY.md"), "# Memory\n- one\n");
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

test("commits the written file with the memory message", async (t) => {
  const dir = repo(t);
  const file = join(dir, "MEMORY.md");
  writeFileSync(file, "# Memory\n- one\n");
  const writer = createMemoryWriter(dir);
  assert.deepEqual(await writer.wrote(file), { committed: true });
  assert.equal(git(dir, "log", "-1", "--format=%s"), "memory: MEMORY.md");
  assert.deepEqual(await writer.wrote(file), { committed: false });
});

test("ten overlapping writes commit in call order with no lost write", async (t) => {
  const dir = repo(t);
  const writer = createMemoryWriter(dir);
  const calls = [];
  for (let i = 0; i < 10; i += 1) {
    const file = join(dir, `f${i}.md`);
    writeFileSync(file, `- fact ${i}\n`);
    calls.push(writer.wrote(file));
  }
  const results = await Promise.all(calls);
  assert.ok(results.every((r) => r.committed));
  const log = git(dir, "log", "--format=%s").split("\n").reverse();
  assert.deepEqual(log, Array.from({ length: 10 }, (_, i) => `memory: f${i}.md`));
  for (let i = 0; i < 10; i += 1) {
    assert.equal(readFileSync(join(dir, `f${i}.md`), "utf8"), `- fact ${i}\n`);
  }
});

test("a folder outside git reports no commit and no error", async (t) => {
  const dir = tempDir(t, "hato-mem-");
  const file = join(dir, "MEMORY.md");
  writeFileSync(file, "# Memory\n");
  assert.deepEqual(await createMemoryWriter(dir).wrote(file), { committed: false });
});

test("pulls an upstream change, rebases and pushes", async (t) => {
  const { base, remote, work } = withRemote(t);
  const other = clone(remote, join(base, "other"));
  writeFileSync(join(other, "people.md"), "- Priya is a recruiter\n");
  git(other, "add", ".");
  git(other, "commit", "-m", "other: add people");
  git(other, "push");

  const file = join(work, "MEMORY.md");
  writeFileSync(file, "# Memory\n- one\n- two\n");
  const result = await createMemoryWriter(work).wrote(file);
  assert.deepEqual(result, { committed: true });

  const remoteLog = git(remote, "log", "--format=%s", "main");
  assert.match(remoteLog, /other: add people/);
  assert.match(remoteLog, /memory: MEMORY\.md/);
  assert.equal(readFileSync(join(work, "people.md"), "utf8"), "- Priya is a recruiter\n");
  assert.equal(git(work, "status", "--porcelain"), "");
});

test("a rebase conflict comes back with the file names and aborts the rebase", async (t) => {
  const { base, remote, work } = withRemote(t);
  const other = clone(remote, join(base, "other"));
  writeFileSync(join(other, "MEMORY.md"), "# Memory\n- theirs\n");
  git(other, "add", ".");
  git(other, "commit", "-m", "other: change memory");
  git(other, "push");

  const file = join(work, "MEMORY.md");
  writeFileSync(file, "# Memory\n- ours\n");
  const result = await createMemoryWriter(work).wrote(file);
  assert.equal(result.committed, true);
  assert.match(result.conflict ?? "", /MEMORY\.md/);
  assert.match(result.conflict ?? "", /read both versions and write one/);
  assert.equal(readFileSync(file, "utf8"), "# Memory\n- ours\n");
  assert.equal(git(work, "log", "-1", "--format=%s"), "memory: MEMORY.md");
  assert.doesNotMatch(git(work, "status"), /rebase/);
});

test("a memory folder inside another repository is left alone", async (t) => {
  const dir = repo(t);
  writeFileSync(join(dir, "README.md"), "project\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "init");
  mkdirSync(join(dir, "memory"));
  const file = join(dir, "memory", "MEMORY.md");
  writeFileSync(file, "# Memory\n");
  assert.deepEqual(await createMemoryWriter(join(dir, "memory")).wrote(file), { committed: false });
  assert.equal(git(dir, "log", "--format=%s"), "init");
  assert.equal(git(dir, "status", "--porcelain"), "?? memory/");
});

test("staged unrelated changes stay staged and out of the memory commit", async (t) => {
  const dir = repo(t);
  writeFileSync(join(dir, "notes.md"), "draft\n");
  git(dir, "add", "notes.md");
  const file = join(dir, "MEMORY.md");
  writeFileSync(file, "# Memory\n");
  assert.deepEqual(await createMemoryWriter(dir).wrote(file), { committed: true });
  assert.equal(git(dir, "show", "--name-only", "--format=%s", "HEAD"), "memory: MEMORY.md\n\nMEMORY.md");
  assert.equal(git(dir, "status", "--porcelain"), "A  notes.md");
});
