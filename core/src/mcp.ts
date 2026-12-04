import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { connectCore, type Connection } from "./client.ts";
import { tools, type InputSchema } from "./mcp-tools.ts";

type Id = string | number | null;
type Request = { id?: Id; method?: unknown; params?: unknown };
type Open = { ended: boolean; connections: Set<Connection> };
type Response = { result: unknown } | { error: { code: number; message: string } };

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

function validate(schema: InputSchema, args: Record<string, unknown>): string | undefined {
  for (const key of schema.required) {
    if (args[key] === undefined) return `Missing argument "${key}".`;
  }
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties[key];
    if (!property) return `Unknown argument "${key}".`;
    const valid =
      property.type === "integer"
        ? Number.isInteger(value)
        : property.type === "array"
          ? Array.isArray(value) && value.every((item) => typeof item === "string")
          : typeof value === property.type && (!property.enum || property.enum.includes(value as string));
    if (!valid) {
      const expected = property.enum ? `one of ${property.enum.join(", ")}` : `of type ${property.type}`;
      return `Argument "${key}" must be ${expected}.`;
    }
  }
}

function toolResult(text: string, isError = false): Response {
  return { result: { content: [{ type: "text", text }], isError } };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidParams(message: string): Response {
  return { error: { code: -32602, message } };
}

async function callTool(socketPath: string, params: unknown, open: Open): Promise<Response> {
  if (!isObject(params)) return invalidParams("Params must be an object.");
  const tool = tools.find((candidate) => candidate.name === params.name);
  if (!tool) return invalidParams(`Unknown tool "${String(params.name)}".`);
  const args = params.arguments ?? {};
  if (!isObject(args)) return invalidParams('"arguments" must be an object.');
  const invalid = validate(tool.inputSchema, args);
  if (invalid) return toolResult(invalid, true);
  const connection = await connectCore(socketPath).catch(() => undefined);
  if (!connection) return toolResult("Hato's core is not running.", true);
  open.connections.add(connection);
  if (open.ended) connection.close();
  try {
    return toolResult(await tool.run(connection, args));
  } catch (err) {
    return toolResult(err instanceof Error ? err.message : String(err), true);
  } finally {
    open.connections.delete(connection);
    connection.close();
  }
}

async function handle(socketPath: string, request: Request, open: Open): Promise<Response> {
  switch (request.method) {
    case "initialize": {
      const asked = isObject(request.params) ? request.params.protocolVersion : undefined;
      return {
        result: {
          protocolVersion: typeof asked === "string" && VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "hato", version: "1.0.0" },
        },
      };
    }
    case "ping":
      return { result: {} };
    case "tools/list":
      return {
        result: {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: { readOnlyHint: tool.readOnly },
          })),
        },
      };
    case "tools/call":
      return callTool(socketPath, request.params, open);
    default:
      return { error: { code: -32601, message: `Unknown method "${String(request.method)}".` } };
  }
}

export function serveMcp(input: Readable, output: Writable, socketPath: string): void {
  const write = (id: Id, response: Response) => output.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...response })}\n`);
  const open: Open = { ended: false, connections: new Set() };
  const lines = createInterface({ input });
  lines.on("close", () => {
    open.ended = true;
    for (const connection of open.connections) connection.close();
  });
  lines.on("line", (line) => {
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch {
      write(null, { error: { code: -32700, message: "Invalid JSON." } });
      return;
    }
    if (!isObject(request)) {
      write(null, { error: { code: -32600, message: Array.isArray(request) ? "Batches are not supported." : "Invalid request." } });
      return;
    }
    if (request.id === undefined) return;
    const id = request.id as Id;
    handle(socketPath, request, open).then(
      (response) => write(id, response),
      (err: unknown) => write(id, { error: { code: -32603, message: err instanceof Error ? err.message : String(err) } }),
    );
  });
}
