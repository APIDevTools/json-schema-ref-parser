import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import parsedSchema from "./parsed.js";
import dereferencedSchema from "./dereferenced.js";
import bundledSchema from "./bundled.js";

const file = "test/specs/deep-circular/deep-circular.yaml";

describe("Schema with deeply-nested circular $refs", () => {
  it("should parse successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.parse(path.rel(file));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(parsedSchema.schema);
    expect(parser.$refs.paths()).to.deep.equal([path.abs(file)]);
    expect(parser.$refs.circular).to.equal(false);
  });

  it(
    "should resolve successfully",
    helper.testResolve(
      path.rel(file),
      path.abs(file),
      parsedSchema.schema,
      path.abs("test/specs/deep-circular/definitions/name.yaml"),
      parsedSchema.name,
      path.abs("test/specs/deep-circular/definitions/required-string.yaml"),
      parsedSchema.requiredString,
    ),
  );

  it("should dereference successfully", async () => {
    const parser = new $RefParser<typeof dereferencedSchema>();
    const schema = await parser.dereference(path.rel(file));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
    expect(parser.$refs.circular).to.equal(true);
    let level: typeof schema.properties.level1 = schema;
    for (let depth = 1; depth <= 30; depth++) {
      expect(level.properties.name).toBe(schema.definitions.name);
      level = level.properties[`level${depth}`];
    }
    expect(level).toBe(schema);
  });

  it('should throw an error if "options.dereference.circular" is false', async () => {
    const parser = new $RefParser();

    const pointer = Array.from({ length: 30 }, (_, i) => `/properties/level${i + 1}`).join("");
    const result = parser.dereference(path.rel(file), { dereference: { circular: false } });
    await expect(result).rejects.toBeInstanceOf(ReferenceError);
    await expect(result).rejects.toThrow("Circular $ref pointer found at ");
    await expect(result).rejects.toThrow(`specs/deep-circular/deep-circular.yaml#${pointer}`);
    expect(parser.$refs.circular).toBe(true);
  });

  it("should bundle successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel(file));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(bundledSchema);
    expect(parser.$refs.circular).to.equal(false);
  });
});
