import { randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Audience, Author, Episode, Message, MessageKind, Mode, RoutineOutcome, SearchHit, SettingKey, Store, Thread } from "./domain.ts";

const SCHEMA = `
CREATE TABLE routines (
  id      TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1))
) STRICT;

CREATE TABLE threads (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('direct', 'group', 'routine', 'task')),
  title            TEXT NOT NULL,
  audience         TEXT NOT NULL CHECK (audience IN ('private', 'shared')),
  mode             TEXT NOT NULL DEFAULT 'full' CHECK (mode IN ('supervised', 'auto', 'full')),
  parent_thread_id TEXT REFERENCES threads(id),
  routine_id       TEXT REFERENCES routines(id),
  last_seq         INTEGER NOT NULL DEFAULT 0,
  last_activity_at TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  CHECK ((kind = 'task') = (parent_thread_id IS NOT NULL)),
  CHECK ((kind = 'routine') = (routine_id IS NOT NULL))
) STRICT;
CREATE INDEX threads_activity ON threads(last_activity_at DESC);

CREATE TABLE thread_members (
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  bot_id    TEXT NOT NULL,
  position  INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (thread_id, bot_id)
) STRICT;
CREATE INDEX thread_members_bot ON thread_members(bot_id);

CREATE TABLE episodes (
  id         TEXT PRIMARY KEY,
  thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  n          INTEGER NOT NULL,
  opened_at  TEXT NOT NULL,
  closed_at  TEXT,
  carry_over TEXT CHECK (carry_over IS NULL OR length(carry_over) <= 600),
  UNIQUE (thread_id, n)
) STRICT;
CREATE UNIQUE INDEX episodes_one_open ON episodes(thread_id) WHERE closed_at IS NULL;

CREATE TABLE messages (
  id         TEXT PRIMARY KEY,
  thread_id  TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  author     TEXT NOT NULL CHECK (json_valid(author) AND json_extract(author, '$.kind') IN ('user', 'bot', 'system')),
  kind       TEXT NOT NULL CHECK (kind IN ('chat', 'handoff', 'handoff_result', 'routine_prompt', 'episode_break')),
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (thread_id, seq)
) STRICT;

CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid;
END;

CREATE TABLE routine_runs (
  routine_id    TEXT NOT NULL REFERENCES routines(id),
  scheduled_for TEXT NOT NULL,
  outcome       TEXT CHECK (outcome IN ('ran', 'failed', 'skipped_overlap', 'missed')),
  PRIMARY KEY (routine_id, scheduled_for)
) STRICT;
`;

const SETTINGS_SCHEMA = `
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;
`;

const MIGRATIONS: string[] = [SCHEMA, SETTINGS_SCHEMA];
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const THREAD =
  "SELECT id, kind, title, audience, mode, parent_thread_id AS parentThreadId, routine_id AS routineId, last_seq AS lastSeq, last_activity_at AS lastActivityAt, created_at AS createdAt," +
  " (SELECT json_group_array(bot_id ORDER BY position) FROM thread_members WHERE thread_id = threads.id) AS members FROM threads";
const MESSAGE = "SELECT id, thread_id AS threadId, seq, episode_id AS episodeId, author, kind, text, created_at AS createdAt FROM messages";
const EPISODE = "SELECT id, thread_id AS threadId, n, opened_at AS openedAt, closed_at AS closedAt, carry_over AS carryOver FROM episodes";

type Row = Record<string, unknown>;
type Param = string | number | null;

const now = (): string => new Date().toISOString();
const toThread = (row: Row) => ({ ...row, members: JSON.parse(row.members as string) }) as Thread;
const toMessage = (row: Row) => ({ ...row, author: JSON.parse(row.author as string) }) as Message;

function encode(value: bigint, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out = CROCKFORD[Number((value >> BigInt(5 * i)) & 31n)] + out;
  return out;
}

const ulid = () => encode(BigInt(Date.now()), 10) + encode(BigInt("0x" + randomBytes(10).toString("hex")), 16);

function snippet(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const found = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((at) => at >= 0);
  const at = found.length > 0 ? Math.min(...found) : 0;
  const start = Math.max(0, Math.min(at - 80, text.length - 200));
  return text.slice(start, start + 200);
}

export function openStore(path: string): Store {
  const db = new DatabaseSync(path);
  if (path !== ":memory:") chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL");
  const store = new SqliteStore(db);
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (version > MIGRATIONS.length) throw new Error("store schema version " + version + " is newer than " + MIGRATIONS.length);
  if (version < MIGRATIONS.length) {
    store.tx(() => {
      for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
      db.exec("PRAGMA user_version = " + MIGRATIONS.length);
    });
  }
  return store;
}

