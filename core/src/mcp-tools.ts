import { sendAndWait, type Connection } from "./client.ts";
import type { Ask, BotInfo, Message, RoutineInfo, SearchHit, Thread } from "./domain.ts";
import { formatBots, formatSearch, formatThreads, messageLine } from "./format.ts";

type Property = {
  type: "string" | "integer" | "boolean" | "array";
  description: string;
  enum?: string[];
  items?: { type: "string" };
};

export type InputSchema = {
  type: "object";
  properties: Record<string, Property>;
  required: string[];
  additionalProperties: false;
};

export type Tool = {
  name: string;
  description: string;
  readOnly: boolean;
  inputSchema: InputSchema;
  run(connection: Connection, args: Record<string, unknown>): Promise<string>;
};

const WAIT_TIMEOUT_MS = 10 * 60 * 1000;

const threadId: Property = {
  type: "string",
  description: "Thread id, as listed by hato_threads or returned by hato_create.",
};
const wait: Property = {
  type: "boolean",
  description:
    "If true, wait until the thread's bots finish (up to 10 minutes) and return the messages they wrote. If false or omitted, return at once.",
};
const routineId: Property = { type: "string", description: "Routine id, as listed by hato_routines." };

function tool<A>(def: {
  name: string;
  description: string;
  readOnly?: boolean;
  properties?: Record<string, Property>;
  required?: string[];
  run(connection: Connection, args: A): Promise<string>;
}): Tool {
  return {
    name: def.name,
    description: def.description,
    readOnly: def.readOnly ?? false,
    inputSchema: {
      type: "object",
      properties: def.properties ?? {},
      required: def.required ?? [],
      additionalProperties: false,
    },
    run: (connection, args) => def.run(connection, args as A),
  };
}

function lines(messages: Message[]): string {
  return messages.length === 0 ? "No new messages." : messages.map(messageLine).join("\n");
}

function onOff(enabled: boolean): string {
  return enabled ? "on" : "off";
}

