import { loadSpec } from "@tests/support/openapi";

const { schemas } = loadSpec().components;

describe("words and lessons that use a file", () => {
  it("are counted and named on the library's row, and counted by a replacement", () => {
    for (const field of ["wordCount", "lessonCount", "usedInWords", "usedInLessons"])
      expect(schemas.LibraryAsset.required).toContain(field);
    expect(schemas.ReferencingWord.required).toEqual(["id", "term", "listId", "listName"]);
    expect(schemas.ReferencingLesson.required).toEqual(["id", "title", "courseId", "courseTitle"]);
    expect(schemas.MediaReplacementCounts.required).toEqual(["questions", "groups", "words", "lessons"]);
  });
});
