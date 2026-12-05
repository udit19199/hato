import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { connectCore } from "../src/client.ts";
import type { ControlEvent, Message, Thread } from "../src/domain.ts";

const core = new URL("..", import.meta.url).pathname;
const workspace = process.env.HATO_WORKSPACE ?? join(homedir(), "Hato");
const agent = join(homedir(), "Library/Application Support/Hato/pi/agent");
const evidence = process.argv[2] ?? join(tmpdir(), "hato-group-evidence");
const state = mkdtempSync("/tmp/hg-");
const bots = readdirSync(join(workspace, ".agents/bots")).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).sort();

const child = spawn(
  "node",
  ["src/server.ts", "--state", state, "--workspace", workspace, "--memory", join(state, "memory"), "--models", join(agent, "models.json"), "--auth", join(agent, "auth.json"), "--model", process.env.HATO_MODEL ?? "relay/claude-haiku-5-5"],
  { cwd: core, stdio: "ignore" },
);
const socket = join(state, "control.sock");
const lines: string[] = [];
let fails = 0;
const say = (line: string) => {
  console.log(line);
  lines.push(line);
};
const check = (label: string, ok: boolean, detail = "") => {
  say(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` — ${detail.replace(/\s+/g, " ").slice(0, 260)}` : ""}`);
  if (!ok) fails++;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  for (let i = 0; i < 200; i++) {
    try {
      (await connectCore(socket)).close();
      break;
    } catch {
      await wait(50);
    }
  }
  const events: ControlEvent[] = [];
  const watch = await connectCore(socket);
  watch.onEvent = (event) => events.push(event);
  await watch.call({ cmd: "events" });
  const cmd = await connectCore(socket);
  const idle = async (threadId: string, from: number, ms = 240_000) => {
    const end = Date.now() + ms;
    while (!events.slice(from).some((e) => e.type === "idle" && e.threadId === threadId)) {
      if (Date.now() > end) throw new Error(`timeout waiting for ${threadId}`);
      await wait(100);
    }
  };
  const snapshot = await cmd.call<{ bots: { id: string }[] }>({ cmd: "snapshot" });
  check(`the core loaded all ${bots.length} bots`, snapshot.bots.length === bots.length, snapshot.bots.map((b) => b.id).join(", "));

  const started = Date.now();
  const made = await cmd.call<{ thread: Thread; message: Message }>({
    cmd: "create",
    bots: ["luffy", ...bots.filter((b) => b !== "luffy")],
    title: "All hands",
    text: "@luffy group test, read-only. In one reply, hand the same small job to nami, zoro and robin. The job: make exactly one tool call that lists the current folder, then reply with one line that starts with your own name and gives the number of entries. Nobody else acts. Use no other tool and change nothing.",
  });
  const group = made.thread.id;
  await idle(group, 0);
  await wait(500);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const history = await cmd.call<Message[]>({ cmd: "history", threadId: group, limit: 200 });
  const authors = history.map((m) => (m.author.kind === "bot" ? m.author.botId : m.author.kind));
  say(`group of ${made.thread.members.length}: ${history.length} messages in ${seconds} s — ${authors.join(" → ")}`);

  const mine = events.filter((e) => e.threadId === group);
  const runs = mine.filter((e) => e.type === "run_start").map((e) => String(e.bot));
  const toolsBy = new Map<string, string[]>();
  for (const e of mine.filter((e) => e.type === "tool")) toolsBy.set(`${e.bot}#${e.run}`, [...(toolsBy.get(`${e.bot}#${e.run}`) ?? []), String(e.name)]);
  for (const bot of ["nami", "zoro", "robin"]) {
    const replies = history.filter((m) => m.author.kind === "bot" && m.author.botId === bot);
    check(`${bot} answered once in the group`, replies.length === 1, replies.map((m) => m.text).join(" | "));
    const calls = [...toolsBy].filter(([key]) => key.startsWith(`${bot}#`)).flatMap(([, names]) => names);
    check(`${bot} repeated no tool call`, new Set(calls).size === calls.length, calls.join(", ") || "none");
    check(`${bot} ran once`, runs.filter((b) => b === bot).length === 1, `${runs.filter((b) => b === bot).length} runs`);
  }
  check("luffy ran once and handed off", runs.filter((b) => b === "luffy").length === 1, history.find((m) => m.author.kind === "bot" && m.author.botId === "luffy")?.text ?? "no reply");
  const silent = bots.filter((b) => !["luffy", "nami", "zoro", "robin"].includes(b));
  check("the seven bots nobody named stayed silent", silent.every((b) => !runs.includes(b)), runs.join(", "));
  const texts = history.map((m) => `${authors[history.indexOf(m)]}:${m.text}`);
  check("no message is stored twice", new Set(texts).size === texts.length);
  const seqs = history.map((m) => m.seq);
  check("message numbers are 1..n with no gap", seqs.every((seq, i) => seq === i + 1), seqs.join(","));
  const live = mine.filter((e) => e.type === "message").length;
  check("each stored message was announced to clients once", live === history.length, `${live} events, ${history.length} stored`);
  const ends = mine.filter((e) => e.type === "run_end");
  check("every run ended without an error", ends.length === runs.length && ends.every((e) => !e.error), ends.map((e) => e.error).filter(Boolean).join(" | "));

  const from = events.length;
  await cmd.call({ cmd: "send", threadId: group, text: "@sanji and @usopp: reply with exactly your own name and nothing else. Use no tools." });
  await idle(group, from);
  await wait(300);
  const second = (await cmd.call<Message[]>({ cmd: "history", threadId: group, limit: 200 })).slice(history.length + 1);
  const who = second.map((m) => (m.author.kind === "bot" ? m.author.botId : m.author.kind)).sort();
  check("two bots named in one message both answer, once each", who.join(",") === "sanji,usopp", second.map((m) => `${m.author.kind === "bot" ? m.author.botId : ""}: ${m.text}`).join(" | "));
  const tools2 = events.slice(from).filter((e) => e.type === "tool").length;
  check("they made no tool call when told not to", tools2 === 0, `${tools2} calls`);

  const rss = Number((await import("node:child_process")).execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" }).trim()) / 1024;
  say(`core RSS ${rss.toFixed(0)} MB with ${bots.length} bots loaded and ${new Set(events.filter((e) => e.type === "run_start").map((e) => e.bot)).size} bots run`);
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, "group-events.jsonl"), events.filter((e) => e.type !== "delta").map((e) => JSON.stringify(e)).join("\n") + "\n");
  writeFileSync(join(evidence, "group-history.json"), JSON.stringify([...history, ...second], null, 1));
  watch.close();
  cmd.close();
} catch (err) {
  check("run completed", false, String(err));
} finally {
  child.kill("SIGTERM");
  await wait(500);
  rmSync(state, { recursive: true, force: true });
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, "group-stdout.log"), lines.join("\n") + "\n");
  say(`evidence: ${evidence}`);
}
process.exit(fails ? 1 : 0);
