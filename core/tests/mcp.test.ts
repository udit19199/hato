import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

const coreDir = new URL("..", import.meta.url).pathname;

type Rpc = {
  id: number;
  result?: { tools?: { name: string; description: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean } }[]; content?: { text: string }[]; isError?: boolean; protocolVersion?: string };
  error?: { code: number; message: string };
};

function startMcp(socket: string) {
  const child = spawn("node", ["bin/hato-mcp.ts", "--socket", socket], { cwd: coreDir, stdio: ["pipe", "pipe", "ignore"] });
  const waiting = new Map<number, (reply: Rpc) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line) as Rpc;
    waiting.get(reply.id)?.(reply);
  });
  let nextId = 1;
  const request = (method: string, params?: Record<string, unknown>) => {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return new Promise<Rpc>((resolve) => waiting.set(id, resolve));
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await request("tools/call", { name, arguments: args });
    return { text: reply.result?.content?.[0].text ?? "", isError: reply.result?.isError, error: reply.error };
  };
  return { child, request, call, notify: (method: string) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`) };
}

async function stop(child: ChildProcess) {
  const exited = new Promise((resolve) => child.on("exit", resolve));
  child.kill("SIGTERM");
  await exited;
}

test("the MCP server operates a real core over its socket", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hm-"));
  const bots = join(dir, "w", ".agents", "bots");
  mkdirSync(bots, { recursive: true });
  writeFileSync(join(bots, "alpha.md"), "---\nname: alpha\ndescription: first\n---\n\nYou are alpha.\n");
  const socket = join(dir, "s", "control.sock");
  const core = spawn(
    "node",
    [
      "src/server.ts", "--models", join(dir, "models.json"), "--auth", join(dir, "auth.json"),
      "--sessions", join(dir, "s", "sessions"), "--runs", join(dir, "s", "runs"),
      "--state", join(dir, "s"), "--workspace", join(dir, "w"), "--model", "faux/m",
    ],
    { cwd: coreDir, env: { ...process.env, HATO_SERVER_FAUX: "1" }, stdio: ["ignore", "ignore", "ignore"] },
  );
  const mcp = startMcp(socket);
  t.after(async () => {
    await stop(mcp.child);
    await stop(core);
    rmSync(dir, { recursive: true, force: true });
  });
  const deadline = Date.now() + 15_000;
  while (!existsSync(socket)) {
    assert.ok(Date.now() < deadline, "no socket");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const init = await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  assert.equal(init.result?.protocolVersion, "2025-06-18");
  mcp.notify("notifications/initialized");
  assert.deepEqual((await mcp.request("ping")).result, {});

  const listed = (await mcp.request("tools/list")).result?.tools ?? [];
  assert.deepEqual(
    listed.map((tool) => tool.name),
    [
      "hato_bots", "hato_threads", "hato_read", "hato_search", "hato_send", "hato_create", "hato_members", "hato_mode",
      "hato_stop", "hato_delete", "hato_asks", "hato_answer", "hato_routines", "hato_routine", "hato_routine_run",
    ],
  );
  for (const tool of listed) {
    assert.ok(tool.description.length > 20, tool.name);
    assert.equal(tool.inputSchema.type, "object");
  }
  assert.deepEqual(
    listed.filter((tool) => tool.annotations.readOnlyHint).map((tool) => tool.name),
    ["hato_bots", "hato_threads", "hato_read", "hato_search", "hato_asks", "hato_routines"],
  );

  assert.match((await mcp.call("hato_bots", {})).text, /alpha — first/);

  const created = await mcp.call("hato_create", { bots: ["alpha"], text: "status please", wait: true });
  assert.equal(created.isError, false);
  assert.match(created.text, /^Created thread \S+\.\n\[alpha\] alpha here/);
  assert.doesNotMatch(created.text, /status please/);
  const threadId = /thread (\S+)\./.exec(created.text)?.[1] ?? "";

  const read = await mcp.call("hato_read", { threadId });
  assert.match(read.text, /\[user\] status please\n\[alpha\] alpha here/);
  assert.match((await mcp.call("hato_threads", { query: "status" })).text, new RegExp(threadId));
  assert.match((await mcp.call("hato_search", { query: "status" })).text, /status please/);
  assert.equal((await mcp.call("hato_asks", {})).text, "No pending asks.");
  assert.equal((await mcp.call("hato_routines", {})).text, "No routines.");

  const sent = await mcp.call("hato_send", { threadId, text: "again", wait: true });
  assert.match(sent.text, /\[alpha\] alpha here/);
  assert.doesNotMatch(sent.text, /status please/);

  assert.match((await mcp.call("hato_mode", { threadId, mode: "auto" })).text, /is now auto/);

  assert.equal((await mcp.call("hato_delete", { threadId })).text, `Deleted thread ${threadId}.`);
  assert.equal((await mcp.call("hato_threads", {})).text, "No threads.");

  const missing = await mcp.call("hato_read", { threadId });
  assert.equal(missing.isError, true);
  assert.equal(missing.text, `No thread "${threadId}".`);

  const unknown = await mcp.call("hato_nothing", {});
  assert.equal(unknown.error?.code, -32602);
  assert.match(unknown.error?.message ?? "", /Unknown tool "hato_nothing"/);

  const bad = await mcp.call("hato_send", { threadId: 5, text: "x" });
  assert.equal(bad.isError, true);
  assert.equal(bad.text, 'Argument "threadId" must be of type string.');
  assert.equal((await mcp.call("hato_mode", { threadId, mode: "wide" })).text, 'Argument "mode" must be one of supervised, auto, full.');
  assert.equal((await mcp.call("hato_send", { threadId })).text, 'Missing argument "text".');
});

test("the MCP server says so when the core is not running", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hm-"));
  const mcp = startMcp(join(dir, "none.sock"));
  t.after(async () => {
    await stop(mcp.child);
    rmSync(dir, { recursive: true, force: true });
  });
  const reply = await mcp.call("hato_bots", {});
  assert.equal(reply.isError, true);
  assert.equal(reply.text, "Hato's core is not running.");
});
