import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { checkReferences } from "../../utils/bundle.js";

describe("Circular $ref chains", () => {
  for (const length of [3, 4]) {
    it(`detects a cycle of length ${length} without overflowing`, async () => {
      const input = createCircularSchema(length);
      const parser = new $RefParser<typeof input>();
      const paths: string[] = [];
      const result = await parser.dereference(input, {
        dereference: { onCircular: (path) => paths.push(path.slice(path.indexOf("#"))) },
      });
      expect(parser.$refs.circular).toBe(true);
      const nodes = Array.from({ length }, (_, i) => `#/components/schemas/node${i}`);
      expect(paths.sort()).toEqual([...nodes, "#/entry"]);
      expect(nodes).toContain(result.entry.$ref);
      expect(Object.keys(result.components.schemas)).toHaveLength(length);
      checkReferences(result);
    });
  }

  it("honors dereference.circular=false", async () => {
    const parser = new $RefParser();

    await expect(
      parser.dereference(createCircularSchema(3), {
        dereference: { circular: false },
      }),
    ).rejects.toThrowError(ReferenceError);
  });

  it("bundles a multi-reference cycle without overflowing", async () => {
    const parser = new $RefParser();

    const input = createCircularSchema(3);
    const result = await parser.bundle(structuredClone(input));
    checkReferences(result);
    expect(result).toEqual(input);
  });
});

function createCircularSchema(length: number) {
  const schemas: Record<string, { $ref: string }> = {};
  for (let index = 0; index < length; index++) {
    schemas[`node${index}`] = {
      $ref: `#/components/schemas/node${(index + 1) % length}`,
    };
  }

  return {
    components: { schemas },
    entry: { $ref: "#/components/schemas/node0" },
  };
}
