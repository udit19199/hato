import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  Audience,
  BotInfo,
  ControlEvent,
  ControlHost,
  Episode,
  Message,
  MessageKind,
  Mode,
  RoutineOutcome,
  SearchHit,
  Store,
  Thread,
} from "../src/domain.ts";
import { controlTools, type ControlCaller } from "../src/control.ts";
import { serveControl } from "../src/socket.ts";
import { tempDir } from "./helpers.ts";

class FakeStore implements Store {
  threads = new Map<string, Thread>();
  messages = new Map<string, Message[]>();
  routines = new Map<string, { enabled: boolean; last: string }>();
  nextThread = 1;
  nextMessage = 1;

  createThread(input: Parameters<Store["createThread"]>[0]): Thread {
    const now = new Date().toISOString();
    const thread: Thread = {
      id: input.id ?? `th_${this.nextThread++}`,
      kind: input.kind,
      title: input.title,
      audience: input.audience ?? "private",
      mode: input.mode ?? "full",
      members: [...input.members],
      parentThreadId: input.parentThreadId ?? null,
      routineId: input.routineId ?? null,
      lastSeq: 0,
      lastActivityAt: now,
      createdAt: now,
    };
    this.threads.set(thread.id, thread);
    this.messages.set(thread.id, []);
    return thread;
  }

  thread(id: string): Thread | undefined {
    return this.threads.get(id);
  }

  listThreads(filter?: { query?: string; memberBot?: string }): Thread[] {
    return [...this.threads.values()].filter((thread) => {
      if (filter?.query && !thread.title.toLowerCase().includes(filter.query.toLowerCase())) return false;
      if (filter?.memberBot && !thread.members.includes(filter.memberBot)) return false;
      return true;
    });
  }

  setMembers(threadId: string, members: string[]): Thread {
    const thread = this.threads.get(threadId);
    if (!thread) throw new Error(`no thread ${threadId}`);
    thread.members = [...members];
    return thread;
  }

  setMode(threadId: string, mode: Mode): Thread {
    const thread = this.threads.get(threadId);
    if (!thread) throw new Error(`no thread ${threadId}`);
    thread.mode = mode;
    return thread;
  }

  setTitle(threadId: string, title: string): Thread {
    const thread = this.threads.get(threadId);
    if (!thread) throw new Error(`no thread ${threadId}`);
    thread.title = title;
    return thread;
  }

  deleteThread(threadId: string): void {
    this.threads.delete(threadId);
    this.messages.delete(threadId);
  }

  openEpisode(threadId: string): Episode {
    return { id: `ep_${threadId}`, threadId, n: 1, openedAt: new Date().toISOString(), closedAt: null, carryOver: null };
  }

  newEpisode(threadId: string, carryOver?: string): Episode {
    return { id: `ep_${threadId}_2`, threadId, n: 2, openedAt: new Date().toISOString(), closedAt: null, carryOver: carryOver ?? null };
  }

  addMessage(input: { threadId: string; author: Message["author"]; text: string; kind?: MessageKind }): Message {
    const thread = this.threads.get(input.threadId);
    if (!thread) throw new Error(`no thread ${input.threadId}`);
    const message: Message = {
      id: `msg_${this.nextMessage++}`,
      threadId: thread.id,
      seq: thread.lastSeq + 1,
      episodeId: `ep_${thread.id}`,
      author: input.author,
      kind: input.kind ?? "chat",
      text: input.text,
      createdAt: new Date().toISOString(),
    };
    thread.lastSeq = message.seq;
    thread.lastActivityAt = message.createdAt;
    this.messages.get(thread.id)?.push(message);
    return message;
  }

  history(threadId: string, page?: { beforeSeq?: number; limit?: number }): Message[] {
    const all = (this.messages.get(threadId) ?? []).filter((message) => page?.beforeSeq === undefined || message.seq < page.beforeSeq);
    return all.slice(-(page?.limit ?? all.length));
  }

