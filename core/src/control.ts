import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type {
  Audience,
  Author,
  BotInfo,
  ControlHost,
  Message,
  Mode,
  SearchHit,
  Thread,
  ThreadKind,
  ToolKind,
} from "./domain.ts";

export type ControlCaller = { botId: string; threadId: string };

const MODE_RANK: Record<Mode, number> = { supervised: 0, auto: 1, full: 2 };

function authorName(author: Author): string {
  return author.kind === "bot" ? author.botId : author.kind;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function knownBots(host: ControlHost): string {
  return host.bots().map((bot) => bot.id).join(", ");
}

function checkBots(host: ControlHost, ids: string[]): void {
  const known = new Set(host.bots().map((bot) => bot.id));
  for (const id of ids) {
    if (!known.has(id)) throw new Error(`Unknown bot "${id}". Known bots: ${knownBots(host)}.`);
  }
}

function callerAudience(host: ControlHost, caller?: ControlCaller): Audience | undefined {
  return caller ? host.store.thread(caller.threadId)?.audience : undefined;
}

function readable(host: ControlHost, thread: Thread, caller?: ControlCaller): boolean {
  if (!caller) return true;
  if (!thread.members.includes(caller.botId)) return false;
  return callerAudience(host, caller) !== "shared" || thread.audience === "shared";
}

export function parseMode(value: string): Mode {
  if (value === "supervised" || value === "auto" || value === "full") return value;
  throw new Error(`Unknown mode "${value}". Use supervised, auto or full.`);
}

export function listBots(host: ControlHost): BotInfo[] {
  return host.bots();
}

export function formatBots(bots: BotInfo[]): string {
  if (bots.length === 0) return "No bots.";
  return bots.map((bot) => (bot.description ? `${bot.id} — ${bot.description}` : bot.id)).join("\n");
}

export function listThreads(
  host: ControlHost,
  input: { query?: string; caller?: ControlCaller },
): Thread[] {
  const filter: { query?: string; memberBot?: string } = {};
  if (input.query) filter.query = input.query;
  if (input.caller) filter.memberBot = input.caller.botId;
  const sharedOnly = callerAudience(host, input.caller) === "shared";
  return host.store
    .listThreads(filter)
    .filter((thread) => !sharedOnly || thread.audience === "shared")
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

export function formatThreads(threads: Thread[]): string {
  if (threads.length === 0) return "No threads.";
  return threads
    .map((thread) => `${thread.id} · ${thread.title} · members: ${thread.members.join(", ")} · last activity: ${thread.lastActivityAt}`)
    .join("\n");
}

export function readThread(
  host: ControlHost,
  input: { threadId: string; aroundMessageId?: string; limit?: number; caller?: ControlCaller },
): { thread: Thread; messages: Message[] } {
  const thread = host.store.thread(input.threadId);
  if (!thread) throw new Error(`No thread "${input.threadId}".`);
  if (!readable(host, thread, input.caller)) throw new Error(`No access to thread "${input.threadId}".`);
  const messages = host.store.readAround(thread.id, {
    aroundMessageId: input.aroundMessageId,
    limit: Math.min(input.limit ?? 30, 30),
  });
  return { thread, messages };
}

export function formatRead(thread: Thread, messages: Message[]): string {
  const header = `Thread ${thread.id} "${thread.title}" · members: ${thread.members.join(", ")}`;
  if (messages.length === 0) return `${header}\nNo messages.`;
  const lines = messages.map((message) => `[${authorName(message.author)}] ${message.text}`);
  const kept: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (size + line.length + 1 > 4000) {
      if (kept.length === 0) kept.unshift(line.slice(0, 4000));
      break;
    }
    kept.unshift(line);
    size += line.length + 1;
  }
  return [header, ...kept].join("\n");
}

export function searchThreads(
  host: ControlHost,
  input: { query: string; limit?: number; caller?: ControlCaller },
): SearchHit[] {
  const sharedOnly = callerAudience(host, input.caller) === "shared";
  return host.store.search({
    query: input.query,
    limit: Math.min(input.limit ?? 10, 10),
    memberBot: input.caller?.botId,
    audience: sharedOnly ? "shared" : undefined,
  });
}

export function formatSearch(hits: SearchHit[]): string {
  if (hits.length === 0) return "No messages found.";
  return hits
    .map((hit) => `${hit.threadTitle} (${hit.threadId}) · ${hit.createdAt} · ${authorName(hit.author)} · ${hit.messageId}\n${hit.snippet}`)
    .join("\n\n");
}

export function sendToThread(
  host: ControlHost,
  input: { threadId: string; text: string; wake?: boolean; caller?: ControlCaller },
): { thread: Thread; message: Message } {
  const thread = host.store.thread(input.threadId);
  if (!thread) throw new Error(`No thread "${input.threadId}".`);
  if (input.caller && callerAudience(host, input.caller) === "shared" && thread.audience !== "shared") {
    throw new Error(`Thread "${thread.title}" is private. A shared chat cannot reach it.`);
  }
  const message = host.send({
    threadId: thread.id,
    author: input.caller ? { kind: "bot", botId: input.caller.botId } : { kind: "user" },
    text: input.text,
    wake: input.wake,
    from: input.caller ? { threadId: input.caller.threadId, botId: input.caller.botId } : undefined,
  });
  return { thread, message };
}

export function createThread(
  host: ControlHost,
  input: {
    bots: string[];
    text: string;
    title?: string;
    kind: ThreadKind;
    audience?: Audience;
    mode?: Mode;
    parentThreadId?: string;
    author: Author;
    from?: { threadId: string; botId: string };
    wake?: boolean;
  },
): { thread: Thread; message: Message } {
  if (input.bots.length === 0) throw new Error(`Name at least one bot. Known bots: ${knownBots(host)}.`);
  checkBots(host, input.bots);
  const thread = host.store.createThread({
    kind: input.kind,
    title: input.title ?? input.text.slice(0, 60),
    members: input.bots,
    audience: input.audience,
    mode: input.mode,
    parentThreadId: input.parentThreadId,
  });
  const message = host.send({
    threadId: thread.id,
    author: input.author,
    text: input.text,
    wake: input.wake,
    from: input.from,
  });
  return { thread, message };
}

export function setMembers(
  host: ControlHost,
  input: { threadId: string; add?: string[]; remove?: string[] },
): Thread {
  const thread = host.store.thread(input.threadId);
  if (!thread) throw new Error(`No thread "${input.threadId}".`);
  const add = input.add ?? [];
  const remove = input.remove ?? [];
  checkBots(host, [...add, ...remove]);
  const gone = new Set(remove);
  const next = [...thread.members.filter((id) => !gone.has(id)), ...add.filter((id) => !thread.members.includes(id))];
  if (next.length === 0) throw new Error("A thread needs at least one bot.");
  return host.store.setMembers(thread.id, next);
}

export function setMode(
  host: ControlHost,
  input: { threadId: string; mode: string; caller?: ControlCaller },
): Thread {
  const thread = host.store.thread(input.threadId);
  if (!thread) throw new Error(`No thread "${input.threadId}".`);
  const mode = parseMode(input.mode);
  const callerThread = input.caller ? host.store.thread(input.caller.threadId) : undefined;
  if (callerThread && MODE_RANK[mode] > MODE_RANK[callerThread.mode]) {
    throw new Error(`"${mode}" is broader than this chat's mode "${callerThread.mode}".`);
  }
  return host.store.setMode(thread.id, mode);
}

function result(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], details: {}, isError };
}

