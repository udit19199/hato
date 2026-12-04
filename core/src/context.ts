import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Thread } from "./domain.ts";

const MEMORY_CAP = 4096;
const STATE_CAP = 2048;
const TOTAL_CAP = 3000 * 4;

type Paths = { memoryDir: string; stateDir: string };

export const HATO_RULES = `<hato_rules>
Search memory in {memory_dir} before you ask the user.
Save a fact only if it will still be true and useful in a month.
Write one fact per one-line bullet and end it with [source: hato:<thread id>; added: YYYY-MM-DD].
Edit the existing bullet instead of adding a second one.
Never store secrets.
Day-to-day open work goes in the state file at {state_file}, not in memory.
Remove a state item when it is done.
</hato_rules>`;

export function hatoRules(paths: { memoryDir: string; stateFile: string }): string {
  return HATO_RULES.replaceAll("{memory_dir}", paths.memoryDir).replaceAll("{state_file}", paths.stateFile);
}

function bytes(text: string): number {
  return Buffer.byteLength(text);
}

function cutToBytes(text: string, max: number): string {
  if (bytes(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const size = bytes(ch);
    if (used + size > max) break;
    out += ch;
    used += size;
  }
  return out;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function nowText(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("hour")}:${get("minute")} ${get("timeZoneName")}`;
}

function threadLine(thread: Thread, now: Date, timeZone: string): string {
  const members = thread.members.map((m, i) => (i === 0 ? `${m} (lead)` : m)).join(", ");
  return `${thread.kind} "${thread.title}" · members: ${members} · ${thread.audience} · now ${nowText(now, timeZone)}`;
}

function wrap(tag: string, body: string, note: string | null): string {
  return `<${tag}>\n${body}${note === null ? "" : "\n" + note}\n</${tag}>`;
}

export function contextSections(input: {
  memoryDir: string;
  stateFile: string;
  thread: Thread;
  botId: string;
  now: Date;
  timeZone: string;
  carryOver?: string;
}): { sections: Record<string, string>; notes: string[] } {
  const notes: string[] = [];
  const shared = input.thread.audience === "shared";
  const cutLine = `[MEMORY.md was cut here; grep in ${input.memoryDir} reaches the rest.]`;

  let memory = "";
  let memoryNote: string | null = null;
  if (!shared) {
    const text = readText(join(input.memoryDir, "MEMORY.md"));
    if (text !== null) {
      const full = text.trimEnd();
      memory = cutToBytes(full, MEMORY_CAP);
      if (bytes(memory) < bytes(full)) {
        memoryNote = cutLine;
        notes.push(cutLine);
      }
    }
  }

  let state = "";
  if (!shared) {
    const text = readText(input.stateFile);
    if (text !== null) {
      const full = text.trimEnd();
      state = cutToBytes(full, STATE_CAP);
      if (bytes(state) < bytes(full)) notes.push(`[The state file is over 2 KB; the end was cut.]`);
    }
  }

  const rest: Record<string, string> = {};
  if (state !== "") rest.state = wrap("state", state, null);
  rest.thread = `<thread>${threadLine(input.thread, input.now, input.timeZone)}</thread>`;
  const carry = input.carryOver?.trim() ?? "";
  if (carry !== "") rest.carry_over = wrap("carry_over", carry, null);

  const restBytes = Object.values(rest).reduce((n, s) => n + bytes(s), 0);
  if (memory !== "" && restBytes + bytes(wrap("memory", memory, memoryNote)) > TOTAL_CAP) {
    memoryNote = cutLine;
    if (!notes.includes(cutLine)) notes.push(cutLine);
    const overhead = bytes(wrap("memory", "", cutLine));
    memory = cutToBytes(memory, Math.max(0, TOTAL_CAP - restBytes - overhead));
  }

  const sections: Record<string, string> = {};
  if (memory !== "") sections.memory = wrap("memory", memory, memoryNote);
  Object.assign(sections, rest);
  return { sections, notes };
}

function inside(target: string, parent: string): boolean {
  const rel = relative(parent, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function pathIsPrivate(path: string, paths: Paths, cwd = process.cwd()): boolean {
  const target = resolve(cwd, path);
  return inside(target, resolve(cwd, paths.memoryDir)) || inside(target, resolve(cwd, paths.stateDir));
}
