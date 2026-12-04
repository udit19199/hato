import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ModelRuntime,
  type McpServerConfig,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai/compat";
import type { Bot } from "./bots.ts";
import { createTools } from "./tools.ts";
import { contextSections, hatoRules, pathIsPrivate } from "./context.ts";
import { controlTools } from "./control.ts";
import type { Ask, AskAnswer, Author, BotInfo, ControlEvent, ControlHost, Message, MessageKind, RoutineHost, RoutineInfo, SettingsHost, SettingsInfo, Store, ToolKind } from "./domain.ts";
import { createMemoryWriter } from "./memory-writes.ts";
import { capMode, decide, expandTilde, neverAllowed, refusedSummary, toolKind } from "./permissions.ts";
import type { Routine } from "./routines.ts";

type ThreadMessage = { seq: number; author: string; text: string; at: number };
type ToolCall = { name: string; args: unknown; ms?: number; isError?: boolean; error?: string };
type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number };

export type RunMetrics = {
  index: number;
  bot: string;
  threadId: string;
  startMs: number;
  endMs?: number;
  modelMs: number;
  turns: number;
  usage: Usage;
  turnUsage: (Usage & { ms: number })[];
  tools: ToolCall[];
  prompt: string;
  finalText?: string;
  error?: string;
  declBytes?: number;
  declTools?: string[];
};

export const HOP_LIMIT = 8;
export const CHAIN_RUN_LIMIT = 12;
export const RUN_TOOL_LIMIT = 40;
const SEND_DEPTH_LIMIT = 4;
const RUN_TIME_LIMIT_MS = 15 * 60_000;
const CONCURRENT_RUNS = 8;
const LIVE_SESSIONS = 24;
const SESSION_IDLE_MS = 10 * 60_000;
const AGENTS_FILE_CAP = 4096;
const NO_MODEL = "Pick a model in Settings first.";
const FILE_TOOLS = ["read", "write", "edit", "ls", "grep", "find"];
const BUILT_INS = ["read", "bash", "edit", "write", "ls", "grep", "find", "powershell"];

export type Workspace = { dir: string; memoryDir: string; stateDir: string; timeZone: string };

const NO_EXTRAS: RoutineHost & SettingsHost = {
  routines: () => [],
  setRoutine: () => {},
  runRoutine: () => {},
  settings: () => ({ workspace: "", model: "", memory: "", stateDir: "", models: [] }),
  setSetting: () => {
    throw new Error("Settings are not available here.");
  },
};

type BotThreadState = {
  seenSeq: number;
  phase: "idle" | "scheduled" | "running";
  pendingWake: boolean;
  session?: AgentSession;
  sessionPromise?: Promise<AgentSession>;
  currentRun?: RunMetrics;
  toolOrder: Map<string, ToolCall>;
  declBytes?: number;
  declTools?: string[];
  failedSigs: Map<string, { error: string; count: number }>;
  turnCalls: number;
  turnFailures: number;
  badTurns: number;
  guardAbort: boolean;
  refused: { tool: string; label: string }[];
  carried: boolean;
  lastUsed: number;
  stopReason?: string;
  stale?: boolean;
};

type ThreadState = {
  id: string;
  messages: ThreadMessage[];
  lastSeq: number;
  busy: number;
  hops: number;
  depth: number;
  allowed: Set<string>;
  unattended: boolean;
  chain: { runs: number };
  waiters: (() => void)[];
  bots: Map<string, BotThreadState>;
  members?: string[];
  cwd?: string;
};

export type CoreEvent =
  | { kind: "delta"; thread: string; bot: string; run: number; text: string }
  | { kind: "tool"; thread: string; bot: string; run: number; name: string; ms?: number; isError?: boolean }
  | { kind: "message"; thread: string; author: string; text: string; message?: Message }
  | { kind: "bots"; thread: ""; bots: BotInfo[] }
  | { kind: "routines"; thread: ""; routines: RoutineInfo[] }
  | { kind: "settings"; thread: ""; settings: SettingsInfo }
  | { kind: "run_start"; thread: string; bot: string; run: number }
  | { kind: "run_end"; thread: string; bot: string; run: number; text?: string; error?: string; turns: number; usage: Usage }
  | { kind: "idle"; thread: string }
  | { kind: "thread"; thread: string }
  | { kind: "ask"; thread: string; bot: string; run: number; id: string; tool: string; input: unknown; toolKind: ToolKind };

export type CoreOptions = {
  runtime: ModelRuntime;
  model?: Model<any>;
  bots: Bot[];
  runDir: string;
  mcpServers?: Record<string, McpServerConfig>;
  mcpExposure?: "direct" | "codemode" | "hybrid";
  onEvent?: (e: CoreEvent) => void;
  sessionDir?: (threadId: string, botId: string) => string;
  store?: Store;
  workspace?: Workspace;
};

