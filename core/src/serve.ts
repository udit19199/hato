// JSON lines: stdin takes ops from a parent app (--stdio), stdout carries only `ev` events, diagnostics go to
// stderr. The parent keys bots by its own ids; inside the core a bot's id is its name, what people type after @.
import { createInterface } from "node:readline";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ModelRuntime, type McpServerConfig } from "@earendil-works/pi-coding-agent";
import { Core, type CoreEvent, type Workspace } from "./core.ts";
import { loadBot, type Bot } from "./bots.ts";
import type { AskAnswer, Mode, SettingKey, SettingsInfo, Store } from "./domain.ts";
import { expandTilde } from "./permissions.ts";
import { loadRoutines, Scheduler, type Routine } from "./routines.ts";
import { claimSocket, serveControl } from "./socket.ts";
import { defaultStateDir } from "./state-dir.ts";
import { openStore } from "./store.ts";

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
const log = (msg: string) => console.error(`[server] ${msg}`);
function send(obj: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const stdio = process.argv.includes("--stdio");
const stateRoot = argValue("--state") ?? defaultStateDir();
const stateful = !stdio || process.argv.includes("--state");
const socketPath = join(stateRoot, "control.sock");
if (stateful) {
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  chmodSync(stateRoot, 0o700);
  if (!(await claimSocket(socketPath))) fail("Hato's core is already running.");
}
const olderAppFolder = join(stateRoot, "pi", "agent");
const authFolder = process.platform === "darwin" && existsSync(join(olderAppFolder, "models.json")) ? olderAppFolder : stateRoot;
const sessionsRoot = argValue("--sessions") ?? join(stateRoot, "sessions");
const runsRoot = argValue("--runs") ?? join(stateRoot, "runs");
mkdirSync(sessionsRoot, { recursive: true });
mkdirSync(runsRoot, { recursive: true });

const store = stateful ? openStore(join(stateRoot, "hato.db")) : undefined;
const flagWorkspace = argValue("--workspace");
const storedWorkspace = store?.getSetting("workspace");
let workspaceDir = flagWorkspace ?? (stdio ? "" : (storedWorkspace ?? join(homedir(), "Hato")));
let memorySetting = argValue("--memory") ?? store?.getSetting("memory") ?? "";
let defaultModel = "";
let core: Core | undefined;
let control: { close(): void } | undefined;
let routines: Routine[] = [];
let watchers: { close(): void }[] = [];

type BotSpec = { key: string; file?: string; name?: string; description?: string; instructions?: string; model?: string; skills?: string[] };
const loadedBots = new Map<string, Bot>();
const nameToKey = new Map<string, string>();
const threadMembers = new Map<string, string[]>();
const keyToName = (key: string) => loadedBots.get(key)?.id ?? key;
const botKey = (name: string) => nameToKey.get(name) ?? name;

const workspaceFor = (dir: string): Workspace => ({
  dir,
  memoryDir: memorySetting || join(dir, "memory"),
  stateDir: stateRoot,
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

function loadMcpServers(): Record<string, McpServerConfig> {
  const mcpPath = join(workspaceDir, ".agents", "mcp.json");
  if (!workspaceDir || !existsSync(mcpPath)) return {};
  try {
    const servers = (JSON.parse(readFileSync(mcpPath, "utf8")) as { mcpServers?: Record<string, McpServerConfig> }).mcpServers;
    if (!servers) throw new Error("missing mcpServers");
    return servers;
  } catch (err) {
    send({ ev: "error", message: `${mcpPath}: ${errorText(err)}` });
    return {};
  }
}
let mcpServers = loadMcpServers();

const scheduler = store && new Scheduler({ store, fire: (routine) => requireCore().runRoutine(routine).finally(() => setImmediate(sendRoutines)) });
const routineList = () => routines.map((r) => ({ id: r.id, description: r.description, enabled: store?.routineEnabled(r.id) === true }));

function sendRoutines(): void {
  if (!store) return;
  const list = routineList();
  send({ ev: "routines", routines: list });
  core?.announceRoutines(list);
}

function setRoutine(id: string, enabled: boolean): void {
  store?.setRoutineEnabled(id, enabled);
  scheduler?.setRoutines(routines);
  sendRoutines();
}

function runRoutine(id: string): void {
  const routine = routines.find((r) => r.id === id);
  if (!routine) throw new Error(`Unknown routine "${id}".`);
  void requireCore().runRoutine(routine);
}

const routinesIn = (dir: string) => (dir && scheduler ? loadRoutines(join(dir, ".agents", "hato", "routines")) : undefined);

function useRoutines(loaded: ReturnType<typeof loadRoutines> | undefined): void {
  if (!loaded || !scheduler) return;
  routines = loaded.routines;
  for (const message of loaded.errors) send({ ev: "error", message });
  scheduler.setRoutines(routines);
  sendRoutines();
}

const runtime = await ModelRuntime.create({
  modelsPath: argValue("--models") ?? join(authFolder, "models.json"),
  authPath: argValue("--auth") ?? join(authFolder, "auth.json"),
});

// HATO_SERVER_FAUX=1 registers the offline faux provider, so tests run the whole core without a network.
if (process.env.HATO_SERVER_FAUX === "1") {
  const { fauxProvider, fauxAssistantMessage, fauxText } = await import("@earendil-works/pi-ai/providers/faux");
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
      return fauxAssistantMessage(fauxText(sys.includes("You are alpha") ? "alpha here. @beta please take over." : "beta done, five words."));
    }),
  );
}