  readAround(threadId: string, at?: { aroundMessageId?: string; limit?: number }): Message[] {
    const all = this.messages.get(threadId) ?? [];
    const limit = at?.limit ?? 30;
    const index = at?.aroundMessageId ? all.findIndex((message) => message.id === at.aroundMessageId) : -1;
    if (index < 0) return all.slice(-limit);
    const start = Math.max(0, index - Math.floor(limit / 2));
    return all.slice(start, start + limit);
  }

  search(input: { query: string; limit?: number; memberBot?: string; audience?: Audience }): SearchHit[] {
    const limit = input.limit ?? 10;
    const hits: SearchHit[] = [];
    for (const thread of this.threads.values()) {
      if (input.memberBot && !thread.members.includes(input.memberBot)) continue;
      if (input.audience && thread.audience !== input.audience) continue;
      for (const message of this.messages.get(thread.id) ?? []) {
        if (!message.text.toLowerCase().includes(input.query.toLowerCase())) continue;
        hits.push({
          messageId: message.id,
          threadId: thread.id,
          threadTitle: thread.title,
          author: message.author,
          createdAt: message.createdAt,
          snippet: message.text.slice(0, 200),
        });
        if (hits.length === limit) return hits;
      }
    }
    return hits;
  }

  routineEnabled(routineId: string): boolean {
    return this.routines.get(routineId)?.enabled ?? false;
  }

  setRoutineEnabled(routineId: string, enabled: boolean): void {
    this.routines.set(routineId, { enabled, last: this.routines.get(routineId)?.last ?? "" });
  }

  claimRoutineSlot(routineId: string, scheduledFor: string): boolean {
    this.routines.set(routineId, { enabled: this.routineEnabled(routineId), last: scheduledFor });
    return true;
  }

  finishRoutineSlot(): void {}

  lastRoutineSlot(routineId: string): string | undefined {
    return this.routines.get(routineId)?.last || undefined;
  }

  getSetting(): undefined {
    return undefined;
  }

  setSetting(): void {}

  close(): void {}
}

class FakeHost implements ControlHost {
  store = new FakeStore();
  sent: Parameters<ControlHost["send"]>[0][] = [];
  listeners = new Set<(event: ControlEvent) => void>();

  bots(): BotInfo[] {
    return [
      { id: "Luffy", description: "Leads the crew" },
      { id: "Nami", description: "Navigator" },
      { id: "Robin", description: "Researcher" },
    ];
  }

  send(input: Parameters<ControlHost["send"]>[0]): { message: Message; started: boolean } {
    this.sent.push(input);
    return { message: this.store.addMessage({ threadId: input.threadId, author: input.author, text: input.text }), started: false };
  }

  stopped: string[] = [];
  stop(threadId: string): void {
    this.stopped.push(threadId);
  }
  remove(threadId: string): void {
    this.store.deleteThread(threadId);
  }
  answered: string[] = [];
  answer(id: string): void {
    this.answered.push(id);
  }
  asks = () => [];
  running = () => [];
  routines = () => [{ id: "sweep", description: "Sweep.", enabled: false }];
  setRoutine(): void {}
  runRoutine(): void {}
  requireModel(): void {}
  settings = () => ({ workspace: "", model: "", memory: "", stateDir: "", models: [] });
  setSetting = this.settings;

