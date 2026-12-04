import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";

export function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export type FakeRequest = { id: number; cmd: string; [field: string]: unknown };

export async function fakeCore(t: TestContext, path: string, respond: (req: FakeRequest, write: (line: unknown) => void, socket: Socket) => void): Promise<void> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    const write = (line: unknown) => socket.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
    createInterface({ input: socket }).on("line", (line) => respond(JSON.parse(line) as FakeRequest, write, socket));
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
}
