import { describe, expect, it } from "vitest";
import $RefParser, { MissingPointerError } from "../../../lib/index.js";
import { checkReferences, reopenBundle } from "../../utils/bundle.js";
import { inMemory, root } from "../stoplight/documents.js";

// https://github.com/json-everything/json-everything/blob/56aa3441a8edea868dbd880a0e72bbced8bbb9d5/tests/JsonSchema.Tests/BundleTests.cs#L65-L103
describe("JsonSchema.Net shared external fragments", () => {
  it("embeds a single copy when referencing a whole document and several of its fragments", async () => {
    const url = "https://spec.example/common.json";
    const common = { $defs: { name: { type: "string" }, count: { type: "integer" } } };
    const { resolve, reads } = inMemory({ [url]: common });
    const schema = {
      properties: {
        name: { $ref: "common.json#/$defs/name" },
        count: { $ref: "common.json#/$defs/count" },
        copy: { $ref: url + "#/$defs/name" },
      },
      shared: { $ref: url },
    };
    const bundle = await $RefParser.bundle(root, schema, { resolve });
    expect(reads).toEqual([url]);
    checkReferences(bundle);
    expect(bundle).toEqual({
      properties: {
        name: { $ref: "#/shared/$defs/name" },
        count: { $ref: "#/shared/$defs/count" },
        copy: { $ref: "#/shared/$defs/name" },
      },
      shared: common,
    });
    const result = await reopenBundle<{ shared: typeof common; properties: Record<string, object> }>(bundle);
    expect(result.properties.name).toBe(result.shared.$defs.name);
    expect(result.properties.copy).toBe(result.properties.name);
    expect(result.properties.count).toBe(result.shared.$defs.count);
  });
});

// https://github.com/json-everything/json-everything/blob/56aa3441a8edea868dbd880a0e72bbced8bbb9d5/tests/JsonPointer.Tests/GithubTests.cs#L9-L21
// https://github.com/json-everything/json-everything/blob/56aa3441a8edea868dbd880a0e72bbced8bbb9d5/tests/JsonPointer.Tests/JsonPointerTests.cs#L109-L161
describe("JsonPointer.Net empty and dash tokens", () => {
  it("distinguishes a missing element from a null value under an empty object key", async () => {
    const refs = await $RefParser.resolve({ rows: [], labels: { "": null } });
    expect(refs.exists("#/rows/")).toBe(false);
    expect(() => refs.get("#/rows/")).toThrow(MissingPointerError);
    expect(refs.exists("#/labels/")).toBe(true);
    expect(refs.get("#/labels/")).toBeNull();
  });

  it("allows a dash as an intermediate object key only", async () => {
    const refs = await $RefParser.resolve({ rows: [{ id: 1 }], empty: [], labels: { "-": { id: 2 } } });
    for (const pointer of ["#/rows/-/id", "#/rows/-/missing", "#/empty/-"]) {
      expect(refs.exists(pointer), pointer).toBe(false);
      expect(() => refs.get(pointer), pointer).toThrow(MissingPointerError);
    }
    expect(refs.get("#/labels/-/id")).toBe(2);
  });
});
