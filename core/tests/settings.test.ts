import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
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

async function start(home: string) {
  const state = process.platform === "darwin" ? join(home, "Library", "Application Support", "Hato") : join(home, "state", "hato");
  const socket = join(state, "control.sock");
  const child: ChildProcess = spawn("node", ["src/server.ts"], {
    cwd: coreDir,
    env: { ...process.env, HOME: home, XDG_STATE_HOME: join(home, "state"), HATO_SERVER_FAUX: "1" },
    stdio: "ignore",
  });
  const deadline = Date.now() + 15_000;
  while (!existsSync(socket)) {
    assert.ok(Date.now() < deadline, "no socket");
    await new Promise((r) => setTimeout(r, 50));
  }
  const connection = connect(socket);
  await new Promise((r) => connection.once("connect", r));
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
  const stop = async () => {
    connection.end();
    child.kill("SIGTERM");
    await new Promise((r) => child.on("exit", r));
  };
  return { state, call, events, stop, kill: () => child.kill() };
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
