import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { jsonResponseSchema, loadSpec, operations, propertyNames, type Json } from "@tests/support/openapi";

/**
 * Answers typed offline and sent after the deadline (Quizzivy/web#268): kept
 * apart from the ones that count, told to the student and the teacher, and
 * accepted by the teacher. These pin what the server and the web rely on.
 */

const spec = loadSpec();
const ops = operations(spec);
const schemas = spec.components.schemas;
const ajv = new Ajv({ strict: false, validateFormats: true });
addFormats(ajv);

function op(operationId: string): Json {
  const found = ops.find(({ op }) => op.operationId === operationId);
  if (!found) throw new Error(`no operation ${operationId}`);
  return found.op;
}

function compile(schema: Json) {
  return ajv.compile({ ...schema, components: spec.components });
}

const body = (operationId: string) => compile(op(operationId).requestBody.content["application/json"].schema);
const answered = (operationId: string) => compile(jsonResponseSchema(op(operationId), 200) as Json);
const shape = (name: string) => compile({ $ref: `#/components/schemas/${name}` });

const id = "019535d9-3df7-79fb-b466-fa907fa17f9e";
const other = "019535d9-3df7-79fb-b466-fa907fa17f9f";
const at = "2026-12-25T13:47:00Z";
const answer = { type: "true_false", value: true };

describe("sending late answers", () => {
  const send = body("sendLateAnswers");

  it("takes an answer with or without the moment the device says it was typed", () => {
    expect(send({ sessionId: id, answers: { [id]: { answer, typedAt: at }, [other]: { answer } } }), JSON.stringify(send.errors)).toBe(true);
    expect(send({ sessionId: id, answers: {} })).toBe(false);
    expect(send({ answers: { [id]: { answer } } })).toBe(false);
    expect(send({ sessionId: id, answers: { "question-1": { answer } } })).toBe(false);
    expect(send({ sessionId: id, answers: { [id]: { answer, typedAt: at, receivedAt: at } } })).toBe(false);
  });

  it("answers which ones do not count, and says why nothing was kept", () => {
    expect(answered("sendLateAnswers")({ receivedAt: at, late: [id], notKept: [] })).toBe(true);
    expect(answered("sendLateAnswers")({ receivedAt: at, late: [], notKept: [id] })).toBe(true);
    expect(answered("sendLateAnswers")({ receivedAt: at, late: [id] })).toBe(false);
    const refusal = op("sendLateAnswers").responses["409"].description as string;
    for (const code of ["DEADLINE_NOT_REACHED", "ATTEMPT_CLOSED", "SESSION_SUPERSEDED", "ATTEMPT_VOIDED"]) {
      expect(refusal).toContain(`\`${code}\``);
      expect(schemas.ErrorCode.enum).toContain(code);
    }
  });

  it("says which clock to count on when the time is not up, and which answers a paper handed in lacks", () => {
    const late = op("sendLateAnswers").responses["409"].description as string;
    for (const refusal of [late, op("submitAttempt").responses["409"].description as string])
      for (const detail of ["deadlineAt", "serverTime"]) expect(refusal).toContain(`\`details.${detail}\``);
    expect(late).toContain("`details.questionIds`");
  });

  it("is where a refused save leads", () => {
    expect(op("saveAnswers").responses["409"].description).toContain("`sendLateAnswers`");
  });
});

