import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../src/store.ts";

test("seq is gap-free and history pages backwards", () => {
  const store = openStore(":memory:");
  const thread = store.createThread({ kind: "direct", title: "Desk", members: ["mail"] });
  const messages = Array.from({ length: 55 }, (_, i) =>
    store.addMessage({ threadId: thread.id, author: { kind: "user" }, text: "message " + i }),
  );
  assert.deepEqual(messages.map((m) => m.seq), Array.from({ length: 55 }, (_, i) => i + 1));
  assert.equal(messages[0].kind, "chat");
  assert.equal(messages[0].author.kind, "user");
  assert.equal(store.thread(thread.id)?.lastSeq, 55);

  const latest = store.history(thread.id);
  assert.equal(latest.length, 50);
  assert.deepEqual(latest.map((m) => m.seq), Array.from({ length: 50 }, (_, i) => i + 6));

  assert.deepEqual(store.history(thread.id, { limit: 5 }).map((m) => m.seq), [51, 52, 53, 54, 55]);
  assert.deepEqual(store.history(thread.id, { beforeSeq: 6, limit: 5 }).map((m) => m.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual(store.history(thread.id, { beforeSeq: 1 }), []);
  store.close();
});

test("episodes: one open per thread, carry-over on the new episode", () => {
  const store = openStore(":memory:");
  const thread = store.createThread({ kind: "direct", title: "Chat", members: ["mail"] });
  const first = store.openEpisode(thread.id);
  assert.equal(first.n, 1);
  assert.equal(first.closedAt, null);
  assert.equal(store.openEpisode(thread.id).id, first.id);

  const message = store.addMessage({ threadId: thread.id, author: { kind: "user" }, text: "hi" });
  assert.equal(message.episodeId, first.id);

  const second = store.newEpisode(thread.id, "z".repeat(700));
  assert.equal(second.n, 2);
  assert.equal(second.carryOver?.length, 600);
  const open = store.openEpisode(thread.id);
  assert.equal(open.id, second.id);
  assert.equal(open.n, 2);

  const third = store.newEpisode(thread.id);
  assert.equal(third.n, 3);
  assert.equal(third.carryOver, null);
  assert.equal(store.openEpisode(thread.id).id, third.id);
  store.close();
});

test("readAround windows around a message and caps total text at 4000", () => {
  const store = openStore(":memory:");
  const thread = store.createThread({ kind: "direct", title: "Long", members: ["mail"] });
  const messages = Array.from({ length: 30 }, (_, i) =>
    store.addMessage({
      threadId: thread.id,
      author: { kind: "user" },
      text: String(i).padStart(3, "0") + "x".repeat(197),
    }),
  );
  const window = store.readAround(thread.id, { aroundMessageId: messages[14].id, limit: 10 });
  assert.deepEqual(
    window.map((m) => m.seq),
    [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
  );

  const wide = store.readAround(thread.id, { aroundMessageId: messages[14].id, limit: 30 });
  assert.deepEqual(wide.map((m) => m.seq), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(wide.reduce((sum, m) => sum + m.text.length, 0), 4000);

  const newest = store.readAround(thread.id, { limit: 5 });
  assert.deepEqual(newest.map((m) => m.seq), [26, 27, 28, 29, 30]);
  store.close();
});

test("search escapes FTS syntax and filters by member and audience", () => {
  const store = openStore(":memory:");
  const desk = store.createThread({ kind: "group", title: "Desk", members: ["mail", "calendar"], audience: "private" });
  const shared = store.createThread({ kind: "group", title: "Friends", members: ["mail"], audience: "shared" });
  const solo = store.createThread({ kind: "direct", title: "Solo", members: ["calendar"] });
  const odd = "don't quote \"AND\" (parens) -dash: needle";
  const inDesk = store.addMessage({ threadId: desk.id, author: { kind: "bot", botId: "mail" }, text: odd });
  store.addMessage({ threadId: shared.id, author: { kind: "user" }, text: "needle for friends" });
  store.addMessage({ threadId: solo.id, author: { kind: "user" }, text: "needle alone" });

  const all = store.search({ query: odd });
  assert.deepEqual(
    all.map((hit) => hit.messageId),
    [inDesk.id],
  );
  assert.deepEqual(all[0].author, { kind: "bot", botId: "mail" });
  assert.equal(all[0].threadTitle, "Desk");
  assert.ok(all[0].snippet.includes("needle"));

  assert.deepEqual(
    store.search({ query: "needle", memberBot: "mail" }).map((hit) => hit.threadId).sort(),
    [desk.id, shared.id].sort(),
  );
  assert.deepEqual(
    store.search({ query: "needle", memberBot: "calendar" }).map((hit) => hit.threadId).sort(),
    [desk.id, solo.id].sort(),
  );
  assert.deepEqual(
    store.search({ query: "needle", audience: "shared" }).map((hit) => hit.threadId),
    [shared.id],
  );
  assert.deepEqual(store.search({ query: "(((" }), []);
  store.close();
});

test("search returns newest first with a 200-character snippet and default limit 10", () => {
  const store = openStore(":memory:");
  const thread = store.createThread({ kind: "direct", title: "Mail", members: ["mail"] });
  for (let i = 0; i < 12; i++) {
    store.addMessage({ threadId: thread.id, author: { kind: "user" }, text: "needle " + i + " " + "z".repeat(300) });
  }
  const hits = store.search({ query: "needle" });
  assert.equal(hits.length, 10);
  assert.equal(hits[0].snippet.length, 200);
  assert.ok(hits[0].snippet.startsWith("needle 11"));
  assert.ok(hits.every((hit) => hit.snippet.length <= 200));
  store.close();
});

test("deleteThread cascades to members, episodes, messages and FTS", () => {
  const dir = mkdtempSync(join(tmpdir(), "hato-store-"));
  const path = join(dir, "hato.db");
  const store = openStore(path);
  const thread = store.createThread({ kind: "direct", title: "Temp", members: ["mail"] });
  store.addMessage({ threadId: thread.id, author: { kind: "user" }, text: "ephemeral walrus" });
  assert.equal(store.search({ query: "walrus" }).length, 1);
  store.deleteThread(thread.id);
  assert.equal(store.thread(thread.id), undefined);
  assert.deepEqual(store.listThreads(), []);
  assert.deepEqual(store.history(thread.id), []);
  assert.deepEqual(store.search({ query: "walrus" }), []);
  store.close();

  const raw = new DatabaseSync(path);
  for (const table of ["thread_members", "episodes", "messages", "messages_fts"]) {
    const row = raw.prepare("SELECT count(*) AS n FROM " + table).get() as { n: number };
    assert.equal(row.n, 0, table);
  }
  raw.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a routine slot is claimed once and remembers the latest", () => {
  const store = openStore(":memory:");
  assert.equal(store.routineEnabled("morning"), false);
  assert.equal(store.claimRoutineSlot("morning", "2026-12-04T08:00:00.000Z"), true);
  assert.equal(store.claimRoutineSlot("morning", "2026-12-04T08:00:00.000Z"), false);
  assert.equal(store.lastRoutineSlot("morning"), "2026-12-04T08:00:00.000Z");

  store.setRoutineEnabled("morning", true);
  assert.equal(store.routineEnabled("morning"), true);
  assert.equal(store.claimRoutineSlot("morning", "2026-12-05T08:00:00.000Z"), true);
  assert.equal(store.lastRoutineSlot("morning"), "2026-12-05T08:00:00.000Z");

  store.finishRoutineSlot("morning", "2026-12-04T08:00:00.000Z", "ran");
  assert.equal(store.claimRoutineSlot("morning", "2026-12-04T08:00:00.000Z"), false);
  assert.equal(store.lastRoutineSlot("other"), undefined);
  store.close();
});

test("reopening a file-backed database keeps data", () => {
  const dir = mkdtempSync(join(tmpdir(), "hato-store-"));
  const path = join(dir, "hato.db");
  const first = openStore(path);
  first.createThread({ id: "thr_fixed", kind: "direct", title: "Kept", members: ["mail", "calendar"] });
  first.addMessage({ threadId: "thr_fixed", author: { kind: "user" }, text: "kept message" });
  first.setRoutineEnabled("sweep", true);
  first.claimRoutineSlot("sweep", "2026-12-04T08:00:00.000Z");
  first.finishRoutineSlot("sweep", "2026-12-04T08:00:00.000Z", "ran");
  first.close();

  const second = openStore(path);
  assert.deepEqual(second.thread("thr_fixed")?.members, ["mail", "calendar"]);
  assert.deepEqual(second.history("thr_fixed").map((m) => m.text), ["kept message"]);
  assert.equal(second.routineEnabled("sweep"), true);
  assert.equal(second.lastRoutineSlot("sweep"), "2026-12-04T08:00:00.000Z");
  assert.equal(second.claimRoutineSlot("sweep", "2026-12-04T08:00:00.000Z"), false);
  second.close();
  rmSync(dir, { recursive: true, force: true });
});

test("thread ids, defaults, setters and list filters", () => {
  const store = openStore(":memory:");
  const custom = store.createThread({ id: "thr_manual", kind: "group", title: "Desk work", members: ["mail", "calendar"] });
  assert.equal(custom.id, "thr_manual");
  assert.equal(custom.mode, "full");
  assert.equal(custom.audience, "private");
  assert.equal(custom.routineId, null);
  assert.deepEqual(store.listThreads()[0].members, ["mail", "calendar"]);

  const generated = store.createThread({ kind: "direct", title: "Alpha", members: ["mail"] });
  assert.match(generated.id, /^thr_[0-9A-HJKMNP-TV-Z]{26}$/);

  assert.deepEqual(store.setMembers("thr_manual", ["calendar", "mail"]).members, ["calendar", "mail"]);
  assert.equal(store.setMode("thr_manual", "auto").mode, "auto");
  assert.equal(store.setTitle("thr_manual", "Renamed").title, "Renamed");

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
  store.addMessage({ threadId: "thr_manual", author: { kind: "user" }, text: "newest" });
  assert.equal(store.listThreads()[0].id, "thr_manual");
  assert.deepEqual(store.listThreads({ query: "renamed" }).map((t) => t.id), ["thr_manual"]);
  assert.deepEqual(store.listThreads({ query: "ALPHA" }).map((t) => t.id), [generated.id]);
  assert.deepEqual(store.listThreads({ query: "nothing matches" }), []);
  assert.deepEqual(
    store.listThreads({ memberBot: "mail" }).map((t) => t.id).sort(),
    [generated.id, "thr_manual"].sort(),
  );
  store.close();
});

test("a version 1 database upgrades with its threads and gains settings", () => {
  const dir = mkdtempSync(join(tmpdir(), "hato-store-"));
  const path = join(dir, "hato.db");
  const first = openStore(path);
  const thread = first.createThread({ kind: "direct", title: "Old", members: ["mail"] });
  first.close();
  const raw = new DatabaseSync(path);
  raw.exec("DROP TABLE settings");
  raw.exec("PRAGMA user_version = 1");
  raw.close();
  const store = openStore(path);
  assert.equal(store.thread(thread.id)?.title, "Old");
  assert.equal(store.getSetting("model"), undefined);
  store.setSetting("model", "faux/m");
  store.setSetting("model", "faux/n");
  assert.equal(store.getSetting("model"), "faux/n");
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a database newer than the schema is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "hato-store-"));
  const path = join(dir, "hato.db");
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA user_version = 3");
  raw.close();
  assert.throws(() => openStore(path), /newer/);
  rmSync(dir, { recursive: true, force: true });
});
