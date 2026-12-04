import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Scheduler, loadRoutine, loadRoutines, missedSlots, nextFire, type Routine, type Schedule } from "../src/routines.ts";
import type { RoutineOutcome, Store } from "../src/domain.ts";

class MemoryStore implements Store {
  private readonly enabled = new Set<string>();
  private readonly slots = new Map<string, Map<string, RoutineOutcome | undefined>>();

  enable(id: string): void {
    this.enabled.add(id);
  }

  outcome(id: string, scheduledFor: string): RoutineOutcome | undefined {
    return this.slots.get(id)?.get(scheduledFor);
  }

  createThread(): never {
    throw new Error("unused");
  }

  thread(): never {
    throw new Error("unused");
  }

  listThreads(): never {
    throw new Error("unused");
  }

  setMembers(): never {
    throw new Error("unused");
  }

  setMode(): never {
    throw new Error("unused");
  }

  setTitle(): never {
    throw new Error("unused");
  }

  deleteThread(): void {}

  openEpisode(): never {
    throw new Error("unused");
  }

  newEpisode(): never {
    throw new Error("unused");
  }

  addMessage(): never {
    throw new Error("unused");
  }

  history(): never {
    throw new Error("unused");
  }

  readAround(): never {
    throw new Error("unused");
  }

  search(): never {
    throw new Error("unused");
  }

  routineEnabled(id: string): boolean {
    return this.enabled.has(id);
  }

  setRoutineEnabled(id: string, enabled: boolean): void {
    if (enabled) this.enabled.add(id);
    else this.enabled.delete(id);
  }

  claimRoutineSlot(id: string, scheduledFor: string): boolean {
    const slots = this.slots.get(id) ?? new Map<string, RoutineOutcome | undefined>();
    this.slots.set(id, slots);
    if (slots.has(scheduledFor)) return false;
    slots.set(scheduledFor, undefined);
    return true;
  }

  finishRoutineSlot(id: string, scheduledFor: string, outcome: RoutineOutcome): void {
    this.slots.get(id)?.set(scheduledFor, outcome);
  }

  lastRoutineSlot(id: string): string | undefined {
    const slots = this.slots.get(id);
    if (!slots) return undefined;
    return [...slots.keys()].sort().at(-1);
  }

  getSetting(): never {
    throw new Error("unused");
  }

  setSetting(): never {
    throw new Error("unused");
  }

  close(): void {}
}

type Timer = { cancel(): void };

function makeClock(start: string) {
  let current = new Date(start);
  let pending: { fn: () => void; at: number } | undefined;
  return {
    now: () => current,
    setTimer: (fn: () => void, ms: number): Timer => {
      const entry = { fn, at: current.getTime() + ms };
      pending = entry;
      return {
        cancel: () => {
          if (pending === entry) pending = undefined;
        },
      };
    },
    advance: (iso: string) => {
      current = new Date(iso);
      while (pending && pending.at <= current.getTime()) {
        const entry = pending;
        pending = undefined;
        entry.fn();
      }
    },
  };
}

function makeRoutine(overrides: Partial<Routine> & { schedule: Schedule }): Routine {
  return {
    id: "sweep",
    description: "Sweep.",
    bots: ["mail"],
    lead: "mail",
    mode: "auto",
    catchUpHours: 6,
    notify: "none",
    prompt: "Sweep the inbox.",
    ...overrides,
  };
}

function makeFire() {
  const calls: { id: string; at: string }[] = [];
  return {
    calls,
    fire: async (routine: Routine, at: Date): Promise<"ran" | "failed"> => {
      calls.push({ id: routine.id, at: at.toISOString() });
      return "ran";
    },
  };
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function withDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "hato-routines-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeRoutine(dir: string, file: string, text: string): string {
  const path = join(dir, file);
  writeFileSync(path, text);
  return path;
}

test("loadRoutine fills the defaults", () => {
  withDir((dir) => {
    const path = writeRoutine(
      dir,
      "morning.md",
      [
        "---",
        "name: morning",
        "description: Inbox sweep and brief before work.",
        "hato:",
        "  version: 1",
        "  bots: [mail, calendar]",
        "  schedule: { cron: '0 8 * * 1-5', tz: 'Asia/Kolkata' }",
        "---",
        "Sweep the inbox.",
        "",
      ].join("\n"),
    );
    const routine = loadRoutine(path);
    assert.deepEqual(routine, {
      id: "morning",
      description: "Inbox sweep and brief before work.",
      bots: ["mail", "calendar"],
      lead: "mail",
      schedule: { kind: "cron", cron: "0 8 * * 1-5", tz: "Asia/Kolkata" },
      mode: "auto",
      catchUpHours: 6,
      notify: "none",
      prompt: "Sweep the inbox.",
    });
  });
});

