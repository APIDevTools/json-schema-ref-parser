import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";

describe("Bundle $defs encoding", () => {
  it("should not URL-encode $ in $defs when bundling cross-references", async () => {
    const bundled = await $RefParser.bundle(path.rel("test/specs/bundle-defs-encoding/parent.json"));
    const $schema = "http://json-schema.org/draft-07/schema#";
    expect(bundled).toEqual({
      $schema,
      type: "object",
      properties: { foo: { type: "string" } },
      $defs: {
        myschema: {
          $schema,
          type: "object",
          allOf: [{ $ref: "#/$defs/otherschema" }, { properties: { someProp: { type: "string" } } }],
        },
        otherschema: { $schema, type: "object", properties: { otherProp: { type: "string" } } },
      },
    });
  });
});
