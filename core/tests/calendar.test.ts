import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarTools, type CalendarRequest } from "../src/calendar.ts";

function harness(result: unknown | { error: string }) {
  const requests: CalendarRequest[] = [];
  const tools = calendarTools({
    request: async (request: CalendarRequest) => {
      requests.push(request);
      return result;
    },
  });
  const run = async (name: string, params: unknown) => {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool, `no tool ${name}`);
    return tool.execute("call", params, undefined, undefined, undefined as never);
  };
  const text = async (name: string, params: unknown) => {
    const [first] = (await run(name, params)).content;
    assert.ok(first.type === "text");
    return JSON.parse(first.text);
  };
  return { requests, run, text };
}

test("each tool sends its request and returns the result", async () => {
  const list = harness([{ id: "e1", summary: "Standup", start: "2026-11-05T15:00:00+05:30" }]);
  assert.deepEqual(await list.text("calendar_list", { from: "2026-11-05T00:00:00+05:30", to: "2026-11-06T00:00:00+05:30" }), [
    { id: "e1", summary: "Standup", start: "2026-11-05T15:00:00+05:30" },
  ]);
  assert.deepEqual(list.requests, [{ action: "list", from: "2026-11-05T00:00:00+05:30", to: "2026-11-06T00:00:00+05:30" }]);

  const create = harness({ created: "e2" });
  assert.deepEqual(await create.text("calendar_create", { summary: "Lunch", start: "2026-11-05T12:00:00+05:30", end: "2026-11-05T13:00:00+05:30" }), { created: "e2" });
  assert.deepEqual(create.requests, [{ action: "create", summary: "Lunch", start: "2026-11-05T12:00:00+05:30", end: "2026-11-05T13:00:00+05:30" }]);

  const update = harness({ updated: "e2" });
  assert.deepEqual(await update.text("calendar_update", { id: "e2", location: "Cafe" }), { updated: "e2" });
  assert.deepEqual(update.requests, [{ action: "update", id: "e2", location: "Cafe" }]);

  const remove = harness({ deleted: "e2" });
  assert.deepEqual(await remove.text("calendar_delete", { id: "e2" }), { deleted: "e2" });
  assert.deepEqual(remove.requests, [{ action: "delete", id: "e2" }]);
});

test("a failed request becomes a tool error", async () => {
  const calendar = harness({ error: "No calendar event with id 9." });
  await assert.rejects(() => calendar.run("calendar_delete", { id: "9" }), /No calendar event with id 9\./);
});