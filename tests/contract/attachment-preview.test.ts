import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { loadSpec, operations, resolveRef, type Json } from "@tests/support/openapi";

/**
 * DG-234 (Quizzivy/web#222): a picture in a message shows in its bubble from a
 * preview the server makes, and the bubble reserves its box from the preview's
 * size. These pin the additive change the api and the web rely on: `preview`
 * on MessageAttachment, at most 640 on either side or null, and `variant` on
 * both URL operations, `original` by default.
 */

const spec = loadSpec();
const ops = operations(spec);
const ajv = new Ajv({ strict: false, validateFormats: true });
addFormats(ajv);

function shape(name: string) {
  return ajv.compile({ $ref: `#/components/schemas/${name}`, components: spec.components });
}

function op(operationId: string): Json {
  const found = ops.find(({ op }) => op.operationId === operationId);
  if (!found) throw new Error(`no operation ${operationId}`);
  return found;
}

const id = "019535d9-3df7-79fb-b466-fa907fa17f9e";
const picture = { id, filename: "task-1.jpg", bytes: 2_400_000, mimeType: "image/jpeg" };

describe("MessageAttachment.preview", () => {
  const valid = shape("MessageAttachment");

  it("is a size of at most 640 on either side, or null", () => {
    expect(valid({ ...picture, preview: { width: 480, height: 640 } }), JSON.stringify(valid.errors)).toBe(true);
    expect(valid({ ...picture, preview: null }), JSON.stringify(valid.errors)).toBe(true);
    expect(valid({ ...picture, preview: { width: 641, height: 300 } })).toBe(false);
    expect(valid({ ...picture, preview: { width: 0, height: 300 } })).toBe(false);
    expect(valid({ ...picture, preview: { width: 300 } })).toBe(false);
    expect(valid({ ...picture, preview: { width: 300, height: 200, url: "x" } })).toBe(false);
  });

  it("is always present, so a client never guesses", () => {
    expect(valid(picture)).toBe(false);
  });
});

describe("the variant of an attachment's URL", () => {
  it.each(["getStaffMessageAttachmentUrl", "getStudentMessageAttachmentUrl"])(
    "%s takes variant, original or preview, original by default, outside the resource checks",
    (name) => {
      const found = op(name);
      const params = (found.op.parameters as Json[]).map((p) =>
        p.$ref ? resolveRef(spec, p.$ref as string) : p,
      );
      const variant = params.find((p) => p?.name === "variant");
      expect(variant).toMatchObject({
        in: "query",
        required: false,
        schema: { type: "string", enum: ["original", "preview"], default: "original" },
      });
      expect(found.op["x-resource"]).toContainEqual({ in: "query", name: "variant", kind: "none" });
      expect(Object.keys(found.op.responses)).toEqual(["200", "400", "404"]);
    },
  );
});
