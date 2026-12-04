import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { ControlEvent, ControlHost } from "./domain.ts";
import {
  createThread,
  listBots,
  listThreads,
  readThread,
  searchThreads,
  sendToThread,
  setMembers,
  setMode,
} from "./control.ts";

type Request = {
  id?: number;
  cmd?: string;
  query?: string;
  threadId?: string;
  aroundMessageId?: string;
  limit?: number;
  text?: string;
  bots?: string[];
  title?: string;
  add?: string[];
  remove?: string[];
  mode?: string;
};

function run(host: ControlHost, req: Request): unknown {
  switch (req.cmd) {
    case "bots":
      return listBots(host);
    case "threads":
      return listThreads(host, { query: req.query });
    case "read":
      return readThread(host, {
        threadId: req.threadId ?? "",
        aroundMessageId: req.aroundMessageId,
        limit: req.limit,
      }).messages;
    case "search":
      return searchThreads(host, { query: req.query ?? "", limit: req.limit });
    case "send":
      return sendToThread(host, { threadId: req.threadId ?? "", text: req.text ?? "" }).message;
    case "create": {
      const bots = req.bots ?? [];
      return createThread(host, {
        bots,
        text: req.text ?? "",
        title: req.title,
        kind: bots.length > 1 ? "group" : "direct",
        author: { kind: "user" },
      });
    }
    case "members":
      return setMembers(host, { threadId: req.threadId ?? "", add: req.add, remove: req.remove });
    case "mode":
      return setMode(host, { threadId: req.threadId ?? "", mode: req.mode ?? "" });
    case "events":
      return undefined;
    default:
      throw new Error(`Unknown command "${req.cmd}".`);
  }
}

export function serveControl(host: ControlHost, socketPath: string): { close(): void } {
  mkdirSync(dirname(socketPath), { recursive: true });
  if (existsSync(socketPath)) unlinkSync(socketPath);
  const server = createServer((socket) => {
    let unsubscribe: (() => void) | undefined;
    const reply = (line: unknown) => socket.write(`${JSON.stringify(line)}\n`);
    socket.on("close", () => unsubscribe?.());
    const lines = createInterface({ input: socket });
    lines.on("line", (line) => {
      let req: Request;
      try {
        req = JSON.parse(line) as Request;
      } catch {
        reply({ id: null, ok: false, error: "Invalid JSON." });
        return;
      }
      let result: unknown;
      try {
        result = run(host, req);
      } catch (err) {
        reply({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
        return;
      }
      reply({ id: req.id, ok: true, result });
      if (req.cmd === "events") {
        unsubscribe = host.subscribe((event: ControlEvent) => reply({ event }));
      }
    });
  });
  server.on("listening", () => chmodSync(socketPath, 0o600));
  server.listen(socketPath);
  return {
    close() {
      server.close();
      if (existsSync(socketPath)) unlinkSync(socketPath);
    },
  };
}