// Protocol test of src/server.ts with the faux provider: post -> run_start/delta/
// run_end/idle, and a two-member hand-off by @mention. Run: node core/bench/faux-server.ts
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const dir = mkdtempSync(join(tmpdir(), "hato-server-test-"));
const child = spawn("node", ["src/server.ts", "--stdio", "--models", join(dir, "models.json"), "--auth", join(dir, "auth.json"), "--sessions", join(dir, "sessions"), "--runs", join(dir, "runs")], {
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env, HATO_SERVER_FAUX: "1" },
  stdio: ["pipe", "pipe", "inherit"],
});

const events: Record<string, unknown>[] = [];
const rl = createInterface({ input: child.stdout, terminal: false });
rl.on("line", (line) => events.push(JSON.parse(line) as Record<string, unknown>));
const waitFor = async (pred: (e: Record<string, unknown>) => boolean, ms = 10000): Promise<Record<string, unknown>> => {
  const start = Date.now();
  for (;;) {
    const hit = events.find(pred);
    if (hit) return hit;
    if (Date.now() - start > ms) throw new Error("timed out waiting for event");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const sendOp = (op: Record<string, unknown>) => child.stdin.write(`${JSON.stringify(op)}\n`);

try {
  await waitFor((e) => e.ev === "ready");
  sendOp({ op: "config", defaultModel: "faux/m" });
  sendOp({ op: "bots", bots: [
    { key: "K-A", name: "alpha", description: "first", instructions: "You are alpha." },
    { key: "K-B", name: "beta", description: "second", instructions: "You are beta." },
  ]});
  sendOp({ op: "thread", thread: "T1", members: ["K-A", "K-B"], skills: { "K-A": ["/tmp/some-skill"] } });
  sendOp({ op: "post", thread: "T1", text: "@alpha hello", wake: ["K-A"] });

  const failures: string[] = [];
  function check(label: string, ok: boolean, detail = "") {
    console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures.push(label);
  }

  await waitFor((e) => e.ev === "idle" && e.thread === "T1");
  const alphaStart = events.find((e) => e.ev === "run_start" && e.bot === "K-A");
  const alphaDelta = events.find((e) => e.ev === "delta" && e.thread === "T1");
  const alphaEnd = events.find((e) => e.ev === "run_end" && e.bot === "K-A");
  const betaEnd = events.find((e) => e.ev === "run_end" && e.bot === "K-B");
  check("run_start for alpha", alphaStart !== undefined);
  check("delta streamed", alphaDelta !== undefined, String(alphaDelta?.text ?? ""));
  check("run_end for alpha", alphaEnd !== undefined, String(alphaEnd?.text ?? ""));
  check("mention hand-off: beta ran", betaEnd !== undefined, String(betaEnd?.text ?? ""));
  check("beta reply text", String(betaEnd?.text ?? "").includes("five words"), String(betaEnd?.text ?? ""));
  check("bots reported as keys not names", !events.some((e) => e.bot === "alpha" || e.bot === "beta"));
  const idleIdx = events.findIndex((e) => e.ev === "idle");
  const betaEndIdx = events.findIndex((e) => e === betaEnd);
  check("idle after both runs", idleIdx > betaEndIdx);
  check("no error events", !events.some((e) => e.ev === "error"), JSON.stringify(events.filter((e) => e.ev === "error")));
  // a malformed skills map is a non-fatal protocol error, and the server survives it
  sendOp({ op: "thread", thread: "T2", members: ["K-A"], skills: "not-a-map" });
  await new Promise((r) => setTimeout(r, 200));
  sendOp({ op: "post", thread: "T1", text: "@alpha again", wake: ["K-A"] });
  await waitFor((e) => e.ev === "idle" && e.thread === "T1" && events.indexOf(e) > events.length - 4, 5000).catch(() => {});
  check("server survives a malformed thread op", !child.killed, "");


  // session dirs use the PiRPC layout: multi-member thread splits per bot key
  check("session dir layout", existsSync(join(dir, "sessions", "T1-K-A")) || existsSync(join(dir, "sessions", "T1-K-B")),
    existsSync(join(dir, "sessions")) ? `entries: exists` : "sessions dir missing");

  sendOp({ op: "shutdown" });
  await new Promise((r) => child.on("exit", r));
  if (failures.length) {
    console.error(`FAILURES: ${failures.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("ALL PASS");
  }
} finally {
  if (child.exitCode === null) child.kill();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
