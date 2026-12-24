import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { loadSpec, operations, type Json } from "@tests/support/openapi";

/**
 * The notices of v1.1 (Quizzivy/api#191, #192, #193): what a class is told about
 * its sessions, what a student is told about their tests, the switches, and
 * where each notice leads. These pin what the server and the web rely on.
 */

const spec = loadSpec();
const ops = operations(spec);
const schemas = spec.components.schemas;
const ajv = new Ajv({ strict: false, validateFormats: true });
addFormats(ajv);

function shape(name: string) {
  return ajv.compile({ $ref: `#/components/schemas/${name}`, components: spec.components });
}

function op(operationId: string): Json {
  const found = ops.find(({ op }) => op.operationId === operationId);
  if (!found) throw new Error(`no operation ${operationId}`);
  return found.op;
}

const id = "019535d9-3df7-79fb-b466-fa907fa17f9e";
const at = "2026-12-24T11:00:00Z";
const kinds: string[] = schemas.NotificationKind.enum;
const events: string[] = schemas.NotificationEvent.enum;

/** rows reads a description's three-column Markdown table as its cells, without the head. */
function rows(description: string): [string, string, string][] {
  return description
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => {
      const [, first = "", second = "", third = ""] = line.split("|").map((cell) => cell.trim());
      return [first, second, third];
    });
}

/** names reads the code spans of a cell, and named the first one. */
const names = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");
const named = (cell: string) => names(cell)[0] ?? "";

describe("the notification kinds", () => {
  const table = rows(schemas.NotificationKind.description);

  it("documents every kind once, for exactly one reader, with params the schema has", () => {
    expect(table.map(([kind]) => named(kind)).sort()).toEqual([...kinds].sort());
    for (const [kind, reader, params] of table) {
      expect(["a teacher", "a student"], kind).toContain(reader);
      for (const name of names(params).filter((n) => /^[a-zA-Z]+$/.test(n) && n !== "flexible"))
        expect(schemas.NotificationParams.properties, `${kind} ${name}`).toHaveProperty(name);
    }
  });

  it("no longer lists the kind nothing writes", () => {
    expect(kinds).not.toContain("join_codes.rotated");
  });
});

describe("where a notice leads", () => {
  it("names a page of the app, with the ids that page needs", () => {
    const { route, ...ids } = schemas.NotificationTarget.properties;
    expect(route.enum).toEqual([
      "assignment",
      "attempt",
      "grading",
      "class",
      "classes",
      "calendar",
      "result",
      "studentAssignment",
      "studentClasses",
      "studentWeek",
      "sharedWithMe",
      "test",
      "messages",
      "studentMessages",
      "dashboard",
      "course",
      "flashcards",
      "aiUsage",
      "aiCredits",
    ]);
    for (const name of route.enum) expect(route.description, name).toContain(`\`${name}\``);
    expect(Object.keys(ids).sort()).toEqual(
      ["assignmentId", "attemptId", "classId", "colleagueId", "courseId", "date", "studentId", "teacherId", "testId"],
    );
  });
});

describe("the notification switches", () => {
  const table = rows(schemas.NotificationEvent.description);

  it("documents every switch once, in the enum's order, each named for a kind", () => {
    expect(table.map(([event]) => named(event))).toEqual(events);
    for (const event of events) expect(kinds).toContain(event);
  });

  it("puts every kind under one switch, or among those with none", () => {
    const governed = table.flatMap(([event, , also]) => [...names(event), ...names(also)]);
    const [, without] = schemas.NotificationEvent.description.split("The kinds with no switch are");
    const free = kinds.filter((k) => without.includes(`\`${k}\``) || (k.startsWith("ai.") && without.includes("`ai.*`")));
    expect(new Set(governed).size).toBe(governed.length);
    expect([...governed, ...free].sort()).toEqual([...kinds].sort());
  });

  it("answers every switch and stores the ones a request names", () => {
    const all = events.map((event) => ({ event, inApp: true, email: true }));
    const answer = shape("NotificationPreferences");
    const request = shape("NotificationPreferencesUpdate");
    expect(answer(all)).toBe(true);
    expect(answer(all.slice(1))).toBe(false);
    expect(request(all)).toBe(true);
    // The eight an older page knows still save.
    expect(request(all.slice(0, 8))).toBe(true);
    expect(request([])).toBe(false);
    expect(request([...all, all[0]])).toBe(false);
  });
});

describe("a class's sessions", () => {
  const moved = {
    change: "changed",
    startsAt: at,
    durationMinutes: 90,
    room: "Phòng 3",
    previousStartsAt: "2026-12-23T11:00:00Z",
    previousRoom: null,
    fields: ["time", "room"],
    lastDate: null,
    note: "Cô bận họp",
  };

  it("tells an old and a new time, and the last date of a session that stops", () => {
    const change = shape("SessionChange");
    expect(change(moved), JSON.stringify(change.errors)).toBe(true);
    expect(change({ ...moved, change: "weekly_ended", previousStartsAt: null, fields: [], lastDate: "2026-12-18" })).toBe(true);
    expect(change({ ...moved, change: "postponed" })).toBe(false);
    const { previousStartsAt: _, ...without } = moved;
    expect(change(without)).toBe(false);
  });

  it("opens the week, on the student's side and on the teacher's", () => {
    const item = shape("Notification");
    const notice = {
      id,
      kind: "session.changed",
      params: { className: "IELTS 6.5", teacherName: "Lan", count: 1, changes: [moved] },
      target: { route: "studentWeek", date: "2026-12-24", classId: id },
      createdAt: at,
      readAt: null,
    };
    expect(item(notice), JSON.stringify(item.errors)).toBe(true);
    expect(item({ ...notice, kind: "session.changed_by_colleague", target: { route: "calendar", date: "2026-12-24" } })).toBe(true);
    expect(item({ ...notice, params: { ...notice.params, changes: [] } })).toBe(false);
  });

  it("asks before it tells, on every write to a session", () => {
    for (const name of ["SessionCreate", "SessionPatch", "SeriesPatch", "SeriesEnd"]) {
      expect(schemas[name].properties.notify, name).toMatchObject({ type: "boolean" });
      expect(schemas[name].required ?? [], name).not.toContain("notify");
      expect(schemas[name].properties.note, name).toBeDefined();
    }
    expect(op("deleteClassSession").parameters).toContainEqual(
      expect.objectContaining({ name: "notify", in: "query", required: false, schema: { type: "boolean" } }),
    );
  });
});

describe("a student's tests", () => {
  const item = shape("Notification");
  const notice = (kind: string, params: Json, target: Json | null) => ({ id, kind, params, target, createdAt: at, readAt: null });

  it("tells the old and the new mark, and no other kind says a score", () => {
    const changed = notice(
      "result.changed",
      { title: "Unit 3", previousScore: 6.5, score: 7.25, maxScore: 10, teacherName: "Lan" },
      { route: "result", attemptId: id },
    );
    expect(item(changed), JSON.stringify(item.errors)).toBe(true);
    const scored = rows(schemas.NotificationKind.description).filter(([, , params]) => /score/i.test(params));
    expect(scored.map(([kind]) => named(kind))).toEqual(["result.changed"]);
  });

  it("leads nowhere for a test that was deleted", () => {
    expect(item(notice("assignment.deleted", { title: "Unit 3", teacherName: "Lan" }, null))).toBe(true);
  });

  it("never sends the reason a teacher wrote for the audit log", () => {
    expect(Object.keys(schemas.NotificationParams.properties)).not.toContain("reason");
  });
});
