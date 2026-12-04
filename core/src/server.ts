// The one core process the Mac app runs: JSON lines on stdin/stdout, one object
// per line. stdin takes ops (config/bots/thread/post/stop/drop/shutdown), stdout
// carries only protocol events; anything diagnostic goes to stderr. Bots are keyed
// by the app's UUID in the protocol; inside the core a bot's id is its name,
// because that is what people type after @.
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, readdirSync, readFileSync, watch } from "node:fs";
import { join } from "node:path";
import { ModelRuntime, type McpServerConfig } from "@earendil-works/pi-coding-agent";
import { Core, type AskAnswer, type CoreEvent, type Workspace } from "./core.ts";
import { loadBot, type Bot } from "./bots.ts";
import type { Mode, RoutineInfo, Store } from "./domain.ts";
import { loadRoutines, Scheduler, type Routine } from "./routines.ts";
import { serveControl } from "./socket.ts";
import { openStore } from "./store.ts";

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const modelsPath = argValue("--models");
const authPath = argValue("--auth");
const sessionsDir = argValue("--sessions");
const runsDir = argValue("--runs");
if (!modelsPath || !authPath || !sessionsDir || !runsDir) {
  console.error("want --models <models.json> --auth <auth.json> --sessions <dir> --runs <dir>");
  process.exit(1);
}
const modelsFile: string = modelsPath;
const authFile: string = authPath;
const sessionsRoot: string = sessionsDir;
const runsRoot: string = runsDir;
mkdirSync(sessionsRoot, { recursive: true });
mkdirSync(runsRoot, { recursive: true });

const stateDir = argValue("--state");
const workspaceDir = argValue("--workspace");
if (stateDir) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const store: Store | undefined = stateDir ? openStore(join(stateDir, "hato.db")) : undefined;
const workspace: Workspace | undefined =
  stateDir && workspaceDir
    ? {
        dir: workspaceDir,
        memoryDir: argValue("--memory") ?? join(workspaceDir, "memory"),
        stateDir,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }
    : undefined;

