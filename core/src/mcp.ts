import type { Readable, Writable } from "node:stream";
import { createInterface } from "node:readline";
import { connectCore } from "./client.ts";
import { tools, type InputSchema } from "./mcp-tools.ts";

type Id = string | number | null;
type Request = { id?: Id; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } };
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

async function callTool(socketPath: string, params: Request["params"] = {}): Promise<Response> {
  const tool = tools.find((candidate) => candidate.name === params.name);
  if (!tool) return { error: { code: -32602, message: `Unknown tool "${params.name}".` } };
  const args = params.arguments ?? {};
  const invalid = validate(tool.inputSchema, args);
  if (invalid) return toolResult(invalid, true);
  const connection = await connectCore(socketPath).catch(() => undefined);
  if (!connection) return toolResult("Hato's core is not running.", true);
  try {
    return toolResult(await tool.run(connection, args));
  } catch (err) {
    return toolResult(err instanceof Error ? err.message : String(err), true);
  } finally {
    connection.close();
  }
}

async function handle(socketPath: string, request: Request): Promise<Response> {
  switch (request.method) {
    case "initialize": {
      const asked = request.params?.protocolVersion ?? "";
      return {
        result: {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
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
      return callTool(socketPath, request.params);
    default:
      return { error: { code: -32601, message: `Unknown method "${request.method}".` } };
  }
}

export function serveMcp(input: Readable, output: Writable, socketPath: string): void {
  const write = (id: Id, response: Response) => output.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...response })}\n`);
  createInterface({ input }).on("line", (line) => {
    let request: Request;
    try {
      request = JSON.parse(line) as Request;
    } catch {
      write(null, { error: { code: -32700, message: "Invalid JSON." } });
      return;
    }
    if (typeof request !== "object" || request === null) {
      write(null, { error: { code: -32600, message: "Invalid request." } });
      return;
    }
    if (request.id === undefined) return;
    const id = request.id;
    void handle(socketPath, request).then((response) => write(id, response));
  });
}
