import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export type CalendarRequest = {
  action: "list" | "get" | "create" | "update" | "delete";
  id?: string;
  from?: string;
  to?: string;
  summary?: string;
  start?: string;
  end?: string;
  notes?: string;
  location?: string;
};

const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 1) }], details: {} });

const dateHelp = 'ISO 8601 with offset like "2026-11-05T15:00:00+05:30", or "YYYY-MM-DD" for all-day';
const endHelp = `${dateHelp}; all-day end is exclusive`;
const eventFields = {
  summary: Type.Optional(Type.String()),
  start: Type.Optional(Type.String({ description: dateHelp })),
  end: Type.Optional(Type.String({ description: endHelp })),
  notes: Type.Optional(Type.String()),
  location: Type.Optional(Type.String()),
};

export function calendarTools(deps: { request: (request: CalendarRequest) => Promise<unknown> }): ToolDefinition[] {
  const ask = async (request: CalendarRequest) => {
    const value = await deps.request(request);
    const { error } = value as { error?: string };
    if (error) throw new Error(error);
    return result(value);
  };

  return [
    defineTool({
      name: "calendar_list",
      label: "List calendar events",
      description: "List events on all the Mac's calendars (including synced Google calendars) between two ISO 8601 times.",
      parameters: Type.Object({
        from: Type.String({ description: 'e.g. "2026-11-05T00:00:00+05:30"' }),
        to: Type.String(),
      }),
      annotations: { readOnlyHint: true },
      execute: async (_id, params) => ask({ action: "list", ...params }),
    }),

    defineTool({
      name: "calendar_create",
      label: "Create calendar event",
      description: "Create an event on the default calendar. It cannot invite people.",
      parameters: Type.Object({
        ...eventFields,
        summary: Type.String(),
        start: Type.String({ description: dateHelp }),
        end: Type.String({ description: endHelp }),
      }),
      execute: async (_id, params) => ask({ action: "create", ...params }),
    }),

    defineTool({
      name: "calendar_update",
      label: "Update calendar event",
      description: "Change fields of a calendar event by id from calendar_list. Only the given fields change.",
      parameters: Type.Object({ id: Type.String(), ...eventFields }),
      execute: async (_id, params) => ask({ action: "update", ...params }),
    }),

    defineTool({
      name: "calendar_delete",
      label: "Delete calendar event",
      description: "Delete a calendar event by id from calendar_list.",
      parameters: Type.Object({ id: Type.String() }),
      execute: async (_id, params) => ask({ action: "delete", ...params }),
    }),
  ];
}