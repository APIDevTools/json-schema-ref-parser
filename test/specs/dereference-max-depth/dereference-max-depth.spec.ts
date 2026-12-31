import { describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";

type NestedSchema = { type: "string" } | { type: "object"; properties: { nested: NestedSchema } };

function nestedSchema(levels: number) {
  let schema: NestedSchema = { type: "string" };
  for (let i = 0; i < levels; i++) {
    schema = { type: "object", properties: { nested: schema } };
  }
  return schema;
}

describe("Dereference max depth", () => {
  it("should throw RangeError when max depth is exceeded", async () => {
    const schema = nestedSchema(600);
    const parser = new $RefParser();
    await expect(parser.dereference(schema)).rejects.toThrow(RangeError);
    await expect(parser.dereference(schema)).rejects.toThrow(/Maximum dereference depth/);
  });

  it("should allow configuring max depth", async () => {
    const schema = nestedSchema(20);
    const parser = new $RefParser();

    // Should fail with a low max depth
    await expect(parser.dereference(schema, { dereference: { maxDepth: 5 } })).rejects.toThrow(RangeError);

    // Should succeed with a higher max depth
    const parser2 = new $RefParser<NestedSchema>();
    const result = await parser2.dereference(schema, { dereference: { maxDepth: 50 } });
    expect(result).toBeDefined();
    expect(result.type).toBe("object");
  });

  it("checks depth even when an earlier occurrence cached the target", async () => {
    const schema = { target: {}, first: { $ref: "#/target" }, deeper: { again: { $ref: "#/target" } } };
    await expect($RefParser.dereference(schema, { dereference: { maxDepth: 1 } })).rejects.toThrow(
      "Maximum dereference depth (1) exceeded at #/deeper/again",
    );
  });

  it("should apply max depth to reference chains", async () => {
    const parser = new $RefParser();
    await parser.resolve(createReferenceChain(1_001));

    expect(() => parser.$refs.get("#/entry")).to.throw(/Maximum dereference depth \(500\)/);
    expect(() =>
      parser.$refs.get("#/entry", {
        dereference: { maxDepth: 1_000 },
      }),
    ).to.throw(/Maximum dereference depth \(1000\)/);

    expect(
      parser.$refs.get("#/entry", {
        dereference: { maxDepth: 6_000 },
      }),
    ).to.deep.equal({ type: "string" });

    const dereferenced = await new $RefParser<{ entry: { type: string } }>().dereference(createReferenceChain(600), {
      dereference: { maxDepth: 1_000 },
    });
    expect(dereferenced.entry).to.deep.equal({ type: "string" });
  }, 20_000);

  it("should dereference normally when within max depth", async () => {
    const schema = {
      type: "object",
      properties: {
        name: { type: "string" },
        age: { type: "number" },
      },
    };

    const parser = new $RefParser<typeof schema>();
    const result = await parser.dereference(schema);
    expect(result.type).toBe("object");
    expect(result.properties.name.type).toBe("string");
  });
});

function createReferenceChain(length: number) {
  // Visit entry first, then resolve the remaining links in forward order.
  const definitions: Record<string, { $ref: string } | { type: string }> = {};
  for (let index = 0; index < length; index++) {
    definitions[`node${index}`] =
      index === length - 1 ? { type: "string" } : { $ref: `#/definitions/node${index + 1}` };
  }

  return {
    entry: { $ref: "#/definitions/node0" },
    definitions,
  };
}