type PendingReturn = { target: string; from: { threadId: string; botId: string }; afterSeq: number; firstRun: number; wake: boolean };

const readOnly = (session: AgentSession | undefined, name: string) =>
  (session?.getToolDefinition(name) as { annotations?: { readOnlyHint?: boolean } } | undefined)?.annotations?.readOnlyHint;

export class Core {
  readonly runtime: ModelRuntime;
  model?: Model<any>;
  bots: Map<string, Bot>;
  readonly runDir: string;
  readonly threads = new Map<string, ThreadState>();
  readonly runs: RunMetrics[] = [];
  mcpServers: Record<string, McpServerConfig>;
  readonly mcpExposure: "direct" | "codemode" | "hybrid";
  private readonly listeners = new Set<(event: ControlEvent) => void>();
  private readonly returns: PendingReturn[] = [];
  private readonly asks = new Map<string, { ask: Ask; resolve: (answer: AskAnswer) => void }>();
  private memoryWriter?: { wrote(file: string): Promise<{ committed: boolean; conflict?: string }> };
  private lastStored?: Message;
  private sweeper?: NodeJS.Timeout;
  private running = 0;
  private readonly slotWaiters: (() => void)[] = [];
  private askCount = 0;
  private draftCount = 0;
  private readonly opts: CoreOptions;

  constructor(opts: CoreOptions) {
    this.opts = opts;
    this.runtime = opts.runtime;
    this.model = opts.model;
    this.bots = new Map(opts.bots.map((b) => [b.id, b]));
    this.runDir = opts.runDir;
    this.mcpServers = opts.mcpServers ?? {};
    this.mcpExposure = opts.mcpExposure ?? "hybrid";
    mkdirSync(opts.runDir, { recursive: true });
    if (opts.workspace) this.memoryWriter = createMemoryWriter(opts.workspace.memoryDir);
    if (opts.sessionDir) this.sweeper = setInterval(() => this.sweepSessions(), 60_000).unref();
  }

  private sweepSessions(): void {
    const live = [...this.threads.values()].flatMap((t) => [...t.bots.values()]).filter((st) => st.session && st.phase === "idle");
    live.sort((a, b) => a.lastUsed - b.lastUsed);
    const now = Date.now();
    live.forEach((st, i) => {
      if (now - st.lastUsed < SESSION_IDLE_MS && live.length - i <= LIVE_SESSIONS) return;
      st.session?.dispose();
      st.session = undefined;
      st.sessionPromise = undefined;
    });
  }

  private async slot(): Promise<void> {
    if (this.running >= CONCURRENT_RUNS) await new Promise<void>((resolve) => this.slotWaiters.push(resolve));
    else this.running++;
  }

  private release(): void {
    const next = this.slotWaiters.shift();
    if (next) next();
    else this.running--;
  }

  private emit(e: CoreEvent): void {
    this.opts.onEvent?.(e);
    const { kind, thread, ...rest } = e;
    const stored = kind === "thread" ? { thread: this.opts.store?.thread(thread) } : {};
    for (const listener of this.listeners) listener({ type: kind, threadId: thread, ...rest, ...stored });
  }

  setModel(model: Model<any>): void {
    this.model = model;
  }

  setWorkspace(workspace: Workspace, mcpServers: Record<string, McpServerConfig>): void {
    const previous = this.opts.workspace?.dir;
    this.opts.workspace = workspace;
    this.memoryWriter = createMemoryWriter(workspace.memoryDir);
    this.mcpServers = mcpServers;
    for (const t of this.threads.values()) {
      if (t.cwd === previous) t.cwd = workspace.dir;
    }
    this.retireSessions(() => true);
  }

  private retireSessions(match: (botId: string) => boolean): void {
    for (const t of this.threads.values()) {
      for (const [id, st] of t.bots) {
        if (!match(id)) continue;
        if (st.phase !== "idle") {
          st.stale = true;
        } else if (st.session) {
          st.session.dispose();
          t.bots.delete(id);
        }
      }
    }
  }

  announceSettings(settings: SettingsInfo): void {
    this.emit({ kind: "settings", thread: "", settings });
  }

  announceRoutines(routines: RoutineInfo[]): void {
    this.emit({ kind: "routines", thread: "", routines });
  }