export const tools: Tool[] = [
  tool<Record<string, never>>({
    name: "hato_bots",
    description:
      "List the bots in the Hato workspace, one per line with its id and description. Use these ids in hato_create's bots and hato_members' add.",
    readOnly: true,
    run: async (connection) => formatBots(await connection.call<BotInfo[]>({ cmd: "bots" })),
  }),
  tool<{ query?: string }>({
    name: "hato_threads",
    description:
      "List Hato threads, newest first. Each line has the thread id, title, member bots and last activity. Pass query to keep only threads whose title or messages match it. Thread ids go to hato_read, hato_send, hato_members, hato_mode, hato_stop and hato_delete.",
    readOnly: true,
    properties: { query: { type: "string", description: "Optional text to filter threads by." } },
    run: async (connection, { query }) => formatThreads(await connection.call<Thread[]>({ cmd: "threads", query })),
  }),
  tool<{ threadId: string; aroundMessageId?: string; limit?: number }>({
    name: "hato_read",
    description:
      "Read messages of one thread, one per line as [author] text, oldest first. Returns the latest messages, or the ones around aroundMessageId (a message id from hato_search). At most 30 messages are returned.",
    readOnly: true,
    properties: {
      threadId,
      aroundMessageId: { type: "string", description: "Optional message id to center the page on." },
      limit: { type: "integer", description: "Optional number of messages, at most 30." },
    },
    required: ["threadId"],
    run: async (connection, args) => {
      const messages = await connection.call<Message[]>({ cmd: "read", ...args });
      return messages.length === 0 ? "No messages." : messages.map(messageLine).join("\n");
    },
  }),
  tool<{ query: string; limit?: number }>({
    name: "hato_search",
    description:
      "Search message text across all threads. Each hit shows the thread title and id, time, author, message id and a snippet. Use the thread id with hato_read, and the message id as its aroundMessageId. At most 10 hits are returned.",
    readOnly: true,
    properties: {
      query: { type: "string", description: "Text to search for." },
      limit: { type: "integer", description: "Optional number of hits, at most 10." },
    },
    required: ["query"],
    run: async (connection, args) => formatSearch(await connection.call<SearchHit[]>({ cmd: "search", ...args })),
  }),
  tool<{ threadId: string; text: string; wait?: boolean }>({
    name: "hato_send",
    description:
      "Post a message as the user into an existing thread and wake the thread's bots. Mention a member bot with @<bot id> to address it. Without wait it returns at once; with wait it returns the messages written after yours.",
    properties: { threadId, text: { type: "string", description: "The message text." }, wait },
    required: ["threadId", "text"],
    run: async (connection, args) => {
      if (!args.wait) {
        await connection.call({ cmd: "send", threadId: args.threadId, text: args.text });
        return `Sent to thread ${args.threadId}.`;
      }
      const { messages } = await sendAndWait(connection, { cmd: "send", threadId: args.threadId, text: args.text }, WAIT_TIMEOUT_MS);
      return lines(messages);
    },
  }),
  tool<{ bots: string[]; text: string; title?: string; wait?: boolean }>({
    name: "hato_create",
    description:
      "Create a new thread with the given bots and post text as its first message; the bots start working. One bot makes a direct thread, several make a group (address each with @<bot id> in text). Without wait it returns the new thread id at once; with wait it returns the id and the messages written after yours.",
    properties: {
      bots: { type: "array", items: { type: "string" }, description: "Bot ids, as listed by hato_bots." },
      text: { type: "string", description: "The first message." },
      title: { type: "string", description: "Optional thread title. Defaults to the start of text." },
      wait,
    },
    required: ["bots", "text"],
    run: async (connection, { wait: waiting, ...body }) => {
      if (!waiting) {
        const created = await connection.call<{ thread: Thread }>({ cmd: "create", ...body });
        return `Created thread ${created.thread.id}.`;
      }
      const { threadId: id, messages } = await sendAndWait(connection, { cmd: "create", ...body }, WAIT_TIMEOUT_MS);
      return `Created thread ${id}.\n${lines(messages)}`;
    },
  }),
  tool<{ threadId: string; add?: string[]; remove?: string[] }>({
    name: "hato_members",
    description:
      "Change which bots are in a thread: add and remove take bot ids from hato_bots. A thread must keep at least one bot. Returns the thread's members.",
    properties: {
      threadId,
      add: { type: "array", items: { type: "string" }, description: "Bot ids to add." },
      remove: { type: "array", items: { type: "string" }, description: "Bot ids to remove." },
    },
    required: ["threadId"],
    run: async (connection, args) => {
      const thread = await connection.call<Thread>({ cmd: "members", ...args });
      return `Members of "${thread.title}": ${thread.members.join(", ")}.`;
    },
  }),
  tool<{ threadId: string; mode: string }>({
    name: "hato_mode",
    description:
      "Set a thread's access mode for its bots: supervised asks before every edit and action, auto asks before actions only, full asks nothing. Asks wait for hato_answer.",
    properties: {
      threadId,
      mode: { type: "string", enum: ["supervised", "auto", "full"], description: "The new access mode." },
    },
    required: ["threadId", "mode"],
    run: async (connection, args) => {
      const thread = await connection.call<Thread>({ cmd: "mode", ...args });
      return `Mode of "${thread.title}" is now ${thread.mode}.`;
    },
  }),
  tool<{ threadId: string }>({
    name: "hato_stop",
    description: "Stop the bots currently running in a thread. The thread and its messages stay.",
    properties: { threadId },
    required: ["threadId"],
    run: async (connection, args) => {
      await connection.call({ cmd: "stop", ...args });
      return `Stopped thread ${args.threadId}.`;
    },
  }),
  tool<{ threadId: string }>({
    name: "hato_delete",
    description: "Delete a thread and all its messages for good. This cannot be undone.",
    properties: { threadId },
    required: ["threadId"],
    run: async (connection, args) => {
      await connection.call({ cmd: "delete", ...args });
      return `Deleted thread ${args.threadId}.`;
    },
  }),
  tool<Record<string, never>>({
    name: "hato_asks",
    description:
      "List the pending asks: tool calls a bot wants to make in a thread whose mode requires approval. Each line has the ask id, thread id, bot, tool, its kind (read, edit or act) and input. Answer with hato_answer.",
    readOnly: true,
    run: async (connection) => {
      const { asks } = await connection.call<{ asks: Ask[] }>({ cmd: "snapshot" });
      if (asks.length === 0) return "No pending asks.";
      return asks
        .map((ask) => `${ask.id} · thread ${ask.threadId} · ${ask.bot} wants ${ask.tool} (${ask.toolKind}) · input: ${JSON.stringify(ask.input)}`)
        .join("\n");
    },
  }),
  tool<{ askId: string; decision: string; note?: string }>({
    name: "hato_answer",
    description:
      "Answer a pending ask from hato_asks. allow lets this one call run, allow_chat also allows the same tool for the rest of the thread, deny refuses it. The optional note is passed to the bot.",
    properties: {
      askId: { type: "string", description: "Ask id, as listed by hato_asks." },
      decision: { type: "string", enum: ["allow", "allow_chat", "deny"], description: "The decision." },
      note: { type: "string", description: "Optional note for the bot." },
    },
    required: ["askId", "decision"],
    run: async (connection, args) => {
      await connection.call({ cmd: "answer", ...args });
      return `Answered ask ${args.askId}: ${args.decision}.`;
    },
  }),
  tool<Record<string, never>>({
    name: "hato_routines",
    description:
      "List the routines (scheduled bot jobs), one per line with its id, whether it is on or off, and its description.",
    readOnly: true,
    run: async (connection) => {
      const routines = await connection.call<RoutineInfo[]>({ cmd: "routines" });
      if (routines.length === 0) return "No routines.";
      return routines.map((routine) => `${routine.id} · ${onOff(routine.enabled)} · ${routine.description}`).join("\n");
    },
  }),
  tool<{ routineId: string; enabled: boolean }>({
    name: "hato_routine",
    description: "Turn a routine's schedule on or off.",
    properties: { routineId, enabled: { type: "boolean", description: "true turns the schedule on, false turns it off." } },
    required: ["routineId", "enabled"],
    run: async (connection, args) => {
      await connection.call({ cmd: "routine", ...args });
      return `Routine ${args.routineId} is now ${onOff(args.enabled)}.`;
    },
  }),
  tool<{ routineId: string }>({
    name: "hato_routine_run",
    description:
      "Run a routine now, whether or not its schedule is on. It runs in its own new thread, which hato_threads then lists.",
    properties: { routineId },
    required: ["routineId"],
    run: async (connection, args) => {
      await connection.call({ cmd: "routine_run", ...args });
      return `Started routine ${args.routineId}.`;
    },
  }),
];