test("loadRoutine applies the optional fields", () => {
  withDir((dir) => {
    const path = writeRoutine(
      dir,
      "nightly.md",
      [
        "---",
        "name: nightly",
        "description: Nightly check.",
        "hato:",
        "  version: 1",
        "  bots: [mail, calendar]",
        "  lead: calendar",
        "  schedule: { every_minutes: 90 }",
        "  mode: supervised",
        "  catch_up_hours: 3",
        "  notify: imessage",
        "---",
        "Check.",
      ].join("\n"),
    );
    const routine = loadRoutine(path);
    assert.equal(routine.lead, "calendar");
    assert.deepEqual(routine.schedule, { kind: "every", minutes: 90 });
    assert.equal(routine.mode, "supervised");
    assert.equal(routine.catchUpHours, 3);
    assert.equal(routine.notify, "imessage");
  });
});

test("loadRoutine reports each invalid field", () => {
  withDir((dir) => {
    const head = (name: string, hato: string) =>
      [
        "---",
        `name: ${name}`,
        "description: Some routine.",
        "hato:",
        ...hato.split("\n").map((line) => `  ${line}`),
        "---",
        "Body.",
      ].join("\n");
    const cases: { file: string; text: string; error: RegExp }[] = [
      {
        file: "renamed.md",
        text: head("other", "version: 1\nbots: [mail]\nschedule: { every_minutes: 30 }"),
        error: /routine .*renamed\.md: name: must equal renamed/,
      },
      {
        file: "nodescription.md",
        text: ["---", "name: nodescription", "hato:", "  version: 1", "  bots: [mail]", "  schedule: { every_minutes: 30 }", "---", "Body."].join("\n"),
        error: /routine .*nodescription\.md: description: missing/,
      },
      {
        file: "nobots.md",
        text: head("nobots", "version: 1\nbots: []\nschedule: { every_minutes: 30 }"),
        error: /routine .*nobots\.md: hato\.bots: expected a non-empty list of bot ids/,
      },
      {
        file: "badlead.md",
        text: head("badlead", "version: 1\nbots: [mail]\nlead: ops\nschedule: { every_minutes: 30 }"),
        error: /routine .*badlead\.md: hato\.lead: must be one of hato\.bots/,
      },
      {
        file: "shortcron.md",
        text: head("shortcron", "version: 1\nbots: [mail]\nschedule: { cron: '0 8 * *', tz: 'UTC' }"),
        error: /routine .*shortcron\.md: hato\.schedule\.cron: expected 5 fields/,
      },
      {
        file: "badrange.md",
        text: head("badrange", "version: 1\nbots: [mail]\nschedule: { cron: '61 8 * * *', tz: 'UTC' }"),
        error: /routine .*badrange\.md: hato\.schedule\.cron: minute: bad value "61"/,
      },
      {
        file: "badtz.md",
        text: head("badtz", "version: 1\nbots: [mail]\nschedule: { cron: '0 8 * * *', tz: 'Mars/Olympus' }"),
        error: /routine .*badtz\.md: hato\.schedule\.tz: unknown time zone "Mars\/Olympus"/,
      },
      {
        file: "tooevery.md",
        text: head("tooevery", "version: 1\nbots: [mail]\nschedule: { every_minutes: 10 }"),
        error: /routine .*tooevery\.md: hato\.schedule\.every_minutes: minimum is 15/,
      },
      {
        file: "twokinds.md",
        text: head("twokinds", "version: 1\nbots: [mail]\nschedule: { cron: '0 8 * * *', tz: 'UTC', every_minutes: 30 }"),
        error: /routine .*twokinds\.md: hato\.schedule: expected exactly one of cron, every_minutes, at, mail/,
      },
      {
        file: "badat.md",
        text: head("badat", "version: 1\nbots: [mail]\nschedule: { at: 'tomorrow' }"),
        error: /routine .*badat\.md: hato\.schedule\.at: expected an ISO 8601 date/,
      },
      {
        file: "badmode.md",
        text: head("badmode", "version: 1\nbots: [mail]\nschedule: { every_minutes: 30 }\nmode: manual"),
        error: /routine .*badmode\.md: hato\.mode: expected supervised, auto or full/,
      },
      {
        file: "badnotify.md",
        text: head("badnotify", "version: 1\nbots: [mail]\nschedule: { every_minutes: 30 }\nnotify: email"),
        error: /routine .*badnotify\.md: hato\.notify: expected "none" or "imessage"/,
      },
    ];
    for (const item of cases) {
      const path = writeRoutine(dir, item.file, item.text);
      assert.throws(
        () => loadRoutine(path),
        (error: unknown) => error instanceof Error && item.error.test(error.message),
        item.file,
      );
    }
  });
});

