import { describe, expect, it } from "vitest";
import $RefParser from "../../lib/index.js";

function chain(length: number) {
  const nodes: object[] = Array.from({ length }, (_, i) => ({ $ref: `#/nodes/${i + 1}` }));
  nodes.push({ type: "string" });
  return nodes;
}

describe("shared reference chains", () => {
  for (const operation of ["dereference", "bundle"] as const) {
    it(`walks a linear number of links during ${operation}`, async () => {
      const length = 64;
      const nodes = chain(length);
      const leaf = nodes[length];

      // Count visits to the common pointer prefix, independent of machine speed.
      let reads = 0;
      const schema = {
        get nodes() {
          reads++;
          return nodes;
        },
      };
      const parser = new $RefParser<typeof schema>();
      await parser[operation](schema);
      expect(reads).toBeLessThan(12 * length);
      expect(parser.$refs.circular).toBe(false);
      for (let i = 0; i < length; i++) {
        if (operation === "bundle") {
          expect(nodes[i]).toEqual({ $ref: `#/nodes/${length}` });
        } else {
          expect(nodes[i]).toBe(leaf);
        }
      }
    });

    it(`counts previously resolved links toward maxDepth during ${operation}`, async () => {
      const schema = {
        a: { $ref: "#/nodes/2" },
        b: { $ref: "#/nodes/0" },
        nodes: chain(6),
      };

      await expect(new $RefParser()[operation](schema, { dereference: { maxDepth: 4 } })).rejects.toThrow(
        /Maximum dereference depth \(4\).*#\/nodes\/4/,
      );
    });
  }

  it("preserves authored links when bundle optimization is disabled", async () => {
    const result = await $RefParser.bundle({ nodes: chain(10) }, { bundle: { optimizeInternalRefs: false } });
    expect(result).toEqual({ nodes: chain(10) });
  });

  it("uses the shortest original chain to choose where to inline an external target", async () => {
    const result = await $RefParser.bundle(
      "mem://schemas/root.json",
      {
        a: { $ref: "list.json#/nodes/0" },
        b: { $ref: "list.json#/nodes/1" },
        c: { $ref: "list.json#/nodes/2" },
      },
      { resolve: { memory: { canRead: /^mem:/, read: () => ({ nodes: chain(6) }) } } },
    );
    expect(result).toEqual({ a: { $ref: "#/c" }, b: { $ref: "#/c" }, c: { type: "string" } });
  });

  it("resolves identical fragments in their own documents and keeps each reference's siblings", async () => {
    const result = await $RefParser.dereference(
      "mem://schemas/root.json",
      {
        first: { $ref: "a.json#/nodes/0" },
        second: { $ref: "a.json#/nodes/1", title: "second" },
        other: { $ref: "b.json#/nodes/1" },
      },
      {
        resolve: {
          memory: {
            canRead: /^mem:/,
            read({ url }) {
              const nodes = chain(4);
              nodes[4] = { type: url.endsWith("a.json") ? "string" : "integer" };
              return { nodes };
            },
          },
        },
      },
    );
    expect(result).toEqual({
      first: { type: "string" },
      second: { type: "string", title: "second" },
      other: { type: "integer" },
    });
  });
});
