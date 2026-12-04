import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

const coreDir = new URL("..", import.meta.url).pathname;

type Event = Record<string, unknown>;

function startServer(dir: string) {
  const child = spawn(
    "node",
    [
      "src/server.ts", "--stdio",
      "--models", join(dir, "models.json"),
      "--auth", join(dir, "auth.json"),
      "--sessions", join(dir, "state", "sessions"),
      "--runs", join(dir, "state", "runs"),
      "--state", join(dir, "state"),
      "--workspace", join(dir, "workspace"),
    ],
    { cwd: coreDir, env: { ...process.env, HATO_SERVER_FAUX: "1" }, stdio: ["pipe", "pipe", "ignore"] },
  );
  const events: Event[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => events.push(JSON.parse(line) as Event));
  const waitFor = async (match: (e: Event) => boolean, from = 0): Promise<Event> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const hit = events.slice(from).find(match);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`timed out; events: ${JSON.stringify(events.slice(-8))}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const op = (body: Event) => child.stdin.write(`${JSON.stringify(body)}\n`);
  const stop = async () => {
    op({ op: "shutdown" });
    await new Promise((r) => child.on("exit", r));
  };
  return { events, waitFor, op, stop, kill: () => child.kill() };
}

function boot(server: ReturnType<typeof startServer>) {
  server.op({ op: "config", defaultModel: "faux/m" });
  server.op({
    op: "bots",
    bots: [
      { key: "K-A", name: "alpha", description: "first", instructions: "You are alpha." },
      { key: "K-B", name: "beta", description: "second", instructions: "You are beta." },
    ],
  });
}

test("the server keeps threads in the store, serves the socket and runs a routine", async (t) => {
  t.after(() => server.kill());
  const dir = mkdtempSync(join(tmpdir(), "hato-server-"));
  const routines = join(dir, "workspace", ".agents", "hato", "routines");
  mkdirSync(routines, { recursive: true });
  mkdirSync(join(dir, "workspace", "memory"), { recursive: true });
  writeFileSync(join(dir, "workspace", "memory", "MEMORY.md"), "# Memory\n- The owner works in IST\n");
  writeFileSync(
    join(routines, "ping.md"),
    "---\nname: ping\ndescription: Says hello.\nhato:\n  version: 1\n  bots: [beta]\n  schedule: { every_minutes: 60 }\n---\n\nSay hello.\n",
  );
  const socket = join(dir, "state", "control.sock");
  const hato = (...args: string[]) =>
    execFileSync("node", ["bin/hato.ts", "--socket", socket, ...args], { cwd: coreDir, encoding: "utf8", timeout: 20_000 });

  let server = startServer(dir);
  await server.waitFor((e) => e.ev === "ready");
  boot(server);
  const listed = await server.waitFor((e) => e.ev === "routines");
  assert.deepEqual(listed.routines, [{ id: "ping", description: "Says hello.", enabled: false }]);
  assert.equal(statSync(socket).mode & 0o777, 0o600);

  server.op({ op: "thread", thread: "T1", members: ["K-A", "K-B"], title: "Desk" });
  server.op({ op: "post", thread: "T1", text: "@alpha hello", wake: ["K-A"] });
  await server.waitFor((e) => e.ev === "idle" && e.thread === "T1");
  const desk = hato("read", "T1");
  assert.match(desk, /@alpha hello/);
  assert.match(desk, /alpha here/);
  assert.match(desk, /beta done/);

  const created = hato("create", "alpha", "status please", "--wait");
  assert.match(created, /alpha here/);
  const made = await server.waitFor((e) => e.ev === "thread" && e.threadKind === "direct");
  assert.deepEqual(made.members, ["K-A"]);
  assert.match(hato("threads"), /status please/);
  assert.match(hato("search", "status"), /status please/);

  hato("create", "alpha,beta", "@alpha @beta status please", "--wait");
  const group = { thread: { id: String((await server.waitFor((e) => e.ev === "thread" && e.threadKind === "group")).thread) } };
  await server.waitFor((e) => e.ev === "idle" && e.thread === group.thread.id);
  const split = readdirSync(join(dir, "state", "sessions"));
  assert.ok(split.includes(`${group.thread.id}-K-A`) && split.includes(`${group.thread.id}-K-B`));
  assert.match(String(server.events.findLast((e) => e.ev === "run_end" && e.bot === "K-B")?.text), /beta done/);
  assert.equal(statSync(join(dir, "state", "hato.db")).mode & 0o777, 0o600);

  const before = server.events.length;
  server.op({ op: "routine_run", id: "ping" });
  const routineThread = await server.waitFor((e) => e.ev === "thread" && e.threadKind === "routine", before);
  await server.waitFor((e) => e.ev === "idle" && e.thread === routineThread.thread, before);
  const again = server.events.length;
  server.op({ op: "routine_run", id: "ping" });
  await server.waitFor((e) => e.ev === "idle" && e.thread === routineThread.thread, again);
  const sessions = readdirSync(join(dir, "state", "sessions"));
  assert.ok(sessions.includes(String(routineThread.thread)));
  assert.ok(sessions.includes(`${String(routineThread.thread)}-e2`));
  assert.deepEqual(server.events.filter((e) => e.ev === "error"), []);
  await server.stop();
  assert.equal(existsSync(socket), false);

  server = startServer(dir);
  await server.waitFor((e) => e.ev === "ready");
  boot(server);
  await server.waitFor((e) => e.ev === "routines");
  assert.match(hato("read", "T1"), /beta done/);
  await server.stop();
});

test("socket clients hear the routine list when a switch changes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hato-routines-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const routines = join(dir, "workspace", ".agents", "hato", "routines");
  mkdirSync(routines, { recursive: true });
  writeFileSync(
    join(routines, "ping.md"),
    "---\nname: ping\ndescription: Says hello.\nhato:\n  version: 1\n  bots: [beta]\n  schedule: { every_minutes: 60 }\n---\n\nSay hello.\n",
  );
  const server = startServer(dir);
  t.after(() => server.kill());
  await server.waitFor((e) => e.ev === "ready");
  boot(server);
  await server.waitFor((e) => e.ev === "routines");

  const socket = connect(join(dir, "state", "control.sock"));
  t.after(() => socket.destroy());
  const lines: Event[] = [];
  createInterface({ input: socket }).on("line", (line) => lines.push(JSON.parse(line) as Event));
  const heard = async (match: (e: Event) => boolean): Promise<Event> => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const hit = lines.find(match);
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`timed out; lines: ${JSON.stringify(lines.slice(-8))}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  socket.write(`${JSON.stringify({ id: 1, cmd: "events" })}\n`);
  await heard((e) => e.id === 1);
  socket.write(`${JSON.stringify({ id: 2, cmd: "routine", routineId: "ping", enabled: true })}\n`);
  const event = await heard((e) => (e.event as Event | undefined)?.type === "routines");
  assert.deepEqual(event.event, { type: "routines", threadId: "", routines: [{ id: "ping", description: "Says hello.", enabled: true }] });
  await server.stop();
});

