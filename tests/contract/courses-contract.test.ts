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
  it("asks one permission to write a course, one to give it to classes and one to read students", () => {
    const others: Record<string, string> = {
      addCourseClasses: "teaching.assignments.write",
      updateCourseClass: "teaching.assignments.write",
      removeCourseClass: "teaching.assignments.write",
      getCourseProgress: "people.students.read",
      listCourseStudents: "people.students.read",
    };
    expect(ops).toHaveLength(22);
    for (const { op } of ops) {
      expect(op["x-permission"]).toBe(others[op.operationId] ?? "content.tests.write");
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
      classes: [{ id: other, name: "IELTS 6.5" }], access: "owner", owner: { id, name: "Giau" }, sharedWith: 0,
      updatedAt: "2026-12-18T06:00:00Z",
    };
    expect(card({ ...course, averageCompletion: null })).toBe(true);
    expect(card({ ...course, averageCompletion: 41 })).toBe(true);
    expect(card(course)).toBe(false);
  });
});

describe("a student's courses", () => {
  const student = operations(spec).filter(({ op }) => op.tags?.includes("student-courses"));
  const lesson = {
    id, course: { id: other, name: "IELTS Reading Foundations" }, unit: { no: 2, title: "True / False / Not Given" }, lessonNo: 1,
    lessonsInUnit: 4, kind: "reading", title: "How TFNG questions work", minutes: 10, body: null, media: null, wordList: null, test: null,
    done: false, next: null,
  };

  it("are theirs alone, and only a lesson can be closed to them", () => {
    expect(student.map(({ op }) => op.operationId).sort()).toEqual([
      "completeLesson",
      "getStudentCourse",
      "getStudentLesson",
      "listStudentCourses",
    ]);
    for (const { op } of student) {
      expect(op["x-permission"]).toBe("learning.take_tests");
      expect(op.responses["409"]?.$ref).toBe(
        op.operationId.endsWith("Lesson") ? "#/components/responses/LessonLocked" : undefined,
      );
    }
  });

  it("never tell a student that a lesson is a draft, nor what it lacks", () => {
    for (const name of ["StudentCourse", "StudentCourseUnit", "StudentCourseLesson", "StudentLesson"]) {
      const properties = Object.keys(spec.components.schemas[name].properties);
      for (const teachers of ["status", "missing", "access", "updatedAt"]) expect(properties).not.toContain(teachers);
    }
  });

  it("lock a unit with its reason, and a day only when a day opens it", () => {
    const unit = shape("StudentCourseUnit");
    const row = { id, kind: "test", title: "Practice set A", minutes: null, words: null, questions: 14, state: "locked", isNew: false };
    const locked = { id, no: 3, title: "Matching headings", state: "locked", done: 0, total: 1, lessons: [row] };
    expect(unit({ ...locked, lockReason: "after_unit", opensOn: null })).toBe(true);
    expect(unit({ ...locked, lockReason: "pace", opensOn: "2027-01-18" })).toBe(true);
    expect(unit({ ...locked, lockReason: "after_lesson", opensOn: null })).toBe(false);
    expect(unit({ ...locked, opensOn: null })).toBe(false);
  });

  it("carry a test lesson's score only beside its assignment", () => {
    const read = shape("StudentLesson");
    expect(read(lesson)).toBe(true);
    expect(read({ ...lesson, kind: "test", test: { assignmentId: other, status: "submitted", score: null } })).toBe(true);
    expect(read({ ...lesson, kind: "test", test: { assignmentId: other, status: "graded" } })).toBe(false);
    expect(read({ ...lesson, media: { assetId: other, kind: "image" } })).toBe(false);
  });

  it("show a class its figures as null for a caller who may not read students", () => {
    const row = shape("CourseClassProgress");
    const settings = { class: { id, name: "IELTS 6.5" }, archived: false, startsOn: "2027-01-04", pace: "self_paced" };
    expect(row({ ...settings, students: null, averageCompletion: null, needAttention: null })).toBe(true);
    expect(row(settings)).toBe(false);
  });
});
