import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";
import dereferencedSchema from "./dereferenced.js";

describe("Schema with direct circular (recursive) external $refs", () => {
  it("should parse successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.parse(
      path.rel("test/specs/circular-external-direct/circular-external-direct-root.yaml"),
    );
    expect(schema).to.equal(parser.schema);
    expect(parser.$refs.paths()).to.deep.equal([
      path.abs("test/specs/circular-external-direct/circular-external-direct-root.yaml"),
    ]);
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should dereference successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.dereference(
      path.rel("test/specs/circular-external-direct/circular-external-direct-root.yaml"),
    );
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
    expect(parser.$refs.circular).to.equal(false);
  });
});
