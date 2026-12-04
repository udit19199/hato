import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Bot } from "../src/bots.ts";
import { CHAIN_RUN_LIMIT, Core, RUN_TOOL_LIMIT } from "../src/core.ts";

type Step = Parameters<ReturnType<typeof fauxProvider>["appendResponses"]>[0][number];

async function makeCore(bots: Bot[], step: Step) {
  const dir = mkdtempSync(join(tmpdir(), "hato-core-"));
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(dir, "auth.json"), allowModelNetwork: false });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey("faux", "k");
  faux.appendResponses(Array.from({ length: 200 }, () => step));
  const model = runtime.getModel("faux", "m");
  assert.ok(model);
  return new Core({ runtime, model, bots, runDir: dir });
}

const bot = (id: string, extra: Partial<Bot> = {}): Bot => ({ id, description: id, tools: [], mcp: {}, instructions: `You are ${id}.`, ...extra });
const plain: Step = () => fauxAssistantMessage(fauxText("ok"));

test("a user message that names nobody goes to the lead, and an alias wakes its bot", async () => {
  const core = await makeCore([bot("mail", { mentions: ["inbox"] }), bot("calendar")], plain);
  core.configureThread("t", { members: ["calendar", "mail"] });
  core.post("t", "user", "what is on today?");
  await core.idle("t");
  assert.deepEqual(core.runs.map((r) => r.bot), ["calendar"]);
  core.post("t", "user", "@Inbox anything new?");
  await core.idle("t");
  assert.deepEqual(core.runs.map((r) => r.bot), ["calendar", "mail"]);
  core.dispose();
});

test("a chain stops waking bots after its run limit and a user message resets it", async () => {
  const core = await makeCore([bot("alpha"), bot("beta")], plain);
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

test("a run is stopped after its tool call limit", async () => {
  let n = 0;
  const core = await makeCore([bot("alpha", { tools: ["ls"] })], () => fauxAssistantMessage(fauxToolCall("ls", { path: ".", limit: ++n })));
  core.configureThread("t", { members: ["alpha"] });
  core.post("t", "user", "loop");
  await core.idle("t");
  assert.equal(core.runs[0]?.error, `Stopped after ${RUN_TOOL_LIMIT} tool calls`);
  core.dispose();
});

test("code mode is on for every bot", async () => {
  const core = await makeCore([bot("alpha", { tools: ["read"] }), bot("beta", { tools: undefined })], plain);
  core.configureThread("t", { members: ["alpha", "beta"] });
  core.post("t", "user", "@alpha @beta hello");
  await core.idle("t");
  for (const id of ["alpha", "beta"]) {
    const active = core.thread("t").bots.get(id)?.session?.getActiveToolNames() ?? [];
    assert.ok(active.includes("codemode"), `${id}: ${active.join(", ")}`);
  }
  core.dispose();
});

test("an answer with an unknown decision is refused", async () => {
  const core = await makeCore([bot("alpha")], plain);
  assert.throws(() => core.answer("ask_1", { decision: "yes" as "allow" }), /Unknown decision/);
  core.dispose();
});
