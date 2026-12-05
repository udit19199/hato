import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { connectCore, type Connection } from "../src/client.ts";
import type { ControlEvent, Thread } from "../src/domain.ts";
import { openStore } from "../src/store.ts";

const coreDir = new URL("..", import.meta.url).pathname;
const runs = Number(process.env.RUNS ?? 7);
const botCount = Number(process.env.BOTS ?? 1);
const children = new Set<ChildProcess>();
const temps: string[] = [];
const samples = new Map<string, number[]>();

process.on("exit", () => {
  for (const child of children) child.kill("SIGKILL");
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
process.on("SIGINT", () => process.exit(130));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rssMb = (pid: number) => Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim()) / 1024;
const record = (name: string, value: number) => samples.set(name, [...(samples.get(name) ?? []), value]);

function temp(): string {
  const dir = mkdtempSync("/tmp/hp-");
  temps.push(dir);
  return dir;
}

function workspace(root: string): string {
  const dir = join(root, "w");
  mkdirSync(join(dir, ".agents", "bots"), { recursive: true });
  for (let i = 1; i <= botCount; i++) {
    writeFileSync(join(dir, ".agents", "bots", `b${i}.md`), `---\nname: b${i}\ndescription: bot ${i}\n---\n\nYou are b${i}.\n`);
  }
  return dir;
}

async function startCore(root: string, state: string, work: string): Promise<{ child: ChildProcess; socket: string; readyMs: number }> {
  const socket = join(state, "control.sock");
  const started = performance.now();
  const child = spawn("node", ["src/server.ts", "--state", state, "--workspace", work, "--model", "faux/m"], {
    cwd: coreDir,
    env: { ...process.env, HOME: root, XDG_STATE_HOME: join(root, "x"), HATO_SERVER_FAUX: "1" },
    stdio: ["ignore", "ignore", "ignore"],
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  for (;;) {
    const ok = await new Promise<boolean>((resolve) => {
      const probe = connect(socket);
      probe.once("connect", () => {
        probe.destroy();
        resolve(true);
      });
      probe.once("error", () => resolve(false));
    });
    if (ok) return { child, socket, readyMs: performance.now() - started };
    if (performance.now() - started > 20_000) throw new Error("core did not open its socket");
    await sleep(2);
  }
}

async function stopCore(child: ChildProcess): Promise<void> {
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await exited;
}

async function reply(connection: Connection, idle: Map<string, () => void>, count: number): Promise<number> {
  const started = performance.now();
  await Promise.all(
    Array.from({ length: count }, async () => {
      const done = new Promise<void>((resolve) => connection.call<{ thread: Thread }>({ cmd: "create", bots: ["b1"], text: "hello" }, (r) => idle.set(r.thread.id, resolve)));
      await done;
    }),
  );
  return performance.now() - started;
}

async function lifeRun(): Promise<void> {
  const root = temp();
  const state = join(root, "s");
  const work = workspace(root);
  const first = await startCore(root, state, work);
  record("first start to socket (ms)", first.readyMs);
  await stopCore(first.child);
  const { child, socket, readyMs } = await startCore(root, state, work);
  record("start to socket (ms)", readyMs);
  await sleep(1000);
  record("RSS idle 1 s after ready (MB)", rssMb(child.pid!));
  const connection = await connectCore(socket);
  const idle = new Map<string, () => void>();
  const ran = new Set<string>();
  connection.onEvent = (event: ControlEvent) => {
    if (event.type === "run_start") ran.add(event.threadId);
    if (event.type === "idle" && ran.has(event.threadId)) idle.get(event.threadId)?.();
  };
  await connection.call({ cmd: "events" });
  for (const [total, batch] of [[1, 1], [5, 4], [20, 15]]) {
    record(`wall for ${batch} new thread(s), total ${total} (ms)`, await reply(connection, idle, batch));
    record(`RSS after ${total} replied (MB)`, rssMb(child.pid!));
  }
  await sleep(5000);
  record("RSS after 20 idle 5 s (MB)", rssMb(child.pid!));
  connection.close();
  const cliStart = performance.now();
  execFileSync("node", ["bin/hato.ts", "--socket", socket, "create", "b1", "hi", "--wait"], { cwd: coreDir, stdio: "ignore" });
  record("hato create --wait, cold CLI (ms)", performance.now() - cliStart);
  await stopCore(child);
  rmSync(root, { recursive: true, force: true });
}

async function storeRun(): Promise<void> {
  const root = temp();
  const state = join(root, "s");
  mkdirSync(state, { recursive: true });
  const store = openStore(join(state, "hato.db"));
  store.setSetting("model", "faux/m");
  for (let t = 0; t < 500; t++) {
    const thread = store.createThread({ kind: "direct", title: `Thread ${t}`, members: ["b1"] });
    for (let m = 0; m < 20; m++) store.addMessage({ threadId: thread.id, author: m % 2 ? { kind: "bot", botId: "b1" } : { kind: "user" }, text: `message ${m} in thread ${t} with some words` });
  }
  const long = store.createThread({ kind: "direct", title: "Long", members: ["b1"] });
  for (let m = 0; m < 2000; m++) store.addMessage({ threadId: long.id, author: { kind: "user" }, text: `long message ${m} with some words in it` });
  store.close();
  const { child, socket, readyMs } = await startCore(root, state, workspace(root));
  record("start to socket, 501 threads (ms)", readyMs);
  const connection = await connectCore(socket);
  for (let i = 0; i < runs + 2; i++) {
    const at = performance.now();
    await connection.call({ cmd: "snapshot" });
    const snapMs = performance.now() - at;
    const h = performance.now();
    await connection.call({ cmd: "history", threadId: long.id, limit: 2000 });
    const histMs = performance.now() - h;
    if (i < 2) continue;
    record("snapshot, 501 threads (ms)", snapMs);
    record("history, 2000 messages (ms)", histMs);
  }
  connection.close();
  await stopCore(child);
}

for (let i = 0; i < runs; i++) await lifeRun();
await storeRun();

const fmt = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const rows = [...samples].map(([name, values]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return [name, fmt(sorted[Math.floor(sorted.length / 2)]), fmt(sorted[0]), fmt(sorted[sorted.length - 1]), String(sorted.length)];
});
const widths = [0, 1, 2, 3, 4].map((c) => Math.max(...[["metric", "median", "min", "max", "n"], ...rows].map((r) => r[c].length)));
for (const row of [["metric", "median", "min", "max", "n"], ...rows]) console.log(row.map((cell, c) => (c === 0 ? cell.padEnd(widths[c]) : cell.padStart(widths[c]))).join("  "));
