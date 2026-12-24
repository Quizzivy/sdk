import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { loadSpec, operations, propertyNames, type Json } from "@tests/support/openapi";

/**
 * R10's word lists (plan 80, T-R10.4). These pin what the server, the web and
 * the isolation suite rely on.
 */

const spec = loadSpec();
const ops = operations(spec).filter(({ op }) => op.tags?.includes("teacher-vocabulary"));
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

const id = "0197e6a0-0000-7000-8000-000000000001";
const word = { id, term: "customs", partOfSpeech: "noun", meaning: null, example: null, audioAssetId: null, audio: null };

describe("word lists", () => {
  it("asks for the students' permission wherever a student is named or counted alone", () => {
    const asked = ops
      .filter(({ op }) => op["x-permission"] === "people.students.read")
      .map(({ op }) => op.operationId);
    expect(asked.sort()).toEqual(["getWordListStats", "listWordListStudents"]);
    for (const { op } of ops) {
      expect(["content.questions.write", "people.students.read", "teaching.assignments.write"]).toContain(op["x-permission"]);
    }
  });

  it("carries a figure about students as null for a caller who may not read them", () => {
    const row = shape("WordRow");
    expect(row({ ...word, knownPercent: null, band: null })).toBe(true);
    expect(row({ ...word, knownPercent: 41, band: "hard" })).toBe(true);
    expect(row({ ...word, knownPercent: 41, band: "easy" })).toBe(false);
    const inClass = shape("WordListClass");
    const settings = { class: { id, name: "IELTS 6.5" }, archived: false, newWordsPerDay: 10, dailyReminder: true };
    expect(inClass({ ...settings, students: null, practisedThisWeek: null, knownPercent: null })).toBe(true);
    expect(inClass({ ...settings, newWordsPerDay: 7, students: 1, practisedThisWeek: 0, knownPercent: 0 })).toBe(false);
  });

  it("carries a word's recording as a file to play, beside its id", () => {
    const audio = {
      id, kind: "audio", url: "https://files.example/customs.mp3", mimeType: "audio/mpeg", bytes: 2048, durationMs: 900,
      originalFilename: "customs.mp3", createdAt: "2026-12-18T06:00:00Z",
    };
    for (const [name, rest] of [["Word", {}], ["WordRow", { knownPercent: null, band: null }]] as const) {
      const valid = shape(name);
      expect(valid({ ...word, ...rest, audioAssetId: id, audio })).toBe(true);
      expect(valid({ ...word, ...rest, audioAssetId: id, audio: { id } })).toBe(false);
    }
  });

  it("names the hardest word with how many forgot it, or no word at all", () => {
    const stats = shape("WordListStats");
    const counts = {
      studentsAssigned: 24, studentsPractising: 20, masteredPercent: 54, wordCount: 28,
      bands: { notStarted: 4, learning: 10, hard: 4, mastered: 10 },
    };
    expect(stats({ ...counts, hardestWord: null })).toBe(true);
    expect(stats({ ...counts, hardestWord: { id, term: "round trip", forgottenBy: 7 } })).toBe(true);
    expect(stats({ ...counts, hardestWord: { id, term: "round trip", forgottenBy: 0 } })).toBe(false);
  });

  it("answers a preview and an import with one shape", () => {
    for (const name of ["importNewWordList", "importWords"]) {
      const schema = op(name).responses["200"].content["application/json"].schema;
      expect(schema.$ref).toBe("#/components/schemas/WordImportResult");
      expect(op(name).requestBody.content["multipart/form-data"].schema.required).toContain("preview");
    }
    const result = shape("WordImportResult");
    const counts = { listId: null, added: 1, skipped: 0, rejected: 1, rowsTruncated: false };
    const rejected = { row: 3, term: "", partOfSpeech: null, meaning: "hành lý", outcome: "rejected", reason: "TERM_EMPTY" };
    expect(result({ ...counts, rows: [rejected] })).toBe(true);
    expect(result({ ...counts, rows: [{ ...rejected, reason: "Ô từ còn trống" }] })).toBe(false);
  });

  it("has one operation for a list's page of words and a limit the deck's page uses", () => {
    const limit = op("listWords").parameters.find((p: Json) => p.name === "limit");
    expect(limit.schema.default).toBe(10);
  });
});

describe("flashcards", () => {
  const student = operations(spec).filter(({ op }) => op.tags?.includes("student-flashcards"));

  it("changes a class's settings only where one class is named, and needs the right to assign", () => {
    const writes = ops.filter(({ op }) => op["x-permission"] === "teaching.assignments.write");
    expect(writes.map(({ op }) => op.operationId).sort()).toEqual([
      "addWordListClasses",
      "removeWordListClass",
      "updateWordListClass",
    ]);
    for (const { path } of writes) expect(path).toContain("/word-lists/{id}/classes");
  });

  it("tells a student nothing about other students or the list's owner", () => {
    expect(student.map(({ op }) => op.operationId).sort()).toEqual([
      "getFlashcardSession",
      "getFlashcards",
      "reviewFlashcard",
    ]);
    for (const { op } of student) {
      expect(op["x-permission"]).toBe("learning.take_tests");
      const names = [...propertyNames(spec, op.responses["200"].content["application/json"].schema)];
      for (const hidden of ["owner", "students", "knownPercent", "masteredPercent", "band", "access"]) {
        expect(names).not.toContain(hidden);
      }
    }
  });

  it("never takes an interval from the client", () => {
    const review = student.find(({ op }) => op.operationId === "reviewFlashcard")!.op;
    const body = review.requestBody.content["application/json"].schema;
    expect(Object.keys(body.properties).sort()).toEqual(["grade", "lessonId", "reviewId", "wordId"]);
    expect(body.required).toEqual(["reviewId", "wordId", "grade"]);
  });

  it("splits today's words and gives the next day only as a day and a count", () => {
    const home = shape("FlashcardsHome");
    const week = Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${14 + i}`, practised: i === 0 }));
    const nothing = { dueToday: { total: 0, review: 0, new: 0 }, minutes: 0, lists: [], streak: { current: 1, week } };
    expect(home({ ...nothing, nextDue: null })).toBe(true);
    expect(home({ ...nothing, nextDue: { on: "2026-12-20", count: 4 } })).toBe(true);
    expect(home({ ...nothing, nextDue: { on: "2026-12-20", count: 0 } })).toBe(false);
    expect(home({ ...nothing, nextDue: null, streak: { current: 1, week: week.slice(1) } })).toBe(false);
  });
});

describe("the practice reminder", () => {
  it("is a student's notification with a switch of its own, and opens the flashcards", () => {
    const schemas = spec.components.schemas;
    expect(schemas.NotificationKind.enum).toContain("practice.reminder");
    expect(schemas.NotificationEvent.enum).toContain("practice.reminder");
    expect(schemas.NotificationKind.description).toContain("| `practice.reminder` | a student | `count`, and");
    const item = shape("Notification");
    const id = "019535d9-3df7-79fb-b466-fa907fa17f9e";
    const reminder = { id, kind: "practice.reminder", params: { count: 12 }, target: { route: "flashcards" }, createdAt: "2026-12-18T12:00:00Z", readAt: null };
    expect(item(reminder), JSON.stringify(item.errors)).toBe(true);
    expect(item({ ...reminder, target: { route: "flashcard" } })).toBe(false);
  });
});