// One-bot threads share <thread>; multi-member threads split per bot key.
function sessionDir(threadId: string, botId: string): string {
  const members = threadMembers.get(threadId) ?? store?.thread(threadId)?.members ?? [];
  return join(sessionsRoot, members.length > 1 ? `${threadId}-${botKey(botId)}` : threadId);
}

function forward(e: CoreEvent): void {
  const head = { ev: e.kind, thread: e.thread };
  if (e.kind === "run_start") send({ ...head, run: e.run, bot: botKey(e.bot) });
  else if (e.kind === "run_end") send({ ...head, run: e.run, bot: botKey(e.bot), text: e.text ?? "", error: e.error, turns: e.turns, usage: e.usage });
  else if (e.kind === "delta") send({ ...head, run: e.run, text: e.text });
  else if (e.kind === "tool") send({ ...head, run: e.run, name: e.name, ms: e.ms ?? 0, isError: e.isError ?? false });
  else if (e.kind === "idle") send(head);
  else if (e.kind === "message") send({ ...head, author: botKey(e.author), text: e.text });
  else if (e.kind === "ask") send({ ...head, run: e.run, bot: botKey(e.bot), id: e.id, tool: e.tool, input: e.input, toolKind: e.toolKind });
  else if (e.kind === "thread") {
    const thread = store?.thread(e.thread);
    const payload = thread && { title: thread.title, threadKind: thread.kind, mode: thread.mode, members: thread.members.map(botKey), parent: thread.parentThreadId };
    send({ ...head, ...payload });
  }
}

function requireCore(): Core {
  if (!core) throw new Error("config has not been received yet");
  return core;
}

function toBot(spec: BotSpec): Bot {
  if (!spec.file) {
    return { id: spec.name ?? spec.key, description: spec.description ?? "", instructions: spec.instructions ?? "", model: spec.model, skills: spec.skills, mcp: {} };
  }
  const bot = loadBot(spec.file);
  if (bot.skillNames && workspaceDir) bot.skills = bot.skillNames.map((name) => join(workspaceDir, ".agents", "skills", name));
  else if (spec.skills?.length) bot.skills = spec.skills;
  return bot;
}

function setBots(specs: BotSpec[]): void {
  const previous = new Map(loadedBots);
  loadedBots.clear();
  nameToKey.clear();
  for (const spec of specs) {
    let bot = previous.get(spec.key);
    try {
      bot = toBot(spec);
    } catch (err) {
      send({ ev: "error", message: errorText(err) });
    }
    if (!bot) continue;
    loadedBots.set(spec.key, bot);
    nameToKey.set(bot.id, spec.key);
  }
  log(`bots loaded (${loadedBots.size}): ${[...loadedBots.values()].map((b) => b.id).sort().join(", ")}`);
  core?.setBots([...loadedBots.values()]);
}

function findModel(id: string) {
  const [provider, ...rest] = id.split("/");
  return runtime.getModel(provider, rest.join("/"));
}

function settingsInfo(): SettingsInfo {
  const models = runtime.getModels().map((m) => ({ id: `${m.provider}/${m.id}`, name: m.name }));
  return { workspace: workspaceDir, model: defaultModel, memory: memorySetting, stateDir: stateRoot, models };
}

function botSpecs(dir: string): BotSpec[] {
  const botsDir = join(dir, ".agents", "bots");
  const skillsDir = join(dir, ".agents", "skills");
  if (!dir || !existsSync(botsDir)) return [];
  const skills = existsSync(skillsDir) ? [skillsDir] : undefined;
  return readdirSync(botsDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => ({ key: name.slice(0, -3), file: join(botsDir, name), skills }));
}