const log = (msg: string) => console.error(`[server] ${msg}`);
const send = (obj: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(obj)}\n`);

// A bot arrives as { key, file }: the core reads the workspace bot file itself.
// `skills` are extra absolute skill paths (the workspace's .agents/skills folder).
// The inline form (name, description, instructions) is what the faux test hook uses.
type BotSpec = { key: string; file?: string; name?: string; description?: string; instructions?: string; model?: string; skills?: string[] };
const keyToName = new Map<string, string>();
const nameToKey = new Map<string, string>();
// The bots of the last `bots` op that loaded, by key.
const loadedBots = new Map<string, Bot>();
const threadMembers = new Map<string, string[]>();

const mcpPath = workspaceDir ? join(workspaceDir, ".agents", "mcp.json") : undefined;
function loadMcpServers(): Record<string, McpServerConfig> {
  if (!mcpPath || !existsSync(mcpPath)) return {};
  try {
    const servers = (JSON.parse(readFileSync(mcpPath, "utf8")) as { mcpServers?: Record<string, McpServerConfig> }).mcpServers;
    if (!servers) throw new Error("missing mcpServers");
    return servers;
  } catch (err) {
    send({ ev: "error", message: `${mcpPath}: ${err instanceof Error ? err.message : String(err)}` });
    return {};
  }
}
const mcpServers = loadMcpServers();

let defaultModel = "";
let core: Core | undefined;
let control: { close(): void } | undefined;
let routines: Routine[] = [];

const scheduler = store
  ? new Scheduler({ store, fire: (routine) => requireCore().runRoutine(routine).finally(() => setImmediate(sendRoutines)) })
  : undefined;
const routinesDir = workspaceDir ? join(workspaceDir, ".agents", "hato", "routines") : undefined;

function routineList(): RoutineInfo[] {
  return routines.map((r) => ({ id: r.id, description: r.description, enabled: store?.routineEnabled(r.id) === true }));
}

function sendRoutines(): void {
  if (!store) return;
  const list = routineList();
  send({ ev: "routines", routines: list });
  core?.announceRoutines(list);
}

function runRoutine(id: string): void {
  const routine = routines.find((r) => r.id === id);
  if (!routine) throw new Error(`Unknown routine "${id}".`);
  void requireCore().runRoutine(routine);
}

function reloadRoutines(): void {
  if (!routinesDir || !scheduler) return;
  const loaded = loadRoutines(routinesDir);
  routines = loaded.routines;
  for (const message of loaded.errors) send({ ev: "error", message });
  scheduler.setRoutines(routines);
  sendRoutines();
}

function threadPayload(id: string): Record<string, unknown> {
  const thread = store?.thread(id);
  return thread
    ? { title: thread.title, threadKind: thread.kind, mode: thread.mode, members: thread.members.map(botKey), parent: thread.parentThreadId }
    : {};
}

const runtime = await ModelRuntime.create({ modelsPath: modelsFile, authPath: authFile });

// Test hook: HATO_SERVER_FAUX=1 registers the offline faux provider, so the
// protocol can be exercised end to end without a network or a real model.
if (process.env.HATO_SERVER_FAUX === "1") {
  const { fauxProvider, fauxAssistantMessage, fauxText } = await import("@earendil-works/pi-ai");
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 10_000_000 }], tokensPerSecond: 1e9 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.setRuntimeApiKey("faux", "k");
  type CtxMessage = { role: string; content?: unknown; sections?: Record<string, string | null> };
  const textOf = (content: unknown): string =>
    typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" ") : "";
  faux.appendResponses(
    Array.from({ length: 200 }, () => (ctx: { messages: CtxMessage[] }) => {
      const sysMsg = ctx.messages.find((m) => m.role === "system");
      const sys = textOf(sysMsg?.content) + " " + Object.values(sysMsg?.sections ?? {}).join(" ");
      if (sys.includes("You are alpha")) return fauxAssistantMessage(fauxText("alpha here. @beta please take over."));
      return fauxAssistantMessage(fauxText("beta done, five words."));
    }),
  );
}

function botKey(name: string): string {
  return nameToKey.get(name) ?? name;
}

// Same layout PiRPC uses: one-bot threads share <thread>, multi-member threads
// split per bot, so existing chats keep their pi history.
function sessionDir(threadId: string, botId: string): string {
  const key = nameToKey.get(botId) ?? botId;
  const members = threadMembers.get(threadId) ?? store?.thread(threadId)?.members ?? [];
  return join(sessionsRoot, members.length > 1 ? `${threadId}-${key}` : threadId);
}

function forward(e: CoreEvent): void {
  switch (e.kind) {
    case "run_start":
      send({ ev: "run_start", thread: e.thread, run: e.run, bot: botKey(e.bot) });
      break;
    case "run_end":
      send({ ev: "run_end", thread: e.thread, run: e.run, bot: botKey(e.bot), text: e.text ?? "", error: e.error, turns: e.turns, usage: e.usage });
      break;
    case "delta":
      send({ ev: "delta", thread: e.thread, run: e.run, text: e.text });
      break;
    case "tool":
      send({ ev: "tool", thread: e.thread, run: e.run, name: e.name, ms: e.ms ?? 0, isError: e.isError ?? false });
      break;
    case "idle":
      send({ ev: "idle", thread: e.thread });
      break;
    case "message":
      send({ ev: "message", thread: e.thread, author: botKey(e.author), text: e.text });
      break;
    case "thread":
      send({ ev: "thread", thread: e.thread, ...threadPayload(e.thread) });
      break;
    case "ask":
      send({ ev: "ask", thread: e.thread, run: e.run, bot: botKey(e.bot), id: e.id, tool: e.tool, input: e.input, toolKind: e.toolKind });
      break;
  }
}

function requireCore(): Core {
  if (!core) throw new Error("config has not been received yet");
  return core;
}

function asBots(): Bot[] {
  return [...loadedBots.values()];
}

function toBot(spec: BotSpec): Bot {
  if (!spec.file) {
    return {
      id: spec.name ?? spec.key,
      description: spec.description ?? "",
      instructions: spec.instructions ?? "",
      model: spec.model,
      skills: spec.skills,
      mcp: {},
    };
  }
  const bot = loadBot(spec.file);
  if (bot.skillNames && workspaceDir) bot.skills = bot.skillNames.map((name) => join(workspaceDir, ".agents", "skills", name));
  else if (spec.skills?.length) bot.skills = spec.skills;
  return bot;
}

function handle(op: Record<string, unknown>): void {
  switch (op.op) {
    case "config": {
      defaultModel = String(op.defaultModel ?? "");
      const [provider, ...rest] = defaultModel.split("/");
      const model = runtime.getModel(provider, rest.join("/"));
      if (!model) throw new Error(`unknown default model "${defaultModel}"`);
      if (!core) {
        core = new Core({ runtime, model, bots: asBots(), runDir: runsRoot, sessionDir, onEvent: forward, store, workspace, mcpServers });
        if (store && stateDir) {
          control = serveControl(
            core.controlHost({
              routines: routineList,
              setRoutine: (id, enabled) => {
                store.setRoutineEnabled(id, enabled);
                scheduler?.setRoutines(routines);
                sendRoutines();
              },
              runRoutine,
            }),
            join(stateDir, "control.sock"),
          );
          reloadRoutines();
          scheduler?.start();
          if (routinesDir && existsSync(routinesDir)) {
            let timer: NodeJS.Timeout | undefined;
            watch(routinesDir, () => {
              clearTimeout(timer);
              timer = setTimeout(reloadRoutines, 300);
            });
          }
        }
      } else {
        // The default model is fixed at core construction; a second config recreates
        // the core only when the model actually changed. Sessions persist on disk.
        log("config received again; keeping the existing core");
      }
      break;
    }
    case "bots": {
      const previous = new Map(loadedBots);
      keyToName.clear();
      nameToKey.clear();
      loadedBots.clear();
      for (const raw of (op.bots as BotSpec[]) ?? []) {
        // One bad file drops that bot only; the others still load.
        let bot = previous.get(raw.key);
        try {
          bot = toBot(raw);
        } catch (err) {
          send({ ev: "error", message: err instanceof Error ? err.message : String(err) });
        }
        if (!bot) continue;
        loadedBots.set(raw.key, bot);
        keyToName.set(raw.key, bot.id);
        nameToKey.set(bot.id, raw.key);
      }
      log(`bots loaded (${loadedBots.size}): ${[...loadedBots.values()].map((b) => b.id).sort().join(", ")}`);
      core?.setBots(asBots());
      break;
    }
    case "thread": {
      const thread = String(op.thread);
      const members = ((op.members as string[]) ?? []).map((key) => keyToName.get(key) ?? key);
      threadMembers.set(thread, (op.members as string[]) ?? []);
      if (store) {
        if (store.thread(thread)) store.setMembers(thread, members);
        else store.createThread({ id: thread, kind: members.length > 1 ? "group" : "direct", title: String(op.title ?? "Chat"), members });
      }
      // Workspace skills arrive per bot key as absolute paths; the core keys
      // its bots by name.
      const skills: Record<string, string[]> = {};
      for (const [key, paths] of Object.entries((op.skills as Record<string, string[]>) ?? {})) {
        skills[keyToName.get(key) ?? key] = paths;
      }
      requireCore().configureThread(thread, {
        members, cwd: op.cwd ? String(op.cwd) : undefined, skills,
      });
      break;
    }
    case "post": {
      const c = requireCore();
      const thread = String(op.thread);
      const author = op.author ? (keyToName.get(String(op.author)) ?? String(op.author)) : "user";
      const wake = ((op.wake as string[]) ?? []).map((key) => keyToName.get(key) ?? key);
      c.post(thread, author, String(op.text ?? ""), wake.length > 0 ? { wake } : {});
      break;
    }
    case "stop":
      requireCore().stop(String(op.thread));
      break;
    case "mode":
      store?.setMode(String(op.thread), op.mode as Mode);
      break;
    case "answer":
      requireCore().answer(String(op.id), { decision: op.decision as AskAnswer["decision"], note: op.note ? String(op.note) : undefined });
      break;
    case "routine":
      store?.setRoutineEnabled(String(op.id), op.enabled === true);
      scheduler?.setRoutines(routines);
      sendRoutines();
      break;
    case "routine_run":
      runRoutine(String(op.id));
      break;
    case "wake":
      scheduler?.wake();
      break;
    case "drop":
      requireCore().drop(String(op.thread));
      threadMembers.delete(String(op.thread));
      store?.deleteThread(String(op.thread));
      break;
    case "shutdown":
      shutdown();
      break;
    default:
      throw new Error(`unknown op "${String(op.op)}"`);
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    handle(JSON.parse(trimmed) as Record<string, unknown>);
  } catch (err) {
    send({ ev: "error", message: err instanceof Error ? err.message : String(err) });
  }
});
function shutdown(): never {
  scheduler?.stop();
  control?.close();
  core?.dispose();
  store?.close();
  process.exit(0);
}

const standaloneModel = argValue("--model");
if (standaloneModel && workspaceDir) {
  const botsDir = join(workspaceDir, ".agents", "bots");
  if (!stateDir || !existsSync(botsDir)) {
    console.error(`standalone start needs --state and a bots folder at ${botsDir}`);
    process.exit(1);
  }
  const skillsDir = join(workspaceDir, ".agents", "skills");
  const loadBots = () =>
    handle({
      op: "bots",
      bots: readdirSync(botsDir)
        .filter((name) => name.endsWith(".md"))
        .map((name) => ({ key: name.slice(0, -3), file: join(botsDir, name), skills: existsSync(skillsDir) ? [skillsDir] : undefined })),
    });
  loadBots();
  handle({ op: "config", defaultModel: standaloneModel });
  let timer: NodeJS.Timeout | undefined;
  watch(botsDir, () => {
    clearTimeout(timer);
    timer = setTimeout(loadBots, 300);
  });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
} else {
  rl.on("close", shutdown);
}
process.on("uncaughtException", (err) => {
  log(`uncaught: ${err.message}`);
});
process.on("unhandledRejection", (err) => {
  log(`unhandled rejection: ${err instanceof Error ? err.message : String(err)}`);
});

send({ ev: "ready" });
log(`server up, sessions in ${sessionsRoot}`);