describe("what the teacher reads", () => {
  const late = {
    answer,
    typedAt: "2026-12-25T13:24:00Z",
    receivedAt: at,
    lastHeardAt: "2026-12-25T13:12:00Z",
    resultReleased: false,
    acceptedAt: null,
  };

  it("tells the server's facts from the device's word", () => {
    const read = shape("LateAnswer");
    expect(read(late), JSON.stringify(read.errors)).toBe(true);
    expect(read({ ...late, typedAt: null })).toBe(true);
    expect(read({ ...late, acceptedAt: at, acceptedBy: "Lan", replaced: { type: "true_false", value: false } })).toBe(true);
    expect(read({ ...late, answer: null, answerRemoved: true })).toBe(true);
    for (const fact of ["receivedAt", "lastHeardAt", "resultReleased", "typedAt"]) {
      const { [fact]: _, ...without } = late as Json;
      expect(read(without), fact).toBe(false);
    }
  });

  it("keeps them out of the answers that count, and leaves them out when there is none", () => {
    const review = jsonResponseSchema(op("getAttemptForReview"), 200) as Json;
    expect(review.required).not.toContain("lateAnswers");
    expect(review.properties.lateAnswers.additionalProperties).toEqual({ $ref: "#/components/schemas/LateAnswer" });
    expect(Object.keys(review.properties.answers.additionalProperties.properties)).not.toContain("typedAt");
  });
});

describe("accepting", () => {
  it("names the questions, is the grader's, and answers the new score", () => {
    const accept = body("acceptLateAnswers");
    expect(accept({ questionIds: [id, other] })).toBe(true);
    expect(accept({ questionIds: [] })).toBe(false);
    expect(accept({ questionIds: [id, id] })).toBe(false);
    expect(accept({})).toBe(false);
    expect(op("acceptLateAnswers")["x-permission"]).toBe("teaching.grading");
    expect(jsonResponseSchema(op("acceptLateAnswers"), 200)).toEqual({ $ref: "#/components/schemas/AttemptScore" });
  });
});

describe("marking an answer that may have changed", () => {
  it("names the answer in all three places a teacher marks from", () => {
    const review = jsonResponseSchema(op("getAttemptForReview"), 200) as Json;
    for (const read of [review.properties.answers.additionalProperties, schemas.GradingQueueItem, schemas.QuestionAnswerRow]) {
      expect(read.required).toContain("answerVersion");
      expect(read.properties.answerVersion).toEqual({ $ref: "#/components/schemas/AnswerVersion" });
    }
  });

  it("takes the name back, and a mark without one as before", () => {
    const grade = body("gradeAttempt");
    expect(grade({ items: [{ questionId: id, points: 1, answerVersion: 2 }] }), JSON.stringify(grade.errors)).toBe(true);
    expect(grade({ items: [{ questionId: id, points: 1 }] })).toBe(true);
    for (const answerVersion of [0, 1.5, "1", null]) expect(grade({ items: [{ questionId: id, points: 1, answerVersion }] })).toBe(false);
  });

  it("refuses a mark for an answer that no longer counts with a code the client knows", () => {
    expect(op("gradeAttempt").responses["409"].description).toContain("`STALE_WRITE`");
    expect(schemas.ErrorCode.enum).toContain("STALE_WRITE");
  });
});

describe("what the student reads", () => {
  it("is their own words, when they arrived and whether they count", () => {
    const read = shape("ResultLateAnswer");
    expect(read({ answer, receivedAt: at, accepted: false }), JSON.stringify(read.errors)).toBe(true);
    expect(read({ answer: null, answerRemoved: true, receivedAt: at, accepted: true })).toBe(true);
    // The teacher's evidence stays with the teacher.
    for (const name of ["typedAt", "lastHeardAt", "resultReleased", "acceptedBy", "replaced"])
      expect(propertyNames(spec, { $ref: "#/components/schemas/ResultLateAnswer" }).has(name), name).toBe(false);
    expect(schemas.ResultQuestion.required).not.toContain("lateAnswer");
  });
});

describe("the teacher's notice", () => {
  it("counts them for one attempt, and opens it", () => {
    const item = shape("Notification");
    const notice = {
      id,
      kind: "attempt.late_answers",
      params: { studentName: "Nguyễn An", title: "Unit 3", count: 3 },
      target: { route: "attempt", attemptId: id, assignmentId: other },
      createdAt: at,
      readAt: null,
    };
    expect(item(notice), JSON.stringify(item.errors)).toBe(true);
  });
});