test("loadRoutines loads a folder and reports one error per bad file", () => {
  withDir((dir) => {
    writeRoutine(
      dir,
      "good.md",
      ["---", "name: good", "description: Good.", "hato:", "  version: 1", "  bots: [mail]", "  schedule: { every_minutes: 30 }", "---", "Body."].join("\n"),
    );
    writeRoutine(
      dir,
      "bad.md",
      ["---", "name: bad", "description: Bad.", "hato:", "  version: 1", "  bots: [mail]", "  schedule: { every_minutes: 5 }", "---", "Body."].join("\n"),
    );
    writeRoutine(dir, "notes.txt", "not a routine");
    const result = loadRoutines(dir);
    assert.deepEqual(result.routines.map((routine) => routine.id), ["good"]);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /bad\.md: hato\.schedule\.every_minutes: minimum is 15/);
  });
});

test("loadRoutines on a missing folder is empty", () => {
  const result = loadRoutines(join(tmpdir(), "hato-no-such-routines-folder"));
  assert.deepEqual(result, { routines: [], errors: [] });
});

test("nextFire for a weekday cron in Asia/Kolkata", () => {
  const schedule: Schedule = { kind: "cron", cron: "0 8 * * 1-5", tz: "Asia/Kolkata" };
  const friday = new Date("2026-12-04T00:00:00Z");
  assert.equal(nextFire(schedule, friday, friday)?.toISOString(), "2026-12-04T02:30:00.000Z");
  const afterFridayRun = new Date("2026-12-04T02:30:00.000Z");
  assert.equal(nextFire(schedule, afterFridayRun, friday)?.toISOString(), "2026-12-07T02:30:00.000Z");
});

test("nextFire for step and list expressions", () => {
  const step: Schedule = { kind: "cron", cron: "*/15 9-11 * * *", tz: "UTC" };
  assert.equal(nextFire(step, new Date("2026-12-04T09:07:00Z"), new Date("2026-12-04T00:00:00Z"))?.toISOString(), "2026-12-04T09:15:00.000Z");
  assert.equal(nextFire(step, new Date("2026-12-04T09:45:00Z"), new Date("2026-12-04T00:00:00Z"))?.toISOString(), "2026-12-04T10:00:00.000Z");
  const list: Schedule = { kind: "cron", cron: "0 8,12 * * *", tz: "UTC" };
  assert.equal(nextFire(list, new Date("2026-12-04T08:30:00Z"), new Date("2026-12-04T00:00:00Z"))?.toISOString(), "2026-12-04T12:00:00.000Z");
  const sunday: Schedule = { kind: "cron", cron: "0 8 * * 7", tz: "UTC" };
  assert.equal(nextFire(sunday, new Date("2026-12-04T00:00:00Z"), new Date("2026-12-04T00:00:00Z"))?.toISOString(), "2026-12-06T08:00:00.000Z");
});

test("nextFire across the spring-forward edge in America/New_York", () => {
  const morning: Schedule = { kind: "cron", cron: "0 8 * * *", tz: "America/New_York" };
  assert.equal(nextFire(morning, new Date("2027-03-13T20:00:00Z"), new Date("2027-03-13T20:00:00Z"))?.toISOString(), "2027-03-14T12:00:00.000Z");
  const gap: Schedule = { kind: "cron", cron: "30 2 * * *", tz: "America/New_York" };
  assert.equal(nextFire(gap, new Date("2027-03-13T20:00:00Z"), new Date("2027-03-13T20:00:00Z"))?.toISOString(), "2027-03-15T06:30:00.000Z");
});

test("nextFire across the fall-back edge in America/New_York", () => {
  const morning: Schedule = { kind: "cron", cron: "0 8 * * *", tz: "America/New_York" };
  assert.equal(nextFire(morning, new Date("2026-10-31T20:00:00Z"), new Date("2026-10-31T20:00:00Z"))?.toISOString(), "2026-11-01T13:00:00.000Z");
  const nightly: Schedule = { kind: "cron", cron: "30 1 * * *", tz: "America/New_York" };
  assert.equal(nextFire(nightly, new Date("2026-10-31T12:00:00Z"), new Date("2026-10-31T12:00:00Z"))?.toISOString(), "2026-11-01T05:30:00.000Z");
  assert.equal(nextFire(nightly, new Date("2026-11-01T05:30:00Z"), new Date("2026-10-31T12:00:00Z"))?.toISOString(), "2026-11-02T06:30:00.000Z");
});

