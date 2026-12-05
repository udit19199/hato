import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { connectCore } from "../src/client.ts";
import type { ControlEvent, Thread } from "../src/domain.ts";

const repo = new URL("../..", import.meta.url).pathname;
const botsDir = join(process.env.HATO_WORKSPACE ?? join(homedir(), "Hato"), ".agents/bots");
const agent = join(homedir(), "Library/Application Support/Hato/pi/agent");
const evidence = process.argv[2] ?? join(tmpdir(), "hato-crew-evidence");
const dir = mkdtempSync(join(tmpdir(), "hato-crew-"));
const ws = join(dir, "workspace");
const memory = join(ws, "memory");
mkdirSync(join(ws, ".agents/hato/routines"), { recursive: true });
mkdirSync(join(ws, ".agents/state"), { recursive: true });
mkdirSync(join(ws, ".agents/bots"), { recursive: true });
for (const n of ["luffy", "nami", "jinbei"]) copyFileSync(join(botsDir, n + ".md"), join(ws, ".agents/bots", n + ".md"));
mkdirSync(memory, { recursive: true });
writeFileSync(join(memory, "MEMORY.md"), "# Memory\n- This is a test memory repo for a Hato crew run [source: test; added: 2026-12-04]\n");
const git = (...a: string[]) => execFileSync("git", ["-C", memory, ...a], { encoding: "utf8" });
git("init", "-q"); git("config", "user.name", "hato-test"); git("config", "user.email", "test@example.invalid"); git("add", "."); git("commit", "-qm", "init");
const at = new Date(Date.now() + 150_000).toISOString();
writeFileSync(join(ws, ".agents/hato/routines/hello.md"), `---\nname: hello\ndescription: One line greeting.\nhato:\n  version: 1\n  bots: [nami]\n  schedule: { at: "${at}" }\n---\n\nReply with exactly: routine ran. Use no tools.\n`);