  subscribe(listener: (event: ControlEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: ControlEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

function setup() {
  const host = new FakeHost();
  const desk = host.store.createThread({ kind: "group", title: "Desk", members: ["Luffy", "Nami"], audience: "shared", mode: "auto" });
  const plans = host.store.createThread({ kind: "direct", title: "Plans", members: ["Luffy", "Robin"], audience: "private", mode: "auto" });
  const solo = host.store.createThread({ kind: "group", title: "Robin alone", members: ["Robin"], audience: "shared", mode: "full" });
  host.store.addMessage({ threadId: desk.id, author: { kind: "user" }, text: "hello desk" });
  host.store.addMessage({ threadId: plans.id, author: { kind: "user" }, text: "secret plans" });
  return { host, desk, plans, solo };
}

async function invoke(host: FakeHost, caller: ControlCaller, name: string, params: unknown) {
  const tool = controlTools(host, caller).find((candidate) => candidate.name === name);
  assert.ok(tool);
  const response = await tool.execute("call", params as never, undefined, undefined, undefined as never);
  const first = response.content[0];
  return { text: first?.type === "text" ? first.text : "", isError: response.isError === true };
}

test("list_bots shows every bot with its description", async () => {
  const { host, plans } = setup();
  const result = await invoke(host, { botId: "Luffy", threadId: plans.id }, "list_bots", {});
  assert.equal(result.isError, false);
  assert.match(result.text, /Luffy — Leads the crew/);
  assert.match(result.text, /Nami — Navigator/);
});

test("list_threads filters by membership and by a shared caller's audience", async () => {
  const { host, desk, plans, solo } = setup();
  const shared = await invoke(host, { botId: "Luffy", threadId: desk.id }, "list_threads", {});
  assert.equal(shared.isError, false);
  assert.match(shared.text, /Desk/);
  assert.doesNotMatch(shared.text, /Plans/);
  assert.doesNotMatch(shared.text, /Robin alone/);
  const own = await invoke(host, { botId: "Luffy", threadId: plans.id }, "list_threads", {});
  assert.match(own.text, /Desk/);
  assert.match(own.text, /Plans/);
  assert.doesNotMatch(own.text, /Robin alone/);
  assert.doesNotMatch(own.text, new RegExp(solo.id));
  const query = await invoke(host, { botId: "Luffy", threadId: plans.id }, "list_threads", { query: "Pla" });
  assert.match(query.text, /Plans/);
  assert.doesNotMatch(query.text, /Desk/);
});

test("read_thread returns messages only for threads the caller can see", async () => {
  const { host, desk, plans, solo } = setup();
  const own = await invoke(host, { botId: "Luffy", threadId: plans.id }, "read_thread", { threadId: plans.id });
  assert.equal(own.isError, false);
  assert.match(own.text, /\[user\] secret plans/);
  const sharedToPrivate = await invoke(host, { botId: "Luffy", threadId: desk.id }, "read_thread", { threadId: plans.id });
  assert.equal(sharedToPrivate.isError, true);
  const notMember = await invoke(host, { botId: "Luffy", threadId: plans.id }, "read_thread", { threadId: solo.id });
  assert.equal(notMember.isError, true);
  const missing = await invoke(host, { botId: "Luffy", threadId: plans.id }, "read_thread", { threadId: "th_missing" });
  assert.equal(missing.isError, true);
});

test("search_threads follows membership and audience", async () => {
  const { host, desk, plans } = setup();
  const shared = await invoke(host, { botId: "Luffy", threadId: desk.id }, "search_threads", { query: "secret" });
  assert.equal(shared.isError, false);
  assert.match(shared.text, /No messages found/);
  const own = await invoke(host, { botId: "Luffy", threadId: plans.id }, "search_threads", { query: "secret" });
  assert.match(own.text, /secret plans/);
  assert.match(own.text, new RegExp(plans.id));
});

test("send_to_thread posts as the caller and refuses narrower threads", async () => {
  const { host, desk, plans } = setup();
  const ok = await invoke(host, { botId: "Luffy", threadId: plans.id }, "send_to_thread", { threadId: desk.id, text: "nami, status?" });
  assert.equal(ok.isError, false);
  assert.match(ok.text, /Sent to Desk/);
  assert.equal(host.sent.length, 1);
  const sent = host.sent[0];
  assert.deepEqual(sent.author, { kind: "bot", botId: "Luffy" });
  assert.deepEqual(sent.from, { threadId: plans.id, botId: "Luffy" });
  assert.equal(sent.text, "nami, status?");
  const refused = await invoke(host, { botId: "Luffy", threadId: desk.id }, "send_to_thread", { threadId: plans.id, text: "leak" });
  assert.equal(refused.isError, true);
  assert.equal(host.sent.length, 1);
  const missing = await invoke(host, { botId: "Luffy", threadId: plans.id }, "send_to_thread", { threadId: "th_missing", text: "hi" });
  assert.equal(missing.isError, true);
});

test("create_thread opens a task thread that copies the caller's audience and mode", async () => {
  const { host, plans } = setup();
  const text = "x".repeat(80);
  const result = await invoke(host, { botId: "Luffy", threadId: plans.id }, "create_thread", { bots: ["Robin"], text });
  assert.equal(result.isError, false);
  assert.equal(host.store.threads.size, 4);
  const created = [...host.store.threads.values()].find((thread) => thread.parentThreadId === plans.id);
  assert.ok(created);
  assert.equal(created.kind, "task");
  assert.equal(created.audience, "private");
  assert.equal(created.mode, "auto");
  assert.deepEqual(created.members, ["Robin"]);
  assert.equal(created.title, text.slice(0, 60));
  assert.match(result.text, new RegExp(created.id));
  const sent = host.sent[0];
  assert.equal(sent.threadId, created.id);
  assert.deepEqual(sent.author, { kind: "bot", botId: "Luffy" });
});

test("create_thread rejects unknown and empty bot lists", async () => {
  const { host, plans } = setup();
  const unknown = await invoke(host, { botId: "Luffy", threadId: plans.id }, "create_thread", { bots: ["Zoro"], text: "help" });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /Unknown bot "Zoro"/);
  assert.match(unknown.text, /Luffy, Nami, Robin/);
  const empty = await invoke(host, { botId: "Luffy", threadId: plans.id }, "create_thread", { bots: [], text: "help" });
  assert.equal(empty.isError, true);
});

test("set_members adds and removes bots and keeps at least one", async () => {
  const { host, desk } = setup();
  const added = await invoke(host, { botId: "Luffy", threadId: desk.id }, "set_members", { threadId: desk.id, add: ["Robin"] });
  assert.equal(added.isError, false);
  assert.deepEqual(host.store.thread(desk.id)?.members, ["Luffy", "Nami", "Robin"]);
  const removed = await invoke(host, { botId: "Luffy", threadId: desk.id }, "set_members", { threadId: desk.id, remove: ["Nami"] });
  assert.equal(removed.isError, false);
  assert.deepEqual(host.store.thread(desk.id)?.members, ["Luffy", "Robin"]);
  const empty = await invoke(host, { botId: "Luffy", threadId: desk.id }, "set_members", { threadId: desk.id, remove: ["Luffy", "Robin"] });
  assert.equal(empty.isError, true);
  const unknown = await invoke(host, { botId: "Luffy", threadId: desk.id }, "set_members", { threadId: desk.id, add: ["Zoro"] });
  assert.equal(unknown.isError, true);
});

test("set_mode never widens past the caller thread's mode", async () => {
  const { host, desk, plans } = setup();
  const wider = await invoke(host, { botId: "Luffy", threadId: plans.id }, "set_mode", { threadId: desk.id, mode: "full" });
  assert.equal(wider.isError, true);
  const narrower = await invoke(host, { botId: "Luffy", threadId: plans.id }, "set_mode", { threadId: desk.id, mode: "supervised" });
  assert.equal(narrower.isError, false);
  assert.equal(host.store.thread(desk.id)?.mode, "supervised");
  const bad = await invoke(host, { botId: "Luffy", threadId: plans.id }, "set_mode", { threadId: desk.id, mode: "yolo" });
  assert.equal(bad.isError, true);
});

type Line = { id?: number; ok?: boolean; result?: unknown; error?: string; event?: ControlEvent };

async function ready(path: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      if ((statSync(path).mode & 0o777) === 0o600) return;
    } catch {}
    await delay(10);
  }
  throw new Error("socket not ready");
}

