import { connect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ControlEvent, Message, Thread } from "./domain.ts";
import { defaultStateDir } from "./state-dir.ts";

type Reply = { id?: number; ok?: boolean; result?: unknown; error?: string; event?: ControlEvent };

export type Connection = {
  call<T>(body: Record<string, unknown>, onReply?: (result: T) => void): Promise<T>;
  onEvent?: (event: ControlEvent) => void;
  closed: Promise<Error>;
  close(): void;
};

export function defaultSocketPath(): string {
  return process.env.HATO_SOCKET ?? join(defaultStateDir(), "control.sock");
}

export async function connectCore(socketPath: string): Promise<Connection> {
  const socket = connect(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.on("error", () => {});

  const pending = new Map<number, { reply: (reply: Reply) => void; fail: (err: Error) => void }>();
  let nextId = 1;
  let closedError: Error | undefined;
  const closed = new Promise<Error>((resolve) =>
    socket.once("close", () => {
      closedError = new Error("Hato's core closed the connection.");
      for (const entry of pending.values()) entry.fail(closedError);
      pending.clear();
      resolve(closedError);
    }),
  );
  const connection: Connection = {
    call<T>(body: Record<string, unknown>, onReply?: (result: T) => void): Promise<T> {
      if (closedError) return Promise.reject(closedError);
      const id = nextId++;
      socket.write(`${JSON.stringify({ id, ...body })}\n`);
      return new Promise<T>((resolve, reject) => {
        const reply = (answer: Reply) => {
          if (!answer.ok) return reject(new Error(answer.error ?? "Request failed."));
          onReply?.(answer.result as T);
          resolve(answer.result as T);
        };
        pending.set(id, { reply, fail: reject });
      });
    },
    closed,
    close: () => socket.destroy(),
  };

  createInterface({ input: socket }).on("line", (line) => {
    let reply: Reply;
    try {
      reply = JSON.parse(line) as Reply;
    } catch {
      return;
    }
    if (reply.id !== undefined) {
      pending.get(reply.id)?.reply(reply);
      pending.delete(reply.id);
    } else if (reply.event) {
      connection.onEvent?.(reply.event);
    }
  });
  return connection;
}

type Sent = (Message & { started?: boolean }) | { thread: Thread; message: Message; started?: boolean };

export async function sendAndWait(
  connection: Connection,
  body: { cmd: "send" | "create" } & Record<string, unknown>,
  timeoutMs?: number,
): Promise<{ threadId: string; messages: Message[] }> {
  let threadId = "";
  let ran = false;
  let finished = false;
  let notify = () => {};
  const forward = connection.onEvent;
  connection.onEvent = (event) => {
    forward?.(event);
    if (!threadId || event.threadId !== threadId) return;
    if (event.type === "run_start") ran = true;
    if (event.type === "idle" && ran) {
      finished = true;
      notify();
    }
  };
  await connection.call({ cmd: "events" });

  const messageOf = (sent: Sent) => ("message" in sent ? sent.message : sent);
  const sent = await connection.call<Sent>(body, (result) => {
    threadId = messageOf(result).threadId;
    finished = result.started === false;
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    if (!finished) {
      await new Promise<void>((resolve, reject) => {
        notify = resolve;
        connection.closed.then(reject);
        if (timeoutMs) timer = setTimeout(() => reject(new Error("Timed out waiting for the bots to finish.")), timeoutMs);
      });
    }
  } finally {
    clearTimeout(timer);
  }
  const page = await connection.call<Message[]>({ cmd: "read", threadId, limit: 30 });
  return { threadId, messages: page.filter((item) => item.seq > messageOf(sent).seq) };
}
