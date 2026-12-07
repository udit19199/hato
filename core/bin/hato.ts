import { connectCore, defaultSocketPath, sendAndWait } from "../src/client.ts";
import { errorText } from "../src/format.ts";

const USAGE =
  "usage: hato bots | settings | set <workspace|model|memory> <value> | threads [query] | read <thread> | search <query> | send <thread> <text> [--wait] | create <bot[,bot]> <text> [--title t] [--wait] | members <thread> [--add a,b] [--remove c] | mode <thread> <mode> | events";

const POSITIONAL: Record<string, string[]> = {
  bots: [],
  events: [],
  settings: [],
  set: ["key", "value"],
  threads: ["query"],
  search: ["query"],
  read: ["threadId"],
  mode: ["threadId", "mode"],
  send: ["threadId", "text"],
  create: ["bots", "text"],
  members: ["threadId"],
};

const names = (value: unknown) => String(value ?? "").split(",").filter(Boolean);

async function main(): Promise<void> {
  let socketPath = defaultSocketPath();
  const args: string[] = [];
  const flags = new Map<string, string | true>();
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--socket") socketPath = argv[++i];
    else if (arg === "--wait") flags.set("wait", true);
    else if (arg.startsWith("--")) flags.set(arg.slice(2), argv[++i]);
    else args.push(arg);
  }
  const [cmd = "", ...rest] = args;
  if (!Object.hasOwn(POSITIONAL, cmd)) throw new Error(USAGE);
  const request: Record<string, unknown> = { cmd };
  POSITIONAL[cmd].forEach((field, i) => (request[field] = rest[i]));
  if (cmd === "create") {
    request.bots = names(rest[0]);
    if (flags.has("title")) request.title = flags.get("title");
  }
  if (cmd === "members") {
    if (flags.has("add")) request.add = names(flags.get("add"));
    if (flags.has("remove")) request.remove = names(flags.get("remove"));
  }

  const connection = await connectCore(socketPath);
  const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

  if (cmd === "events") {
    connection.onEvent = print;
    await connection.call(request);
    await new Promise(() => {});
  }

  if (flags.has("wait") && (cmd === "send" || cmd === "create")) {
    connection.onEvent = print;
    print((await sendAndWait(connection, { ...request, cmd })).messages);
  } else {
    print(await connection.call(request));
  }
  connection.close();
}

try {
  await main();
} catch (err) {
  console.error(errorText(err));
  process.exit(1);
}
