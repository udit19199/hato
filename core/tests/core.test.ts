import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { ModelRuntime, type McpServerConfig } from "@earendil-works/pi-coding-agent";
import type { Bot } from "../src/bots.ts";
import { CHAIN_RUN_LIMIT, Core, HOP_LIMIT, RUN_TOOL_LIMIT, type Workspace } from "../src/core.ts";
import type { ControlEvent, Message } from "../src/domain.ts";
import { openStore } from "../src/store.ts";
import { fakeCore, tempDir } from "./helpers.ts";

type Step = Parameters<ReturnType<typeof fauxProvider>["appendResponses"]>[0][number];
type Options = { workspace?: Workspace; tokensPerSecond?: number; mcpServers?: Record<string, McpServerConfig> };

async function makeCore(t: TestContext, bots: Bot[], step: Step, options: Options = {}) {
  const dir = tempDir(t, "hc-");
  const workspace = options.workspace ?? { dir: join(dir, "w"), memoryDir: join(dir, "w", "memory"), stateDir: join(dir, "s"), timeZone: "UTC" };
  mkdirSync(workspace.dir, { recursive: true });
  const faux = fauxProvider({
    provider: "faux",
    models: [{ id: "m", contextWindow: 10_000_000 }, { id: "m2", contextWindow: 10_000_000 }],
    tokensPerSecond: options.tokensPerSecond ?? 1e9,
  });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(dir, "auth.json"), allowModelNetwork: false });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey("faux", "k");
  faux.appendResponses(Array.from({ length: 200 }, () => step));
  const model = runtime.getModel("faux", "m");
  assert.ok(model);
  const store = openStore(join(dir, "hato.db"));
  const core = new Core({ runtime, model, bots, runDir: join(dir, "runs"), sessionsDir: join(dir, "sessions"), store, workspace, mcpServers: options.mcpServers });
  t.after(() => {
    core.dispose();
    store.close();
  });
  const host = core.controlHost();
  const chat = (members: string[]) => store.createThread({ kind: members.length > 1 ? "group" : "direct", title: "t", members }).id;
  const send = async (threadId: string, text: string) => {
    host.send({ threadId, author: { kind: "user" }, text });
    await core.idle(threadId);
  };
  return { core, store, host, chat, send };
}

const bot = (id: string, extra: Partial<Bot> = {}): Bot => ({ id, description: id, tools: [], mcp: {}, instructions: `You are ${id}.`, ...extra });
const plain: Step = () => fauxAssistantMessage(fauxText("ok"));
const whoAmI = (ctx: Parameters<FauxResponseFactory>[0]) => {
  const system = JSON.stringify(ctx.messages.find((m) => m.role === "system"));
  return /You are (\w+)\./.exec(system)?.[1];
};
const toolResults = (core: Core, threadId: string, botId: string) =>
  (core.thread(threadId).bots.get(botId)?.session?.messages ?? []).flatMap((m) =>
    m.role === "toolResult" ? [{ isError: m.isError, text: m.content.map((c) => (c.type === "text" ? c.text : "")).join("") }] : [],
  );
const userText = (core: Core, threadId: string, botId: string) =>
  (core.thread(threadId).bots.get(botId)?.session?.messages ?? [])
    .flatMap((m) => (m.role === "user" ? [typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "")).join("")] : []))
    .join("\n");

test("a user message that names nobody goes to the lead, and an alias wakes its bot", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("mail", { mentions: ["inbox"] }), bot("calendar")], plain);
  const id = chat(["calendar", "mail"]);
  await send(id, "what is on today?");
  assert.deepEqual(core.runs.map((r) => r.bot), ["calendar"]);
  await send(id, "@Inbox anything new?");
  assert.deepEqual(core.runs.map((r) => r.bot), ["calendar", "mail"]);
});

