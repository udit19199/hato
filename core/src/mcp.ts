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
  const missing = schema.required.find((key) => args[key] === undefined);
  if (missing) return `Missing argument "${missing}".`;
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties[key];
    if (!property) return `Unknown argument "${key}".`;
    const valid =
      property.type === "integer"
        ? Number.isInteger(value)
        : property.type === "array"
          ? Array.isArray(value) && value.every((item) => typeof item === "string")
          : typeof value === property.type && (!property.enum || property.enum.includes(value as string));
    if (!valid) return `Argument "${key}" must be ${property.enum ? `one of ${property.enum.join(", ")}` : `of type ${property.type}`}.`;
  }
}

const toolResult = (text: string, isError = false): Response => ({ result: { content: [{ type: "text", text }], isError } });
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const failure = (code: number, message: string): Response => ({ error: { code, message } });
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function callTool(socketPath: string, params: unknown, open: Open): Promise<Response> {
  if (!isObject(params)) return failure(-32602, "Params must be an object.");
  const tool = tools.find((candidate) => candidate.name === params.name);
  if (!tool) return failure(-32602, `Unknown tool "${String(params.name)}".`);
  const args = params.arguments ?? {};
  if (!isObject(args)) return failure(-32602, '"arguments" must be an object.');
  const invalid = validate(tool.inputSchema, args);
  if (invalid) return toolResult(invalid, true);
  const connection = await connectCore(socketPath).catch(() => undefined);
  if (!connection) return toolResult("Hato's core is not running.", true);
  open.connections.add(connection);
  if (open.ended) connection.close();
  try {
    return toolResult(await tool.run(connection, args));
  } catch (err) {
    return toolResult(errorText(err), true);
  } finally {
    open.connections.delete(connection);
    connection.close();
  }
}

async function handle(socketPath: string, request: Request, open: Open): Promise<Response> {
  switch (request.method) {
    case "initialize": {
      const asked = isObject(request.params) ? request.params.protocolVersion : undefined;
      const protocolVersion = typeof asked === "string" && VERSIONS.includes(asked) ? asked : VERSIONS[0];
      return { result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "hato", version: "1.0.0" } } };
    }
    case "ping":
      return { result: {} };
    case "tools/list":
      return { result: { tools: tools.map(({ name, description, inputSchema, readOnly }) => ({ name, description, inputSchema, annotations: { readOnlyHint: readOnly } })) } };
    case "tools/call":
      return callTool(socketPath, request.params, open);
    default:
      return failure(-32601, `Unknown method "${String(request.method)}".`);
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
      return write(null, failure(-32700, "Invalid JSON."));
    }
    if (!isObject(request)) return write(null, failure(-32600, Array.isArray(request) ? "Batches are not supported." : "Invalid request."));
    if (request.id === undefined) return;
    const id = request.id as Id;
    handle(socketPath, request, open).then(
      (response) => write(id, response),
      (err: unknown) => write(id, failure(-32603, errorText(err))),
    );
  });
}
