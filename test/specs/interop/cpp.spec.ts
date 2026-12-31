import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { checkReferences, reopenBundle } from "../../utils/bundle.js";
import { inMemory, root } from "../stoplight/documents.js";

// https://github.com/nlohmann/json/blob/e6074a6306c77dae93d00bd6c4ec07d6aae54309/tests/src/unit-json_pointer.cpp#L1167-L1259
describe("nlohmann/json pointer escaping", () => {
  it.each([
    ["~01~10~00", "~1/0~0"],
    ["~1abcdefgh~0ijklmnop~1", "/abcdefgh~ijklmnop/"],
    ["~0a%00b~1c", "~a\0b/c"],
    ["~1" + "x".repeat(256) + "~0", "/" + "x".repeat(256) + "~"],
  ])("decodes each escape in %s exactly once", async (token, key) => {
    const original = { type: "string" };
    const data = { [key]: original };
    const refs = await $RefParser.resolve(data);
    expect(refs.get("#/" + token)).toBe(original);
    refs.set("#/" + token, { type: "integer" });
    expect(data).toEqual({ [key]: { type: "integer" } });
  });

  it("round-trips an escape at every position of short keys through a serialized bundle", async () => {
    const labels: Record<string, { const: string }> = {};
    const links: Record<string, { $ref: string }> = {};
    for (let length = 1; length <= 16; length++) {
      for (let index = 0; index < length; index++) {
        const prefix = "x".repeat(index);
        const suffix = "x".repeat(length - index - 1);
        for (const [char, token] of [
          ["/", "~1"],
          ["~", "~0"],
        ]) {
          const key = prefix + char + suffix;
          labels[key] = { const: key };
          links[key] = { $ref: "labels.json#/" + prefix + token + suffix };
        }
      }
    }
    expect(Object.keys(labels)).toHaveLength(272);
    const { reads, resolve } = inMemory({ "https://spec.example/labels.json": labels });
    const bundle = await $RefParser.bundle(root, { labels: { $ref: "labels.json" }, links }, { resolve });
    expect(reads).toEqual(["https://spec.example/labels.json"]);
    checkReferences(bundle);
    const result = await reopenBundle<{ labels: typeof labels; links: typeof labels }>(bundle);
    expect(result.links).toEqual(labels);
    for (const key of Object.keys(labels)) {
      expect(result.links[key], key).toBe(result.labels[key]);
    }
  });
});