  controlHost(extras: RoutineHost & SettingsHost = NO_EXTRAS): ControlHost {
    const store = this.opts.store;
    if (!store) throw new Error("the core has no store");
    return {
      ...extras,
      store,
      requireModel: () => {
        if (!this.model) throw new Error(NO_MODEL);
      },
      stop: (threadId) => this.stop(threadId),
      remove: (threadId) => {
        this.drop(threadId);
        store.deleteThread(threadId);
        this.emit({ kind: "thread", thread: threadId });
      },
      answer: (id, answer) => this.answer(id, answer),
      asks: () => [...this.asks.values()].map((entry) => entry.ask),
      running: () =>
        [...this.threads.values()].flatMap((t) =>
          [...t.bots].flatMap(([botId, st]) => (st.phase === "running" && st.currentRun ? [{ threadId: t.id, botId, run: st.currentRun.index }] : [])),
        ),
      bots: () => this.botInfo(),
      send: (input) => this.send(store, input),
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
    };
  }

  private botInfo(): BotInfo[] {
    return [...this.bots.values()].map((b) => ({ id: b.id, description: b.description }));
  }

  private mentioned(pool: string[], author: string, raw: string): string[] {
    const text =
      author === "user" || author === "system"
        ? raw
        : [...raw.matchAll(/(?:^|[.!?]\s+)(?:[-*>]\s+|\d+[.)]\s+)?((?:@[A-Za-z0-9_.-]+(?:\s*,\s*|\s+and\s+|\s+&\s+|\s+)?)+)/gm)]
            .map((match) => match[1])
            .join(" ");
    return pool.filter((id) => {
      const bot = this.bots.get(id);
      if (id === author || !bot) return false;
      return [id, ...(bot.mentions ?? [])].some((name) => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(?<![A-Za-z0-9_])@${escaped}(?![A-Za-z0-9_])`, "i").test(text);
      });
    });
  }

  private send(
    store: Store,
    input: { threadId: string; author: Author; text: string; wake?: boolean; from?: { threadId: string; botId: string } },
  ): { message: Message; started: boolean } {
    const stored = store.thread(input.threadId);
    if (!stored) throw new Error(`No thread "${input.threadId}".`);
    const t = this.thread(stored.id);
    t.members = stored.members;
    t.cwd ??= this.opts.workspace?.dir;
    const author = input.author.kind === "bot" ? input.author.botId : input.author.kind;
    if (input.from) {
      const source = this.thread(input.from.threadId);
      if (source.depth >= SEND_DEPTH_LIMIT) throw new Error(`Hop limit reached (${SEND_DEPTH_LIMIT}). Answer with what you have.`);
      t.depth = source.depth + 1;
      t.unattended = source.unattended;
      t.chain = source.chain;
    }
    let wake: string[] = [];
    if (input.wake !== false) {
      wake = this.mentioned(stored.members, author, input.text);
      const lead = stored.members.find((id) => id !== author);
      if (lead && this.mentioned([...this.bots.keys()], author, input.text).length === 0) wake = [lead];
    }
    this.emit({ kind: "thread", thread: stored.id });
    const seq = this.post(stored.id, author, input.text, { wake, kind: input.from ? "handoff" : "chat" });
    if (input.from) this.returns.push({ target: stored.id, from: input.from, afterSeq: seq, firstRun: this.runs.length, wake: input.wake !== false });
    const started = wake.some((id) => {
      const st = t.bots.get(id);
      return st?.phase === "scheduled" || st?.pendingWake === true;
    });
    return { message: this.lastStored!, started };
  }

  private settleReturns(t: ThreadState): void {
    for (let i = this.returns.length - 1; i >= 0; i--) {
      const pending = this.returns[i]!;
      if (pending.target !== t.id) continue;
      this.returns.splice(i, 1);
      if (!this.threads.has(pending.from.threadId)) continue;
      const replies = t.messages.filter((m) => m.seq > pending.afterSeq && m.author !== "user" && m.author !== "system" && m.author !== pending.from.botId);
      const failed = this.runs.slice(pending.firstRun).filter((r) => r.threadId === t.id && r.error);
      const title = this.opts.store?.thread(t.id)?.title ?? t.id;
      const body = [...replies.map((m) => `${m.author}: ${m.text}`), ...failed.map((r) => `${r.bot} failed: ${r.error}`)].join("\n");
      this.thread(pending.from.threadId).depth = t.depth;
      this.post(pending.from.threadId, replies.at(-1)?.author ?? "system", `Answer from "${title}":\n${body || "No answer."}`, {
        wake: pending.wake ? [pending.from.botId] : [],
        kind: "handoff_result",
      });
    }
  }

  private denyAsks(threadId: string, note: string, botId?: string): void {
    for (const [id, entry] of this.asks) {
      if (entry.ask.threadId === threadId && (!botId || entry.ask.bot === botId)) this.answer(id, { decision: "deny", note });
    }
  }

  private halt(t: ThreadState, st: BotThreadState, botId: string, reason: string): void {
    if (st.stopReason) return;
    st.stopReason = reason;
    this.denyAsks(t.id, reason, botId);
    st.session?.abort().catch(() => {});
  }

  answer(id: string, answer: AskAnswer): void {
    if (!["allow", "allow_chat", "deny"].includes(answer.decision)) throw new Error(`Unknown decision "${String(answer.decision)}".`);
    const ask = this.asks.get(id);
    if (!ask) return;
    this.asks.delete(id);
    ask.resolve(answer);
  }

  async runRoutine(routine: Routine): Promise<"ran" | "failed"> {
    const store = this.opts.store!;
    if (!this.bots.has(routine.lead)) return "failed";
    const members = [routine.lead, ...routine.bots.filter((id) => id !== routine.lead)];
    const existing = store.listThreads().find((x) => x.routineId === routine.id);
    if (existing && this.threads.get(existing.id)?.busy) return "failed";
    const stored = existing ?? store.createThread({ kind: "routine", title: routine.id, members, routineId: routine.id, mode: routine.mode });
    store.setMembers(stored.id, members);
    store.setMode(stored.id, routine.mode);
    const carry = store
      .history(stored.id, { limit: 3 })
      .map((m) => `${m.author.kind === "bot" ? m.author.botId : m.author.kind}: ${m.text}`)
      .join("\n");
    this.drop(stored.id);
    store.newEpisode(stored.id, carry || undefined);
    const t = this.thread(stored.id);
    t.members = members;
    t.cwd = this.opts.workspace?.dir;
    t.unattended = true;
    const before = this.runs.length;
    this.emit({ kind: "thread", thread: stored.id });
    this.post(stored.id, "user", routine.prompt, {
      wake: [...new Set([routine.lead, ...this.mentioned(members, "user", routine.prompt)])],
      kind: "routine_prompt",
    });
    await this.idle(stored.id);
    return this.runs.slice(before).some((r) => r.threadId === stored.id && r.error) ? "failed" : "ran";
  }

  thread(id: string): ThreadState {
    let t = this.threads.get(id);
    if (!t) {
      t = { id, messages: [], lastSeq: 0, busy: 0, hops: 0, depth: 0, allowed: new Set(), unattended: false, chain: { runs: 0 }, waiters: [], bots: new Map() };
      this.threads.set(id, t);
    }
    return t;
  }

  configureThread(id: string, config: { members: string[]; cwd?: string }): void {
    const t = this.thread(id);
    t.members = config.members;
    t.cwd = config.cwd;
  }

  setBots(bots: Bot[]): void {
    const next = new Map(bots.map((b) => [b.id, b]));
    const signature = (b: Bot) => JSON.stringify([b.description, b.tools ?? null, b.mcp, b.instructions, b.model ?? null, b.skills ?? null, b.maxMode ?? null]);
    const dropped = new Set<string>();
    for (const [id, old] of this.bots) {
      const replacement = next.get(id);
      if (!replacement || signature(replacement) !== signature(old)) dropped.add(id);
    }
    this.bots = next;
    this.retireSessions((id) => dropped.has(id));
    this.emit({ kind: "bots", thread: "", bots: this.botInfo() });
  }

  stop(threadId: string): void {
    for (const st of this.threads.get(threadId)?.bots.values() ?? []) st.session?.abort().catch(() => {});
    this.denyAsks(threadId, "The run was stopped.");
  }

  drop(threadId: string): void {
    const t = this.threads.get(threadId);
    if (!t) return;
    this.stop(threadId);
    for (const st of t.bots.values()) st.session?.dispose();
    this.threads.delete(threadId);
    for (let i = this.returns.length - 1; i >= 0; i--) {
      if (this.returns[i]!.target === threadId) this.returns.splice(i, 1);
    }
    this.denyAsks(threadId, "The chat was deleted.");
  }

  post(threadId: string, author: string, text: string, opts: { noMentions?: boolean; wake?: string[]; kind?: MessageKind } = {}): number {
    const t = this.thread(threadId);
    const msg: ThreadMessage = { seq: ++t.lastSeq, author, text, at: Date.now() };
    t.messages.push(msg);
    if (author === "user") {
      t.hops = 0;
      t.depth = 0;
      t.chain = { runs: 0 };
    }
    const store = this.opts.store;
    let message: Message | undefined;
    if (store) {
      if (!store.thread(threadId)) {
        const members = t.members ?? [];
        store.createThread({ id: threadId, kind: members.length > 1 ? "group" : "direct", title: text.slice(0, 60), members });
      }
      const stored: Author = author === "user" || author === "system" ? { kind: author } : { kind: "bot", botId: author };
      message = this.lastStored = store.addMessage({ threadId, author: stored, text, kind: opts.kind });
    }
    this.emit({ kind: "message", thread: threadId, author, text, message });
    let targets = opts.wake ?? [];
    if (!opts.wake && !opts.noMentions) {
      targets = this.mentioned(t.members ?? [...this.bots.keys()], author, text);
      const lead = t.members?.[0];
      if (author === "user" && lead && this.mentioned([...this.bots.keys()], author, text).length === 0) targets = [lead];
      if (author !== "user" && targets.length > 0) {
        if (t.hops >= HOP_LIMIT) targets = [];
        else t.hops += targets.length;
      }
    }
    for (const id of targets) this.wake(t, id);
    return msg.seq;
  }

  private botState(t: ThreadState, botId: string): BotThreadState {
    let st = t.bots.get(botId);
    if (!st) {
      st = { seenSeq: 0, phase: "idle", pendingWake: false, toolOrder: new Map(), failedSigs: new Map(), turnCalls: 0, turnFailures: 0, badTurns: 0, guardAbort: false, refused: [], carried: false, lastUsed: 0 };
      t.bots.set(botId, st);
    }
    return st;
  }

  private wake(t: ThreadState, botId: string): void {
    if (!this.bots.has(botId) || t.chain.runs >= CHAIN_RUN_LIMIT) return;
    const st = this.botState(t, botId);
    if (st.phase === "running") {
      if (!st.pendingWake) t.chain.runs++;
      st.pendingWake = true;
      return;
    }
    if (st.phase === "scheduled") return;
    t.chain.runs++;
    st.phase = "scheduled";
    t.busy++;
    // A macrotask, so hand-offs posted back to back in one model turn batch into one prompt.
    setImmediate(() => void this.runLoop(t, st, botId));
  }

  private startRun(t: ThreadState, botId: string, prompt: string): RunMetrics {
    const run: RunMetrics = { index: this.runs.length, bot: botId, threadId: t.id, startMs: Date.now(), modelMs: 0, turns: 0, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, turnUsage: [], tools: [], prompt };
    this.runs.push(run);
    this.emit({ kind: "run_start", thread: t.id, bot: botId, run: run.index });
    return run;
  }

  private endRun(run: RunMetrics): void {
    run.endMs = Date.now();
    this.emit({ kind: "run_end", thread: run.threadId, bot: run.bot, run: run.index, text: run.finalText, error: run.error, turns: run.turns, usage: run.usage });
  }

  private async runLoop(t: ThreadState, st: BotThreadState, botId: string): Promise<void> {
    st.phase = "running";
    try {
      const session = await this.getSession(t, st, botId);
      for (;;) {
        const unseen = t.messages.filter((m) => m.seq > st.seenSeq && m.author !== botId);
        if (unseen.length === 0) break;
        st.pendingWake = false;
        st.seenSeq = t.lastSeq;
        await this.slot();
        try {
          await this.runOnce(t, st, botId, session, unseen.map((m) => `${m.author}: ${m.text}`).join("\n"));
        } finally {
          this.release();
        }
        if (!st.pendingWake) break;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (st.currentRun) {
        st.currentRun.error = message;
      } else {
        const failed = this.startRun(t, botId, "");
        failed.error = message;
        this.endRun(failed);
      }
    } finally {
      st.currentRun = undefined;
      st.phase = "idle";
      if (st.stale && t.bots.get(botId) === st) {
        st.session?.dispose();
        t.bots.delete(botId);
      }
      t.busy--;
      if (t.busy === 0) {
        this.settleReturns(t);
        this.emit({ kind: "idle", thread: t.id });
        for (const resolve of t.waiters.splice(0)) resolve();
      }
    }
  }

  private async runOnce(t: ThreadState, st: BotThreadState, botId: string, session: AgentSession, prompt: string): Promise<void> {
    const run = this.startRun(t, botId, prompt);
    Object.assign(st, { currentRun: run, toolOrder: new Map(), failedSigs: new Map(), turnCalls: 0, turnFailures: 0, badTurns: 0, guardAbort: false, refused: [], stopReason: undefined });
    const timer = setTimeout(() => this.halt(t, st, botId, "Stopped after 15 minutes"), RUN_TIME_LIMIT_MS);
    try {
      await session.prompt(prompt);
    } catch (err) {
      run.error = err instanceof Error ? err.message : String(err);
    }
    clearTimeout(timer);
    st.lastUsed = Date.now();
    run.declBytes = st.declBytes;
    run.declTools = st.declTools;
    const last = session.messages.findLast((m) => m.role === "assistant");
    if (last?.role === "assistant") {
      if (last.stopReason === "error") run.error = last.errorMessage ?? "model error";
      const said = last.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n").trim();
      const text = [said, refusedSummary(st.refused)].filter((part) => part !== "").join("\n\n");
      if (text && !run.error && this.threads.get(t.id) === t) {
        run.finalText = text;
        this.post(t.id, botId, text);
      }
    }
    if (st.guardAbort) run.error = "stopped after 3 turns of only failed tool calls";
    if (st.stopReason) run.error = st.stopReason;
    this.endRun(run);
  }

  private async getSession(t: ThreadState, st: BotThreadState, botId: string): Promise<AgentSession> {
    if (st.session) return st.session;
    st.sessionPromise ??= this.createSession(t, st, botId);
    st.session = await st.sessionPromise;
    return st.session;
  }

  private async createSession(t: ThreadState, st: BotThreadState, botId: string): Promise<AgentSession> {
    const bot = this.bots.get(botId);
    if (!bot) throw new Error(`unknown bot: ${botId}`);
    let model = this.model;
    if (bot.model) {
      const [provider, ...rest] = bot.model.split("/");
      model = provider && rest.length ? this.runtime.getModel(provider, rest.join("/")) : undefined;
      if (!model) throw new Error(`bot ${botId}: unknown model "${bot.model}"`);
    }
    if (!model) throw new Error(NO_MODEL);
    const cwd = t.cwd ?? this.runDir;
    const ws = this.opts.workspace;
    const store = this.opts.store;
    const episode = store?.thread(t.id) ? store.openEpisode(t.id) : undefined;
    const agentDir = join(this.runDir, "agent");
    mkdirSync(agentDir, { recursive: true });

    let created: AgentSession | undefined;
    const ext = (pi: { on: (event: string, handler: (e: unknown) => void) => void }) => {
      // pi-mcp never sets executionMode, so MCP tools not marked read-only are made sequential here:
      // writes run in order, reads in parallel. turn_start is the first point their definitions exist.
      pi.on("turn_start", () => {
        for (const tool of created?.agent.state.tools ?? []) {
          const def = tool as { name: string; executionMode?: "sequential" | "parallel" };
          if (def.name.startsWith("mcp__") && def.executionMode === undefined && readOnly(created, def.name) !== true) def.executionMode = "sequential";
        }
      });
      pi.on("before_agent_start", (e) => {
        const others = (t.members ?? [...this.bots.keys()]).filter((id) => id !== botId).flatMap((id) => this.bots.get(id) ?? []);
        let instructions = bot.instructions;
        if (others.length > 0) {
          instructions +=
            "\n\nOther bots in this conversation:\n" +
            others.map((b) => `- ${b.id}: ${b.description}`).join("\n") +
            "\nTo hand work to one, start a sentence of your final reply with @<id> (several: \"@a, @b and @c ...\"). They receive your whole reply. An @name inside a sentence wakes nobody, so name a bot that way when you only talk about it.";
        }
        const options = (e as { systemPromptOptions: { customPrompt: string; sections?: Record<string, string> } }).systemPromptOptions;
        const stored = store?.thread(t.id);
        if (ws && stored) {
          const stateFile = join(ws.dir, ".agents", "state", `${botId}.md`);
          instructions += "\n\n" + hatoRules({ memoryDir: ws.memoryDir, stateFile }) + `\nThis thread's id is ${t.id}.`;
          const carryOver = st.carried ? undefined : (episode?.carryOver ?? undefined);
          const { sections } = contextSections({ memoryDir: ws.memoryDir, stateFile, thread: stored, botId, now: new Date(), timeZone: ws.timeZone, carryOver });
          st.carried = true;
          options.sections = { ...options.sections, ...sections };
        }
        options.customPrompt = instructions;
      });
      // Every call, nested codemode calls included, passes here. One identical retry of a failed call is allowed.
      pi.on("tool_call", async (e) => {
        const ev = e as { toolName: string; input: unknown };
        const seen = st.failedSigs.get(`${ev.toolName}:${JSON.stringify(ev.input)}`);
        if (seen !== undefined && seen.count >= 2) {
          return { block: true, reason: `This exact call already failed: ${seen.error.slice(0, 300)}. Change the arguments or stop.` };
        }
        const stored = store?.thread(t.id);
        if (!ws || !stored) return undefined;
        const call = { name: ev.toolName, input: ev.input };
        const never = neverAllowed(call, { home: homedir(), stateDir: ws.stateDir, cwd });
        if (never) return { block: true, reason: never };
        const path = (ev.input as { path?: unknown } | null)?.path;
        if (stored.audience === "shared" && ev.toolName === "bash") return { block: true, reason: "Shell commands are not allowed in a shared chat." };
        if (
          stored.audience === "shared" &&
          FILE_TOOLS.includes(ev.toolName) &&
          typeof path === "string" &&
          pathIsPrivate(expandTilde(path, homedir()), { memoryDir: ws.memoryDir, stateDir: join(ws.dir, ".agents", "state") }, cwd)
        ) {
          return { block: true, reason: "Memory and state files cannot be read in a shared chat." };
        }
        const kind = toolKind({ ...call, readOnlyHint: readOnly(created, ev.toolName) });
        const verdict = decide({ mode: capMode(stored.mode, bot.maxMode), kind, unattended: t.unattended, allowedForChat: t.allowed.has(ev.toolName) });
        if (verdict === "run") return undefined;
        if (verdict === "refuse") {
          st.refused.push({ tool: ev.toolName, label: JSON.stringify(ev.input).slice(0, 120) });
          return { block: true, reason: "Not allowed in this run." };
        }
        const ask: Ask = { id: `ask_${++this.askCount}`, threadId: t.id, bot: botId, tool: ev.toolName, input: ev.input, toolKind: kind };
        const answer = await new Promise<AskAnswer>((resolve) => {
          this.asks.set(ask.id, { ask, resolve });
          this.emit({ kind: "ask", thread: t.id, bot: botId, run: st.currentRun?.index ?? -1, id: ask.id, tool: ask.tool, input: ask.input, toolKind: kind });
        });
        if (answer.decision === "allow_chat") t.allowed.add(ev.toolName);
        if (answer.decision === "deny") return { block: true, reason: answer.note || "The user denied this call." };
        return undefined;
      });
      pi.on("before_provider_request", (e) => {
        const tools = (e as { payload?: { tools?: { name?: string; function?: { name?: string } }[] } }).payload?.tools;
        if (st.declBytes !== undefined || !tools) return;
        st.declBytes = Buffer.byteLength(JSON.stringify(tools));
        st.declTools = tools.map((tool) => tool.name ?? tool.function?.name ?? "?");
      });
    };
    const factories: unknown[] = [ext];

    // Servers stay hidden and only the bot's listed tools are direct, so unlisted tools are unreachable in every mode.
    const mcpServerNames = Object.keys(bot.mcp);
    if (mcpServerNames.length > 0) {
      const servers = mcpServerNames.map((name) => {
        const config = this.mcpServers[name];
        if (!config) throw new Error(`bot ${botId}: unknown MCP server "${name}"`);
        const toolExposure = Object.fromEntries((bot.mcp[name] ?? []).map((tool) => [tool, "direct" as const]));
        return { name, config: { ...config, exposure: "hidden" as const, toolExposure }, source: "hato-core", scope: "extension" as const };
      });
      factories.push(createMcpExtension({ loadConfig: () => ({ servers, errors: [], autoEnableCodemode: false }), logPath: join(this.runDir, "mcp.log") }));
    }
    const codemode = this.mcpExposure !== "direct";
    if (codemode) {
      const inline = mcpServerNames.length > 0 ? { inlineBudget: Number.MAX_SAFE_INTEGER } : {};
      factories.push(createCodemodeExtension({ mode: this.mcpExposure === "codemode" ? "only" : "on", ...inline, models: false }));
    }

    const agentsPath = ws ? join(ws.dir, "AGENTS.md") : undefined;
    const agentsFile =
      agentsPath && existsSync(agentsPath)
        ? { path: agentsPath, content: Buffer.from(readFileSync(agentsPath)).subarray(0, AGENTS_FILE_CAP).toString("utf8") }
        : undefined;
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      extensionFactories: factories as never[],
      additionalSkillPaths: bot.skills ?? [],
      noSkills: !(bot.skills && bot.skills.length > 0),
      noContextFiles: !agentsFile,
      agentsFilesOverride: () => ({ agentsFiles: agentsFile ? [agentsFile] : [] }),
      noPromptTemplates: true,
    });
    await resourceLoader.reload();

    const added = store ? controlTools(this.controlHost(), { botId, threadId: t.id }) : [];
    const customTools = [
      ...createTools(bot.tools ?? [], {
        sendHandoff: (to, text) => {
          if (!this.bots.has(to)) return `Unknown bot "${to}". Known bots: ${[...this.bots.keys()].join(", ")}.`;
          if (t.hops >= HOP_LIMIT) return `Hop limit reached (${HOP_LIMIT} hand-offs in this thread). Answer with what you have.`;
          if (this.threads.get(t.id) !== t) return "This chat was deleted.";
          t.hops++;
          this.post(t.id, botId, text, { wake: [to] });
          return undefined;
        },
        saveDraft: (draft) => {
          const n = ++this.draftCount;
          appendFileSync(join(this.runDir, "drafts.jsonl"), `${JSON.stringify({ n, ...draft, at: new Date().toISOString() })}\n`);
          return n;
        },
      }),
      ...added,
    ];

    // No tools list means pi's defaults. An MCP bot gets a denylist, because an allowlist also hides MCP tools.
    const toolSelection =
      bot.tools === undefined
        ? {}
        : mcpServerNames.length > 0
          ? { excludeTools: BUILT_INS.filter((name) => !(bot.tools ?? []).includes(name)) }
          : { tools: [...bot.tools, ...added.map((tool) => tool.name), ...(codemode ? ["codemode"] : [])] };

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
      thinkingLevel: bot.thinking ?? "off",
      modelRuntime: this.runtime,
      resourceLoader,
      ...toolSelection,
      customTools,
      sessionManager: this.opts.sessionDir
        ? SessionManager.continueRecent(cwd, this.opts.sessionDir(t.id, botId) + (episode && episode.n > 1 ? `-e${episode.n}` : ""))
        : SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: this.opts.sessionDir !== undefined } }),
    });
    created = session;
    await session.bindExtensions({});
    if (codemode) session.setActiveToolsByName([...session.getActiveToolNames(), "codemode"]);

    session.subscribe((ev) => {
      const run = st.currentRun;
      if (!run) return;
      if (ev.type === "message_update") {
        const streamEv = (ev as { assistantMessageEvent?: { type: string; delta?: string } }).assistantMessageEvent;
        if (streamEv?.type === "text_delta" && streamEv.delta) this.emit({ kind: "delta", thread: t.id, bot: botId, run: run.index, text: streamEv.delta });
      } else if (ev.type === "tool_execution_start") {
        const rec: ToolCall = { name: ev.toolName, args: ev.args };
        st.toolOrder.set(ev.toolCallId, rec);
        run.tools.push(rec);
        if (run.tools.length > RUN_TOOL_LIMIT) this.halt(t, st, botId, `Stopped after ${RUN_TOOL_LIMIT} tool calls`);
      } else if (ev.type === "tool_execution_end") {
        const rec = st.toolOrder.get(ev.toolCallId);
        if (!rec) return;
        rec.ms = ev.durationMs;
        rec.isError = ev.isError;
        st.turnCalls++;
        if (ev.isError) {
          const content = (ev.result as { content?: { text?: string }[] } | undefined)?.content ?? [];
          const text = content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n");
          if (text) rec.error = text.slice(0, 500);
          const sig = `${rec.name}:${JSON.stringify(rec.args)}`;
          const seen = st.failedSigs.get(sig);
          if (seen) seen.count++;
          else st.failedSigs.set(sig, { error: (text || "unknown error").slice(0, 500), count: 1 });
          st.turnFailures++;
        }
        const written = (rec.args as { path?: unknown } | null)?.path;
        if (!ev.isError && ws && (rec.name === "write" || rec.name === "edit") && typeof written === "string") {
          const path = expandTilde(written, homedir());
          if (pathIsPrivate(path, { memoryDir: ws.memoryDir, stateDir: ws.memoryDir }, cwd)) {
            void this.memoryWriter?.wrote(resolve(cwd, path)).then((result) => {
              if (result.conflict) this.post(t.id, "system", result.conflict, { wake: [botId] });
            });
          }
        }
        this.emit({ kind: "tool", thread: t.id, bot: botId, run: run.index, name: ev.toolName, ms: ev.durationMs, isError: ev.isError });
      } else if (ev.type === "turn_start") {
        st.turnCalls = 0;
        st.turnFailures = 0;
      } else if (ev.type === "turn_end") {
        st.badTurns = st.turnCalls > 0 && st.turnFailures === st.turnCalls ? st.badTurns + 1 : 0;
        if (st.badTurns >= 3 && !st.guardAbort) {
          st.guardAbort = true;
          session.abort().catch(() => {});
        }
        const msg = ev.message;
        if (msg.role !== "assistant") return;
        const ms = msg.durationMs ?? 0;
        run.turns++;
        run.modelMs += ms;
        for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) run.usage[key] += msg.usage[key];
        run.turnUsage.push({ input: msg.usage.input, output: msg.usage.output, cacheRead: msg.usage.cacheRead, cacheWrite: msg.usage.cacheWrite, ms });
      }
    });
    return session;
  }

  idle(threadId: string): Promise<void> {
    const t = this.thread(threadId);
    if (t.busy === 0) return Promise.resolve();
    return new Promise((resolve) => t.waiters.push(resolve));
  }

  dispose(): void {
    clearInterval(this.sweeper);
    for (const t of this.threads.values()) {
      for (const st of t.bots.values()) st.session?.dispose();
    }
  }
}