test("nextFire for every and at schedules", () => {
  const every: Schedule = { kind: "every", minutes: 15 };
  const enabledAt = new Date("2026-12-04T00:00:00Z");
  assert.equal(nextFire(every, enabledAt, enabledAt)?.toISOString(), "2026-12-04T00:15:00.000Z");
  assert.equal(nextFire(every, new Date("2026-12-04T00:20:00Z"), enabledAt)?.toISOString(), "2026-12-04T00:30:00.000Z");
  const at: Schedule = { kind: "at", at: "2026-12-01T09:00:00+05:30" };
  assert.equal(nextFire(at, new Date("2026-12-01T02:00:00Z"), enabledAt)?.toISOString(), "2026-12-01T03:30:00.000Z");
  assert.equal(nextFire(at, new Date("2026-12-01T03:30:00Z"), enabledAt), undefined);
  const mail: Schedule = { kind: "mail", query: "from:bank is:unread" };
  assert.equal(nextFire(mail, enabledAt, enabledAt), undefined);
});

test("missedSlots lists the slots since the last run", () => {
  const every: Schedule = { kind: "every", minutes: 60 };
  const enabledAt = new Date("2026-12-04T00:00:00Z");
  const slots = missedSlots(every, new Date("2026-12-04T01:00:00Z"), new Date("2026-12-04T04:00:00Z"), enabledAt);
  assert.deepEqual(
    slots.map((slot) => slot.toISOString()),
    ["2026-12-04T02:00:00.000Z", "2026-12-04T03:00:00.000Z", "2026-12-04T04:00:00.000Z"],
  );
  const cron: Schedule = { kind: "cron", cron: "0 2,8 * * *", tz: "UTC" };
  const night = missedSlots(cron, new Date("2026-12-03T21:30:00Z"), new Date("2026-12-04T09:30:00Z"), new Date("2026-12-03T21:30:00Z"));
  assert.deepEqual(
    night.map((slot) => slot.toISOString()),
    ["2026-12-04T02:00:00.000Z", "2026-12-04T08:00:00.000Z"],
  );
  const at: Schedule = { kind: "at", at: "2026-12-04T08:00:00Z" };
  assert.deepEqual(missedSlots(at, new Date("2026-12-03T21:30:00Z"), new Date("2026-12-04T09:30:00Z"), enabledAt).map((slot) => slot.toISOString()), ["2026-12-04T08:00:00.000Z"]);
  assert.deepEqual(missedSlots(at, new Date("2026-12-04T08:00:00Z"), new Date("2026-12-04T09:30:00Z"), enabledAt), []);
});

test("missedSlots keeps the newest 100", () => {
  const every: Schedule = { kind: "every", minutes: 15 };
  const enabledAt = new Date("2026-12-01T00:00:00Z");
  const slots = missedSlots(every, enabledAt, new Date("2026-12-02T06:00:00Z"), enabledAt);
  assert.equal(slots.length, 100);
  assert.equal(slots[0].toISOString(), "2026-12-01T05:15:00.000Z");
  assert.equal(slots[99].toISOString(), "2026-12-02T06:00:00.000Z");
});

test("a slot fires once even when the scheduler is started twice on the same store", async () => {
  const store = new MemoryStore();
  store.enable("sweep");
  const clock = makeClock("2026-12-04T02:29:00Z");
  const routine = makeRoutine({ schedule: { kind: "cron", cron: "0 8 * * *", tz: "Asia/Kolkata" } });
  const { calls, fire } = makeFire();
  const first = new Scheduler({ store, fire, now: clock.now, setTimer: clock.setTimer });
  first.setRoutines([routine]);
  first.start();
  clock.advance("2026-12-04T02:30:00Z");
  await flush();
  assert.deepEqual(calls.map((call) => call.at), ["2026-12-04T02:30:00.000Z"]);
  assert.equal(store.outcome("sweep", "2026-12-04T02:30:00.000Z"), "ran");
  first.stop();
  const second = new Scheduler({ store, fire, now: clock.now, setTimer: clock.setTimer });
  second.setRoutines([routine]);
  second.start();
  clock.advance("2026-12-04T02:31:00Z");
  await flush();
  assert.equal(calls.length, 1);
  second.stop();
});

