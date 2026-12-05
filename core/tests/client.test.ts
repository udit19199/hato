import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { connectCore, defaultSocketPath, sendAndWait } from "../src/client.ts";
import { fakeCore, tempDir } from "./helpers.ts";

const CLOSED = /^Error: Hato's core closed the connection\.$/;

test("a closed connection rejects the pending call and every later one, and a line that is not JSON is skipped", { timeout: 5000 }, async (t) => {
  const path = join(tempDir(t, "hato-cli-"), "core.sock");
  await fakeCore(t, path, (req, write, socket) => {
    if (req.cmd === "ping") return write({ id: req.id, ok: true, result: "pong" });
    write("not json");
    setTimeout(() => socket.destroy(), 20);
  });
  const connection = await connectCore(path);
  assert.equal(await connection.call({ cmd: "ping" }), "pong");
  await assert.rejects(connection.call({ cmd: "hang" }), (err: Error) => CLOSED.test(String(err)));
  await assert.rejects(connection.call({ cmd: "ping" }), (err: Error) => CLOSED.test(String(err)));
});

test("wait skips idle events from earlier work and ends on the idle after its own run", { timeout: 5000 }, async (t) => {
  const path = join(tempDir(t, "hato-cli-"), "core.sock");
  const thread = "th_1";
  let ran = false;
  let readAfterRun = false;
  await fakeCore(t, path, (req, write, socket) => {
    if (req.cmd === "events") return write({ id: req.id, ok: true, result: null });
    if (req.cmd === "send") {
      const idle = JSON.stringify({ event: { type: "idle", threadId: thread } });
      const reply = JSON.stringify({ id: req.id, ok: true, result: { threadId: thread, seq: 5, text: "go", started: true } });
      socket.write(`${idle}\n${reply}\n${idle}\n`);
      setTimeout(() => {
        ran = true;
        write({ event: { type: "run_start", threadId: thread } });
        write({ event: { type: "idle", threadId: thread } });
      }, 100);
      return;
    }
    readAfterRun = ran;
    write({ id: req.id, ok: true, result: [{ threadId: thread, seq: 5, text: "go" }, { threadId: thread, seq: 6, text: "done" }] });
  });
  const connection = await connectCore(path);
  t.after(() => connection.close());
  const { threadId, messages } = await sendAndWait(connection, { cmd: "send", threadId: thread, text: "go" }, 3000);
  assert.equal(threadId, thread);
  assert.deepEqual(messages.map((m) => m.text), ["done"]);
  assert.equal(readAfterRun, true);
});

test("wait returns at once when the send started no run", { timeout: 5000 }, async (t) => {
  const path = join(tempDir(t, "hato-cli-"), "core.sock");
  await fakeCore(t, path, (req, write) => {
    if (req.cmd === "events") return write({ id: req.id, ok: true, result: null });
    if (req.cmd === "create") {
      return write({ id: req.id, ok: true, result: { thread: { id: "th_2" }, message: { threadId: "th_2", seq: 1, text: "hi" }, started: false } });
    }
    write({ id: req.id, ok: true, result: [{ threadId: "th_2", seq: 1, text: "hi" }] });
  });
  const connection = await connectCore(path);
  t.after(() => connection.close());
  const { threadId, messages } = await sendAndWait(connection, { cmd: "create", bots: ["alpha"], text: "hi" }, 2000);
  assert.deepEqual([threadId, messages], ["th_2", []]);
});

test("the default socket follows the core's state folder on Linux", (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const env = { socket: process.env.HATO_SOCKET, xdg: process.env.XDG_STATE_HOME };
  t.after(() => {
    if (platform) Object.defineProperty(process, "platform", platform);
    if (env.socket === undefined) delete process.env.HATO_SOCKET;
    else process.env.HATO_SOCKET = env.socket;
    if (env.xdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = env.xdg;
  });
  Object.defineProperty(process, "platform", { value: "linux" });
  delete process.env.HATO_SOCKET;
  process.env.XDG_STATE_HOME = "/tmp/hato-xdg";
  assert.equal(defaultSocketPath(), "/tmp/hato-xdg/hato/control.sock");
});
