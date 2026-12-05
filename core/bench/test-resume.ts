// One-off verification: file-backed sessions resume across Core instances.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Core } from "../src/core.ts";

const dir = mkdtempSync(join(tmpdir(), "hato-resume-"));
const sessions = join(dir, "sessions");
async function makeCore() {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(dir, "auth.json"), allowModelNetwork: false });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey("faux", "k");
  const model = runtime.getModel("faux", "m");
  if (!model) throw new Error("faux missing");
  faux.appendResponses(Array.from({ length: 20 }, () => () => fauxAssistantMessage(fauxText("reply text"))));
  return new Core({
    runtime, model, runDir: dir,
    bots: [{ id: "solo", description: "d", tools: [], mcp: {}, instructions: "You are solo." }],
    sessionDir: (thread) => join(sessions, thread),
  });
}
try {
  const c1 = await makeCore();
  c1.post("T1", "user", "@solo first message");
  await c1.idle("T1");
  c1.dispose();
  console.log("session files after first core:", JSON.stringify(readdirSync(join(sessions, "T1"))));

  const c2 = await makeCore();
  c2.post("T1", "user", "@solo second message");
  await c2.idle("T1");
  const st = c2.thread("T1").bots.get("solo");
  const msgs = st?.session?.messages ?? [];
  const textOf = (content: unknown): string =>
    typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" ") : "";
  const userMsgs = msgs.filter((m) => m.role === "user").map((m) => textOf(m.content)).filter(Boolean);
  console.log("user messages in resumed session:", JSON.stringify(userMsgs.slice(0, 4)));
  console.log(userMsgs.some((m) => m.includes("first message")) ? "RESUME OK" : "RESUME FAILED");
  c2.dispose();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