test("the core starts by itself from a workspace and a model", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hato-standalone-"));
  const bots = join(dir, "workspace", ".agents", "bots");
  mkdirSync(bots, { recursive: true });
  writeFileSync(join(bots, "alpha.md"), "---\nname: alpha\ndescription: first\n---\n\nYou are alpha.\n");
  const socket = join(dir, "state", "control.sock");
  const child = spawn(
    "node",
    [
      "src/server.ts", "--models", join(dir, "models.json"), "--auth", join(dir, "auth.json"),
      "--sessions", join(dir, "state", "sessions"), "--runs", join(dir, "state", "runs"),
      "--state", join(dir, "state"), "--workspace", join(dir, "workspace"), "--model", "faux/m",
    ],
    { cwd: coreDir, env: { ...process.env, HATO_SERVER_FAUX: "1" }, stdio: ["ignore", "ignore", "ignore"] },
  );
  t.after(() => child.kill());
  const deadline = Date.now() + 15_000;
  while (!existsSync(socket)) {
    assert.ok(Date.now() < deadline, "no socket");
    await new Promise((r) => setTimeout(r, 50));
  }
  const hato = (...args: string[]) =>
    execFileSync("node", ["bin/hato.ts", "--socket", socket, ...args], { cwd: coreDir, encoding: "utf8", timeout: 20_000 });
  assert.match(hato("bots"), /alpha/);
  assert.match(hato("create", "alpha", "hello", "--wait"), /alpha here/);
  child.kill("SIGTERM");
  await new Promise((r) => child.on("exit", r));
  assert.equal(existsSync(socket), false);
});
