import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema, type Static } from "typebox";
import type { Audience, Author, ControlHost, Message, Mode, SearchHit, Thread, ThreadKind } from "./domain.ts";
import { formatBots, formatSearch, formatThreads, messageLine } from "./format.ts";

export type ControlCaller = { botId: string; threadId: string };

const MODE_RANK: Record<Mode, number> = { supervised: 0, auto: 1, full: 2 };

const knownBots = (host: ControlHost) => host.bots().map((bot) => bot.id).join(", ");

function checkBots(host: ControlHost, ids: string[]): void {
  const known = new Set(host.bots().map((bot) => bot.id));
  const unknown = ids.find((id) => !known.has(id));
  if (unknown !== undefined) throw new Error(`Unknown bot "${unknown}". Known bots: ${knownBots(host)}.`);
}

function findThread(host: ControlHost, id: string): Thread {
  const thread = host.store.thread(id);
  if (!thread) throw new Error(`No thread "${id}".`);
  return thread;
}

const sharedCaller = (host: ControlHost, caller?: ControlCaller) => caller !== undefined && host.store.thread(caller.threadId)?.audience === "shared";

function checkReach(host: ControlHost, thread: Thread, caller?: ControlCaller): Thread {
  if (sharedCaller(host, caller) && thread.audience !== "shared") throw new Error(`Thread "${thread.title}" is private. A shared chat cannot reach it.`);
  return thread;
}

