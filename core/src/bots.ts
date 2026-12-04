import { readFileSync } from "node:fs";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Mode } from "./domain.ts";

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
  maxMode?: Mode;
};

export function loadBot(path: string): Bot {
  const { frontmatter, body } = parseFrontmatter<{
    name?: string;
    description?: string;
    model?: string;
    hato?: { tools?: string[]; mcp?: Record<string, string[]>; model?: string; max_mode?: Mode };
  }>(readFileSync(path, "utf8"));
  if (!frontmatter.name) throw new Error(`bot file ${path}: frontmatter missing name`);
  // A file with no hato: key takes defaults: pi's built-in tools, no MCP,
  // the core default model. "inherit" means the same as no model at all.
  const maxMode = frontmatter.hato?.max_mode;
  if (maxMode !== undefined && maxMode !== "supervised" && maxMode !== "auto" && maxMode !== "full") {
    throw new Error(`bot file ${path}: hato.max_mode: expected supervised, auto or full`);
  }
  const model = frontmatter.hato?.model
    ?? (frontmatter.model && frontmatter.model !== "inherit" ? frontmatter.model : undefined);
  return {
    id: frontmatter.name,
    description: frontmatter.description ?? "",
    tools: frontmatter.hato?.tools,
    mcp: frontmatter.hato?.mcp ?? {},
    instructions: body.trim(),
    model,
    maxMode,
  };
}