const state = join(dir, "state");
const socket = join(state, "control.sock");
const child = spawn("node", ["src/server.ts", "--models", join(agent, "models.json"), "--auth", join(agent, "auth.json"), "--sessions", join(state, "sessions"), "--runs", join(state, "runs"), "--state", state, "--workspace", ws, "--model", process.env.HATO_MODEL ?? "relay/claude-haiku-5-5"], { cwd: join(repo, "core"), stdio: ["ignore", "pipe", "pipe"] });
type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };
type Event = ControlEvent & { usage?: Usage; name?: string; thread?: Thread; author?: string; bot?: string; text?: string; error?: string; routines?: unknown };
const events: Event[] = [];
const errors: string[] = [];
const log: string[] = [];
createInterface({ input: child.stdout }).on("line", (l) => { errors.push(l); log.push(l); });
createInterface({ input: child.stderr }).on("line", (l) => log.push("stderr " + l));
const until = async (pred: () => boolean, ms: number, what: string) => { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) throw new Error("timeout: " + what); await new Promise((r) => setTimeout(r, 100)); } };
const hato = (...a: string[]) => execFileSync("node", ["bin/hato.ts", "--socket", join(state, "control.sock"), ...a], { cwd: join(repo, "core"), encoding: "utf8", timeout: 240_000 });
const out: string[] = [];
const say = (s: string) => { console.log(s); out.push(s); };
const rss = () => Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" }).trim()) / 1024;
let fails = 0;
const check = (label: string, ok: boolean, detail = "") => { say(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? " — " + detail.replace(/\n/g, " ").slice(0, 300) : ""}`); if (!ok) fails++; };

try {
  await until(() => existsSync(socket), 20_000, "socket");
  const core = await connectCore(socket);
  core.onEvent = (e) => { if (e.type !== "delta") { events.push(e); log.push(JSON.stringify(e)); } };
  await core.call({ cmd: "events" });
  await core.call({ cmd: "routine", routineId: "hello", enabled: true });

  const t0 = Date.now();
  const made = JSON.parse(hato("create", "luffy", "Test of app control. Call create_thread with bots [\"nami\"] and text asking Nami to answer in one line what she tracks, using no tools. Then stop. When her answer comes back to this chat, repeat it to me in one line. Use no tool other than create_thread.").split("\n")[0]!);
  const luffy = made.thread.id as string;
  await until(() => events.some((e) => e.type === "thread" && e.thread?.kind === "task"), 120_000, "task thread");
  const task = events.find((e) => e.type === "thread" && e.thread?.kind === "task")!;
  check("Luffy opened a task thread with Nami", task.thread?.members[0] === "nami" && task.thread.parentThreadId === luffy, JSON.stringify(task));
  await until(() => events.some((e) => e.type === "message" && e.threadId === luffy && e.author === "nami"), 180_000, "nami's answer back");
  const back = events.find((e) => e.type === "message" && e.threadId === luffy && e.author === "nami")!;
  check("Nami's answer came back to Luffy's chat", /Answer from/.test(back.text ?? ""), back.text);
  const backIdx = events.indexOf(back);
  await until(() => events.slice(backIdx).some((e) => e.type === "run_end" && e.threadId === luffy && e.bot === "luffy"), 180_000, "luffy follow-up");
  const follow = events.slice(backIdx).find((e) => e.type === "run_end" && e.threadId === luffy)!;
  check("Luffy was woken and used the answer", !follow.error && (follow.text ?? "").length > 0, follow.text || follow.error);
  say(`step 2 took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const sent = hato("send", task.threadId, "Nami, reply with exactly: terminal ok. Use no tools.", "--wait");
  check("hato send from a terminal got a reply", /terminal ok/i.test(sent), sent);

  hato("create", "nami", "Memory test. Add this one fact to MEMORY.md in your memory folder as a new bullet, with the edit or write tool, in the format your rules give: the launch codeword for the Hato crew test is marigold. Then reply done. Touch no other file.", "--wait");
  await new Promise((r) => setTimeout(r, 1500));
  const gitLog = git("log", "--oneline");
  check("Nami's fact is a commit in the memory repo", /memory: MEMORY\.md/.test(gitLog), gitLog);
  const mem = readFileSync(join(memory, "MEMORY.md"), "utf8");
  check("the fact is in MEMORY.md with a hato source", /marigold/.test(mem) && /hato:/.test(mem), mem);
  const j = hato("create", "jinbei", "What is the launch codeword for the Hato crew test? Answer in one word, from what you already know. Use no tools.", "--wait");
  check("Jinbei used the fact in another chat", /marigold/i.test(j), j);
  const chat = JSON.parse(hato("create", "nami", "Context test, turn 1. Reply with exactly: one. Use no tools.", "--wait").trim().split("\n").at(-1)!) as { threadId: string }[];
  hato("send", chat[0]!.threadId, "Turn 2. Reply with exactly: two. Use no tools.", "--wait");
  hato("send", chat[0]!.threadId, "Turn 3. Reply with exactly: three. Use no tools.", "--wait");
  await new Promise((r) => setTimeout(r, 300));
  const turns = events.filter((e) => e.type === "run_end" && e.threadId === chat[0]!.threadId).map((e) => e.usage!);
  for (const [i, u] of turns.entries()) {
    const sent = u.input + u.cacheRead + u.cacheWrite;
    say(`context turn ${i + 1}: ${sent} tokens sent, ${u.cacheRead} read from cache (${Math.round((100 * u.cacheRead) / sent)}%), ${u.output} out`);
  }
  const later = turns.slice(1);
  const share = later.reduce((n, u) => n + u.cacheRead, 0) / later.reduce((n, u) => n + u.input + u.cacheRead + u.cacheWrite, 0);
  check("at least 90% of input tokens come from cache from the second turn", share >= 0.9, `${Math.round(share * 100)}%`);

  const cm = hato("create", "jinbei", "Code mode test. Make exactly one codemode call whose script lists the current folder with tools.ls and reads nothing else, and returns the number of entries. Then reply with that number only.", "--wait");
  await new Promise((r) => setTimeout(r, 300));
  check("a bot ran a code mode script", events.some((e) => e.type === "tool" && e.name === "codemode"), cm.split("\n").at(-2) ?? "");
  say(`core RSS ${rss().toFixed(0)} MB, one node process pid ${child.pid}`);

  await until(() => events.some((e) => e.type === "thread" && e.thread?.kind === "routine"), 200_000, "routine fired");
  const rt = events.find((e) => e.type === "thread" && e.thread?.kind === "routine")!;
  await until(() => events.some((e) => e.type === "run_end" && e.threadId === rt.threadId), 120_000, "routine run end");
  const rr = events.find((e) => e.type === "run_end" && e.threadId === rt.threadId)!;
  check(`the routine fired at its scheduled time (${at}) with no client attached`, /routine ran/i.test(rr.text ?? ""), rr.text || rr.error);
  await new Promise((r) => setTimeout(r, 500));
  const listed = events.findLast((e) => e.type === "routines")!;
  say("routines after the run: " + JSON.stringify(listed.routines));
  check("no error events", errors.length === 0, errors.join(" "));
} catch (err) {
  check("run completed", false, String(err));
} finally {
  child.kill("SIGTERM");
  await new Promise((r) => { child.on("exit", r); setTimeout(() => { child.kill("SIGKILL"); r(0); }, 4000); });
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, "events.jsonl"), log.join("\n") + "\n");
  writeFileSync(join(evidence, "check-stdout.log"), out.join("\n") + "\n");
  writeFileSync(join(evidence, "memory-git-log.txt"), git("log", "-p"));
  say("evidence: " + evidence + "  temp: " + dir);
}
process.exit(fails ? 1 : 0);
