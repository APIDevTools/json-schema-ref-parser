import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import $Ref from "../../../lib/ref.js";

describe("extended reference merging", () => {
  it("only treats nonempty string references with siblings as extended", () => {
    for (const value of [null, { title: "title" }, { $ref: "", title: "title" }, { $ref: ["#"], title: "title" }]) {
      expect($Ref.is$Ref(value)).toBe(false);
      expect($Ref.isExtended$Ref(value)).toBe(false);
    }
    expect($Ref.isExtended$Ref({ $ref: "#" })).toBe(false);
    expect($Ref.isExtended$Ref({ $ref: "#", deprecated: false })).toBe(true);
  });

  it("replaces scalar defaults with object siblings at both merge depths", async () => {
    const base = { a: false, nested: { b: null, keep: 3 } };
    const a = { type: "string" };
    const b = { type: "number" };
    const refs = await $RefParser.resolve({ base, use: { $ref: "#/base", a, nested: { b } } });
    expect(refs.get("#/use")).toEqual({ a, nested: { b, keep: 3 } });
    expect(base).toEqual({ a: false, nested: { b: null, keep: 3 } });
  });

  it.each(["lookup", "dereference"] as const)(
    "preserves matching cycles in merged objects during %s",
    async (operation) => {
      interface Node {
        self?: Node;
        left?: boolean;
        right?: boolean;
      }
      const left: Node = { left: true };
      const right: Node = { right: true };
      left.self = left;
      right.self = right;
      const input = { base: { node: left }, use: { $ref: "#/base", node: right } };
      const result =
        operation === "lookup"
          ? (await $RefParser.resolve(input)).get("#/use")
          : (await $RefParser.dereference<{ use: { node: Node } }>(input)).use;

      expect(result).toMatchObject({ node: { left: true, right: true } });
      expect(result).toHaveProperty("node.self", expect.any(Object));
      const { node } = result as { node: Node };
      expect(node.self).toBe(node);
      expect(left).not.toHaveProperty("right");
      expect(right).not.toHaveProperty("left");
    },
  );

  it("reads each target property once while merging nested overrides", async () => {
    let reads = 0;
    const base = {
      get nested() {
        reads++;
        return { a: 1 };
      },
    };
    const refs = await $RefParser.resolve({ base, use: { $ref: "#/base", nested: { b: 2 } } });
    reads = 0;
    expect(refs.get("#/use")).toEqual({ nested: { a: 1, b: 2 } });
    expect(reads).toBe(1);
  });

  it("shows a replacement object to the resolution matcher without array indices", async () => {
    const seen: unknown[] = [];
    await $RefParser.resolve(
      { target: { items: [{ type: "number" }] }, use: { $ref: "#/target", items: { type: "boolean" } } },
      {
        resolveExcludedPathMatcher(path, value) {
          if (path === "#/use/items" && value !== undefined) {
            seen.push(value);
          }
          return false;
        },
      },
    );
    expect(seen).toEqual([{ type: "boolean" }]);
  });

  it("replaces an array with an object-valued sibling", async () => {
    const schema = {
      definitions: {
        tuple: { type: "array", items: [{ type: "string" }, { type: "number" }] },
      },
      value: { $ref: "#/definitions/tuple", items: { type: "boolean" } },
    };

    const result = await $RefParser.dereference<{
      definitions: typeof schema.definitions;
      value: { type: string; items: typeof schema.value.items };
    }>(schema);

    expect(result.value.items).toEqual({ type: "boolean" });
    expect(Array.isArray(result.value.items)).toBe(false);
    expect(result.definitions.tuple.items).toEqual([{ type: "string" }, { type: "number" }]);
  });

  it("replaces arrays at nested object keys with object-valued siblings", async () => {
    const schema = {
      definitions: {
        target: {
          properties: {
            list: { type: "array", items: [{ type: "string" }, { type: "number" }] },
          },
        },
      },
      value: {
        $ref: "#/definitions/target",
        properties: { list: { items: { type: "boolean" } } },
      },
    };

    const result = await $RefParser.dereference<{
      definitions: typeof schema.definitions;
      value: { properties: { list: { type: string; items: typeof schema.value.properties.list.items } } };
    }>(schema);

    expect(result.value.properties.list).toEqual({ type: "array", items: { type: "boolean" } });
    expect(result.definitions.target.properties.list.items).toHaveLength(2);
  });
});
