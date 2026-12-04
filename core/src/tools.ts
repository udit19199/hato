import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type Draft = { to: string; channel: "email" | "linkedin"; role_url: string; text: string };

export type ToolHost = {
  sendHandoff: (to: string, text: string) => string | undefined;
  saveDraft: (draft: Draft) => number;
};

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], details: {}, isError });

export function createTools(toolNames: string[], host: ToolHost): ToolDefinition[] {
  const all: Record<string, ToolDefinition> = {
    message_bot: defineTool({
      name: "message_bot",
      label: "message bot",
      description: "Hand off work to another bot. Returns at once; the other bot answers in this thread.",
      parameters: Type.Object({ to: Type.String(), text: Type.String() }),
      execute: async (_id, params) => {
        const error = host.sendHandoff(params.to, params.text);
        return error ? text(error, true) : text(`Sent to ${params.to}.`);
      },
    }),
    save_draft: defineTool({
      name: "save_draft",
      label: "save draft",
      description: "Save an outreach draft for the user to review. Never sends anything.",
      parameters: Type.Object({
        to: Type.String(),
        channel: Type.Union([Type.Literal("email"), Type.Literal("linkedin")]),
        role_url: Type.String(),
        text: Type.String(),
      }),
      execute: async (_id, { to, channel, role_url, text: body }) => text(`Saved draft ${host.saveDraft({ to, channel, role_url, text: body })}.`),
    }),
  };
  return toolNames.flatMap((name) => all[name] ?? []);
}
