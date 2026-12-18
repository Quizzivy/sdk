import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { loadSpec, operations, type Json } from "@tests/support/openapi";

/**
 * R10's courses as their teacher builds them (plan 80, T-R10.8a). These pin
 * what the server, the web and the isolation suite rely on.
 */

const spec = loadSpec();
const ops = operations(spec).filter(({ op }) => op.tags?.includes("teacher-courses"));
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

function body(operationId: string) {
  const schema = op(operationId).requestBody.content["application/json"].schema;
  return ajv.compile({ ...schema, components: spec.components });
}

const id = "0197e6a0-0000-7000-8000-000000000001";
const other = "0197e6a0-0000-7000-8000-000000000002";

describe("courses", () => {
  it("writes a course with one permission and gives it to classes with another", () => {
    const assigning = ["addCourseClasses", "updateCourseClass", "removeCourseClass"];
    expect(ops).toHaveLength(17);
    for (const { op } of ops) {
      expect(op["x-permission"]).toBe(assigning.includes(op.operationId) ? "teaching.assignments.write" : "content.tests.write");
    }
  });

  it("gives a course to classes one operation at a time, each class with its own start and pace", () => {
    const add = body("addCourseClasses");
    expect(add({ classIds: [id], startsOn: "2027-01-04", pace: "unit_per_week" })).toBe(true);
    expect(add({ classIds: [], startsOn: "2027-01-04", pace: "self_paced" })).toBe(false);
    expect(add({ classIds: [id], pace: "self_paced" })).toBe(false);
    const change = body("updateCourseClass");
    expect(change({ pace: "self_paced" })).toBe(true);
    expect(change({ startsOn: "2027-01-11" })).toBe(true);
    expect(change({})).toBe(false);
    expect(op("removeCourseClass")["x-resource"]).toEqual([
      { in: "path", name: "id", kind: "course" },
      { in: "path", name: "classId", kind: "class" },
    ]);
  });

  it("names the lesson an assignment delivers, and only when there is one", () => {
    const schemas = spec.components.schemas;
    for (const name of ["Assignment", "StudentAssignmentDetail"]) {
      expect(schemas[name].properties.courseLesson).toBeDefined();
      expect(schemas[name].required).not.toContain("courseLesson");
    }
  });

  it("declares the id in each path as the kind it names, and every id in a body", () => {
    const kinds: Record<string, string> = { courses: "course", units: "unit", lessons: "lesson" };
    for (const { path, op } of ops) {
      const named = path.match(/^\/teacher\/(\w+)\/\{id\}/);
      if (named) expect(op["x-resource"][0]).toEqual({ in: "path", name: "id", kind: kinds[named[1]!] });
    }
    const inBody = (operationId: string) =>
      op(operationId)["x-resource"].filter((r: Json) => r.in === "body").map((r: Json) => `${r.name} ${r.kind}`);
    expect(inBody("saveCourseOutline")).toEqual(["/units/-/id unit", "/units/-/lessonIds/- lesson"]);
    expect(inBody("updateCourseLesson")).toEqual([
      "/mediaAssetId media",
      "/body/blocks/-/assetId media",
      "/wordListId word-list",
      "/testId test",
      "/unitId unit",
    ]);
  });

  it("says what each lesson lacks, and that a finished one lacks nothing", () => {
    const row = shape("CourseLessonRow");
    const lesson = { id, kind: "video", title: "Customs", status: "draft", minutes: null, wordCount: null, questionCount: null };
    expect(row({ ...lesson, missing: "media" })).toBe(true);
    expect(row({ ...lesson, missing: null })).toBe(true);
    expect(row({ ...lesson, missing: "title" })).toBe(false);
    expect(row(lesson)).toBe(false);
  });

  it("publishes only when the request says what becomes of the finished drafts", () => {
    const publish = body("publishCourse");
    expect(publish({ withFinishedDrafts: false })).toBe(true);
    expect(publish({})).toBe(false);
  });

  it("saves and publishes a lesson in one request, and never changes its kind", () => {
    const save = body("updateCourseLesson");
    expect(save({ title: "Customs", minutes: null, mediaAssetId: id, status: "published" })).toBe(true);
    expect(save({ unitId: other })).toBe(true);
    expect(save({ kind: "test" })).toBe(false);
    expect(save({ minutes: 0 })).toBe(false);
    expect(save({})).toBe(false);
  });

  it("orders a course by units and lessons alone", () => {
    const outline = body("saveCourseOutline");
    expect(outline({ units: [{ id, lessonIds: [other] }, { id: other, lessonIds: [] }] })).toBe(true);
    expect(outline({ units: [{ id }] })).toBe(false);
  });

  it("carries a figure about students as null for a caller who may not read them", () => {
    const card = shape("CourseSummary");
    const course = {
      id, title: "IELTS Reading Foundations", level: "b1", status: "published", unitCount: 4, lessonCount: 24,
      classes: [{ id: other, name: "IELTS 6.5" }], access: "owner", owner: { id, name: "Giau" }, updatedAt: "2026-12-18T06:00:00Z",
    };
    expect(card({ ...course, averageCompletion: null })).toBe(true);
    expect(card({ ...course, averageCompletion: 41 })).toBe(true);
    expect(card(course)).toBe(false);
  });
});
