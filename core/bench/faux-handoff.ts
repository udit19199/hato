// Faux-provider test of the hand-off batching in core. No network, no firecrawl.
// Run: node core/bench/faux-handoff.ts
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Core, HOP_LIMIT } from "../src/core.ts";
import type { Bot } from "../src/bots.ts";

const dirs: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

try {
  const dir = tempDir("hato-faux-");

  const faux = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(dir, "auth.json"), allowModelNetwork: false });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey("faux", "k");
  const model = runtime.getModel("faux", "m");
  if (!model) throw new Error("faux model missing");

  // Sessions share one response queue, so every step decides from its own context.
  const HANDOFF_ONE = "role one at Acme, contact Priya";
  const HANDOFF_TWO = "role two at Globex, contact Raj";
  type CtxMessage = { role: string; content?: unknown; toolName?: string; sections?: Record<string, string | null> };
  function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" ");
    return "";
  }
  function step(ctx: { messages: CtxMessage[] }) {
    // pi carries the system prompt in the leading system message's named sections.
    const sysMsg = ctx.messages.find((m) => m.role === "system");
    const sys = textOf(sysMsg?.content) + " " + Object.values(sysMsg?.sections ?? {}).join(" ");
    const isRobin = sys.includes("You are Robin");
    const last = ctx.messages.at(-1);
    if (last?.role === "toolResult") {
      return fauxAssistantMessage(fauxText(isRobin ? "Robin done." : "Nami done."));
    }
    if (isRobin) {
      return fauxAssistantMessage(
        [
          fauxToolCall("save_draft", { to: "Priya", channel: "email", role_url: "https://acme.test/1", text: "draft one" }),
          fauxToolCall("save_draft", { to: "Raj", channel: "linkedin", role_url: "https://globex.test/2", text: "draft two" }),
        ],
        { stopReason: "toolUse" },
      );
    }
    return fauxAssistantMessage(
      [
        fauxToolCall("message_bot", { to: "robin", text: HANDOFF_ONE }),
        fauxToolCall("message_bot", { to: "robin", text: HANDOFF_TWO }),
      ],
      { stopReason: "toolUse" },
    );
  }
  faux.appendResponses(Array.from({ length: 50 }, () => step));

  const bots: Bot[] = [
    { id: "nami", description: "finder", tools: ["message_bot"], mcp: {}, instructions: "You are Nami. Hand off to Robin." },
    { id: "robin", description: "drafter", tools: ["save_draft"], mcp: {}, instructions: "You are Robin. Save drafts." },
  ];
  const core = new Core({ runtime, model, bots, runDir: dir });

  const t0 = Date.now();
  core.post("t1", "user", "@nami find 2 roles and have Robin draft outreach for each.");
  await core.idle("t1");

  const failures: string[] = [];
  function check(label: string, ok: boolean, detail = "") {
    console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures.push(label);
  }

  const robinRuns = core.runs.filter((r) => r.bot === "robin");
  const namiRuns = core.runs.filter((r) => r.bot === "nami");
  check("robin ran exactly once", robinRuns.length === 1, `runs: ${robinRuns.length}`);
  check("nami ran exactly once", namiRuns.length === 1, `runs: ${namiRuns.length}`);
  const firstRobinPrompt = robinRuns[0]?.prompt ?? "";
  check(
    "robin's first prompt contains both hand-offs",
    firstRobinPrompt.includes(HANDOFF_ONE) && firstRobinPrompt.includes(HANDOFF_TWO),
  );
  check("hand-offs formatted as author lines", firstRobinPrompt.includes(`nami: ${HANDOFF_ONE}`));

  const drafts = readFileSync(join(dir, "drafts.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  check("2 drafts saved", drafts.length === 2, `drafts: ${drafts.length}`);
  check("draft numbering", drafts[0]?.n === 1 && drafts[1]?.n === 2);

  const thread = core.threads.get("t1");
  check("hop count is 2", thread?.hops === 2, `hops: ${thread?.hops}`);

  const sessionCount = thread?.bots.get("robin")?.session ? 1 : 0;
  check("robin session count is 1", sessionCount === 1);

  const messageBotCalls = core.runs.flatMap((r) => r.tools).filter((t) => t.name === "message_bot");
  check("two message_bot tool calls", messageBotCalls.length === 2, `calls: ${messageBotCalls.length}`);
  check("tool durations recorded", messageBotCalls.every((t) => typeof t.ms === "number"));
  check("usage recorded on nami run", (namiRuns[0]?.turns ?? 0) === 2, `turns: ${namiRuns[0]?.turns}`);

  // Both hand-off texts are in the thread, authored by nami.
  const handoffMsgs = thread?.messages.filter((m) => m.text === HANDOFF_ONE || m.text === HANDOFF_TWO) ?? [];
  check("hand-offs posted to thread by nami", handoffMsgs.length === 2 && handoffMsgs.every((m) => m.author === "nami"));

  core.dispose();

  // ---- Mention-by-reply scenarios: fresh runtime + core per scenario. ----
  async function mentionCore(dirX: string, replyStyle: "mention" | "plain") {
    const fauxX = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
    const runtimeX = await ModelRuntime.create({ modelsPath: null, authPath: join(dirX, "auth.json"), allowModelNetwork: false });
    runtimeX.registerNativeProvider(fauxX.provider);
    await runtimeX.setRuntimeApiKey("faux", "k");
    const modelX = runtimeX.getModel("faux", "m");
    if (!modelX) throw new Error("faux model missing");
    function stepX(ctx: { messages: CtxMessage[] }) {
      const sysMsg = ctx.messages.find((m) => m.role === "system");
      const sys = Object.values(sysMsg?.sections ?? {}).join(" ");
      if (sys.includes("You are beta")) return fauxAssistantMessage(fauxText("beta finished"));
      return fauxAssistantMessage(fauxText(replyStyle === "mention" ? "@beta do x" : "no mention here"));
    }
    fauxX.appendResponses(Array.from({ length: 20 }, () => stepX));
    const botsX: Bot[] = [
      { id: "alpha", description: "starter", tools: [], mcp: {}, instructions: "You are alpha." },
      { id: "beta", description: "worker", tools: [], mcp: {}, instructions: "You are beta." },
    ];
    return new Core({ runtime: runtimeX, model: modelX, bots: botsX, runDir: dirX });
  }

  // (a) alpha's final text "@beta do x" wakes beta with that text in its prompt.
  const dirA = tempDir("hato-faux-a-");
  const coreA = await mentionCore(dirA, "mention");
  coreA.post("t", "user", "@alpha start");
  await coreA.idle("t");
  const alphaRuns = coreA.runs.filter((r) => r.bot === "alpha");
  const betaRuns = coreA.runs.filter((r) => r.bot === "beta");
  check("mention: beta ran exactly once", betaRuns.length === 1, `runs: ${betaRuns.length}`);
  check("mention: beta prompt carries alpha's reply", (betaRuns[0]?.prompt ?? "").includes("alpha: @beta do x"));
  check("mention: hop counted", coreA.threads.get("t")?.hops === 1, `hops: ${coreA.threads.get("t")?.hops}`);
  // (c) beta's final text has no mention, so alpha never re-runs.
  check("no mention: alpha ran exactly once", alphaRuns.length === 1, `runs: ${alphaRuns.length}`);
  coreA.dispose();

  // (b) at the hop limit a mention wakes nobody.
  const dirB = tempDir("hato-faux-b-");
  const coreB = await mentionCore(dirB, "mention");
  coreB.post("t", "user", "@alpha start");
  coreB.thread("t").hops = HOP_LIMIT;
  await coreB.idle("t");
  check("hop limit: beta never ran", coreB.runs.filter((r) => r.bot === "beta").length === 0);
  coreB.dispose();

  // (c2) a final text without a mention wakes nobody even below the limit.
  const dirC = tempDir("hato-faux-c-");
  const coreC = await mentionCore(dirC, "plain");
  coreC.post("t", "user", "@alpha start");
  await coreC.idle("t");
  check("plain reply: beta never ran", coreC.runs.filter((r) => r.bot === "beta").length === 0);
  check("plain reply: no hops", coreC.threads.get("t")?.hops === 0, `hops: ${coreC.threads.get("t")?.hops}`);
  coreC.dispose();

  // ---- Repeat-failure guard scenarios. ----
  // (d) an exact failing call repeated is blocked without executing again.
  const dirD = tempDir("hato-faux-d-");
  {
    const fauxD = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
    const runtimeD = await ModelRuntime.create({ modelsPath: null, authPath: join(dirD, "auth.json"), allowModelNetwork: false });
    runtimeD.registerNativeProvider(fauxD.provider);
    await runtimeD.setRuntimeApiKey("faux", "k");
    const modelD = runtimeD.getModel("faux", "m");
    if (!modelD) throw new Error("faux model missing");
    const FAILARGS = { to: "ghost", text: "hello" };
    function stepD(ctx: { messages: CtxMessage[] }) {
      const results = ctx.messages.filter((m) => m.role === "toolResult").length;
      if (results === 0) return fauxAssistantMessage([fauxToolCall("message_bot", FAILARGS)], { stopReason: "toolUse" });
      if (results <= 2) return fauxAssistantMessage([fauxToolCall("message_bot", FAILARGS)], { stopReason: "toolUse" });
      return fauxAssistantMessage(fauxText("done"));
    }
    fauxD.appendResponses(Array.from({ length: 20 }, () => stepD));
    const coreD = new Core({
      runtime: runtimeD, model: modelD, runDir: dirD,
      bots: [
        { id: "caller", description: "c", tools: ["message_bot"], mcp: {}, instructions: "You are caller." },
        { id: "target", description: "t", tools: [], mcp: {}, instructions: "You are target." },
      ],
    });
    coreD.post("t", "user", "@caller go");
    await coreD.idle("t");
    const calls = coreD.runs.flatMap((r) => r.tools).filter((tc) => tc.name === "message_bot");
    const executed = calls.filter((tc) => tc.ms !== undefined);
    const blocked = calls.filter((tc) => tc.ms === undefined);
    check("guard: three calls recorded", calls.length === 3, `calls: ${calls.length}`);
    check("guard: first two executed, third blocked", executed.length === 2 && blocked.length === 1, `executed: ${executed.length} blocked: ${blocked.length}`);
    check("guard: blocked error text", (blocked[0]?.error ?? "").includes("This exact call already failed"), (blocked[0]?.error ?? "").slice(0, 80));
    coreD.dispose();
  }

  // (e) three turns of only failing calls abort the run with the guard error.
  const dirE = tempDir("hato-faux-e-");
  {
    const fauxE = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
    const runtimeE = await ModelRuntime.create({ modelsPath: null, authPath: join(dirE, "auth.json"), allowModelNetwork: false });
    runtimeE.registerNativeProvider(fauxE.provider);
    await runtimeE.setRuntimeApiKey("faux", "k");
    const modelE = runtimeE.getModel("faux", "m");
    if (!modelE) throw new Error("faux model missing");
    function stepE(ctx: { messages: CtxMessage[] }) {
      const results = ctx.messages.filter((m) => m.role === "toolResult").length;
      // Unique args each time so the repeat-block does not fire first.
      return fauxAssistantMessage([fauxToolCall("message_bot", { to: "ghost", text: `attempt ${results}` })], { stopReason: "toolUse" });
    }
    fauxE.appendResponses(Array.from({ length: 30 }, () => stepE));
    const coreE = new Core({
      runtime: runtimeE, model: modelE, runDir: dirE,
      bots: [
        { id: "caller", description: "c", tools: ["message_bot"], mcp: {}, instructions: "You are caller." },
        { id: "target", description: "t", tools: [], mcp: {}, instructions: "You are target." },
      ],
    });
    coreE.post("t", "user", "@caller go");
    await coreE.idle("t");
    const runE = coreE.runs.find((r) => r.bot === "caller");
    check("guard: run aborted after 3 bad turns", runE?.error === "stopped after 3 turns of only failed tool calls", `error: ${runE?.error}`);
    const errCount = (runE?.tools ?? []).filter((tc) => tc.isError).length;
    check("guard: exactly 3 failures recorded (one per turn)", errCount === 3, `errors: ${errCount}`);
    coreE.dispose();
  }

  // (f) one turn with 6 failing calls followed by a successful turn completes normally.
  const dirF = tempDir("hato-faux-f-");
  {
    const fauxF = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
    const runtimeF = await ModelRuntime.create({ modelsPath: null, authPath: join(dirF, "auth.json"), allowModelNetwork: false });
    runtimeF.registerNativeProvider(fauxF.provider);
    await runtimeF.setRuntimeApiKey("faux", "k");
    const modelF = runtimeF.getModel("faux", "m");
    if (!modelF) throw new Error("faux model missing");
    function stepF(ctx: { messages: CtxMessage[] }) {
      const results = ctx.messages.filter((m) => m.role === "toolResult").length;
      if (results === 0) {
        return fauxAssistantMessage(
          Array.from({ length: 6 }, (_, i) => fauxToolCall("message_bot", { to: "ghost", text: `batch ${i}` })),
          { stopReason: "toolUse" },
        );
      }
      if (results === 6) {
        return fauxAssistantMessage([fauxToolCall("message_bot", { to: "target", text: "real handoff" })], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage(fauxText("done"));
    }
    fauxF.appendResponses(Array.from({ length: 30 }, () => stepF));
    const coreF = new Core({
      runtime: runtimeF, model: modelF, runDir: dirF,
      bots: [
        { id: "caller", description: "c", tools: ["message_bot"], mcp: {}, instructions: "You are caller." },
        { id: "target", description: "t", tools: [], mcp: {}, instructions: "You are target." },
      ],
    });
    coreF.post("t", "user", "@caller go");
    await coreF.idle("t");
    const runF = coreF.runs.find((r) => r.bot === "caller");
    check("guard: 6 failures in one turn then success completes", runF?.error === undefined, `error: ${runF?.error}`);
    check("guard: the one bad turn did not abort", (runF?.tools ?? []).filter((tc) => tc.isError).length === 6);
    coreF.dispose();
  }


  // --- members / per-bot model / setBots / stop (app core features) ---
  {
    const dirM = tempDir("hato-faux-members-");
    const fauxM = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }, { id: "m2", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
    const runtimeM = await ModelRuntime.create({ modelsPath: null, authPath: join(dirM, "auth.json"), allowModelNetwork: false });
    runtimeM.registerNativeProvider(fauxM.provider);
    await runtimeM.setRuntimeApiKey("faux", "k");
    const modelM = runtimeM.getModel("faux", "m");
    if (!modelM) throw new Error("faux model missing");
    fauxM.appendResponses(Array.from({ length: 100 }, () => () => fauxAssistantMessage(fauxText("ok"))));
    const mk = (id: string, extra?: Partial<Bot>): Bot => ({ id, description: `${id} bot`, tools: [], mcp: {}, instructions: `You are ${id}.`, ...extra });
    const coreM = new Core({ runtime: runtimeM, model: modelM, runDir: dirM, bots: [mk("alpha"), mk("beta"), mk("gamma", { model: "faux/m2" }), mk("badmodel", { model: "faux/nope" })] });

    // members limit mentions: beta is not a member of tm, so @beta wakes nobody
    coreM.configureThread("tm", { members: ["alpha"] });
    coreM.post("tm", "user", "@beta hello there");
    await coreM.idle("tm");
    check("members: non-member mention wakes nobody", coreM.runs.length === 0, `runs: ${coreM.runs.length}`);
    coreM.post("tm", "user", "@alpha hello");
    await coreM.idle("tm");
    check("members: member mention wakes the member", coreM.runs.filter((r) => r.bot === "alpha").length === 1);
    // unconfigured thread keeps all-bots behaviour
    coreM.post("tu", "user", "@beta hello");
    await coreM.idle("tu");
    check("members: unconfigured thread still wakes any bot", coreM.runs.some((r) => r.bot === "beta" && r.threadId === "tu"));

    // per-bot model: faux/m2 resolves, run completes without error
    coreM.post("tu", "user", "@gamma hello");
    await coreM.idle("tu");
    const gammaRun = coreM.runs.find((r) => r.bot === "gamma");
    check("model: per-bot model resolves and runs", gammaRun !== undefined && gammaRun.error === undefined, `error: ${gammaRun?.error}`);
    // unknown model: clear run error
    coreM.post("tu", "user", "@badmodel hello");
    await coreM.idle("tu");
    const badRun = coreM.runs.find((r) => r.bot === "badmodel");
    check("model: unknown model gives a clear run error", badRun?.error?.includes('unknown model "faux/nope"') ?? false, `error: ${badRun?.error}`);

    // setBots: changed definition still runs; removed bot no longer wakes
    coreM.setBots([mk("alpha"), mk("beta")]);
    coreM.post("tu", "user", "@alpha again");
    await coreM.idle("tu");
    check("setBots: kept bot still runs", coreM.runs.filter((r) => r.bot === "alpha").length >= 2);
    coreM.post("tu", "user", "@gamma again");
    await coreM.idle("tu");
    check("setBots: removed bot never wakes", coreM.runs.filter((r) => r.bot === "gamma").length === 1);

    // stop: aborts the thread's running bots
    const dirS = tempDir("hato-faux-stop-");
    const fauxS = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 300 });
    const runtimeS = await ModelRuntime.create({ modelsPath: null, authPath: join(dirS, "auth.json"), allowModelNetwork: false });
    runtimeS.registerNativeProvider(fauxS.provider);
    await runtimeS.setRuntimeApiKey("faux", "k");
    const modelS = runtimeS.getModel("faux", "m");
    if (!modelS) throw new Error("faux model missing");
    const LONG = "x".repeat(2000);
    fauxS.appendResponses(Array.from({ length: 10 }, () => () => fauxAssistantMessage(fauxText(LONG))));
    const coreS = new Core({ runtime: runtimeS, model: modelS, runDir: dirS, bots: [mk("slow")] });
    coreS.post("ts", "user", "@slow go");
    await new Promise((r) => setTimeout(r, 100));
    coreS.stop("ts");
    await coreS.idle("ts");
    const slowRun = coreS.runs.find((r) => r.bot === "slow");
    const stopped = slowRun !== undefined && (slowRun.error !== undefined || (slowRun.finalText ?? "").length < LONG.length);
    check("stop: aborts the running bot", stopped, `error: ${slowRun?.error} text len: ${(slowRun?.finalText ?? "").length}`);
    coreM.dispose();
    coreS.dispose();
  }

  console.log(`hop limit constant: ${HOP_LIMIT}; wall ${Date.now() - t0}ms; run dir ${dir}`);
  if (failures.length) {
    console.error(`FAILURES: ${failures.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log("ALL PASS");
  }
} finally {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
