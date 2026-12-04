import { sendAndWait, type Connection } from "./client.ts";
import type { Ask, BotInfo, Message, RoutineInfo, SearchHit, Thread } from "./domain.ts";
import { formatBots, formatSearch, formatThreads, messageLine } from "./format.ts";

type Property = { type: "string" | "integer" | "boolean" | "array"; description: string; enum?: string[]; items?: { type: "string" } };

export type InputSchema = { type: "object"; properties: Record<string, Property>; required: string[]; additionalProperties: false };

type Args = Record<string, unknown> & { threadId: string; text: string; routineId: string; askId: string; wait?: boolean };

export type Tool = { name: string; description: string; readOnly: boolean; inputSchema: InputSchema; run(connection: Connection, args: Record<string, unknown>): Promise<string> };

const WAIT_TIMEOUT_MS = 10 * 60 * 1000;

const str = (description: string, values?: string[]): Property => ({ type: "string", description, ...(values && { enum: values }) });
const int = (description: string): Property => ({ type: "integer", description });
const bool = (description: string): Property => ({ type: "boolean", description });
const list = (description: string): Property => ({ type: "array", items: { type: "string" }, description });

const threadId = str("Thread id, as listed by hato_threads or returned by hato_create.");
const wait = bool("If true, wait until the thread's bots finish (up to 10 minutes) and return the messages they wrote. If false or omitted, return at once.");
const routineId = str("Routine id, as listed by hato_routines.");

function tool(
  name: string,
  description: string,
  properties: Record<string, Property>,
  required: string[],
  run: (connection: Connection, args: Args) => Promise<string>,
  readOnly = false,
): Tool {
  return { name, description, readOnly, inputSchema: { type: "object", properties, required, additionalProperties: false }, run: (connection, args) => run(connection, args as Args) };
}

const lines = (messages: Message[]) => (messages.length === 0 ? "No new messages." : messages.map(messageLine).join("\n"));
const onOff = (enabled: unknown) => (enabled ? "on" : "off");

