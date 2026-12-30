import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";

const isBrowser = typeof window !== "undefined";

function normalizePathForAssertion(entry: string) {
  return decodeURIComponent(entry.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"))
    .replace(/\\/g, "/")
    .replace(/^file:\/\/\/([A-Z]):/, (_match, drive: string) => `file:///${drive.toLowerCase()}:`)
    .replace(/^([A-Z]):/, (_match, drive: string) => `${drive.toLowerCase()}:`);
}

describe.skipIf(isBrowser)("Special-character file paths", () => {
  const item = { type: "object", properties: { name: { type: "string" } } };
  const schemaPath = path.rel("test/specs/special-characters-files/dir with [brackets] & spaces/root schema.yaml");

  it("accepts an already encoded file URL without escaping it a second time", async () => {
    const file = path.url(schemaPath);
    expect(file).toContain("%20");
    expect(await $RefParser.dereference(file)).toEqual({ type: "object", properties: { item } });
  });

  it("preserves the original reference when parsing", async () => {
    expect(await $RefParser.parse(schemaPath)).toEqual({
      type: "object",
      properties: { item: { $ref: "./defs [value] %.json#/definitions/value" } },
    });
  });

  it("should resolve external refs from filenames with spaces and special characters", async () => {
    const parser = new $RefParser();
    const $refs = await parser.resolve(schemaPath);
    const values = $refs.values();
    const resolvedEntry = Object.entries(values).find(([entry]) =>
      normalizePathForAssertion(entry).includes("defs [value] %.json"),
    );

    expect(resolvedEntry).toBeTruthy();
    expect(resolvedEntry?.[1]).toEqual({ definitions: { value: item } });
    expect(resolvedEntry?.[1]).toHaveProperty("definitions.value", item);
  });

  it("should dereference external refs from filenames with spaces and special characters", async () => {
    const parser = new $RefParser<{ properties: { item: typeof item } }>();
    const schema = await parser.dereference(schemaPath);

    expect(schema.properties.item).toEqual(item);
    expect(parser.$refs.circular).toBe(false);
  });

  it("bundles the external file into the root document", async () => {
    expect(await $RefParser.bundle(schemaPath)).toEqual({ type: "object", properties: { item } });
  });
});
