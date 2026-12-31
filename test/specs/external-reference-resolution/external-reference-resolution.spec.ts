import { describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";

const address = {
  type: "object",
  properties: {
    street: { type: "string" },
    city: { type: "string" },
  },
};

interface ResolvedSchema {
  properties: { address: typeof address };
}

describe("externalReferenceResolution option (issue #384)", () => {
  it("uses the working directory for unselected siblings during the full-document pass", async () => {
    const library = "mem://example/nested/library.json";
    const refs = await $RefParser.resolve(
      "mem://example/root.json",
      { item: { $ref: library + "#/selected" } },
      {
        resolveExcludedPathMatcher: () => false,
        dereference: { externalReferenceResolution: "root" },
        resolve: {
          http: false,
          file: false,
          memory: {
            canRead: true,
            read: ({ url }) =>
              url === library ? { selected: { type: "string" }, sibling: { $ref: "extra.json" } } : { type: "integer" },
          },
        },
      },
    );
    expect(refs.paths()).toContain(path.unixify(path.abs("extra.json")));
    expect(refs.paths()).not.toContain("mem://example/nested/extra.json");
    expect(refs.get(library + "#/selected")).toEqual({ type: "string" });
  });

  it.each(["bundle", "dereference"] as const)("uses the root for indirect references during %s", async (operation) => {
    const options = {
      resolve: { file: false, http: false, memory: { canRead: true, read: { type: "integer" } } },
      dereference: { externalReferenceResolution: "root" },
    } as const;
    const schema = { alias: { $ref: "#/direct" }, direct: { $ref: "value.json" } };
    const parser = new $RefParser();
    const result = await parser[operation]("mem://example/nested/schema.json", schema, options);
    expect(parser.$refs.paths()).toContain(path.unixify(path.abs("value.json")));
    const restored = await $RefParser.dereference<{ alias: object; direct: object }>(result);
    expect(restored.alias).toEqual({ type: "integer" });
    expect(restored.alias).toBe(restored.direct);
  });

  it("should resolve relative $ref paths relative to the schema file by default", async () => {
    const parser = new $RefParser<ResolvedSchema>();
    const schema = path.rel("test/specs/external-reference-resolution/schemas/main.json");
    const result = await parser.dereference(schema);

    expect(result.properties.address).toEqual(address);
  });

  it('should resolve relative $ref paths relative to schema file with externalReferenceResolution: "relative"', async () => {
    const parser = new $RefParser<ResolvedSchema>();
    const schema = path.rel("test/specs/external-reference-resolution/schemas/main.json");
    const result = await parser.dereference(schema, {
      dereference: { externalReferenceResolution: "relative" },
    });

    expect(result.properties.address).toEqual(address);
  });
});