export const tools: Tool[] = [
  tool(
    "hato_bots",
    "List the bots in the Hato workspace, one per line with its id and description. Use these ids in hato_create's bots and hato_members' add.",
    {},
    [],
    async (connection) => formatBots(await connection.call<BotInfo[]>({ cmd: "bots" })),
    true,
  ),
  tool(
    "hato_threads",
    "List Hato threads, newest first. Each line has the thread id, title, member bots and last activity. Pass query to keep only threads whose title or messages match it. Thread ids go to hato_read, hato_send, hato_members, hato_mode, hato_stop and hato_delete.",
    { query: str("Optional text to filter threads by.") },
    [],
    async (connection, { query }) => formatThreads(await connection.call<Thread[]>({ cmd: "threads", query })),
    true,
  ),
  tool(
    "hato_read",
    "Read messages of one thread, one per line as [author] text, oldest first. Returns the latest messages, or the ones around aroundMessageId (a message id from hato_search). At most 30 messages are returned.",
    { threadId, aroundMessageId: str("Optional message id to center the page on."), limit: int("Optional number of messages, at most 30.") },
    ["threadId"],
    async (connection, args) => {
      const messages = await connection.call<Message[]>({ cmd: "read", ...args });
      return messages.length === 0 ? "No messages." : messages.map(messageLine).join("\n");
    },
    true,
  ),
  tool(
    "hato_search",
    "Search message text across all threads. Each hit shows the thread title and id, time, author, message id and a snippet. Use the thread id with hato_read, and the message id as its aroundMessageId. At most 10 hits are returned.",
    { query: str("Text to search for."), limit: int("Optional number of hits, at most 10.") },
    ["query"],
    async (connection, args) => formatSearch(await connection.call<SearchHit[]>({ cmd: "search", ...args })),
    true,
  ),
  tool(
    "hato_send",
    "Post a message as the user into an existing thread and wake the thread's bots. Mention a member bot with @<bot id> to address it. Without wait it returns at once; with wait it returns the messages written after yours.",
    { threadId, text: str("The message text."), wait },
    ["threadId", "text"],
    async (connection, args) => {
      const body = { cmd: "send" as const, threadId: args.threadId, text: args.text };
      if (args.wait) return lines((await sendAndWait(connection, body, WAIT_TIMEOUT_MS)).messages);
      await connection.call(body);
      return `Sent to thread ${args.threadId}.`;
    },
  ),
  tool(
    "hato_create",
    "Create a new thread with the given bots and post text as its first message; the bots start working. One bot makes a direct thread, several make a group (address each with @<bot id> in text). Without wait it returns the new thread id at once; with wait it returns the id and the messages written after yours.",
    { bots: list("Bot ids, as listed by hato_bots."), text: str("The first message."), title: str("Optional thread title. Defaults to the start of text."), wait },
    ["bots", "text"],
    async (connection, { wait: waiting, ...body }) => {
      if (!waiting) return `Created thread ${(await connection.call<{ thread: Thread }>({ cmd: "create", ...body })).thread.id}.`;
      const { threadId: id, messages } = await sendAndWait(connection, { cmd: "create", ...body }, WAIT_TIMEOUT_MS);
      return `Created thread ${id}.\n${lines(messages)}`;
    },
  ),
  tool(
    "hato_members",
    "Change which bots are in a thread: add and remove take bot ids from hato_bots. A thread must keep at least one bot. Returns the thread's members.",
    { threadId, add: list("Bot ids to add."), remove: list("Bot ids to remove.") },
    ["threadId"],
    async (connection, args) => {
      const thread = await connection.call<Thread>({ cmd: "members", ...args });
      return `Members of "${thread.title}": ${thread.members.join(", ")}.`;
    },
  ),
  tool(
    "hato_mode",
    "Set a thread's access mode for its bots: supervised asks before every edit and action, auto asks before actions only, full asks nothing. Asks wait for hato_answer.",
    { threadId, mode: str("The new access mode.", ["supervised", "auto", "full"]) },
    ["threadId", "mode"],
    async (connection, args) => {
      const thread = await connection.call<Thread>({ cmd: "mode", ...args });
      return `Mode of "${thread.title}" is now ${thread.mode}.`;
    },
  ),
  tool("hato_stop", "Stop the bots currently running in a thread. The thread and its messages stay.", { threadId }, ["threadId"], async (connection, args) => {
    await connection.call({ cmd: "stop", ...args });
    return `Stopped thread ${args.threadId}.`;
  }),
  tool("hato_delete", "Delete a thread and all its messages for good. This cannot be undone.", { threadId }, ["threadId"], async (connection, args) => {
    await connection.call({ cmd: "delete", ...args });
    return `Deleted thread ${args.threadId}.`;
  }),
  tool(
    "hato_asks",
    "List the pending asks: tool calls a bot wants to make in a thread whose mode requires approval. Each line has the ask id, thread id, bot, tool, its kind (read, edit or act) and input. Answer with hato_answer.",
    {},
    [],
    async (connection) => {
      const { asks } = await connection.call<{ asks: Ask[] }>({ cmd: "snapshot" });
      if (asks.length === 0) return "No pending asks.";
      return asks.map((ask) => `${ask.id} · thread ${ask.threadId} · ${ask.bot} wants ${ask.tool} (${ask.toolKind}) · input: ${JSON.stringify(ask.input)}`).join("\n");
    },
    true,
  ),
  tool(
    "hato_answer",
    "Answer a pending ask from hato_asks. allow lets this one call run, allow_chat also allows the same tool for the rest of the thread, deny refuses it. The optional note is passed to the bot.",
    { askId: str("Ask id, as listed by hato_asks."), decision: str("The decision.", ["allow", "allow_chat", "deny"]), note: str("Optional note for the bot.") },
    ["askId", "decision"],
    async (connection, args) => {
      await connection.call({ cmd: "answer", ...args });
      return `Answered ask ${args.askId}: ${args.decision}.`;
    },
  ),
  tool(
    "hato_routines",
    "List the routines (scheduled bot jobs), one per line with its id, whether it is on or off, and its description.",
    {},
    [],
    async (connection) => {
      const routines = await connection.call<RoutineInfo[]>({ cmd: "routines" });
      if (routines.length === 0) return "No routines.";
      return routines.map((routine) => `${routine.id} · ${onOff(routine.enabled)} · ${routine.description}`).join("\n");
    },
    true,
  ),
  tool(
    "hato_routine",
    "Turn a routine's schedule on or off.",
    { routineId, enabled: bool("true turns the schedule on, false turns it off.") },
    ["routineId", "enabled"],
    async (connection, args) => {
      await connection.call({ cmd: "routine", ...args });
      return `Routine ${args.routineId} is now ${onOff(args.enabled)}.`;
    },
  ),
  tool(
    "hato_routine_run",
    "Run a routine now, whether or not its schedule is on. It runs in its own new thread, which hato_threads then lists.",
    { routineId },
    ["routineId"],
    async (connection, args) => {
      await connection.call({ cmd: "routine_run", ...args });
      return `Started routine ${args.routineId}.`;
    },
  ),
];
