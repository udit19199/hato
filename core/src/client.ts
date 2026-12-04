import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ControlEvent, Message, Thread } from "./domain.ts";

type Reply = { id?: number; ok?: boolean; result?: unknown; error?: string; event?: ControlEvent };

export type Connection = {
  call<T>(body: Record<string, unknown>): Promise<T>;
  onEvent?: (event: ControlEvent) => void;
  closed: Promise<void>;
  close(): void;
};

export function defaultSocketPath(): string {
  return process.env.HATO_SOCKET ?? join(homedir(), "Library", "Application Support", "Hato", "control.sock");
}

export async function connectCore(socketPath: string): Promise<Connection> {
  const socket = connect(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.on("error", () => {});

  const pending = new Map<number, (reply: Reply) => void>();
  let nextId = 1;
  const connection: Connection = {
    call<T>(body: Record<string, unknown>): Promise<T> {
      const id = nextId++;
      socket.write(`${JSON.stringify({ id, ...body })}\n`);
      return new Promise<T>((resolve, reject) => {
        pending.set(id, (reply) => {
          if (reply.ok) resolve(reply.result as T);
          else reject(new Error(reply.error ?? "Request failed."));
        });
      });
    },
    closed: new Promise((resolve) => socket.once("close", () => resolve())),
    close: () => socket.end(),
  };

  createInterface({ input: socket }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply;
    if (reply.id !== undefined) {
      pending.get(reply.id)?.(reply);
      pending.delete(reply.id);
    } else if (reply.event) {
      connection.onEvent?.(reply.event);
    }
  });
  return connection;
}

export async function sendAndWait(
  connection: Connection,
  body: { cmd: "send" | "create" } & Record<string, unknown>,
  timeoutMs?: number,
): Promise<{ threadId: string; messages: Message[] }> {
  const idle = new Set<string>();
  let notify = () => {};
  const forward = connection.onEvent;
  connection.onEvent = (event) => {
    forward?.(event);
    if (event.type === "idle") {
      idle.add(event.threadId);
      notify();
    }
  };
  await connection.call({ cmd: "events" });

  const sent = await connection.call<Message | { thread: Thread; message: Message }>(body);
  const message = "message" in sent ? sent.message : sent;
  const threadId = message.threadId;

  let timer: NodeJS.Timeout | undefined;
  try {
    if (!idle.has(threadId)) {
      await new Promise<void>((resolve, reject) => {
        notify = () => idle.has(threadId) && resolve();
        connection.closed.then(() => reject(new Error("Hato's core stopped.")));
        if (timeoutMs) timer = setTimeout(() => reject(new Error("Timed out waiting for the bots to finish.")), timeoutMs);
      });
    }
  } finally {
    clearTimeout(timer);
  }
  const page = await connection.call<Message[]>({ cmd: "read", threadId, limit: 30 });
  return { threadId, messages: page.filter((item) => item.seq > message.seq) };
}