class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private run(sql: string, ...params: Param[]) {
    return this.db.prepare(sql).run(...params);
  }

  private get(sql: string, ...params: Param[]): Row | undefined {
    return this.db.prepare(sql).get(...params);
  }

  private all(sql: string, ...params: Param[]): Row[] {
    return this.db.prepare(sql).all(...params);
  }

  createThread(input: Parameters<Store["createThread"]>[0]): Thread {
    const id = input.id ?? "thr_" + ulid();
    const at = now();
    return this.tx(() => {
      if (input.routineId) this.run("INSERT OR IGNORE INTO routines (id) VALUES (?)", input.routineId);
      this.run(
        "INSERT INTO threads (id, kind, title, audience, mode, parent_thread_id, routine_id, last_activity_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, input.kind, input.title, input.audience ?? "private", input.mode ?? "full", input.parentThreadId ?? null, input.routineId ?? null, at, at,
      );
      return this.setMembers(id, input.members);
    });
  }

  thread(id: string): Thread | undefined {
    const row = this.get(THREAD + " WHERE id = ?", id);
    return row && toThread(row);
  }

  listThreads(filter: { query?: string; memberBot?: string } = {}): Thread[] {
    const where: string[] = [];
    const params: string[] = [];
    if (filter.query) {
      where.push("instr(lower(title), lower(?)) > 0");
      params.push(filter.query);
    }
    if (filter.memberBot) {
      where.push("EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id = threads.id AND tm.bot_id = ?)");
      params.push(filter.memberBot);
    }
    const sql = THREAD + (where.length > 0 ? " WHERE " + where.join(" AND ") : "") + " ORDER BY last_activity_at DESC, created_at DESC";
    return this.all(sql, ...params).map(toThread);
  }

  setMembers(threadId: string, members: string[]): Thread {
    return this.tx(() => {
      this.run("DELETE FROM thread_members WHERE thread_id = ?", threadId);
      members.forEach((botId, position) => this.run("INSERT INTO thread_members (thread_id, bot_id, position) VALUES (?, ?, ?)", threadId, botId, position));
      return this.thread(threadId)!;
    });
  }

  setMode(threadId: string, mode: Mode): Thread {
    this.run("UPDATE threads SET mode = ? WHERE id = ?", mode, threadId);
    return this.thread(threadId)!;
  }

  setTitle(threadId: string, title: string): Thread {
    this.run("UPDATE threads SET title = ? WHERE id = ?", title, threadId);
    return this.thread(threadId)!;
  }

  deleteThread(threadId: string): void {
    this.run("DELETE FROM threads WHERE id = ?", threadId);
  }

  openEpisode(threadId: string): Episode {
    return this.tx(() => {
      const open = this.get(EPISODE + " WHERE thread_id = ? AND closed_at IS NULL", threadId);
      return open ? ({ ...open } as Episode) : this.createEpisode(threadId, null);
    });
  }

  newEpisode(threadId: string, carryOver?: string): Episode {
    return this.tx(() => {
      this.run("UPDATE episodes SET closed_at = ? WHERE thread_id = ? AND closed_at IS NULL", now(), threadId);
      return this.createEpisode(threadId, carryOver ? carryOver.slice(0, 600) : null);
    });
  }

  addMessage(input: { threadId: string; author: Author; text: string; kind?: MessageKind }): Message {
    const { threadId, author, text, kind = "chat" } = input;
    return this.tx(() => {
      const createdAt = now();
      const seq = this.get("UPDATE threads SET last_seq = last_seq + 1, last_activity_at = ? WHERE id = ? RETURNING last_seq", createdAt, threadId)!.last_seq as number;
      const episodeId = this.openEpisode(threadId).id;
      const id = "msg_" + ulid();
      const result = this.run(
        "INSERT INTO messages (id, thread_id, seq, episode_id, author, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id, threadId, seq, episodeId, JSON.stringify(author), kind, text, createdAt,
      );
      if (kind === "chat" || kind === "handoff" || kind === "handoff_result") {
        this.run("INSERT INTO messages_fts (rowid, text) VALUES (?, ?)", Number(result.lastInsertRowid), text);
      }
      return { id, threadId, seq, episodeId, author, kind, text, createdAt };
    });
  }

  history(threadId: string, page: { beforeSeq?: number; limit?: number } = {}): Message[] {
    const sql = `SELECT * FROM (${MESSAGE} WHERE thread_id = ? AND seq < coalesce(?, seq + 1) ORDER BY seq DESC LIMIT ?) ORDER BY seq`;
    return this.all(sql, threadId, page.beforeSeq ?? null, page.limit ?? 50).map(toMessage);
  }

  readAround(threadId: string, at: { aroundMessageId?: string; limit?: number } = {}): Message[] {
    const limit = at.limit ?? 30;
    const target = at.aroundMessageId ? (this.get("SELECT seq FROM messages WHERE id = ? AND thread_id = ?", at.aroundMessageId, threadId)?.seq as number | undefined) : undefined;
    let messages = this.history(threadId, { limit });
    if (target !== undefined) {
      const newer = Math.floor(limit / 2);
      const after = this.all(MESSAGE + " WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?", threadId, target, newer).map(toMessage);
      messages = [...this.history(threadId, { beforeSeq: target + 1, limit: limit - newer }), ...after];
    }
    const out: Message[] = [];
    let budget = 4000;
    for (const message of messages) {
      if (budget === 0) break;
      const text = message.text.slice(0, budget);
      out.push({ ...message, text });
      budget -= text.length;
    }
    return out;
  }

  search(input: { query: string; limit?: number; memberBot?: string; audience?: Audience }): SearchHit[] {
    const terms = input.query.split(/[^\p{L}\p{N}_]+/u).filter((term) => term.length > 0);
    if (terms.length === 0) return [];
    const where = ["messages_fts MATCH ?"];
    const params: Param[] = [terms.map((term) => '"' + term + '"').join(" ")];
    if (input.memberBot) {
      where.push("EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id = m.thread_id AND tm.bot_id = ?)");
      params.push(input.memberBot);
    }
    if (input.audience) {
      where.push("t.audience = ?");
      params.push(input.audience);
    }
    const sql =
      "SELECT m.id AS messageId, m.thread_id AS threadId, t.title AS threadTitle, m.author, m.created_at AS createdAt, m.text FROM messages_fts" +
      " JOIN messages m ON m.rowid = messages_fts.rowid JOIN threads t ON t.id = m.thread_id" +
      " WHERE " + where.join(" AND ") + " ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?";
    return this.all(sql, ...params, input.limit ?? 10).map(({ text, author, ...row }) => ({ ...row, author: JSON.parse(author as string), snippet: snippet(text as string, terms) }) as SearchHit);
  }

  routineEnabled(routineId: string): boolean {
    return this.get("SELECT enabled FROM routines WHERE id = ?", routineId)?.enabled === 1;
  }

  setRoutineEnabled(routineId: string, enabled: boolean): void {
    this.run("INSERT INTO routines (id, enabled) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled", routineId, enabled ? 1 : 0);
  }

  claimRoutineSlot(routineId: string, scheduledFor: string): boolean {
    return this.tx(() => {
      this.run("INSERT OR IGNORE INTO routines (id) VALUES (?)", routineId);
      return Number(this.run("INSERT INTO routine_runs (routine_id, scheduled_for) VALUES (?, ?) ON CONFLICT DO NOTHING", routineId, scheduledFor).changes) > 0;
    });
  }

  finishRoutineSlot(routineId: string, scheduledFor: string, outcome: RoutineOutcome): void {
    this.run("UPDATE routine_runs SET outcome = ? WHERE routine_id = ? AND scheduled_for = ?", outcome, routineId, scheduledFor);
  }

  lastRoutineSlot(routineId: string): string | undefined {
    return (this.get("SELECT max(scheduled_for) AS slot FROM routine_runs WHERE routine_id = ?", routineId)?.slot as string | null) ?? undefined;
  }

  getSetting(key: SettingKey): string | undefined {
    const row = this.get("SELECT value FROM settings WHERE key = ?", key);
    return row ? (JSON.parse(row.value as string) as string) : undefined;
  }

  setSetting(key: SettingKey, value: string): void {
    this.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, JSON.stringify(value));
  }

  close(): void {
    this.db.close();
  }

  private createEpisode(threadId: string, carryOver: string | null): Episode {
    const n = ((this.get("SELECT max(n) AS n FROM episodes WHERE thread_id = ?", threadId)?.n as number | null) ?? 0) + 1;
    const episode: Episode = { id: "ep_" + ulid(), threadId, n, openedAt: now(), closedAt: null, carryOver };
    this.run("INSERT INTO episodes (id, thread_id, n, opened_at, carry_over) VALUES (?, ?, ?, ?, ?)", episode.id, threadId, n, episode.openedAt, carryOver);
    return episode;
  }

  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec("BEGIN");
    this.depth = 1;
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.depth = 0;
    }
  }
}
