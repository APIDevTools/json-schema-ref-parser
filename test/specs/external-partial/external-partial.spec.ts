import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import { reopenBundle } from "../../utils/bundle.js";
import path from "../../utils/path.js";
import parsedSchema from "./parsed.js";
import dereferencedSchema from "./dereferenced.js";
import bundledSchema from "./bundled.js";

describe("Schema with $refs to parts of external files", () => {
  it("should parse successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.parse(path.rel("test/specs/external-partial/external-partial.yaml"));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(parsedSchema.schema);
    expect(parser.$refs.paths()).to.deep.equal([path.abs("test/specs/external-partial/external-partial.yaml")]);
  });

  it("should parse successfully with files with trailing slashes", async () => {
    const parser = new $RefParser();
    const schema = await parser.parse(path.rel("test/specs/external-partial/external-partial-trailing-slash.yaml"));
    expect(schema).to.equal(parser.schema);
    expect(schema).toEqual({
      ...parsedSchema.schema,
      properties: {
        gender: { $ref: "definitions/definitions.json/#/gender" },
        age: { $ref: "definitions/definitions.json/#/age" },
        name: { $ref: "definitions/definitions.json/#/name" },
      },
    });
    expect(parser.$refs.paths()).to.deep.equal([
      path.abs("test/specs/external-partial/external-partial-trailing-slash.yaml"),
    ]);
  });

  describe.skipIf(typeof window !== "undefined")("local file references ending in a slash", () => {
    const source = path.rel("test/specs/external-partial/external-partial-trailing-slash.yaml");

    it.each([false, true])("resolves nested paths relative to the file (matcher %s)", async (withMatcher) => {
      const parser = new $RefParser();
      const options = withMatcher ? { resolveExcludedPathMatcher: () => false } : {};
      expect(await parser.dereference(source, options)).toEqual(dereferencedSchema);
      expect(parser.$refs.paths()).toHaveLength(4);
    });

    it.each([false, true])("visits both logical paths while a file is loading (slash first %s)", async (slashFirst) => {
      const file = "definitions/definitions.json";
      const paths = new Set<string>();
      const refs = await $RefParser.resolve(
        source,
        {
          first: { $ref: file + (slashFirst ? "/" : "") + "#/age" },
          second: { $ref: file + (slashFirst ? "" : "/") + "#/age" },
        },
        {
          maxExternalDocuments: 3,
          resolveExcludedPathMatcher(path) {
            paths.add(path);
            return false;
          },
        },
      );

      expect(paths.has("#/first/minimum")).toBe(true);
      expect(paths.has("#/second/minimum")).toBe(true);
      expect(refs.get(file + "/#/age")).toBe(refs.get(file + "#/age"));
      expect(refs.paths()).toHaveLength(4);
    });

    it("bundles both spellings using one physical document", async () => {
      expect(await $RefParser.bundle(source, { maxExternalDocuments: 3 })).toEqual(bundledSchema);
    });

    it("bundles a boolean schema through a trailing-slash alias", async () => {
      const parser = new $RefParser();
      const bundled = await parser.bundle(
        source,
        {
          first: { $ref: "definitions/never.json/" },
          second: { $ref: "definitions/never.json" },
        },
        { maxExternalDocuments: 1 },
      );
      expect(parser.$refs.paths()).toHaveLength(2);
      expect(parser.$refs.get("definitions/never.json/")).toBe(false);
      await expect(reopenBundle(bundled)).resolves.toEqual({ first: false, second: false });
    });
  });

  it(
    "should resolve successfully",
    helper.testResolve(
      path.rel("test/specs/external-partial/external-partial.yaml"),
      path.abs("test/specs/external-partial/external-partial.yaml"),
      parsedSchema.schema,
      path.abs("test/specs/external-partial/definitions/definitions.json"),
      parsedSchema.definitions,
      path.abs("test/specs/external-partial/definitions/name.yaml"),
      parsedSchema.name,
      path.abs("test/specs/external-partial/definitions/required-string.yaml"),
      parsedSchema.requiredString,
    ),
  );

  it("should dereference successfully", async () => {
    const parser = new $RefParser<typeof dereferencedSchema>();
    const schema = await parser.dereference(path.rel("test/specs/external-partial/external-partial.yaml"));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
    // Reference equality
    expect(schema.properties.name.properties.first).to.equal(schema.properties.name.properties.last);
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should bundle successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel("test/specs/external-partial/external-partial.yaml"));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(bundledSchema);
  });
});
