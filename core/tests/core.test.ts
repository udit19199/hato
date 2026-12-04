import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Bot } from "../src/bots.ts";
import { CHAIN_RUN_LIMIT, Core, RUN_TOOL_LIMIT, type Workspace } from "../src/core.ts";
import type { ControlEvent, Message, Store } from "../src/domain.ts";
import { openStore } from "../src/store.ts";
import { tempDir } from "./helpers.ts";

type Step = Parameters<ReturnType<typeof fauxProvider>["appendResponses"]>[0][number];

async function makeCore(t: TestContext, bots: Bot[], step: Step, store?: Store, workspace?: Workspace) {
  const dir = tempDir(t, "hato-core-");
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(dir, "auth.json"), allowModelNetwork: false });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey("faux", "k");
  faux.appendResponses(Array.from({ length: 200 }, () => step));
  const model = runtime.getModel("faux", "m");
  assert.ok(model);
  return new Core({ runtime, model, bots, runDir: dir, store, workspace });
}

const bot = (id: string, extra: Partial<Bot> = {}): Bot => ({ id, description: id, tools: [], mcp: {}, instructions: `You are ${id}.`, ...extra });
const plain: Step = () => fauxAssistantMessage(fauxText("ok"));

test("a user message that names nobody goes to the lead, and an alias wakes its bot", async (t) => {
  const core = await makeCore(t, [bot("mail", { mentions: ["inbox"] }), bot("calendar")], plain);
  core.configureThread("t", { members: ["calendar", "mail"] });
  core.post("t", "user", "what is on today?");
  await core.idle("t");
  assert.deepEqual(core.runs.map((r) => r.bot), ["calendar"]);
  core.post("t", "user", "@Inbox anything new?");
  await core.idle("t");
  assert.deepEqual(core.runs.map((r) => r.bot), ["calendar", "mail"]);
  core.dispose();
});

test("a chain stops waking bots after its run limit and a user message resets it", async (t) => {
  const core = await makeCore(t, [bot("alpha"), bot("beta")], plain);
  core.configureThread("t", { members: ["alpha", "beta"] });
  core.post("t", "user", "@alpha go");
  await core.idle("t");
  core.thread("t").chain.runs = CHAIN_RUN_LIMIT;
  core.post("t", "alpha", "@beta your turn");
  await core.idle("t");
  assert.equal(core.runs.filter((r) => r.bot === "beta").length, 0);
  core.post("t", "user", "@beta go");
  await core.idle("t");
  assert.equal(core.runs.filter((r) => r.bot === "beta").length, 1);
  core.dispose();
});

test("a run is stopped after its tool call limit", async (t) => {
  let n = 0;
  const core = await makeCore(t, [bot("alpha", { tools: ["ls"] })], () => fauxAssistantMessage(fauxToolCall("ls", { path: ".", limit: ++n })));
  core.configureThread("t", { members: ["alpha"] });
  core.post("t", "user", "loop");
  await core.idle("t");
  assert.equal(core.runs[0]?.error, `Stopped after ${RUN_TOOL_LIMIT} tool calls`);
  core.dispose();
});

test("code mode is on for every bot", async (t) => {
  const core = await makeCore(t, [bot("alpha", { tools: ["read"] }), bot("beta", { tools: undefined })], plain);
  core.configureThread("t", { members: ["alpha", "beta"] });
  core.post("t", "user", "@alpha @beta hello");
  await core.idle("t");
  for (const id of ["alpha", "beta"]) {
    const active = core.thread("t").bots.get(id)?.session?.getActiveToolNames() ?? [];
    assert.ok(active.includes("codemode"), `${id}: ${active.join(", ")}`);
  }
  core.dispose();
});

test("subscribers hear the stored message and every bot list change", async (t) => {
  const dir = tempDir(t, "hato-core-");
  const store = openStore(join(dir, "hato.db"));
  const core = await makeCore(t, [bot("alpha")], plain, store);
  const host = core.controlHost();
  const events: ControlEvent[] = [];
  host.subscribe((event) => events.push(event));
  const thread = store.createThread({ kind: "direct", title: "t", members: ["alpha"] });
  const { message: sent, started } = host.send({ threadId: thread.id, author: { kind: "user" }, text: "hi" });
  assert.equal(started, true);
  await core.idle(thread.id);
  const messages = events.filter((e) => e.type === "message");
  assert.deepEqual(messages[0]?.message, sent);
  assert.deepEqual(messages.map((e) => (e.message as Message).seq), [1, 2]);
  core.setBots([bot("alpha"), bot("beta")]);
  assert.deepEqual(events.at(-1), { type: "bots", threadId: "", bots: [{ id: "alpha", description: "alpha" }, { id: "beta", description: "beta" }] });
  core.dispose();
  store.close();
});

test("a workspace change reaches an existing thread's next run", async (t) => {
  const root = tempDir(t, "hato-ws-");
  const folders = (name: string): Workspace => ({ dir: join(root, name), memoryDir: join(root, `${name}-memory`), stateDir: root, timeZone: "UTC" });
  const before = folders("one");
  const after = folders("two");
  const store = openStore(join(root, "hato.db"));
  t.after(() => store.close());
  const core = await makeCore(
    t,
    [bot("alpha")],
    (ctx) => fauxAssistantMessage(fauxText(JSON.stringify(ctx).includes(after.memoryDir) ? "new folders" : "old folders")),
    store,
    before,
  );
  const host = core.controlHost();
  const thread = store.createThread({ kind: "direct", title: "t", members: ["alpha"] });
  const reply = async () => {
    host.send({ threadId: thread.id, author: { kind: "user" }, text: "where?" });
    await core.idle(thread.id);
    return store.history(thread.id, {}).at(-1)?.text;
  };
  assert.equal(await reply(), "old folders");
  assert.equal(core.thread(thread.id).cwd, before.dir);
  core.setWorkspace(after, {});
  assert.equal(core.thread(thread.id).cwd, after.dir);
  assert.equal(await reply(), "new folders");
  core.dispose();
});

test("an answer with an unknown decision is refused", async (t) => {
  const core = await makeCore(t, [bot("alpha")], plain);
  assert.throws(() => core.answer("ask_1", { decision: "yes" as "allow" }), /Unknown decision/);
  core.dispose();
});

test("a bot hands off only by starting a sentence with the mention", async (t) => {
  const replies = new Map([
    ["alpha", "The job is for @beta and @gamma, not for me."],
    ["beta", "Done here. @gamma, @delta and @alpha please check.\n- @alpha one more thing"],
  ]);
  const core = await makeCore(t, [bot("alpha"), bot("beta"), bot("gamma"), bot("delta")], (ctx) => {
    const system = JSON.stringify(ctx.messages.find((m) => m.role === "system"));
    const who = [...replies.keys()].find((id) => system.includes(`You are ${id}.`));
    return fauxAssistantMessage(fauxText(who ? replies.get(who)! : "ok"));
  });
  core.configureThread("t", { members: ["alpha", "beta", "gamma", "delta"] });
  core.post("t", "user", "@alpha who does this?");
  await core.idle("t");
  assert.deepEqual(core.runs.map((r) => r.bot), ["alpha"]);
  core.post("t", "user", "@beta go");
  await core.idle("t");
  assert.deepEqual(core.runs.map((r) => r.bot).sort(), ["alpha", "alpha", "beta", "delta", "gamma"]);
  core.dispose();
});
