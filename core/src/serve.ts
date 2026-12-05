import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { ModelRuntime, type McpServerConfig } from "@earendil-works/pi-coding-agent";
import { Core, type Workspace } from "./core.ts";
import { loadBot, type Bot } from "./bots.ts";
import type { SettingKey, SettingsInfo } from "./domain.ts";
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
const report = (message: string) => process.stdout.write(`${JSON.stringify({ ev: "error", message })}\n`);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const stateRoot = argValue("--state") ?? defaultStateDir();
const socketPath = join(stateRoot, "control.sock");
mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
chmodSync(stateRoot, 0o700);
if (!(await claimSocket(socketPath))) fail("Hato's core is already running.");
const olderAppFolder = join(stateRoot, "pi", "agent");
const authFolder = process.platform === "darwin" && existsSync(join(olderAppFolder, "models.json")) ? olderAppFolder : stateRoot;
const sessionsRoot = argValue("--sessions") ?? join(stateRoot, "sessions");
const runsRoot = argValue("--runs") ?? join(stateRoot, "runs");
mkdirSync(sessionsRoot, { recursive: true });

const store = openStore(join(stateRoot, "hato.db"));
const flagWorkspace = argValue("--workspace");
const storedWorkspace = store.getSetting("workspace");
let workspaceDir = flagWorkspace ?? storedWorkspace ?? join(homedir(), "Hato");
let memorySetting = argValue("--memory") ?? store.getSetting("memory") ?? "";
let routines: Routine[] = [];
let watchers: { close(): void }[] = [];
let loadedBots = new Map<string, Bot>();