async function openClient(path: string) {
  const socket = connect(path);
  await once(socket, "connect");
  const queue: Line[] = [];
  const waiters: ((line: Line) => void)[] = [];
  createInterface({ input: socket }).on("line", (line) => {
    const parsed = JSON.parse(line) as Line;
    const waiter = waiters.shift();
    if (waiter) waiter(parsed);
    else queue.push(parsed);
  });
  const next = (): Promise<Line> => {
    const line = queue.shift();
    if (line) return Promise.resolve(line);
    return new Promise((resolve) => waiters.push(resolve));
  };
  const request = async (body: Record<string, unknown>): Promise<Line> => {
    socket.write(`${JSON.stringify({ id: 1, ...body })}\n`);
    return next();
  };
  return { next, request, close: () => socket.end() };
}

test("the socket serves threads, send, create, read and events over a 0600 file", async (t) => {
  const { host, desk, plans } = setup();
  const dir = tempDir(t, "hato-ctl-");
  const path = join(dir, "control.sock");
  const server = serveControl(host, path, (err) => assert.fail(err));
  t.after(() => server.close());
  await ready(path);
  assert.equal(statSync(path).mode & 0o777, 0o600);

  const client = await openClient(path);
  t.after(() => client.close());
  const bots = await client.request({ cmd: "bots" });
  assert.equal(bots.ok, true);
  const snapshot = await client.request({ cmd: "snapshot" });
  assert.deepEqual(Object.keys(snapshot.result as object).sort(), ["asks", "bots", "routines", "running", "threads"]);
  assert.equal((await client.request({ cmd: "stop", threadId: desk.id })).ok, true);
  assert.deepEqual(host.stopped, [desk.id]);
  assert.equal((await client.request({ cmd: "answer", askId: "ask_1", decision: "allow" })).ok, true);
  assert.deepEqual(host.answered, ["ask_1"]);
  assert.ok(Array.isArray((await client.request({ cmd: "history", threadId: desk.id })).result));
  assert.match(String((await client.request({ cmd: "routine", routineId: "nope", enabled: true })).error), /Unknown routine/);
  assert.equal((bots.result as BotInfo[]).length, 3);

  const threads = await client.request({ cmd: "threads" });
  assert.equal(threads.ok, true);
  assert.equal((threads.result as Thread[]).length, 3);

  const read = await client.request({ cmd: "read", threadId: desk.id });
  assert.equal(read.ok, true);
  assert.equal((read.result as Message[])[0]?.text, "hello desk");

  const search = await client.request({ cmd: "search", query: "secret" });
  assert.equal(search.ok, true);
  assert.equal((search.result as SearchHit[])[0]?.threadId, plans.id);

  const sent = await client.request({ cmd: "send", threadId: desk.id, text: "from socket" });
  assert.equal(sent.ok, true);
  const message = sent.result as Message;
  assert.deepEqual(message.author, { kind: "user" });
  assert.equal(message.text, "from socket");

  const one = await client.request({ cmd: "create", bots: ["Nami"], text: "solo job" });
  assert.equal(one.ok, true);
  assert.equal((one.result as { thread: Thread }).thread.kind, "direct");
  const many = await client.request({ cmd: "create", bots: ["Nami", "Robin"], text: "group job" });
  assert.equal(many.ok, true);
  assert.equal((many.result as { thread: Thread }).thread.kind, "group");
  assert.deepEqual((many.result as { message: Message }).message.author, { kind: "user" });

  const members = await client.request({ cmd: "members", threadId: desk.id, add: ["Robin"] });
  assert.equal(members.ok, true);
  assert.deepEqual((members.result as Thread).members, ["Luffy", "Nami", "Robin"]);

  const mode = await client.request({ cmd: "mode", threadId: desk.id, mode: "full" });
  assert.equal(mode.ok, true);
  assert.equal((mode.result as Thread).mode, "full");

  const unknown = await client.request({ cmd: "nope" });
  assert.equal(unknown.ok, false);

  const events = await openClient(path);
  t.after(() => events.close());
  const subscribed = await events.request({ cmd: "events" });
  assert.equal(subscribed.ok, true);
  host.emit({ type: "idle", threadId: desk.id });
  const event = await events.next();
  assert.deepEqual(event.event, { type: "idle", threadId: desk.id });

  const coreDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  const cli = await promisify(execFile)(process.execPath, ["bin/hato.ts", "threads", "--socket", path], { cwd: coreDir });
  const listed = JSON.parse(cli.stdout.trim()) as Thread[];
  assert.equal(listed.length, host.store.threads.size);
  assert.ok(listed.some((thread) => thread.id === desk.id));
});

test("close removes the socket file", async (t) => {
  const { host } = setup();
  const dir = tempDir(t, "hato-ctl-");
  const path = join(dir, "control.sock");
  const server = serveControl(host, path, (err) => assert.fail(err));
  await ready(path);
  server.close();
  assert.equal(existsSync(path), false);
});