import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { connectCore } from "../src/client.ts";
import type { ControlEvent, Thread } from "../src/domain.ts";

const coreDir = new URL("..", import.meta.url).pathname;

function workspace(dir: string): string {
  const ws = join(dir, "workspace");
  const bots = join(ws, ".agents", "bots");
  const routines = join(ws, ".agents", "hato", "routines");
  mkdirSync(bots, { recursive: true });
  mkdirSync(routines, { recursive: true });
  writeFileSync(join(bots, "alpha.md"), "---\nname: alpha\ndescription: first\n---\n\nYou are alpha.\n");
  writeFileSync(join(bots, "beta.md"), "---\nname: beta\ndescription: second\n---\n\nYou are beta.\n");
  writeFileSync(
    join(routines, "ping.md"),
    "---\nname: ping\ndescription: Says hello.\nhato:\n  version: 1\n  bots: [beta]\n  schedule: { every_minutes: 60 }\n---\n\nSay hello.\n",
  );
  return ws;
}

async function startServer(dir: string) {
  const child = spawn(
    "node",
    [
      "src/server.ts",
      "--models", join(dir, "models.json"),
      "--auth", join(dir, "auth.json"),
      "--sessions", join(dir, "state", "sessions"),
      "--runs", join(dir, "state", "runs"),
      "--state", join(dir, "state"),
      "--workspace", join(dir, "workspace"),
      "--model", "faux/m",
    ],
    { cwd: coreDir, env: { ...process.env, HATO_SERVER_FAUX: "1" }, stdio: ["ignore", "pipe", "ignore"] },
  );
  const output: Record<string, unknown>[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => output.push(JSON.parse(line) as Record<string, unknown>));
  const socket = join(dir, "state", "control.sock");
  const deadline = Date.now() + 15_000;
  while (!existsSync(socket)) {
    assert.ok(Date.now() < deadline, "no socket");
    await new Promise((r) => setTimeout(r, 50));
  }
  const connection = await connectCore(socket);
  const events: ControlEvent[] = [];
  connection.onEvent = (event) => events.push(event);
  await connection.call({ cmd: "events" });
  const waitFor = async (match: (e: ControlEvent) => boolean, from = 0): Promise<ControlEvent> => {
    const end = Date.now() + 15_000;
    for (;;) {
      const hit = events.slice(from).find(match);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`timed out; events: ${JSON.stringify(events.slice(-8))}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const exited = new Promise((r) => child.on("exit", r));
  const stop = async () => {
    connection.close();
    child.kill("SIGTERM");
    await exited;
  };
  return { socket, connection, events, output, waitFor, stop, kill: () => child.kill() };
}

const threadOf = (e: ControlEvent) => e.thread as Thread;

test("the server keeps threads in the store, serves the socket and runs a routine", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ws = workspace(dir);
  mkdirSync(join(ws, "memory"), { recursive: true });
  writeFileSync(join(ws, "memory", "MEMORY.md"), "# Memory\n- The owner works in IST\n");
  let server = await startServer(dir);
  t.after(() => server.kill());
  const hato = (...args: string[]) =>
    execFileSync("node", ["bin/hato.ts", "--socket", server.socket, ...args], { cwd: coreDir, encoding: "utf8", timeout: 20_000 });

  assert.deepEqual(await server.connection.call({ cmd: "routines" }), [{ id: "ping", description: "Says hello.", enabled: false }]);
  assert.equal(statSync(server.socket).mode & 0o777, 0o600);

  const desk = await server.connection.call<{ thread: Thread }>({ cmd: "create", bots: ["alpha", "beta"], title: "Desk", text: "@alpha hello" });
  const deskId = desk.thread.id;
  await server.waitFor((e) => e.type === "idle" && e.threadId === deskId);
  const runStart = server.events.findIndex((e) => e.type === "run_start" && e.threadId === deskId && e.bot === "alpha");
  const delta = server.events.findIndex((e) => e.type === "delta" && e.threadId === deskId);
  const alphaEnd = server.events.find((e) => e.type === "run_end" && e.threadId === deskId && e.bot === "alpha");
  const betaEnd = server.events.findIndex((e) => e.type === "run_end" && e.threadId === deskId && e.bot === "beta");
  const idle = server.events.findIndex((e) => e.type === "idle" && e.threadId === deskId);
  assert.ok(runStart >= 0 && delta > runStart, "run_start, then a streamed delta");
  assert.match(String(alphaEnd?.text), /alpha here/);
  assert.ok(betaEnd >= 0 && idle > betaEnd, "beta ran from the mention, then the thread went idle");
  const read = hato("read", deskId);
  assert.match(read, /@alpha hello/);
  assert.match(read, /alpha here/);
  assert.match(read, /beta done/);

  const created = hato("create", "alpha", "status please", "--wait");
  assert.match(created, /alpha here/);
  const made = await server.waitFor((e) => e.type === "thread" && threadOf(e).kind === "direct");
  assert.deepEqual(threadOf(made).members, ["alpha"]);
  assert.match(hato("threads"), /status please/);
  assert.match(hato("search", "status"), /status please/);

  const before = server.events.length;
  hato("create", "alpha,beta", "@alpha @beta status please", "--wait");
  const groupId = threadOf(await server.waitFor((e) => e.type === "thread" && threadOf(e).kind === "group" && threadOf(e).id !== deskId, before)).id;
  await server.waitFor((e) => e.type === "idle" && e.threadId === groupId, before);
  const split = readdirSync(join(dir, "state", "sessions"));
  assert.ok(split.includes(`${groupId}-alpha`) && split.includes(`${groupId}-beta`));
  assert.match(String(server.events.findLast((e) => e.type === "run_end" && e.bot === "beta")?.text), /beta done/);
  assert.equal(statSync(join(dir, "state", "hato.db")).mode & 0o777, 0o600);

  const first = server.events.length;
  await server.connection.call({ cmd: "routine_run", routineId: "ping" });
  const routineThread = (await server.waitFor((e) => e.type === "thread" && threadOf(e).kind === "routine", first)).threadId;
  await server.waitFor((e) => e.type === "idle" && e.threadId === routineThread, first);
  const again = server.events.length;
  await server.connection.call({ cmd: "routine_run", routineId: "ping" });
  await server.waitFor((e) => e.type === "idle" && e.threadId === routineThread, again);
  const sessions = readdirSync(join(dir, "state", "sessions"));
  assert.ok(sessions.includes(`${routineThread}-beta`));
  assert.ok(sessions.includes(`${routineThread}-beta-e2`));
  assert.equal(await server.connection.call({ cmd: "wake" }), null);
  assert.deepEqual(server.output, []);
  await server.stop();
  assert.equal(existsSync(server.socket), false);

  server = await startServer(dir);
  assert.match(hato("read", deskId), /beta done/);
  await server.stop();
});

test("socket clients hear the routine list when a switch changes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  workspace(dir);
  const server = await startServer(dir);
  t.after(() => server.kill());
  await server.connection.call({ cmd: "routine", routineId: "ping", enabled: true });
  const event = await server.waitFor((e) => e.type === "routines");
  assert.deepEqual(event, { type: "routines", threadId: "", routines: [{ id: "ping", description: "Says hello.", enabled: true }] });
  await server.stop();
});

test("a bot's session resumes after a restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hu-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  workspace(dir);
  let server = await startServer(dir);
  t.after(() => server.kill());
  const made = await server.connection.call<{ thread: Thread }>({ cmd: "create", bots: ["beta"], text: "first message" });
  await server.waitFor((e) => e.type === "idle" && e.threadId === made.thread.id);
  await server.stop();
  server = await startServer(dir);
  await server.connection.call({ cmd: "send", threadId: made.thread.id, text: "second message" });
  await server.waitFor((e) => e.type === "idle" && e.threadId === made.thread.id);
  await server.stop();
  const folder = join(dir, "state", "sessions", `${made.thread.id}-beta`);
  const files = readdirSync(folder);
  assert.equal(files.length, 1);
  assert.match(readFileSync(join(folder, files[0]!), "utf8"), /first message[\s\S]*second message/);
});
