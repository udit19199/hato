import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { SETTING_KEYS, type AskAnswer, type ControlEvent, type ControlHost } from "./domain.ts";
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
  askId?: string;
  routineId?: string;
  beforeSeq?: number;
  enabled?: boolean;
  decision?: AskAnswer["decision"];
  note?: string;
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
  key?: string;
  value?: string;
};

function run(host: ControlHost, req: Request): unknown {
  switch (req.cmd) {
    case "bots":
      return listBots(host);
    case "snapshot":
      return { bots: listBots(host), threads: listThreads(host, {}), routines: host.routines(), asks: host.asks(), running: host.running() };
    case "history":
      return host.store.history(req.threadId ?? "", { beforeSeq: req.beforeSeq, limit: req.limit });
    case "stop":
      host.stop(req.threadId ?? "");
      return null;
    case "delete":
      host.remove(req.threadId ?? "");
      return null;
    case "answer":
      host.answer(req.askId ?? "", { decision: req.decision ?? "deny", note: req.note });
      return null;
    case "routines":
      return host.routines();
    case "routine":
      if (!host.routines().some((routine) => routine.id === req.routineId)) throw new Error(`Unknown routine "${req.routineId}".`);
      host.setRoutine(req.routineId ?? "", req.enabled === true);
      return null;
    case "routine_run":
      host.runRoutine(req.routineId ?? "");
      return null;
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
    case "settings":
      return host.settings();
    case "set": {
      const key = SETTING_KEYS.find((name) => name === req.key);
      if (!key) throw new Error(`Unknown setting "${req.key}". Settings: ${SETTING_KEYS.join(", ")}.`);
      return host.setSetting(key, req.value ?? "");
    }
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
      if (typeof req !== "object" || req === null) {
        reply({ id: null, ok: false, error: "Invalid request." });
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
  const umask = process.umask(0o177);
  server.listen(socketPath);
  process.umask(umask);
  return {
    close() {
      server.close();
      if (existsSync(socketPath)) unlinkSync(socketPath);
    },
  };
}