async function attempt(run: () => string) {
  try {
    return result(run());
  } catch (err) {
    return result(errorText(err), true);
  }
}

export function controlTools(host: ControlHost, caller: ControlCaller): ToolDefinition[] {
  return [
    defineTool({
      name: "list_bots",
      label: "list bots",
      description:
        "List the workspace's bots with their ids and descriptions. These ids go in create_thread's bots and set_members' add; a bot in this conversation is also reachable with @<id> in your reply.",
      parameters: Type.Object({}),
      execute: async () => attempt(() => formatBots(listBots(host))),
    }),
    defineTool({
      name: "list_threads",
      label: "list threads",
      description:
        "List threads newest first. Each line has id, title, members and last activity. You see only threads you are a member of; from a shared thread (other people present) only shared threads. Pass an id to read_thread, send_to_thread, set_members or set_mode.",
      parameters: Type.Object({
        query: Type.Optional(Type.String({ description: "Only threads whose title contains this text." })),
      }),
      execute: async (_id, params) =>
        attempt(() => formatThreads(listThreads(host, { query: params.query, caller }))),
    }),
    defineTool({
      name: "read_thread",
      label: "read thread",
      description:
        "Read a thread's messages as `[author] text` lines, at most 30 messages and 4,000 characters. Without aroundMessageId it reads the newest messages; with it, the messages around that message. Only threads you are a member of, and from a shared thread only shared threads.",
      parameters: Type.Object({
        threadId: Type.String({ description: "Thread id from list_threads." }),
        aroundMessageId: Type.Optional(Type.String({ description: "Centre the page on this message id." })),
        limit: Type.Optional(Type.Number({ description: "Maximum messages, 30 by default." })),
      }),
      execute: async (_id, params) =>
        attempt(() => {
          const page = readThread(host, {
            threadId: params.threadId,
            aroundMessageId: params.aroundMessageId,
            limit: params.limit,
            caller,
          });
          return formatRead(page.thread, page.messages);
        }),
    }),
    defineTool({
      name: "search_threads",
      label: "search threads",
      description:
        "Search message text across threads you are a member of. Returns up to 10 hits; each has the thread title and id, date, author, message id and a short snippet. From a shared thread only shared threads are searched.",
      parameters: Type.Object({
        query: Type.String({ description: "Text to find in messages." }),
        limit: Type.Optional(Type.Number({ description: "Maximum hits, 10 by default." })),
      }),
      execute: async (_id, params) =>
        attempt(() => formatSearch(searchThreads(host, { query: params.query, limit: params.limit, caller }))),
    }),
    defineTool({
      name: "send_to_thread",
      label: "send to thread",
      description:
        "Post a message into another thread as yourself and wake that thread's bots; their answers come back here when they finish. Set wake: false to post without starting a run. Fails if the thread does not exist or is private while your chat is shared. Returns at once.",
      parameters: Type.Object({
        threadId: Type.String({ description: "Target thread id from list_threads." }),
        text: Type.String({ description: "The message to post." }),
        wake: Type.Optional(Type.Boolean({ description: "Start a run in the target thread. Default true." })),
      }),
      execute: async (_id, params) =>
        attempt(() => {
          const sent = sendToThread(host, {
            threadId: params.threadId,
            text: params.text,
            wake: params.wake,
            caller,
          });
          return `Sent to ${sent.thread.title}. Its answer will come back here.`;
        }),
    }),
    defineTool({
      name: "create_thread",
      label: "create thread",
      description:
        "Open a task thread under this one with the given bots and post text as its first message; those bots start working and their answers come back here. The new thread copies this chat's audience (private or shared) and mode. title defaults to the first 60 characters of text. Returns the new thread id. Use list_bots for valid ids.",
      parameters: Type.Object({
        bots: Type.Array(Type.String({ description: "Bot id." }), { description: "Bots that work in the new thread." }),
        title: Type.Optional(Type.String({ description: "Thread title. Defaults to the start of text." })),
        text: Type.String({ description: "First message, which starts the work." }),
      }),
      execute: async (_id, params) =>
        attempt(() => {
          const own = host.store.thread(caller.threadId);
          if (!own) throw new Error(`No thread "${caller.threadId}".`);
          const created = createThread(host, {
            bots: params.bots,
            title: params.title,
            text: params.text,
            kind: "task",
            audience: own.audience,
            mode: own.mode,
            parentThreadId: own.id,
            author: { kind: "bot", botId: caller.botId },
            from: { threadId: own.id, botId: caller.botId },
          });
          return `Created "${created.thread.title}" (${created.thread.id}). Its answer will come back here.`;
        }),
    }),
    defineTool({
      name: "set_members",
      label: "set members",
      description:
        "Change a thread's members: add and remove take bot ids. A thread must keep at least one member. Use list_bots for valid ids.",
      parameters: Type.Object({
        threadId: Type.String({ description: "Thread id from list_threads." }),
        add: Type.Optional(Type.Array(Type.String({ description: "Bot id to add." }))),
        remove: Type.Optional(Type.Array(Type.String({ description: "Bot id to remove." }))),
      }),
      execute: async (_id, params) =>
        attempt(() => {
          const thread = setMembers(host, { threadId: params.threadId, add: params.add, remove: params.remove });
          return `Members of "${thread.title}": ${thread.members.join(", ")}.`;
        }),
    }),
    defineTool({
      name: "set_mode",
      label: "set mode",
      description:
        "Set a thread's access mode. supervised asks before every edit and act; auto asks before act; full asks nothing. The new mode is never broader than the mode of the chat you are running in.",
      parameters: Type.Object({
        threadId: Type.String({ description: "Thread id from list_threads." }),
        mode: Type.Union([Type.Literal("supervised"), Type.Literal("auto"), Type.Literal("full")], {
          description: "Access mode.",
        }),
      }),
      execute: async (_id, params) =>
        attempt(() => {
          const thread = setMode(host, { threadId: params.threadId, mode: params.mode, caller });
          return `Mode of "${thread.title}" is now ${thread.mode}.`;
        }),
    }),
  ];
}

export function controlToolKind(name: string): ToolKind | undefined {
  if (name === "list_bots" || name === "list_threads" || name === "read_thread" || name === "search_threads") {
    return "read";
  }
  if (
    name === "send_to_thread" ||
    name === "create_thread" ||
    name === "set_members" ||
    name === "set_mode"
  ) {
    return "edit";
  }
  return undefined;
}