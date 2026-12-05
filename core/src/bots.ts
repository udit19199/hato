import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Mode } from "./domain.ts";

type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

const THINKING: readonly unknown[] = ["off", "minimal", "low", "medium", "high", "xhigh"];
const MODES: readonly unknown[] = ["supervised", "auto", "full"];
const BODY_CAP = 8192;

export type Bot = {
  id: string;
  description: string;
  // undefined means pi's default built-in tools; an empty list means none.
  tools?: string[];
  // MCP server name -> the only tools of that server the bot may use.
  mcp: Record<string, string[]>;
  instructions: string;
  model?: string;
  skills?: string[];
  skillNames?: string[];
  maxMode?: Mode;
  thinking?: Thinking;
  mentions?: string[];
};

type Hato = { tools?: unknown; mcp?: unknown; model?: unknown; max_mode?: unknown; thinking?: unknown; skills?: unknown; mentions?: unknown };

export function loadBot(path: string): Bot {
  const fail = (field: string, message: string): never => {
    throw new Error(`bot file ${path}: ${field}: ${message}`);
  };
  const strings = (value: unknown, field: string): string[] | undefined => {
    if (value !== undefined && (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === ""))) fail(field, "expected a list of names");
    return value as string[] | undefined;
  };
  const { frontmatter, body } = parseFrontmatter<{ name?: unknown; description?: unknown; model?: unknown; hato?: Hato }>(readFileSync(path, "utf8"));
  const { name, description } = frontmatter;
  const hato = frontmatter.hato ?? {};
  if (typeof name !== "string" || name === "") fail("name", "missing");
  if (name !== basename(path).replace(/\.md$/, "")) fail("name", "must equal the file name");
  if (typeof hato !== "object" || Array.isArray(hato)) fail("hato", "expected a map");
  const instructions = body.trim();
  if (Buffer.byteLength(instructions) > BODY_CAP) fail("body", "longer than 8 KB; move detail into a skill");
  if (hato.max_mode !== undefined && !MODES.includes(hato.max_mode)) fail("hato.max_mode", "expected supervised, auto or full");
  if (hato.thinking !== undefined && !THINKING.includes(hato.thinking)) fail("hato.thinking", `expected one of ${THINKING.join(", ")}`);
  const mcp = hato.mcp ?? {};
  if (typeof mcp !== "object" || mcp === null || Array.isArray(mcp) || Object.values(mcp).some((tools) => !Array.isArray(tools) || tools.some((tool) => typeof tool !== "string"))) {
    fail("hato.mcp", "expected a map of server name to tool names");
  }
  if (hato.model !== undefined && (typeof hato.model !== "string" || !hato.model.includes("/"))) fail("hato.model", 'expected "provider/model"');
  const skillNames = strings(hato.skills, "hato.skills");
  if (skillNames?.some((skill) => !/^[\w.-]+$/.test(skill) || skill.startsWith("."))) fail("hato.skills", "expected skill folder names");
  const common = typeof frontmatter.model === "string" && frontmatter.model !== "inherit" && frontmatter.model.includes("/") ? frontmatter.model : undefined;
  return {
    id: name as string,
    description: typeof description === "string" ? description : "",
    tools: strings(hato.tools, "hato.tools"),
    mcp: mcp as Record<string, string[]>,
    instructions,
    model: (hato.model as string | undefined) ?? common,
    skillNames,
    maxMode: hato.max_mode as Mode | undefined,
    thinking: hato.thinking as Thinking | undefined,
    mentions: strings(hato.mentions, "hato.mentions")?.map((mention) => mention.toLowerCase()),
  };
}
