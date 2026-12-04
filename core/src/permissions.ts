import { resolve, sep } from "node:path";
import type { Mode, ToolKind } from "./domain.ts";

const kindByTool: Record<string, ToolKind> = {
  read: "read",
  grep: "read",
  ls: "read",
  find: "read",
  gmail_search: "read",
  gmail_read: "read",
  calendar_list: "read",
  list_bots: "read",
  list_threads: "read",
  read_thread: "read",
  search_threads: "read",
  codemode: "read",
  write: "edit",
  edit: "edit",
  gmail_label: "edit",
  gmail_draft: "edit",
  send_to_thread: "edit",
  create_thread: "edit",
  set_members: "edit",
  set_mode: "edit",
  gmail_send: "act",
  calendar_delete: "act",
  bash: "act",
  notify_user: "act",
};

const modeRank: Record<Mode, number> = { supervised: 0, auto: 1, full: 2 };

const fileTools = new Set(["read", "write", "edit", "ls", "grep", "find"]);

const systemRoots = ["/System", "/Library", "/usr", "/bin", "/sbin", "/etc", "/var", "/Applications", "/private"];

const forkBomb = /(^|[^A-Za-z0-9_:])([A-Za-z0-9_:]+)\s*\(\s*\)\s*\{\s*\2\s*\|\s*\2\s*&\s*;?\s*\}\s*;\s*\2?/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasEntries(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

export function expandTilde(raw: string, home: string): string {
  const path = raw.startsWith("@") ? raw.slice(1) : raw;
  if (path === "~") return home;
  if (path.startsWith("~/")) return home + path.slice(1);
  return path;
}

function expandShellWord(word: string, home: string): string {
  if (word === "~" || word.startsWith("~/")) return home + word.slice(1);
  if (word === "$HOME" || word.startsWith("$HOME/")) return home + word.slice(5);
  return word;
}

function trimGlob(path: string): string {
  let p = path;
  while (p.length > 1 && (p.endsWith("*") || p.endsWith("/"))) p = p.slice(0, -1);
  return p;
}

function commandSegments(command: string): string[][] {
  return command
    .split(/[;&|()\n`]/)
    .map((part) => part.replace(/["']/g, "").trim().split(/\s+/).filter((word) => word.length > 0))
    .filter((words) => words.length > 0);
}

function rmBlocked(words: string[], home: string): boolean {
  if (!words.some((w) => w.startsWith("-") && /[rR]/.test(w))) return false;
  return words.some((w) => {
    if (w.startsWith("-")) return false;
    const target = trimGlob(expandShellWord(w, home));
    return target === home || home.startsWith(target === "/" ? "/" : target + "/") || systemRoots.includes(target);
  });
}

function bashReason(command: string, home: string): string | undefined {
  if (forkBomb.test(command)) return "Fork bombs are never allowed.";
  for (const words of commandSegments(command)) {
    const head = words[0].slice(words[0].lastIndexOf("/") + 1);
    if (head === "sudo") return "sudo commands are never allowed.";
    if (head.startsWith("mkfs")) return "mkfs is never allowed.";
    if (head === "dd" && words.some((w) => w.startsWith("of=/dev/"))) return "dd cannot write to a device.";
    if (head === "rm" && rmBlocked(words, home)) return "rm cannot target /, the home folder or a system folder.";
  }
  return undefined;
}

export function toolKind(call: {
  name: string;
  input: unknown;
  readOnlyHint?: boolean;
  guests?: boolean;
}): ToolKind {
  if (call.name.startsWith("mcp__")) return call.readOnlyHint === true ? "read" : "act";
  if (call.name === "calendar_create" || call.name === "calendar_update") {
    const withGuests =
      call.guests === true ||
      (isRecord(call.input) && (hasEntries(call.input.attendees) || hasEntries(call.input.guests)));
    return withGuests ? "act" : "edit";
  }
  return kindByTool[call.name] ?? "act";
}

export function capMode(threadMode: Mode, botMaxMode?: Mode): Mode {
  if (botMaxMode === undefined) return threadMode;
  return modeRank[threadMode] <= modeRank[botMaxMode] ? threadMode : botMaxMode;
}

export function decide(input: {
  mode: Mode;
  kind: ToolKind;
  unattended: boolean;
  allowedForChat: boolean;
}): "run" | "ask" | "refuse" {
  if (input.kind === "read") return "run";
  const asks = input.mode === "supervised" || (input.mode === "auto" && input.kind === "act");
  if (!asks || input.allowedForChat) return "run";
  return input.unattended ? "refuse" : "ask";
}

export function neverAllowed(
  call: { name: string; input: unknown },
  paths: { home: string; stateDir: string; cwd: string },
): string | undefined {
  if (call.name === "bash") {
    if (!isRecord(call.input) || typeof call.input.command !== "string") return undefined;
    return bashReason(call.input.command, paths.home);
  }
  if (fileTools.has(call.name)) {
    if (!isRecord(call.input) || typeof call.input.path !== "string") return undefined;
    const abs = resolve(paths.cwd, expandTilde(call.input.path, paths.home));
    const blocked = [
      resolve(paths.home, ".ssh"),
      resolve(paths.home, "Library/Keychains"),
      resolve(paths.cwd, paths.stateDir),
    ];
    const hit = blocked.find((dir) => abs === dir || abs.startsWith(dir + sep));
    if (hit !== undefined) return `Paths inside ${hit} are never allowed.`;
  }
  return undefined;
}

export function refusedSummary(refused: { tool: string; label: string }[]): string {
  if (refused.length === 0) return "";
  const items = refused.map((r) => `${r.tool} (${r.label})`).join(", ");
  return `Refused in this run: ${items}. Run them from this thread to allow them.`;
}
