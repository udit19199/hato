import { connectCore, defaultSocketPath, sendAndWait } from "../src/client.ts";

function parseFlags(argv: string[]): {
  socketPath: string;
  cmd: string;
  args: string[];
  flags: Map<string, string | true>;
} {
  let socketPath = defaultSocketPath();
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
    case "settings":
      break;
    case "set":
      request.key = args[0];
      request.value = args[1];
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
        "usage: hato bots | settings | set <workspace|model|memory> <value> | threads [query] | read <thread> | search <query> | send <thread> <text> [--wait] | create <bot[,bot]> <text> [--title t] [--wait] | members <thread> [--add a,b] [--remove c] | mode <thread> <mode> | events",
      );
  }

  const connection = await connectCore(socketPath);
  const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

  if (cmd === "events") {
    connection.onEvent = print;
    await connection.call(request);
    await new Promise(() => {});
  }

  if (wait && (cmd === "send" || cmd === "create")) {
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
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
