import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ControlEvent, Message, Thread } from "../src/domain.ts";

type Reply = { id?: number; ok?: boolean; result?: unknown; error?: string; event?: ControlEvent };

function parseFlags(argv: string[]): {
  socketPath: string;
  cmd: string;
  args: string[];
  flags: Map<string, string | true>;
} {
  let socketPath = process.env.HATO_SOCKET ?? join(homedir(), "Library", "Application Support", "Hato", "control.sock");
  const args: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--socket") {
      socketPath = argv[++i];
    } else if (arg === "--wait") {
      flags.set("wait", true);
    } else if (arg.startsWith("--")) {
      flags.set(arg.slice(2), argv[++i]);
    } else {
      args.push(arg);
    }
  }
  const [cmd = "", ...rest] = args;
  return { socketPath, cmd, args: rest, flags };
}

async function main(): Promise<void> {
  const { socketPath, cmd, args, flags } = parseFlags(process.argv.slice(2));
  const wait = flags.has("wait");
  const request: Record<string, unknown> = { cmd };
  switch (cmd) {
    case "bots":
    case "events":
      break;
    case "threads":
    case "search":
      request.query = args[0];
      break;
    case "read":
      request.threadId = args[0];
      break;
    case "mode":
      request.threadId = args[0];
      request.mode = args[1];
      break;
    case "send":
      request.threadId = args[0];
      request.text = args[1];
      break;
    case "create":
      request.bots = (args[0] ?? "").split(",").filter(Boolean);
      request.text = args[1];
      if (flags.has("title")) request.title = flags.get("title");
      break;
    case "members":
      request.threadId = args[0];
      if (flags.has("add")) request.add = String(flags.get("add")).split(",").filter(Boolean);
      if (flags.has("remove")) request.remove = String(flags.get("remove")).split(",").filter(Boolean);
      break;
    default:
      throw new Error(
        "usage: hato bots | threads [query] | read <thread> | search <query> | send <thread> <text> [--wait] | create <bot[,bot]> <text> [--title t] [--wait] | members <thread> [--add a,b] [--remove c] | mode <thread> <mode> | events",
      );
  }

  const socket = connect(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  const pending = new Map<number, (reply: Reply) => void>();
  const seenIdle = new Set<string>();
  let waitFor = "";
  let resolveIdle: (() => void) | undefined;
  let onEvent: ((event: ControlEvent) => void) | undefined;

  createInterface({ input: socket }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply;
    if (reply.id !== undefined) {
      pending.get(reply.id)?.(reply);
      pending.delete(reply.id);
    } else if (reply.event) {
      onEvent?.(reply.event);
    }
  });

  let nextId = 1;
  const call = (body: Record<string, unknown>): Promise<Reply> => {
    const id = nextId++;
    socket.write(`${JSON.stringify({ id, ...body })}\n`);
    return new Promise((resolve) => pending.set(id, resolve));
  };

  if (cmd === "events") {
    onEvent = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
    const reply = await call(request);
    if (!reply.ok) throw new Error(reply.error ?? "events failed");
    await new Promise(() => {});
  }

  let idle: Promise<void> | undefined;
  if (wait && (cmd === "send" || cmd === "create")) {
    onEvent = (event) => {
      process.stdout.write(`${JSON.stringify(event)}\n`);
      if (event.type === "idle") {
        seenIdle.add(event.threadId);
        if (event.threadId === waitFor) resolveIdle?.();
      }
    };
    idle = new Promise((resolve) => {
      resolveIdle = resolve;
    });
    const reply = await call({ cmd: "events" });
    if (!reply.ok) throw new Error(reply.error ?? "events failed");
  }

  const reply = await call(request);
  if (!reply.ok) throw new Error(reply.error ?? "request failed");
  process.stdout.write(`${JSON.stringify(reply.result)}\n`);

  if (idle) {
    const created = reply.result as { thread: Thread; message: Message };
    const threadId = cmd === "create" ? created.thread.id : (reply.result as Message).threadId;
    const after = cmd === "create" ? created.message.seq : (reply.result as Message).seq;
    waitFor = threadId;
    if (seenIdle.has(threadId)) resolveIdle?.();
    await idle;
    const page = await call({ cmd: "read", threadId, limit: 50 });
    if (!page.ok) throw new Error(page.error ?? "read failed");
    const messages = (page.result as Message[]).filter((message) => message.seq > after);
    process.stdout.write(`${JSON.stringify(messages)}\n`);
  }

  socket.end();
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}