import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Mode } from "./domain.ts";

export type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

const THINKING: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh"];
const MODES: readonly string[] = ["supervised", "auto", "full"];
const BODY_CAP = 8192;

export type Bot = {
  id: string;
  description: string;
  // undefined means pi's default built-in tools (what a pi CLI session gets);
  // an empty list means no built-in tools at all.
  tools?: string[];
  // MCP server name -> the tool names of that server the bot may use; every
  // other tool of the server stays hidden.
  mcp: Record<string, string[]>;
  instructions: string;
  // "provider/id" overriding the core default model for this bot's sessions.
  model?: string;
  // Absolute skill paths loaded for this bot's sessions.
  skills?: string[];
  // Skill folder names from the bot file, resolved against the workspace.
  skillNames?: string[];
  maxMode?: Mode;
  thinking?: Thinking;
  mentions?: string[];
};

type Hato = {
  tools?: unknown;
  mcp?: unknown;
  model?: unknown;
  max_mode?: unknown;
  thinking?: unknown;
  skills?: unknown;
  mentions?: unknown;
};

function strings(value: unknown, field: string, fail: (field: string, message: string) => never): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item === "")) {
    fail(field, "expected a list of names");
  }
  return value as string[];
}

export function loadBot(path: string): Bot {
  const fail = (field: string, message: string): never => {
    throw new Error(`bot file ${path}: ${field}: ${message}`);
  };
  const { frontmatter, body } = parseFrontmatter<{ name?: unknown; description?: unknown; model?: unknown; hato?: Hato }>(
    readFileSync(path, "utf8"),
  );
  const name = frontmatter.name;
  if (typeof name !== "string" || name === "") fail("name", "missing");
  if (name !== basename(path).replace(/\.md$/, "")) fail("name", "must equal the file name");
  const hato = frontmatter.hato ?? {};
  if (typeof hato !== "object" || Array.isArray(hato)) fail("hato", "expected a map");
  const instructions = body.trim();
  if (Buffer.byteLength(instructions) > BODY_CAP) fail("body", "longer than 8 KB; move detail into a skill");
  if (hato.max_mode !== undefined && !MODES.includes(hato.max_mode as string)) {
    fail("hato.max_mode", "expected supervised, auto or full");
  }
  if (hato.thinking !== undefined && !THINKING.includes(hato.thinking as string)) {
    fail("hato.thinking", `expected one of ${THINKING.join(", ")}`);
  }
  const mcp = hato.mcp ?? {};
  if (
    typeof mcp !== "object" ||
    mcp === null ||
    Array.isArray(mcp) ||
    Object.values(mcp).some((tools) => !Array.isArray(tools) || tools.some((tool) => typeof tool !== "string"))
  ) {
    fail("hato.mcp", "expected a map of server name to tool names");
  }
  if (hato.model !== undefined && (typeof hato.model !== "string" || !hato.model.includes("/"))) {
    fail("hato.model", 'expected "provider/model"');
  }
  const skillNames = strings(hato.skills, "hato.skills", fail);
  if (skillNames?.some((skill) => !/^[\w.-]+$/.test(skill) || skill.startsWith("."))) fail("hato.skills", "expected skill folder names");
  // A file with no hato: key takes defaults: pi's built-in tools, no MCP,
  // the core default model. "inherit" means the same as no model at all.
  const model =
    (hato.model as string | undefined) ??
    (typeof frontmatter.model === "string" && frontmatter.model !== "inherit" && frontmatter.model.includes("/")
      ? frontmatter.model
      : undefined);
  return {
    id: name as string,
    description: typeof frontmatter.description === "string" ? frontmatter.description : "",
    tools: strings(hato.tools, "hato.tools", fail),
    mcp: mcp as Record<string, string[]>,
    instructions,
    model,
    skillNames,
    maxMode: hato.max_mode as Mode | undefined,
    thinking: hato.thinking as Thinking | undefined,
    mentions: strings(hato.mentions, "hato.mentions", fail)?.map((mention) => mention.toLowerCase()),
  };
}
