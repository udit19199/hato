import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Mode, RoutineOutcome, Store } from "./domain.ts";

export type Schedule =
  | { kind: "cron"; cron: string; tz: string }
  | { kind: "every"; minutes: number }
  | { kind: "at"; at: string }
  | { kind: "mail"; query: string };

export type Routine = {
  id: string;
  description: string;
  bots: string[];
  lead: string;
  schedule: Schedule;
  mode: Mode;
  catchUpHours: number;
  notify: "none" | "imessage";
  prompt: string;
};

type Fail = (field: string, message: string) => never;

type RawFrontmatter = {
  name?: unknown;
  description?: unknown;
  hato?: unknown;
};

const DAY = 86_400_000;
const MAX_TIMER = 2_147_483_647;
const MAX_DAYS = 366 * 8;

type Zoned = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

type Cron = {
  minutes: number[];
  hours: number[];
  doms: number[];
  months: number[];
  dows: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
};

const formatters = new Map<string, Intl.DateTimeFormat>();
const crons = new Map<string, Cron>();

function formatter(tz: string): Intl.DateTimeFormat {
  let value = formatters.get(tz);
  if (!value) {
    value = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, value);
  }
  return value;
}

function zoned(ts: number, tz: string): Zoned {
  const fields: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(ts)) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return {
    year: fields.year,
    month: fields.month,
    day: fields.day,
    hour: fields.hour,
    minute: fields.minute,
    second: fields.second,
  };
}

function offsetAt(ts: number, tz: string): number {
  const value = zoned(ts, tz);
  return Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute, value.second) - ts;
}

function instantFor(year: number, month: number, day: number, hour: number, minute: number, tz: string): number | undefined {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let best: number | undefined;
  for (const probe of [wall - DAY, wall, wall + DAY]) {
    const ts = wall - offsetAt(probe, tz);
    const value = zoned(ts, tz);
    if (
      value.year !== year ||
      value.month !== month ||
      value.day !== day ||
      value.hour !== hour ||
      value.minute !== minute
    ) {
      continue;
    }
    if (best === undefined || ts < best) best = ts;
  }
  return best;
}

