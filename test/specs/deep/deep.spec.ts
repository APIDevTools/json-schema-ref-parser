import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import parsedSchema from "./parsed.js";
import dereferencedSchema from "./dereferenced.js";
import bundledSchema from "./bundled.js";

const file = "test/specs/deep/deep.yaml";

describe("Schema with deeply-nested $refs", () => {
  it("should parse successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.parse(path.rel(file));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(parsedSchema.schema);
    expect(parser.$refs.paths()).to.deep.equal([path.abs(file)]);
  });

  it(
    "should resolve successfully",
    helper.testResolve(
      path.rel(file),
      path.abs(file),
      parsedSchema.schema,
      path.abs("test/specs/deep/definitions/name.yaml"),
      parsedSchema.name,
      path.abs("test/specs/deep/definitions/required-string.yaml"),
      parsedSchema.requiredString,
    ),
  );

  it("should dereference successfully", async () => {
    const parser = new $RefParser<typeof dereferencedSchema>();
    const schema = await parser.dereference(path.rel(file));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
    let level = schema;
    for (let depth = 1; depth < 30; depth++) {
      level = level.properties[`level ${depth}`];
      expect(level.properties.name.type).toBe(schema.properties.name.type);
    }
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should bundle successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel(file));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(bundledSchema);
  });
});