test("a chain stops waking bots after its run limit and a user message resets it", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("alpha"), bot("beta")], plain);
  const id = chat(["alpha", "beta"]);
  await send(id, "@alpha go");
  core.thread(id).chain.runs = CHAIN_RUN_LIMIT;
  core.post(id, "alpha", "@beta your turn");
  await core.idle(id);
  assert.equal(core.runs.filter((r) => r.bot === "beta").length, 0);
  await send(id, "@beta go");
  assert.equal(core.runs.filter((r) => r.bot === "beta").length, 1);
});

test("a run is stopped after its tool call limit", async (t) => {
  let n = 0;
  const { core, chat, send } = await makeCore(t, [bot("alpha", { tools: ["ls"] })], () => fauxAssistantMessage(fauxToolCall("ls", { path: ".", limit: ++n })));
  await send(chat(["alpha"]), "loop");
  assert.equal(core.runs[0]?.error, `Stopped after ${RUN_TOOL_LIMIT} tool calls`);
});

test("code mode is on for every bot", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("alpha", { tools: ["read"] }), bot("beta", { tools: undefined })], plain);
  const id = chat(["alpha", "beta"]);
  await send(id, "@alpha @beta hello");
  for (const name of ["alpha", "beta"]) {
    const active = core.thread(id).bots.get(name)?.session?.getActiveToolNames() ?? [];
    assert.ok(active.includes("codemode"), `${name}: ${active.join(", ")}`);
  }
});

test("subscribers hear the stored message and every bot list change", async (t) => {
  const { core, host, chat } = await makeCore(t, [bot("alpha")], plain);
  const events: ControlEvent[] = [];
  host.subscribe((event) => events.push(event));
  const id = chat(["alpha"]);
  const { message: sent, started } = host.send({ threadId: id, author: { kind: "user" }, text: "hi" });
  assert.equal(started, true);
  await core.idle(id);
  const messages = events.filter((e) => e.type === "message");
  assert.deepEqual(messages[0]?.message, sent);
  assert.deepEqual(messages.map((e) => (e.message as Message).seq), [1, 2]);
  core.setBots([bot("alpha"), bot("beta")]);
  assert.deepEqual(events.at(-1), { type: "bots", threadId: "", bots: [{ id: "alpha", description: "alpha" }, { id: "beta", description: "beta" }] });
});

test("a workspace change reaches an existing thread's next run", async (t) => {
  const root = tempDir(t, "hw-");
  const folders = (name: string): Workspace => ({ dir: join(root, name), memoryDir: join(root, `${name}-memory`), stateDir: root, timeZone: "UTC" });
  const before = folders("one");
  const after = folders("two");
  mkdirSync(after.dir);
  const { core, store, chat, send } = await makeCore(
    t,
    [bot("alpha")],
    (ctx) => fauxAssistantMessage(fauxText(JSON.stringify(ctx).includes(after.memoryDir) ? "new folders" : "old folders")),
    { workspace: before },
  );
  const id = chat(["alpha"]);
  const reply = async () => {
    await send(id, "where?");
    return store.history(id, {}).at(-1)?.text;
  };
  assert.equal(await reply(), "old folders");
  core.setWorkspace(after, {});
  assert.equal(await reply(), "new folders");
});

test("an answer with an unknown decision is refused", async (t) => {
  const { core } = await makeCore(t, [bot("alpha")], plain);
  assert.throws(() => core.answer("ask_1", { decision: "yes" as "allow" }), /Unknown decision/);
});

test("a bot hands off only by starting a sentence with the mention", async (t) => {
  const replies = new Map([
    ["alpha", "The job is for @beta and @gamma, not for me."],
    ["beta", "Done here. @gamma, @delta and @alpha please check.\n- @alpha one more thing"],
  ]);
  const { core, chat, send } = await makeCore(t, [bot("alpha"), bot("beta"), bot("gamma"), bot("delta")], (ctx) =>
    fauxAssistantMessage(fauxText(replies.get(whoAmI(ctx) ?? "") ?? "ok")),
  );
  const id = chat(["alpha", "beta", "gamma", "delta"]);
  await send(id, "@alpha who does this?");
  assert.deepEqual(core.runs.map((r) => r.bot), ["alpha"]);
  await send(id, "@beta go");
  assert.deepEqual(core.runs.map((r) => r.bot).sort(), ["alpha", "alpha", "beta", "delta", "gamma"]);
});

