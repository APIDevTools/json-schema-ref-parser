import { describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";
import type { CircularOneOf } from "../circular-oneof/types.js";

interface SharedSchema {
  properties: Record<"first" | "second", { type: string; "x-custom"?: string }>;
}

describe("dereference.cloneReferences (issue #349)", () => {
  it.each(["default", "clone", "matcher"] as const)("handles a root reference in %s mode", async (mode) => {
    const target = { properties: { item: { type: "string" } } };
    const parser = new $RefParser<typeof target>();
    const result = await parser.dereference(
      "memory://schemas/root.json",
      { $ref: "target.json" },
      {
        resolve: { memory: { canRead: /^memory:/, read: () => target } },
        dereference: {
          cloneReferences: mode !== "default",
          ...(mode === "matcher" && { excludedPathMatcher: () => false }),
        },
      },
    );

    expect(result).toEqual(target);
    if (mode === "default") {
      expect(result).toBe(target);
    } else {
      expect(result).not.toBe(target);
      result.properties.item.type = "number";
      expect(target.properties.item.type).toBe("string");
    }
  });

  it("preserves circular targets that were already visited before the reference", async () => {
    interface Target {
      properties: { self: Target };
    }
    const result = await $RefParser.dereference<{ $defs: { target: Target }; value: Target }>(
      {
        $defs: { target: { properties: { self: { $ref: "#/$defs/target" } } } },
        value: { $ref: "#/$defs/target" },
      },
      { dereference: { cloneReferences: true } },
    );

    expect(result.value).toBe(result.$defs.target);
    expect(result.value.properties.self).toBe(result.value);
  });

  it("should share references by default", async () => {
    const parser = new $RefParser<SharedSchema>();
    const schema = await parser.dereference(path.rel("test/specs/dereference-clone-references/schema.json"));

    // By default, both properties should point to the same object
    expect(schema.properties.first).toBe(schema.properties.second);

    // Modifying one affects the other
    schema.properties.first["x-custom"] = "test";
    expect(schema.properties.second["x-custom"]).toBe("test");
  });

  it("should clone references when cloneReferences is true", async () => {
    const parser = new $RefParser<SharedSchema>();
    const schema = await parser.dereference(path.rel("test/specs/dereference-clone-references/schema.json"), {
      dereference: { cloneReferences: true },
    });

    // With cloneReferences, they should be equal but not the same object
    expect(schema.properties.first).toEqual(schema.properties.second);
    expect(schema.properties.first).not.toBe(schema.properties.second);

    // Modifying one should NOT affect the other
    schema.properties.first["x-custom"] = "test";
    expect(schema.properties.second["x-custom"]).toBeUndefined();
  });

  it("should preserve circular references even with cloneReferences", async () => {
    const parser = new $RefParser<CircularOneOf>();
    const schema = await parser.dereference(path.rel("test/specs/circular-oneof/schema.json"), {
      dereference: { cloneReferences: true },
    });

    expect(parser.$refs.circular).toBe(true);
    // Circular references should still use the same reference (not cloned)
    const nestedItem = schema.items.oneOf[1];
    expect(nestedItem.properties.entries).toBe(schema);
  });
});