const workspaceFor = (dir: string): Workspace => ({
  dir,
  memoryDir: memorySetting || join(dir, "memory"),
  stateDir: stateRoot,
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

function loadMcpServers(): Record<string, McpServerConfig> {
  const mcpPath = join(workspaceDir, ".agents", "mcp.json");
  if (!existsSync(mcpPath)) return {};
  try {
    const servers = (JSON.parse(readFileSync(mcpPath, "utf8")) as { mcpServers?: Record<string, McpServerConfig> }).mcpServers;
    if (!servers) throw new Error("missing mcpServers");
    return servers;
  } catch (err) {
    report(`${mcpPath}: ${errorText(err)}`);
    return {};
  }
}

const runtime = await ModelRuntime.create({
  modelsPath: argValue("--models") ?? join(authFolder, "models.json"),
  authPath: argValue("--auth") ?? join(authFolder, "auth.json"),
});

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

function findModel(id: string) {
  const [provider, ...rest] = id.split("/");
  return runtime.getModel(provider, rest.join("/"));
}

const flagModel = argValue("--model");
if (flagModel !== undefined && !findModel(flagModel)) fail(`Unknown model "${flagModel}".`);
let defaultModel = flagModel ?? store.getSetting("model") ?? "";
if (!findModel(defaultModel)) defaultModel = "";
if (flagWorkspace === undefined && storedWorkspace === undefined) {
  mkdirSync(join(workspaceDir, ".agents", "bots"), { recursive: true });
  store.setSetting("workspace", workspaceDir);
} else if (!existsSync(workspaceDir)) {
  report(`The workspace folder "${workspaceDir}" does not exist.`);
}

const core = new Core({ runtime, model: findModel(defaultModel), bots: [], runDir: runsRoot, sessionsDir: sessionsRoot, store, workspace: workspaceFor(workspaceDir), mcpServers: loadMcpServers() });
const scheduler = new Scheduler({ store, fire: (routine) => core.runRoutine(routine).finally(() => setImmediate(sendRoutines)) });
const routineList = () => routines.map((r) => ({ id: r.id, description: r.description, enabled: store.routineEnabled(r.id) }));
const sendRoutines = () => core.announceRoutines(routineList());
const routinesIn = (dir: string) => loadRoutines(join(dir, ".agents", "hato", "routines"));

function useRoutines(loaded: ReturnType<typeof loadRoutines>): void {
  routines = loaded.routines;
  for (const message of loaded.errors) report(message);
  scheduler.setRoutines(routines);
  sendRoutines();
}

function setRoutine(id: string, enabled: boolean): void {
  store.setRoutineEnabled(id, enabled);
  scheduler.setRoutines(routines);
  sendRoutines();
}

function runRoutine(id: string): void {
  const routine = routines.find((r) => r.id === id);
  if (!routine) throw new Error(`Unknown routine "${id}".`);
  void core.runRoutine(routine);
}

function botFiles(dir: string): string[] {
  const botsDir = join(dir, ".agents", "bots");
  if (!existsSync(botsDir)) return [];
  return readdirSync(botsDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => join(botsDir, name));
}

function setBots(files: string[]): void {
  const skillsDir = join(workspaceDir, ".agents", "skills");
  const skills = existsSync(skillsDir) ? [skillsDir] : undefined;
  const previous = loadedBots;
  loadedBots = new Map();
  for (const file of files) {
    let bot = previous.get(basename(file));
    try {
      bot = loadBot(file);
      if (bot.skillNames) bot.skills = bot.skillNames.map((name) => join(workspaceDir, ".agents", "skills", name));
      else if (skills) bot.skills = skills;
    } catch (err) {
      report(errorText(err));
    }
    if (bot) loadedBots.set(basename(file), bot);
  }
  log(`bots loaded (${loadedBots.size}): ${[...loadedBots.values()].map((b) => b.id).sort().join(", ")}`);
  core.setBots([...loadedBots.values()]);
}

function settingsInfo(): SettingsInfo {
  const models = runtime.getModels().map((m) => ({ id: `${m.provider}/${m.id}`, name: m.name }));
  return { workspace: workspaceDir, model: defaultModel, memory: memorySetting, stateDir: stateRoot, models };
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
  watchFolder(join(workspaceDir, ".agents", "hato", "routines"), () => useRoutines(routinesIn(workspaceDir)));
  watchFolder(join(workspaceDir, ".agents", "bots"), () => setBots(botFiles(workspaceDir)));
}

function applySetting(key: SettingKey, value: string): SettingsInfo {
  if (key === "model") {
    const model = findModel(value);
    if (!model) throw new Error(`Unknown model "${value}".`);
    defaultModel = value;
    core.setModel(model);
    store.setSetting(key, value);
  } else {
    const folder = expandTilde(value, homedir());
    if ((key === "workspace" || folder !== "") && !(existsSync(folder) && statSync(folder).isDirectory())) throw new Error(`The folder "${value}" does not exist.`);
    const dir = key === "workspace" ? folder : workspaceDir;
    const files = botFiles(dir);
    const found = routinesIn(dir);
    if (key === "workspace") workspaceDir = folder;
    else memorySetting = folder;
    core.setWorkspace(workspaceFor(workspaceDir), loadMcpServers());
    setBots(files);
    useRoutines(found);
    watchFolders();
    store.setSetting(key, folder);
  }
  core.announceSettings(settingsInfo());
  return settingsInfo();
}

setBots(botFiles(workspaceDir));
const host = core.controlHost({ routines: routineList, setRoutine, runRoutine, wake: () => scheduler.wake(), settings: settingsInfo, setSetting: applySetting });
const control = serveControl(host, socketPath, (err) => fail(`Hato's core could not open its socket at ${socketPath}: ${err.message}`));
useRoutines(routinesIn(workspaceDir));
scheduler.start();
watchFolders();

function shutdown(): never {
  scheduler.stop();
  for (const watcher of watchers) watcher.close();
  control.close();
  core.dispose();
  store.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.on("uncaughtException", (err) => log(`uncaught: ${err.message}`));
process.on("unhandledRejection", (err) => log(`unhandled rejection: ${errorText(err)}`));
log(`server up, sessions in ${sessionsRoot}`);