test("hand-offs posted back to back reach the bot as one run with both texts", async (t) => {
  const { core, chat } = await makeCore(t, [bot("nami"), bot("robin")], plain);
  const id = chat(["nami", "robin"]);
  core.post(id, "nami", "@robin role one at Acme");
  core.post(id, "nami", "@robin role two at Globex");
  await core.idle(id);
  assert.deepEqual(core.runs.map((r) => r.bot), ["robin"]);
  assert.match(userText(core, id, "robin"), /nami: @robin role one at Acme\nnami: @robin role two at Globex/);
  assert.equal(core.thread(id).hops, 2);
});

test("a reply that starts with a mention wakes that bot once and counts a hop; a plain reply wakes nobody", async (t) => {
  let alphaSays = "@beta do x";
  const { core, chat, send } = await makeCore(t, [bot("alpha"), bot("beta")], (ctx) =>
    fauxAssistantMessage(fauxText(whoAmI(ctx) === "beta" ? "beta finished" : alphaSays)),
  );
  const id = chat(["alpha", "beta"]);
  await send(id, "@alpha start");
  assert.deepEqual(core.runs.map((r) => r.bot), ["alpha", "beta"]);
  assert.match(userText(core, id, "beta"), /alpha: @beta do x/);
  assert.equal(core.thread(id).hops, 1);

  alphaSays = "no mention here";
  const other = chat(["alpha", "beta"]);
  await send(other, "@alpha start");
  assert.deepEqual(core.runs.filter((r) => r.threadId === other).map((r) => r.bot), ["alpha"]);
  assert.equal(core.thread(other).hops, 0);
});

test("at the hop limit a mention wakes nobody", async (t) => {
  const { core, host, chat } = await makeCore(t, [bot("alpha"), bot("beta")], (ctx) => fauxAssistantMessage(fauxText(whoAmI(ctx) === "alpha" ? "@beta do x" : "done")));
  const id = chat(["alpha", "beta"]);
  host.send({ threadId: id, author: { kind: "user" }, text: "@alpha start" });
  core.thread(id).hops = HOP_LIMIT;
  await core.idle(id);
  assert.deepEqual(core.runs.map((r) => r.bot), ["alpha"]);
});

test("a mention wakes only members of the thread", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("alpha"), bot("beta")], plain);
  const id = chat(["alpha"]);
  await send(id, "@beta hello there");
  assert.equal(core.runs.length, 0);
  await send(id, "@alpha hello");
  assert.deepEqual(core.runs.map((r) => r.bot), ["alpha"]);
});

test("a bot runs on its own model, and an unknown model is a clear run error", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("gamma", { model: "faux/m2" }), bot("bad", { model: "faux/nope" })], plain);
  await send(chat(["gamma"]), "hello");
  await send(chat(["bad"]), "hello");
  assert.equal(core.runs.find((r) => r.bot === "gamma")?.error, undefined);
  assert.match(core.runs.find((r) => r.bot === "bad")?.error ?? "", /unknown model "faux\/nope"/);
});

test("after setBots a kept bot still runs and a removed bot never wakes", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("alpha"), bot("gamma")], plain);
  const id = chat(["alpha", "gamma"]);
  await send(id, "@gamma hello");
  core.setBots([bot("alpha")]);
  await send(id, "@gamma again");
  await send(id, "@alpha again");
  assert.equal(core.runs.filter((r) => r.bot === "gamma").length, 1);
  assert.ok(core.runs.filter((r) => r.bot === "alpha").length >= 1);
});

