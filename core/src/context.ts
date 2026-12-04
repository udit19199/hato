import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Thread } from "./domain.ts";

const MEMORY_CAP = 4096;
const STATE_CAP = 2048;
const TOTAL_CAP = 3000 * 4;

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

const bytes = (text: string) => Buffer.byteLength(text);

function cutToBytes(text: string, max: number): string {
  if (bytes(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    used += bytes(ch);
    if (used > max) break;
    out += ch;
  }
  return out;
}

function readCapped(path: string, cap: number): { text: string; cut: boolean } {
  let full = "";
  try {
    full = readFileSync(path, "utf8").trimEnd();
  } catch {}
  const text = cutToBytes(full, cap);
  return { text, cut: text.length < full.length };
}

function nowText(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("hour")}:${get("minute")} ${get("timeZoneName")}`;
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
  const { thread, memoryDir } = input;
  const notes: string[] = [];
  const shared = thread.audience === "shared";
  const cutLine = `[MEMORY.md was cut here; grep in ${memoryDir} reaches the rest.]`;
  const memory = shared ? { text: "", cut: false } : readCapped(join(memoryDir, "MEMORY.md"), MEMORY_CAP);
  const state = shared ? { text: "", cut: false } : readCapped(input.stateFile, STATE_CAP);
  if (state.cut) notes.push(`[The state file is over 2 KB; the end was cut.]`);

  const rest: Record<string, string> = {};
  if (state.text !== "") rest.state = state.text;
  const members = thread.members.map((m, i) => (i === 0 ? `${m} (lead)` : m)).join(", ");
  rest.thread = `${thread.kind} "${thread.title}" · members: ${members} · ${thread.audience} · now ${nowText(input.now, input.timeZone)}`;
  const carry = input.carryOver?.trim() ?? "";
  if (carry !== "") rest.carry_over = carry;

  let text = memory.text;
  const restBytes = Object.values(rest).reduce((n, s) => n + bytes(s), 0);
  const withNote = (cut: boolean) => (cut ? `${text}\n${cutLine}` : text);
  let cut = memory.cut;
  if (text !== "" && restBytes + bytes(withNote(cut)) > TOTAL_CAP) {
    cut = true;
    text = cutToBytes(text, Math.max(0, TOTAL_CAP - restBytes - bytes(`\n${cutLine}`)));
  }
  if (cut) notes.unshift(cutLine);
  return { sections: text !== "" ? { memory: withNote(cut), ...rest } : rest, notes };
}

function inside(target: string, parent: string): boolean {
  const rel = relative(parent, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function pathIsPrivate(path: string, paths: { memoryDir: string; stateDir: string }, cwd = process.cwd()): boolean {
  const target = resolve(cwd, path);
  return inside(target, resolve(cwd, paths.memoryDir)) || inside(target, resolve(cwd, paths.stateDir));
}