function cronField(text: string, min: number, max: number, name: string): number[] {
  const values = new Set<number>();
  for (const item of text.split(",")) {
    const pieces = item.split("/");
    if (pieces.length > 2) throw new Error(`${name}: expected a value, range or step`);
    const [base, stepText] = pieces;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`${name}: bad step "${stepText}"`);
    let start: number;
    let end: number;
    if (base === "*") {
      start = min;
      end = max;
    } else if (base.includes("-")) {
      const [from, to, rest] = base.split("-");
      if (rest !== undefined) throw new Error(`${name}: bad range "${base}"`);
      start = Number(from);
      end = Number(to);
    } else {
      start = Number(base);
      end = stepText === undefined ? start : max;
    }
    if (
      base === "" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < min ||
      end > max ||
      start > end
    ) {
      throw new Error(`${name}: bad value "${base}"`);
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function parseCron(text: string): Cron {
  const cached = crons.get(text);
  if (cached) return cached;
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("expected 5 fields");
  const cron: Cron = {
    minutes: cronField(parts[0], 0, 59, "minute"),
    hours: cronField(parts[1], 0, 23, "hour"),
    doms: cronField(parts[2], 1, 31, "day-of-month"),
    months: cronField(parts[3], 1, 12, "month"),
    dows: [...new Set(cronField(parts[4], 0, 7, "day-of-week").map((day) => (day === 7 ? 0 : day)))].sort((a, b) => a - b),
    domRestricted: parts[2] !== "*",
    dowRestricted: parts[4] !== "*",
  };
  crons.set(text, cron);
  return cron;
}

function dayMatches(cron: Cron, day: Date): boolean {
  if (!cron.months.includes(day.getUTCMonth() + 1)) return false;
  const dom = cron.doms.includes(day.getUTCDate());
  const dow = cron.dows.includes(day.getUTCDay());
  if (cron.domRestricted && cron.dowRestricted) return dom || dow;
  if (cron.domRestricted) return dom;
  if (cron.dowRestricted) return dow;
  return true;
}

function nextCron(cron: Cron, after: number, tz: string): number | undefined {
  const local = zoned(after, tz);
  const first = Date.UTC(local.year, local.month - 1, local.day);
  for (let index = 0; index <= MAX_DAYS; index++) {
    const day = new Date(first + index * DAY);
    if (!dayMatches(cron, day)) continue;
    const year = day.getUTCFullYear();
    const month = day.getUTCMonth() + 1;
    const dom = day.getUTCDate();
    const startHour = index === 0 ? local.hour : 0;
    const startMinute = index === 0 ? local.minute : 0;
    for (const hour of cron.hours) {
      if (hour < startHour) continue;
      for (const minute of cron.minutes) {
        if (hour === startHour && minute < startMinute) continue;
        const ts = instantFor(year, month, dom, hour, minute, tz);
        if (ts !== undefined && ts > after) return ts;
      }
    }
  }
  return undefined;
}

function prevCron(cron: Cron, before: number, tz: string): number | undefined {
  const local = zoned(before, tz);
  const first = Date.UTC(local.year, local.month - 1, local.day);
  for (let index = 0; index <= MAX_DAYS; index++) {
    const day = new Date(first - index * DAY);
    if (!dayMatches(cron, day)) continue;
    const year = day.getUTCFullYear();
    const month = day.getUTCMonth() + 1;
    const dom = day.getUTCDate();
    const startHour = index === 0 ? local.hour : 23;
    const startMinute = index === 0 ? local.minute : 59;
    for (let hi = cron.hours.length - 1; hi >= 0; hi--) {
      const hour = cron.hours[hi];
      if (hour > startHour) continue;
      for (let mi = cron.minutes.length - 1; mi >= 0; mi--) {
        const minute = cron.minutes[mi];
        if (hour === startHour && minute > startMinute) continue;
        const ts = instantFor(year, month, dom, hour, minute, tz);
        if (ts !== undefined && ts < before) return ts;
      }
    }
  }
  return undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function needString(value: unknown, field: string, fail: Fail): string {
  if (typeof value !== "string" || value === "") fail(field, "expected a string");
  return value;
}

function loadSchedule(raw: unknown, fail: Fail): Schedule {
  if (typeof raw !== "object" || raw === null) fail("hato.schedule", "missing");
  const schedule = raw as Record<string, unknown>;
  const count = ["cron", "every_minutes", "at", "mail"].filter((key) => schedule[key] !== undefined).length;
  if (count !== 1) fail("hato.schedule", "expected exactly one of cron, every_minutes, at, mail");
  if (schedule.cron !== undefined) {
    const cron = needString(schedule.cron, "hato.schedule.cron", fail);
    try {
      parseCron(cron);
    } catch (error) {
      fail("hato.schedule.cron", messageOf(error));
    }
    const tz = needString(schedule.tz, "hato.schedule.tz", fail);
    try {
      formatter(tz);
    } catch {
      fail("hato.schedule.tz", `unknown time zone "${tz}"`);
    }
    return { kind: "cron", cron, tz };
  }
  if (schedule.every_minutes !== undefined) {
    const minutes = schedule.every_minutes;
    if (typeof minutes !== "number" || !Number.isInteger(minutes)) {
      fail("hato.schedule.every_minutes", "expected an integer");
    }
    if (minutes < 15) fail("hato.schedule.every_minutes", "minimum is 15");
    return { kind: "every", minutes };
  }
  if (schedule.at !== undefined) {
    const at = needString(schedule.at, "hato.schedule.at", fail);
    if (Number.isNaN(Date.parse(at)) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(at)) {
      fail("hato.schedule.at", "expected an ISO 8601 date with an offset");
    }
    return { kind: "at", at };
  }
  const mail = schedule.mail;
  if (typeof mail !== "object" || mail === null) fail("hato.schedule.mail", "missing");
  const query = (mail as Record<string, unknown>).query;
  return { kind: "mail", query: needString(query, "hato.schedule.mail.query", fail) };
}

export function loadRoutine(path: string): Routine {
  const fail: Fail = (field, message) => {
    throw new Error(`routine ${path}: ${field}: ${message}`);
  };
  const { frontmatter, body } = parseFrontmatter<RawFrontmatter>(readFileSync(path, "utf8"));
  const id = basename(path).replace(/\.md$/, "");
  const name = frontmatter.name;
  if (typeof name !== "string" || name === "") fail("name", "missing");
  if (name !== id) fail("name", `must equal ${id}`);
  const description = frontmatter.description;
  if (typeof description !== "string" || description === "") fail("description", "missing");
  const hato = frontmatter.hato;
  if (typeof hato !== "object" || hato === null) fail("hato", "missing");
  const fields = hato as Record<string, unknown>;
  if (fields.version !== 1) fail("hato.version", "expected 1");
  const bots = fields.bots;
  if (!Array.isArray(bots) || bots.length === 0 || bots.some((bot) => typeof bot !== "string" || bot === "")) {
    fail("hato.bots", "expected a non-empty list of bot ids");
  }
  const botIds = bots as string[];
  const rawLead = fields.lead;
  let lead: string;
  if (rawLead === undefined) lead = botIds[0];
  else if (typeof rawLead !== "string" || !botIds.includes(rawLead)) fail("hato.lead", "must be one of hato.bots");
  else lead = rawLead;
  const rawMode = fields.mode;
  const mode: Mode =
    rawMode === undefined
      ? "auto"
      : rawMode === "supervised" || rawMode === "auto" || rawMode === "full"
        ? rawMode
        : fail("hato.mode", "expected supervised, auto or full");
  const rawCatchUp = fields.catch_up_hours;
  let catchUpHours = 6;
  if (rawCatchUp !== undefined) {
    if (typeof rawCatchUp !== "number" || !Number.isFinite(rawCatchUp) || rawCatchUp < 0) {
      fail("hato.catch_up_hours", "expected a non-negative number");
    }
    catchUpHours = rawCatchUp;
  }
  const rawNotify = fields.notify;
  const notify: "none" | "imessage" =
    rawNotify === undefined
      ? "none"
      : rawNotify === "none" || rawNotify === "imessage"
        ? rawNotify
        : fail("hato.notify", 'expected "none" or "imessage"');
  return {
    id,
    description,
    bots: botIds,
    lead,
    schedule: loadSchedule(fields.schedule, fail),
    mode,
    catchUpHours,
    notify,
    prompt: body.trim(),
  };
}

export function loadRoutines(dir: string): { routines: Routine[]; errors: string[] } {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".md")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { routines: [], errors: [] };
    throw error;
  }
  const routines: Routine[] = [];
  const errors: string[] = [];
  for (const name of names) {
    try {
      routines.push(loadRoutine(join(dir, name)));
    } catch (error) {
      errors.push(messageOf(error));
    }
  }
  return { routines, errors };
}

export function nextFire(schedule: Schedule, after: Date, enabledAt: Date): Date | undefined {
  if (schedule.kind === "cron") {
    const ts = nextCron(parseCron(schedule.cron), after.getTime(), schedule.tz);
    return ts === undefined ? undefined : new Date(ts);
  }
  if (schedule.kind === "every") {
    const step = schedule.minutes * 60_000;
    const k = Math.max(0, Math.floor((after.getTime() - enabledAt.getTime()) / step) + 1);
    return new Date(enabledAt.getTime() + k * step);
  }
  if (schedule.kind === "at") {
    const ts = Date.parse(schedule.at);
    return ts > after.getTime() ? new Date(ts) : undefined;
  }
  return undefined;
}

export function missedSlots(schedule: Schedule, lastRun: Date, now: Date, enabledAt: Date): Date[] {
  if (schedule.kind === "mail") return [];
  if (schedule.kind === "at") {
    const ts = Date.parse(schedule.at);
    return ts > lastRun.getTime() && ts <= now.getTime() ? [new Date(ts)] : [];
  }
  if (schedule.kind === "every") {
    const step = schedule.minutes * 60_000;
    const start = enabledAt.getTime();
    const firstK = Math.max(0, Math.floor((lastRun.getTime() - start) / step) + 1);
    const lastK = Math.floor((now.getTime() - start) / step);
    if (lastK < firstK) return [];
    const slots: Date[] = [];
    for (let k = Math.max(firstK, lastK - 99); k <= lastK; k++) slots.push(new Date(start + k * step));
    return slots;
  }
  const cron = parseCron(schedule.cron);
  const slots: Date[] = [];
  let cursor = now.getTime() + 1;
  while (slots.length < 100) {
    const ts = prevCron(cron, cursor, schedule.tz);
    if (ts === undefined || ts <= lastRun.getTime()) break;
    slots.push(new Date(ts));
    cursor = ts;
  }
  return slots.reverse();
}

type Timer = { cancel(): void };

type SchedulerOptions = {
  store: Store;
  fire: (routine: Routine, scheduledFor: Date) => Promise<"ran" | "failed">;
  now?: () => Date;
  setTimer?: (fn: () => void, ms: number) => Timer;
};

export class Scheduler {
  private readonly store: Store;
  private readonly fire: (routine: Routine, scheduledFor: Date) => Promise<"ran" | "failed">;
  private readonly now: () => Date;
  private readonly setTimer: (fn: () => void, ms: number) => Timer;
  private routines: Routine[] = [];
  private due = new Map<string, Date>();
  private timer: Timer | undefined;
  private started = false;
  private stopped = false;
  private readonly running = new Map<string, Promise<void>>();
  private readonly firstSeen = new Map<string, Date>();

  constructor(options: SchedulerOptions) {
    this.store = options.store;
    this.fire = options.fire;
    this.now = options.now ?? (() => new Date());
    this.setTimer =
      options.setTimer ??
      ((fn, ms) => {
        const timer = setTimeout(fn, ms);
        return { cancel: () => clearTimeout(timer) };
      });
  }

  setRoutines(routines: Routine[]): void {
    this.routines = routines;
    this.arm();
  }

  start(): void {
    this.started = true;
    this.catchUp();
    this.arm();
  }

  wake(): void {
    this.catchUp();
    this.arm();
  }

  stop(): void {
    this.stopped = true;
    this.timer?.cancel();
    this.timer = undefined;
  }

  private arm(): void {
    if (!this.started || this.stopped) return;
    this.timer?.cancel();
    this.timer = undefined;
    this.due.clear();
    const now = this.now();
    let earliest: number | undefined;
    for (const routine of this.routines) {
      if (!this.store.routineEnabled(routine.id)) continue;
      const at = nextFire(routine.schedule, now, this.enabledAt(routine.id, now));
      if (!at) continue;
      this.due.set(routine.id, at);
      if (earliest === undefined || at.getTime() < earliest) earliest = at.getTime();
    }
    if (earliest === undefined) return;
    const ms = Math.min(Math.max(0, earliest - now.getTime()), MAX_TIMER);
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      this.tick();
    }, ms);
  }

  private tick(): void {
    const now = this.now();
    const due = [...this.due];
    this.due.clear();
    for (const [id, at] of due) {
      if (at.getTime() > now.getTime()) continue;
      const routine = this.routines.find((item) => item.id === id);
      if (!routine || !this.store.routineEnabled(id)) continue;
      if (this.store.lastRoutineSlot(id) !== undefined) continue;
      if (now.getTime() - at.getTime() <= routine.catchUpHours * 3_600_000) void this.runSlot(routine, at);
      else this.miss(routine, at);
    }
    this.catchUp();
    this.arm();
  }

  private enabledAt(id: string, now: Date): Date {
    const last = this.store.lastRoutineSlot(id);
    if (last) return new Date(last);
    const seen = this.firstSeen.get(id) ?? now;
    this.firstSeen.set(id, seen);
    return seen;
  }

  private catchUp(): void {
    const now = this.now();
    for (const routine of this.routines) {
      if (!this.store.routineEnabled(routine.id)) continue;
      const last = this.store.lastRoutineSlot(routine.id);
      if (!last) continue;
      const lastRun = new Date(last);
      const slots = missedSlots(routine.schedule, lastRun, now, lastRun);
      if (slots.length === 0) continue;
      const newest = slots[slots.length - 1];
      for (const slot of slots.slice(0, -1)) this.miss(routine, slot);
      if (now.getTime() - newest.getTime() <= routine.catchUpHours * 3_600_000) void this.runSlot(routine, newest);
      else this.miss(routine, newest);
    }
  }

  private miss(routine: Routine, slot: Date): void {
    const scheduledFor = slot.toISOString();
    if (this.store.claimRoutineSlot(routine.id, scheduledFor)) {
      this.store.finishRoutineSlot(routine.id, scheduledFor, "missed");
    }
  }

  private runSlot(routine: Routine, slot: Date): Promise<void> {
    const scheduledFor = slot.toISOString();
    if (!this.store.claimRoutineSlot(routine.id, scheduledFor)) return Promise.resolve();
    if (this.running.has(routine.id)) {
      this.store.finishRoutineSlot(routine.id, scheduledFor, "skipped_overlap");
      this.arm();
      return Promise.resolve();
    }
    const task = this.execute(routine, slot, scheduledFor);
    this.running.set(routine.id, task);
    this.arm();
    return task;
  }

  private async execute(routine: Routine, slot: Date, scheduledFor: string): Promise<void> {
    try {
      let outcome: RoutineOutcome = "failed";
      try {
        outcome = await this.fire(routine, slot);
      } catch {
        outcome = "failed";
      }
      this.store.finishRoutineSlot(routine.id, scheduledFor, outcome);
      if (routine.schedule.kind === "at") this.store.setRoutineEnabled(routine.id, false);
    } finally {
      this.running.delete(routine.id);
      this.arm();
    }
  }
}