test("stop aborts the running bot", async (t) => {
  const long = "x".repeat(2000);
  const { core, host, chat } = await makeCore(t, [bot("slow")], () => fauxAssistantMessage(fauxText(long)), { tokensPerSecond: 300 });
  const id = chat(["slow"]);
  host.send({ threadId: id, author: { kind: "user" }, text: "go" });
  await new Promise((r) => setTimeout(r, 100));
  core.stop(id);
  await core.idle(id);
  const run = core.runs[0];
  assert.ok(run !== undefined && (run.error !== undefined || (run.finalText ?? "").length < long.length), `error: ${run?.error}`);
});

const readMissing = (path: string) => fauxToolCall("read", { path });

test("an identical call that failed twice is not run a third time", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("caller", { tools: ["read"] })], (ctx) =>
    ctx.messages.filter((m) => m.role === "toolResult").length < 3
      ? fauxAssistantMessage([readMissing("missing.txt")], { stopReason: "toolUse" })
      : fauxAssistantMessage(fauxText("done")),
  );
  const id = chat(["caller"]);
  await send(id, "go");
  const results = toolResults(core, id, "caller");
  assert.equal(results.length, 3);
  assert.ok(results.every((r) => r.isError));
  assert.doesNotMatch(results[1]!.text, /already failed/);
  assert.match(results[2]!.text, /This exact call already failed/);
});

test("three turns of only failed calls stop the run", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("caller", { tools: ["read"] })], (ctx) =>
    fauxAssistantMessage([readMissing(`missing-${ctx.messages.filter((m) => m.role === "toolResult").length}.txt`)], { stopReason: "toolUse" }),
  );
  const id = chat(["caller"]);
  await send(id, "go");
  assert.equal(core.runs[0]?.error, "stopped after 3 turns of only failed tool calls");
  assert.equal(toolResults(core, id, "caller").filter((r) => r.isError).length, 3);
});

test("one turn of six failed calls followed by a good call finishes", async (t) => {
  const { core, chat, send } = await makeCore(t, [bot("caller", { tools: ["read", "ls"] })], (ctx) => {
    const done = ctx.messages.filter((m) => m.role === "toolResult").length;
    if (done === 0) return fauxAssistantMessage(Array.from({ length: 6 }, (_, i) => readMissing(`missing-${i}.txt`)), { stopReason: "toolUse" });
    if (done === 6) return fauxAssistantMessage([fauxToolCall("ls", { path: "." })], { stopReason: "toolUse" });
    return fauxAssistantMessage(fauxText("done"));
  });
  const id = chat(["caller"]);
  await send(id, "go");
  assert.equal(core.runs[0]?.error, undefined);
  assert.equal(toolResults(core, id, "caller").filter((r) => r.isError).length, 6);
});

test("MCP calls that write run one after another", async (t) => {
  const dir = tempDir(t, "hm-");
  const socket = join(dir, "c.sock");
  const log: string[] = [];
  await fakeCore(t, socket, (req, write) => {
    log.push(`start ${String(req.threadId)}`);
    setTimeout(() => {
      log.push(`end ${String(req.threadId)}`);
      write({ id: req.id, ok: true, result: null });
    }, 150);
  });
  const hatoMcp = new URL("../bin/hato-mcp.ts", import.meta.url).pathname;
  const { chat, send } = await makeCore(
    t,
    [bot("caller", { mcp: { hato: ["hato_stop"] } })],
    (ctx) =>
      ctx.messages.some((m) => m.role === "toolResult")
        ? fauxAssistantMessage(fauxText("done"))
        : fauxAssistantMessage([fauxToolCall("mcp__hato__hato_stop", { threadId: "a" }), fauxToolCall("mcp__hato__hato_stop", { threadId: "b" })], { stopReason: "toolUse" }),
    { mcpServers: { hato: { command: process.execPath, args: [hatoMcp, "--socket", socket] } } },
  );
  t.after(() => execFileSync("pkill", ["-f", socket]));
  await send(chat(["caller"]), "go");
  assert.deepEqual(log, ["start a", "end a", "start b", "end b"]);
});