function watchFolder(dir: string, reload: () => void): void {
  if (!existsSync(dir)) {
    const poll = setInterval(() => {
      if (!existsSync(dir)) return;
      clearInterval(poll);
      reload();
      watchFolder(dir, reload);
    }, 1000);
    watchers.push({ close: () => clearInterval(poll) });
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  watchers.push(
    watch(dir, () => {
      clearTimeout(timer);
      timer = setTimeout(reload, 300);
    }),
  );
}

function watchFolders(): void {
  for (const watcher of watchers) watcher.close();
  watchers = [];
  if (!workspaceDir) return;
  if (scheduler) watchFolder(join(workspaceDir, ".agents", "hato", "routines"), () => useRoutines(routinesIn(workspaceDir)));
  if (!stdio) watchFolder(join(workspaceDir, ".agents", "bots"), () => setBots(botSpecs(workspaceDir)));
}

function startCore(): void {
  const workspace = store && workspaceDir ? workspaceFor(workspaceDir) : undefined;
  core = new Core({ runtime, model: findModel(defaultModel), bots: [...loadedBots.values()], runDir: runsRoot, sessionDir, onEvent: forward, store, workspace, mcpServers });
  if (!store) return;
  const host = core.controlHost({ routines: routineList, setRoutine, runRoutine, settings: settingsInfo, setSetting: (key, value) => applySetting(store, key, value) });
  control = serveControl(host, socketPath, (err) => fail(`Hato's core could not open its socket at ${socketPath}: ${err.message}`));
  useRoutines(routinesIn(workspaceDir));
  scheduler?.start();
  watchFolders();
}

function applySetting(db: Store, key: SettingKey, value: string): SettingsInfo {
  const c = requireCore();
  if (key === "model") {
    const model = findModel(value);
    if (!model) throw new Error(`Unknown model "${value}".`);
    defaultModel = value;
    c.setModel(model);
    db.setSetting(key, value);
  } else {
    const folder = expandTilde(value, homedir());
    if ((key === "workspace" || folder !== "") && !(existsSync(folder) && statSync(folder).isDirectory())) throw new Error(`The folder "${value}" does not exist.`);
    const dir = key === "workspace" ? folder : workspaceDir;
    const bots = stdio ? undefined : botSpecs(dir);
    const found = routinesIn(dir);
    if (key === "workspace") workspaceDir = folder;
    else memorySetting = folder;
    mcpServers = loadMcpServers();
    c.setWorkspace(workspaceFor(workspaceDir), mcpServers);
    if (bots) setBots(bots);
    useRoutines(found);
    watchFolders();
    db.setSetting(key, folder);
  }
  c.announceSettings(settingsInfo());
  return settingsInfo();
}

function handle(op: Record<string, unknown>): void {
  const thread = String(op.thread);
  switch (op.op) {
    case "config": {
      const id = String(op.defaultModel ?? "");
      if (!findModel(id)) throw new Error(`unknown default model "${id}"`);
      defaultModel = id;
      if (core) log("config received again; keeping the existing core");
      else startCore();
      break;
    }
    case "bots":
      setBots((op.bots as BotSpec[]) ?? []);
      break;
    case "thread": {
      const keys = (op.members as string[]) ?? [];
      const members = keys.map(keyToName);
      threadMembers.set(thread, keys);
      if (store?.thread(thread)) store.setMembers(thread, members);
      else store?.createThread({ id: thread, kind: members.length > 1 ? "group" : "direct", title: String(op.title ?? "Chat"), members });
      requireCore().configureThread(thread, { members, cwd: op.cwd ? String(op.cwd) : undefined });
      break;
    }
    case "post": {
      const wake = ((op.wake as string[]) ?? []).map(keyToName);
      requireCore().post(thread, op.author ? keyToName(String(op.author)) : "user", String(op.text ?? ""), wake.length > 0 ? { wake } : {});
      break;
    }
    case "stop":
      requireCore().stop(thread);
      break;
    case "mode":
      store?.setMode(thread, op.mode as Mode);
      break;
    case "answer":
      requireCore().answer(String(op.id), { decision: op.decision as AskAnswer["decision"], note: op.note ? String(op.note) : undefined });
      break;
    case "routine":
      setRoutine(String(op.id), op.enabled === true);
      break;
    case "routine_run":
      runRoutine(String(op.id));
      break;
    case "wake":
      scheduler?.wake();
      break;
    case "drop":
      requireCore().drop(thread);
      threadMembers.delete(thread);
      store?.deleteThread(thread);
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
    send({ ev: "error", message: errorText(err) });
  }
});
function shutdown(): never {
  scheduler?.stop();
  for (const watcher of watchers) watcher.close();
  control?.close();
  core?.dispose();
  store?.close();
  process.exit(0);
}

if (stdio) {
  rl.on("close", shutdown);
} else {
  const flagModel = argValue("--model");
  if (flagModel !== undefined && !findModel(flagModel)) fail(`Unknown model "${flagModel}".`);
  defaultModel = flagModel ?? store?.getSetting("model") ?? "";
  if (!findModel(defaultModel)) defaultModel = "";
  if (flagWorkspace === undefined && storedWorkspace === undefined) {
    mkdirSync(join(workspaceDir, ".agents", "bots"), { recursive: true });
    store?.setSetting("workspace", workspaceDir);
  } else if (!existsSync(workspaceDir)) {
    send({ ev: "error", message: `The workspace folder "${workspaceDir}" does not exist.` });
  }
  setBots(botSpecs(workspaceDir));
  startCore();
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
process.on("uncaughtException", (err) => log(`uncaught: ${err.message}`));
process.on("unhandledRejection", (err) => log(`unhandled rejection: ${errorText(err)}`));

send({ ev: "ready" });
log(`server up, sessions in ${sessionsRoot}`);
