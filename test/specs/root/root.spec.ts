import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import parsedSchema from "./parsed.js";
import dereferencedSchema from "./dereferenced.js";

describe("Schema with a top-level (root) $ref", () => {
  it("should parse successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.parse(path.rel("test/specs/root/root.yaml"));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(parsedSchema.schema);
    expect(parser.$refs.paths()).to.deep.equal([path.abs("test/specs/root/root.yaml")]);
  });

  it(
    "should resolve successfully",
    helper.testResolve(
      path.rel("test/specs/root/root.yaml"),
      path.abs("test/specs/root/root.yaml"),
      parsedSchema.schema,
      path.abs("test/specs/root/definitions/root.json"),
      parsedSchema.root,
      path.abs("test/specs/root/definitions/extended.yaml"),
      parsedSchema.extended,
      path.abs("test/specs/root/definitions/name.yaml"),
      parsedSchema.name,
    ),
  );

  it("should dereference successfully", async () => {
    const parser = new $RefParser<typeof dereferencedSchema>();
    const schema = await parser.dereference(path.rel("test/specs/root/root.yaml"));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
    // Reference equality
    expect(schema.properties.first).to.deep.equal(schema.properties.last);
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should bundle successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel("test/specs/root/root.yaml"));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
  });
});
