import { randomBytes } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type {
  Audience,
  Author,
  Episode,
  Message,
  MessageKind,
  Mode,
  RoutineOutcome,
  SearchHit,
  SettingKey,
  Store,
  Thread,
  ThreadKind,
} from "./domain.ts";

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

type ThreadRow = {
  id: string;
  kind: ThreadKind;
  title: string;
  audience: Audience;
  mode: Mode;
  parent_thread_id: string | null;
  routine_id: string | null;
  last_seq: number;
  last_activity_at: string;
  created_at: string;
};

type EpisodeRow = {
  id: string;
  thread_id: string;
  n: number;
  opened_at: string;
  closed_at: string | null;
  carry_over: string | null;
};

type MessageRow = {
  id: string;
  thread_id: string;
  seq: number;
  episode_id: string;
  author: string;
  kind: MessageKind;
  text: string;
  created_at: string;
};

type SearchRow = {
  message_id: string;
  thread_id: string;
  title: string;
  author: string;
  created_at: string;
  text: string;
};

const now = (): string => new Date().toISOString();

function encode(value: bigint, length: number): string {
  let out = "";
  let rest = value;
  for (let i = 0; i < length; i++) {
    out = CROCKFORD[Number(rest & 31n)] + out;
    rest >>= 5n;
  }
  return out;
}

function ulid(): string {
  return encode(BigInt(Date.now()), 10) + encode(BigInt("0x" + randomBytes(10).toString("hex")), 16);
}

function toThread(row: ThreadRow, members: string[]): Thread {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    audience: row.audience,
    mode: row.mode,
    members,
    parentThreadId: row.parent_thread_id,
    routineId: row.routine_id,
    lastSeq: row.last_seq,
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
  };
}

function toEpisode(row: EpisodeRow): Episode {
  return {
    id: row.id,
    threadId: row.thread_id,
    n: row.n,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    carryOver: row.carry_over,
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    threadId: row.thread_id,
    seq: row.seq,
    episodeId: row.episode_id,
    author: JSON.parse(row.author) as Author,
    kind: row.kind,
    text: row.text,
    createdAt: row.created_at,
  };
}

function snippet(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const found = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((at) => at >= 0);
  const at = found.length > 0 ? Math.min(...found) : 0;
  const start = Math.max(0, Math.min(at - 80, text.length - 200));
  return text.slice(start, start + 200);
}

