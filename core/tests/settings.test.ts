import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import type { ControlEvent, SettingsInfo } from "../src/domain.ts";

const coreDir = new URL("..", import.meta.url).pathname;

type Reply = { id?: number; ok?: boolean; result?: unknown; error?: string; event?: ControlEvent };

function bot(workspace: string, name: string): void {
  const folder = join(workspace, ".agents", "bots");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${name}.md`), `---\nname: ${name}\ndescription: ${name} bot\n---\n\nYou are ${name}.\n`);
}

const stateOf = (home: string) => (process.platform === "darwin" ? join(home, "Library", "Application Support", "Hato") : join(home, "state", "hato"));

function spawnCore(home: string, args: string[]): ChildProcess {
  return spawn("node", ["src/server.ts", ...args], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, XDG_STATE_HOME: join(home, "state"), HATO_SERVER_FAUX: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function exitOf(home: string, args: string[] = []): Promise<{ code: number | null; stderr: string }> {
  const child = spawnCore(home, args);
  let stderr = "";
  child.stdout?.resume();
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
  return { code, stderr };
}

async function start(home: string, args: string[] = []) {
  const state = stateOf(home);
  const socket = join(state, "control.sock");
  const child = spawnCore(home, args);
  child.stderr?.resume();
  const output: Record<string, unknown>[] = [];
  createInterface({ input: child.stdout! }).on("line", (line) => output.push(JSON.parse(line) as Record<string, unknown>));
  const deadline = Date.now() + 15_000;
  let connection: Socket | undefined;
  while (!connection) {
    assert.ok(Date.now() < deadline, "no socket");
    await new Promise((r) => setTimeout(r, 50));
    connection = await new Promise<Socket | undefined>((resolve) => {
      const attempt = connect(socket);
      attempt.once("connect", () => resolve(attempt));
      attempt.once("error", () => resolve(undefined));
    });
  }
  const pending = new Map<number, (reply: Reply) => void>();
  const events: ControlEvent[] = [];
  createInterface({ input: connection }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply;
    if (reply.id !== undefined) pending.get(reply.id)?.(reply);
    else if (reply.event) events.push(reply.event);
  });
  let next = 1;
  const call = (body: Record<string, unknown>) =>
    new Promise<Reply>((resolve) => {
      const id = next++;
      pending.set(id, resolve);
      connection.write(`${JSON.stringify({ id, ...body })}\n`);
    });
  const exited = new Promise((r) => child.on("exit", r));
  const stop = async () => {
    connection.end();
    child.kill("SIGTERM");
    await exited;
  };
  return { state, socket, call, events, output, stop, exited, kill: (signal?: NodeJS.Signals) => child.kill(signal) };
}

const settings = async (core: Awaited<ReturnType<typeof start>>) => (await core.call({ cmd: "settings" })).result as SettingsInfo;

test("the core starts with no arguments, asks for a model, then chats once one is set", async (t) => {
  const home = mkdtempSync("/tmp/h-");
  bot(join(home, "Hato"), "alpha");
  const core = await start(home);
  t.after(() => {
    core.kill();
    rmSync(home, { recursive: true, force: true });
  });
  await core.call({ cmd: "events" });

  const first = await settings(core);
  assert.equal(first.workspace, join(home, "Hato"));
  assert.equal(first.model, "");
  assert.equal(first.memory, "");
  assert.equal(first.stateDir, core.state);
  assert.ok(first.models.some((m) => m.id === "faux/m"));

  const refused = await core.call({ cmd: "create", bots: ["alpha"], text: "hello" });
  assert.deepEqual([refused.ok, refused.error], [false, "Pick a model in Settings first."]);

  const set = await core.call({ cmd: "set", key: "model", value: "faux/m" });
  assert.equal((set.result as SettingsInfo).model, "faux/m");
  assert.deepEqual(core.events.filter((e) => e.type === "settings").map((e) => [e.threadId, (e.settings as SettingsInfo).model]), [["", "faux/m"]]);

  const created = await core.call({ cmd: "create", bots: ["alpha"], text: "hello" });
  assert.equal(created.ok, true);
  const deadline = Date.now() + 15_000;
  while (!core.events.some((e) => e.type === "idle")) {
    assert.ok(Date.now() < deadline, "no reply");
    await new Promise((r) => setTimeout(r, 20));
  }
  const thread = (created.result as { thread: { id: string } }).thread.id;
  const texts = ((await core.call({ cmd: "read", threadId: thread })).result as { text: string }[]).map((m) => m.text);
  assert.ok(texts.some((text) => text.includes("alpha here")));
  await core.stop();
});

test("set workspace reloads the bots, bad values change nothing and settings survive a restart", async (t) => {
  const home = mkdtempSync("/tmp/h-");
  const other = join(home, "other");
  bot(join(home, "Hato"), "alpha");
  bot(other, "gamma");
  let core = await start(home);
  t.after(() => {
    core.kill();
    rmSync(home, { recursive: true, force: true });
  });
  const names = async () => ((await core.call({ cmd: "bots" })).result as { id: string }[]).map((b) => b.id);
  assert.deepEqual(await names(), ["alpha"]);
  await core.call({ cmd: "events" });

  const moved = await core.call({ cmd: "set", key: "workspace", value: other });
  assert.equal((moved.result as SettingsInfo).workspace, other);
  assert.deepEqual(await names(), ["gamma"]);
  assert.equal(core.events.filter((e) => e.type === "settings").length, 1);

  const badModel = await core.call({ cmd: "set", key: "model", value: "faux/nope" });
  assert.deepEqual([badModel.ok, badModel.error], [false, 'Unknown model "faux/nope".']);
  const badFolder = await core.call({ cmd: "set", key: "workspace", value: join(home, "missing") });
  assert.deepEqual([badFolder.ok, badFolder.error], [false, `The folder "${join(home, "missing")}" does not exist.`]);
  const badKey = await core.call({ cmd: "set", key: "colour", value: "red" });
  assert.equal(badKey.ok, false);
  const after = await settings(core);
  assert.deepEqual([after.workspace, after.model], [other, ""]);
  assert.equal(core.events.filter((e) => e.type === "settings").length, 1);

  await core.call({ cmd: "set", key: "model", value: "faux/m" });
  await core.call({ cmd: "set", key: "memory", value: home });
  await core.stop();

  core = await start(home);
  const kept = await settings(core);
  assert.deepEqual([kept.workspace, kept.model, kept.memory], [other, "faux/m", home]);
  assert.deepEqual(await names(), ["gamma"]);
  await core.stop();
});

function tempHome(t: test.TestContext): string {
  const home = mkdtempSync("/tmp/h-");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("a second core on the same state folder exits and the first keeps its socket", async (t) => {
  const home = tempHome(t);
  const first = await start(home);
  t.after(() => first.kill());
  const second = await exitOf(home);
  assert.equal(second.code, 1);
  assert.match(second.stderr, /^Hato's core is already running\.$/m);
  assert.equal((await settings(first)).workspace, join(home, "Hato"));
  await first.stop();
  assert.equal(existsSync(first.socket), false);
});

test("a socket left by a killed core is replaced", async (t) => {
  const home = tempHome(t);
  const first = await start(home);
  first.kill("SIGKILL");
  await first.exited;
  assert.equal(existsSync(first.socket), true);
  const second = await start(home);
  t.after(() => second.kill());
  assert.equal((await settings(second)).stateDir, second.state);
  await second.stop();
});

test("a socket that cannot be opened stops the core with a message", async (t) => {
  const home = tempHome(t);
  mkdirSync(join(stateOf(home), "control.sock", "taken"), { recursive: true });
  const result = await exitOf(home);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^Hato's core could not open its socket at .+control\.sock: /m);
});

test("an unknown --model stops the core, and an existing state folder becomes private", async (t) => {
  const home = tempHome(t);
  mkdirSync(stateOf(home), { recursive: true, mode: 0o755 });
  const result = await exitOf(home, ["--model", "faux/nope"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^Unknown model "faux\/nope"\.$/m);
  assert.equal(statSync(stateOf(home)).mode & 0o777, 0o700);
});

test("the first start creates the bots folder; a missing stored workspace is reported once and watched until it appears", async (t) => {
  const home = tempHome(t);
  let core = await start(home);
  t.after(() => core.kill());
  assert.equal(existsSync(join(home, "Hato", ".agents", "bots")), true);
  await core.stop();

  rmSync(join(home, "Hato"), { recursive: true });
  core = await start(home);
  assert.equal(existsSync(join(home, "Hato")), false);
  const errors = () => core.output.filter((line) => line.ev === "error");
  const deadline = Date.now() + 5_000;
  while (errors().length === 0) {
    assert.ok(Date.now() < deadline, "no error event");
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(errors(), [{ ev: "error", message: `The workspace folder "${join(home, "Hato")}" does not exist.` }]);
  assert.deepEqual((await core.call({ cmd: "bots" })).result, []);

  bot(join(home, "Hato"), "alpha");
  for (;;) {
    const listed = (await core.call({ cmd: "bots" })).result as { id: string }[];
    if (listed.length > 0) {
      assert.deepEqual(listed.map((b) => b.id), ["alpha"]);
      break;
    }
    assert.ok(Date.now() < deadline + 10_000, "the new bots folder was not picked up");
    await new Promise((r) => setTimeout(r, 100));
  }
  await core.stop();
});

test("a set that fails partway changes nothing", async (t) => {
  const home = mkdtempSync("/tmp/h-");
  const other = join(home, "other");
  bot(join(home, "Hato"), "alpha");
  bot(other, "gamma");
  const locked = join(other, ".agents", "bots");
  chmodSync(locked, 0);
  t.after(() => {
    chmodSync(locked, 0o755);
    rmSync(home, { recursive: true, force: true });
  });
  const core = await start(home);
  t.after(() => core.kill());
  const refused = await core.call({ cmd: "set", key: "workspace", value: other });
  assert.equal(refused.ok, false);
  assert.match(refused.error ?? "", /EACCES/);
  assert.equal((await settings(core)).workspace, join(home, "Hato"));
  assert.deepEqual(((await core.call({ cmd: "bots" })).result as { id: string }[]).map((b) => b.id), ["alpha"]);
  await core.stop();
});