export function listThreads(host: ControlHost, input: { query?: string; caller?: ControlCaller }): Thread[] {
  const sharedOnly = sharedCaller(host, input.caller);
  return host.store
    .listThreads({ query: input.query, memberBot: input.caller?.botId })
    .filter((thread) => !sharedOnly || thread.audience === "shared")
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

export function readThread(host: ControlHost, input: { threadId: string; aroundMessageId?: string; limit?: number; caller?: ControlCaller }): { thread: Thread; messages: Message[] } {
  const thread = findThread(host, input.threadId);
  const { caller } = input;
  if (caller && (!thread.members.includes(caller.botId) || (sharedCaller(host, caller) && thread.audience !== "shared"))) {
    throw new Error(`No access to thread "${input.threadId}".`);
  }
  return { thread, messages: host.store.readAround(thread.id, { aroundMessageId: input.aroundMessageId, limit: Math.min(input.limit ?? 30, 30) }) };
}

export function searchThreads(host: ControlHost, input: { query: string; limit?: number; caller?: ControlCaller }): SearchHit[] {
  const audience = sharedCaller(host, input.caller) ? "shared" : undefined;
  return host.store.search({ query: input.query, limit: Math.min(input.limit ?? 10, 10), memberBot: input.caller?.botId, audience });
}

export function sendToThread(host: ControlHost, input: { threadId: string; text: string; wake?: boolean; caller?: ControlCaller }) {
  host.requireModel();
  const { caller } = input;
  const thread = checkReach(host, findThread(host, input.threadId), caller);
  const author: Author = caller ? { kind: "bot", botId: caller.botId } : { kind: "user" };
  return { thread, ...host.send({ threadId: thread.id, author, text: input.text, wake: input.wake, from: caller }) };
}

export function createThread(
  host: ControlHost,
  input: { bots: string[]; text: string; title?: string; kind: ThreadKind; audience?: Audience; mode?: Mode; parentThreadId?: string; author: Author; from?: ControlCaller },
): { thread: Thread; message: Message; started: boolean } {
  host.requireModel();
  if (input.bots.length === 0) throw new Error(`Name at least one bot. Known bots: ${knownBots(host)}.`);
  checkBots(host, input.bots);
  const { kind, audience, mode, parentThreadId } = input;
  const thread = host.store.createThread({ kind, title: input.title ?? input.text.slice(0, 60), members: input.bots, audience, mode, parentThreadId });
  return { thread, ...host.send({ threadId: thread.id, author: input.author, text: input.text, from: input.from }) };
}

export function setMembers(host: ControlHost, input: { threadId: string; add?: string[]; remove?: string[]; caller?: ControlCaller }): Thread {
  const thread = checkReach(host, findThread(host, input.threadId), input.caller);
  const { add = [], remove = [] } = input;
  checkBots(host, [...add, ...remove]);
  const next = [...thread.members.filter((id) => !remove.includes(id)), ...add.filter((id) => !thread.members.includes(id))];
  if (next.length === 0) throw new Error("A thread needs at least one bot.");
  return host.store.setMembers(thread.id, next);
}

export function setMode(host: ControlHost, input: { threadId: string; mode: string; caller?: ControlCaller }): Thread {
  const thread = checkReach(host, findThread(host, input.threadId), input.caller);
  const mode = input.mode;
  if (mode !== "supervised" && mode !== "auto" && mode !== "full") throw new Error(`Unknown mode "${mode}". Use supervised, auto or full.`);
  const callerThread = input.caller && host.store.thread(input.caller.threadId);
  if (callerThread && MODE_RANK[mode] > MODE_RANK[callerThread.mode]) throw new Error(`"${mode}" is broader than this chat's mode "${callerThread.mode}".`);
  return host.store.setMode(thread.id, mode);
}

function formatRead(thread: Thread, messages: Message[]): string {
  const header = `Thread ${thread.id} "${thread.title}" · members: ${thread.members.join(", ")}`;
  if (messages.length === 0) return `${header}\nNo messages.`;
  const kept: string[] = [];
  let size = 0;
  for (const line of messages.map(messageLine).reverse()) {
    if (size + line.length + 1 > 4000) {
      if (kept.length === 0) kept.unshift(line.slice(0, 4000));
      break;
    }
    kept.unshift(line);
    size += line.length + 1;
  }
  return [header, ...kept].join("\n");
}

function tool<P extends TSchema>(name: string, description: string, parameters: P, run: (params: Static<P>) => string): ToolDefinition {
  return defineTool({
    name,
    label: name.replaceAll("_", " "),
    description,
    parameters,
    execute: async (_id, params) => {
      const result = (text: string, isError: boolean) => ({ content: [{ type: "text" as const, text }], details: {}, isError });
      try {
        return result(run(params as Static<P>), false);
      } catch (err) {
        return result(err instanceof Error ? err.message : String(err), true);
      }
    },
  });
}

const threadIdParam = Type.String({ description: "Thread id from list_threads." });

export function controlTools(host: ControlHost, caller: ControlCaller): ToolDefinition[] {
  return [
    tool(
      "list_bots",
      "List the workspace's bots with their ids and descriptions. These ids go in create_thread's bots and set_members' add; a bot in this conversation is also reachable with @<id> in your reply.",
      Type.Object({}),
      () => formatBots(host.bots()),
    ),
    tool(
      "list_threads",
      "List threads newest first. Each line has id, title, members and last activity. You see only threads you are a member of; from a shared thread (other people present) only shared threads. Pass an id to read_thread, send_to_thread, set_members or set_mode.",
      Type.Object({ query: Type.Optional(Type.String({ description: "Only threads whose title contains this text." })) }),
      (params) => formatThreads(listThreads(host, { query: params.query, caller })),
    ),
    tool(
      "read_thread",
      "Read a thread's messages as `[author] text` lines, at most 30 messages and 4,000 characters. Without aroundMessageId it reads the newest messages; with it, the messages around that message. Only threads you are a member of, and from a shared thread only shared threads.",
      Type.Object({
        threadId: threadIdParam,
        aroundMessageId: Type.Optional(Type.String({ description: "Centre the page on this message id." })),
        limit: Type.Optional(Type.Number({ description: "Maximum messages, 30 by default." })),
      }),
      (params) => {
        const page = readThread(host, { ...params, caller });
        return formatRead(page.thread, page.messages);
      },
    ),
    tool(
      "search_threads",
      "Search message text across threads you are a member of. Returns up to 10 hits; each has the thread title and id, date, author, message id and a short snippet. From a shared thread only shared threads are searched.",
      Type.Object({
        query: Type.String({ description: "Text to find in messages." }),
        limit: Type.Optional(Type.Number({ description: "Maximum hits, 10 by default." })),
      }),
      (params) => formatSearch(searchThreads(host, { ...params, caller })),
    ),
    tool(
      "send_to_thread",
      "Post a message into another thread as yourself and wake that thread's bots; their answers come back here when they finish. Set wake: false to post without starting a run. Fails if the thread does not exist or is private while your chat is shared. Returns at once.",
      Type.Object({
        threadId: Type.String({ description: "Target thread id from list_threads." }),
        text: Type.String({ description: "The message to post." }),
        wake: Type.Optional(Type.Boolean({ description: "Start a run in the target thread. Default true." })),
      }),
      (params) => `Sent to ${sendToThread(host, { ...params, caller }).thread.title}. Its answer will come back here.`,
    ),
    tool(
      "create_thread",
      "Open a task thread under this one with the given bots and post text as its first message; those bots start working and their answers come back here. The new thread copies this chat's audience (private or shared) and mode. title defaults to the first 60 characters of text. Returns the new thread id. Use list_bots for valid ids.",
      Type.Object({
        bots: Type.Array(Type.String({ description: "Bot id." }), { description: "Bots that work in the new thread." }),
        title: Type.Optional(Type.String({ description: "Thread title. Defaults to the start of text." })),
        text: Type.String({ description: "First message, which starts the work." }),
      }),
      (params) => {
        const own = findThread(host, caller.threadId);
        const { thread } = createThread(host, {
          ...params,
          kind: "task",
          audience: own.audience,
          mode: own.mode,
          parentThreadId: own.id,
          author: { kind: "bot", botId: caller.botId },
          from: { threadId: own.id, botId: caller.botId },
        });
        return `Created "${thread.title}" (${thread.id}). Its answer will come back here.`;
      },
    ),
    tool(
      "set_members",
      "Change a thread's members: add and remove take bot ids. A thread must keep at least one member. Use list_bots for valid ids.",
      Type.Object({
        threadId: threadIdParam,
        add: Type.Optional(Type.Array(Type.String({ description: "Bot id to add." }))),
        remove: Type.Optional(Type.Array(Type.String({ description: "Bot id to remove." }))),
      }),
      (params) => {
        const thread = setMembers(host, { ...params, caller });
        return `Members of "${thread.title}": ${thread.members.join(", ")}.`;
      },
    ),
    tool(
      "set_mode",
      "Set a thread's access mode. supervised asks before every edit and act; auto asks before act; full asks nothing. The new mode is never broader than the mode of the chat you are running in.",
      Type.Object({
        threadId: threadIdParam,
        mode: Type.Union([Type.Literal("supervised"), Type.Literal("auto"), Type.Literal("full")], { description: "Access mode." }),
      }),
      (params) => {
        const thread = setMode(host, { ...params, caller });
        return `Mode of "${thread.title}" is now ${thread.mode}.`;
      },
    ),
  ];
}