function migrate(db: DatabaseSync): void {
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (version > MIGRATIONS.length) {
    throw new Error("store schema version " + version + " is newer than " + MIGRATIONS.length);
  }
  if (version === MIGRATIONS.length) return;
  db.exec("BEGIN");
  try {
    for (let i = version; i < MIGRATIONS.length; i++) db.exec(MIGRATIONS[i]);
    db.exec("PRAGMA user_version = " + MIGRATIONS.length);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openStore(path: string): Store {
  const db = new DatabaseSync(path);
  if (path !== ":memory:") chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA synchronous = NORMAL");
  migrate(db);
  return new SqliteStore(db);
}

class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  createThread(input: {
    id?: string;
    kind: ThreadKind;
    title: string;
    members: string[];
    audience?: Audience;
    mode?: Mode;
    parentThreadId?: string;
    routineId?: string;
  }): Thread {
    const id = input.id ?? "thr_" + ulid();
    const at = now();
    return this.tx(() => {
      if (input.routineId) this.db.prepare("INSERT OR IGNORE INTO routines (id) VALUES (?)").run(input.routineId);
      this.db
        .prepare(
          "INSERT INTO threads (id, kind, title, audience, mode, parent_thread_id, routine_id, last_seq, last_activity_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
        )
        .run(
          id,
          input.kind,
          input.title,
          input.audience ?? "private",
          input.mode ?? "full",
          input.parentThreadId ?? null,
          input.routineId ?? null,
          at,
          at,
        );
      this.insertMembers(id, input.members);
      return this.thread(id)!;
    });
  }

  thread(id: string): Thread | undefined {
    const row = this.db.prepare("SELECT * FROM threads WHERE id = ?").get(id) as ThreadRow | undefined;
    return row ? toThread(row, this.membersOf(id)) : undefined;
  }

  listThreads(filter: { query?: string; memberBot?: string } = {}): Thread[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.query) {
      where.push("instr(lower(title), lower(?)) > 0");
      params.push(filter.query);
    }
    if (filter.memberBot) {
      where.push("EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id = threads.id AND tm.bot_id = ?)");
      params.push(filter.memberBot);
    }
    const sql =
      "SELECT *, (SELECT json_group_array(bot_id ORDER BY position) FROM thread_members WHERE thread_id = threads.id) AS members FROM threads" +
      (where.length > 0 ? " WHERE " + where.join(" AND ") : "") +
      " ORDER BY last_activity_at DESC, created_at DESC";
    const rows = this.db.prepare(sql).all(...params) as (ThreadRow & { members: string })[];
    return rows.map((row) => toThread(row, JSON.parse(row.members) as string[]));
  }

  setMembers(threadId: string, members: string[]): Thread {
    return this.tx(() => {
      this.db.prepare("DELETE FROM thread_members WHERE thread_id = ?").run(threadId);
      this.insertMembers(threadId, members);
      return this.thread(threadId)!;
    });
  }

  setMode(threadId: string, mode: Mode): Thread {
    this.db.prepare("UPDATE threads SET mode = ? WHERE id = ?").run(mode, threadId);
    return this.thread(threadId)!;
  }

  setTitle(threadId: string, title: string): Thread {
    this.db.prepare("UPDATE threads SET title = ? WHERE id = ?").run(title, threadId);
    return this.thread(threadId)!;
  }

  deleteThread(threadId: string): void {
    this.db.prepare("DELETE FROM threads WHERE id = ?").run(threadId);
  }

  openEpisode(threadId: string): Episode {
    return this.tx(() => {
      const open = this.db
        .prepare("SELECT * FROM episodes WHERE thread_id = ? AND closed_at IS NULL")
        .get(threadId) as EpisodeRow | undefined;
      return open ? toEpisode(open) : this.createEpisode(threadId, null);
    });
  }

  newEpisode(threadId: string, carryOver?: string): Episode {
    return this.tx(() => {
      this.db.prepare("UPDATE episodes SET closed_at = ? WHERE thread_id = ? AND closed_at IS NULL").run(now(), threadId);
      return this.createEpisode(threadId, carryOver ? carryOver.slice(0, 600) : null);
    });
  }

  addMessage(input: { threadId: string; author: Author; text: string; kind?: MessageKind }): Message {
    return this.tx(() => {
      const at = now();
      const seq = (
        this.db
          .prepare("UPDATE threads SET last_seq = last_seq + 1, last_activity_at = ? WHERE id = ? RETURNING last_seq")
          .get(at, input.threadId) as { last_seq: number }
      ).last_seq;
      const episode = this.openEpisode(input.threadId);
      const kind = input.kind ?? "chat";
      const id = "msg_" + ulid();
      const result = this.db
        .prepare(
          "INSERT INTO messages (id, thread_id, seq, episode_id, author, kind, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(id, input.threadId, seq, episode.id, JSON.stringify(input.author), kind, input.text, at);
      if (kind === "chat" || kind === "handoff" || kind === "handoff_result") {
        this.db.prepare("INSERT INTO messages_fts (rowid, text) VALUES (?, ?)").run(result.lastInsertRowid, input.text);
      }
      return {
        id,
        threadId: input.threadId,
        seq,
        episodeId: episode.id,
        author: input.author,
        kind,
        text: input.text,
        createdAt: at,
      };
    });
  }

  history(threadId: string, page: { beforeSeq?: number; limit?: number } = {}): Message[] {
    const limit = page.limit ?? 50;
    const rows =
      page.beforeSeq === undefined
        ? this.db
            .prepare("SELECT * FROM (SELECT * FROM messages WHERE thread_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq")
            .all(threadId, limit)
        : this.db
            .prepare(
              "SELECT * FROM (SELECT * FROM messages WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?) ORDER BY seq",
            )
            .all(threadId, page.beforeSeq, limit);
    return (rows as MessageRow[]).map(toMessage);
  }

  readAround(threadId: string, at: { aroundMessageId?: string; limit?: number } = {}): Message[] {
    const limit = at.limit ?? 30;
    const target = at.aroundMessageId
      ? (this.db
          .prepare("SELECT seq FROM messages WHERE id = ? AND thread_id = ?")
          .get(at.aroundMessageId, threadId) as { seq: number } | undefined)
      : undefined;
    let rows: MessageRow[];
    if (target) {
      const newerCount = Math.floor(limit / 2);
      const older = this.db
        .prepare("SELECT * FROM messages WHERE thread_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?")
        .all(threadId, target.seq, limit - newerCount) as MessageRow[];
      const newer = this.db
        .prepare("SELECT * FROM messages WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?")
        .all(threadId, target.seq, newerCount) as MessageRow[];
      rows = [...older.reverse(), ...newer];
    } else {
      rows = this.db
        .prepare("SELECT * FROM (SELECT * FROM messages WHERE thread_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq")
        .all(threadId, limit) as MessageRow[];
    }
    const messages = rows.map(toMessage);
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
    const params: (string | number)[] = [terms.map((term) => '"' + term + '"').join(" ")];
    if (input.memberBot) {
      where.push("EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id = m.thread_id AND tm.bot_id = ?)");
      params.push(input.memberBot);
    }
    if (input.audience) {
      where.push("t.audience = ?");
      params.push(input.audience);
    }
    params.push(input.limit ?? 10);
    const sql =
      "SELECT m.id AS message_id, m.thread_id, t.title, m.author, m.created_at, m.text" +
      " FROM messages_fts" +
      " JOIN messages m ON m.rowid = messages_fts.rowid" +
      " JOIN threads t ON t.id = m.thread_id" +
      " WHERE " + where.join(" AND ") +
      " ORDER BY m.created_at DESC, m.rowid DESC" +
      " LIMIT ?";
    const rows = this.db.prepare(sql).all(...params) as SearchRow[];
    return rows.map((row) => ({
      messageId: row.message_id,
      threadId: row.thread_id,
      threadTitle: row.title,
      author: JSON.parse(row.author) as Author,
      createdAt: row.created_at,
      snippet: snippet(row.text, terms),
    }));
  }

  routineEnabled(routineId: string): boolean {
    const row = this.db.prepare("SELECT enabled FROM routines WHERE id = ?").get(routineId) as
      | { enabled: number }
      | undefined;
    return row?.enabled === 1;
  }

  setRoutineEnabled(routineId: string, enabled: boolean): void {
    this.db
      .prepare("INSERT INTO routines (id, enabled) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled")
      .run(routineId, enabled ? 1 : 0);
  }

  claimRoutineSlot(routineId: string, scheduledFor: string): boolean {
    return this.tx(() => {
      this.db.prepare("INSERT OR IGNORE INTO routines (id) VALUES (?)").run(routineId);
      const result = this.db
        .prepare("INSERT INTO routine_runs (routine_id, scheduled_for) VALUES (?, ?) ON CONFLICT DO NOTHING")
        .run(routineId, scheduledFor);
      return Number(result.changes) > 0;
    });
  }

  finishRoutineSlot(routineId: string, scheduledFor: string, outcome: RoutineOutcome): void {
    this.db
      .prepare("UPDATE routine_runs SET outcome = ? WHERE routine_id = ? AND scheduled_for = ?")
      .run(outcome, routineId, scheduledFor);
  }

  lastRoutineSlot(routineId: string): string | undefined {
    const row = this.db
      .prepare("SELECT max(scheduled_for) AS scheduled_for FROM routine_runs WHERE routine_id = ?")
      .get(routineId) as { scheduled_for: string | null };
    return row.scheduled_for ?? undefined;
  }

  getSetting(key: SettingKey): string | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as string) : undefined;
  }

  setSetting(key: SettingKey, value: string): void {
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(key, JSON.stringify(value));
  }

  close(): void {
    this.db.close();
  }

  private membersOf(threadId: string): string[] {
    return this.db
      .prepare("SELECT bot_id FROM thread_members WHERE thread_id = ? ORDER BY position")
      .all(threadId)
      .map((row) => (row as { bot_id: string }).bot_id);
  }

  private insertMembers(threadId: string, members: string[]): void {
    const statement = this.db.prepare("INSERT INTO thread_members (thread_id, bot_id, position) VALUES (?, ?, ?)");
    members.forEach((botId, position) => statement.run(threadId, botId, position));
  }

  private createEpisode(threadId: string, carryOver: string | null): Episode {
    const max = this.db.prepare("SELECT max(n) AS n FROM episodes WHERE thread_id = ?").get(threadId) as {
      n: number | null;
    };
    const row: EpisodeRow = {
      id: "ep_" + ulid(),
      thread_id: threadId,
      n: (max.n ?? 0) + 1,
      opened_at: now(),
      closed_at: null,
      carry_over: carryOver,
    };
    this.db
      .prepare("INSERT INTO episodes (id, thread_id, n, opened_at, closed_at, carry_over) VALUES (?, ?, ?, ?, ?, ?)")
      .run(row.id, row.thread_id, row.n, row.opened_at, row.closed_at, row.carry_over);
    return toEpisode(row);
  }

  private tx<T>(fn: () => T): T {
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