test("an overlapping slot is recorded as skipped_overlap", async () => {
  const store = new MemoryStore();
  store.enable("sweep");
  const clock = makeClock("2026-12-04T00:00:00Z");
  const routine = makeRoutine({ schedule: { kind: "every", minutes: 15 } });
  const calls: string[] = [];
  let release = () => {};
  const fire = (item: Routine, at: Date): Promise<"ran" | "failed"> => {
    calls.push(at.toISOString());
    return new Promise((resolve) => {
      release = () => resolve("ran");
    });
  };
  const scheduler = new Scheduler({ store, fire, now: clock.now, setTimer: clock.setTimer });
  scheduler.setRoutines([routine]);
  scheduler.start();
  clock.advance("2026-12-04T00:15:00Z");
  assert.deepEqual(calls, ["2026-12-04T00:15:00.000Z"]);
  clock.advance("2026-12-04T00:30:00Z");
  assert.equal(store.outcome("sweep", "2026-12-04T00:30:00.000Z"), "skipped_overlap");
  release();
  await flush();
  assert.equal(store.outcome("sweep", "2026-12-04T00:15:00.000Z"), "ran");
  assert.deepEqual(calls, ["2026-12-04T00:15:00.000Z"]);
  scheduler.stop();
});

test("a Mac asleep overnight runs the newest slot once and records the older one as missed", async () => {
  const store = new MemoryStore();
  store.enable("sweep");
  assert.ok(store.claimRoutineSlot("sweep", "2026-12-03T21:30:00.000Z"));
  store.finishRoutineSlot("sweep", "2026-12-03T21:30:00.000Z", "ran");
  const clock = makeClock("2026-12-04T09:30:00Z");
  const routine = makeRoutine({ schedule: { kind: "cron", cron: "0 2,8 * * *", tz: "UTC" } });
  const { calls, fire } = makeFire();
  const scheduler = new Scheduler({ store, fire, now: clock.now, setTimer: clock.setTimer });
  scheduler.setRoutines([routine]);
  scheduler.start();
  await flush();
  assert.deepEqual(calls.map((call) => call.at), ["2026-12-04T08:00:00.000Z"]);
  assert.equal(store.outcome("sweep", "2026-12-04T02:00:00.000Z"), "missed");
  assert.equal(store.outcome("sweep", "2026-12-04T08:00:00.000Z"), "ran");
  scheduler.start();
  await flush();
  assert.equal(calls.length, 1);
  scheduler.stop();
});

test("an at routine turns itself off after it fires", async () => {
  const store = new MemoryStore();
  store.enable("once");
  const clock = makeClock("2026-12-04T00:00:00Z");
  const routine = makeRoutine({ id: "once", schedule: { kind: "at", at: "2026-12-04T00:30:00Z" } });
  const { calls, fire } = makeFire();
  const scheduler = new Scheduler({ store, fire, now: clock.now, setTimer: clock.setTimer });
  scheduler.setRoutines([routine]);
  scheduler.start();
  clock.advance("2026-12-04T00:30:00Z");
  await flush();
  assert.deepEqual(calls.map((call) => call.at), ["2026-12-04T00:30:00.000Z"]);
  assert.equal(store.outcome("once", "2026-12-04T00:30:00.000Z"), "ran");
  assert.equal(store.routineEnabled("once"), false);
  scheduler.stop();
});

test("a disabled routine never fires", () => {
  const store = new MemoryStore();
  const clock = makeClock("2026-12-04T07:59:00Z");
  const routine = makeRoutine({ schedule: { kind: "cron", cron: "0 8 * * *", tz: "UTC" } });
  const { calls, fire } = makeFire();
  const scheduler = new Scheduler({ store, fire, now: clock.now, setTimer: clock.setTimer });
  scheduler.setRoutines([routine]);
  scheduler.start();
  clock.advance("2026-12-04T08:00:00Z");
  clock.advance("2026-12-05T08:00:00Z");
  assert.deepEqual(calls, []);
  assert.equal(store.lastRoutineSlot("sweep"), undefined);
  scheduler.stop();
});

test("an interval routine keeps its first slot when the timer is re-armed", () => {
  const store = new MemoryStore();
  store.setRoutineEnabled("sweep", true);
  const clock = makeClock("2026-12-04T08:00:00Z");
  const routine = makeRoutine({ schedule: { kind: "every", minutes: 60 } });
  const { calls, fire } = makeFire();
  const scheduler = new Scheduler({ store, fire, now: clock.now, setTimer: clock.setTimer });
  scheduler.setRoutines([routine]);
  scheduler.start();
  clock.advance("2026-12-04T08:40:00Z");
  scheduler.setRoutines([routine]);
  clock.advance("2026-12-04T09:00:00Z");
  assert.equal(calls.length, 1);
  scheduler.stop();
});
