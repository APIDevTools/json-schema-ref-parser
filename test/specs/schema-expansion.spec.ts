import { describe, expect, it } from "vitest";
import $RefParser from "../../lib/index.js";

function sharedReferences(levels: number, mergeProperties: boolean) {
  const definitions: Record<string, object> = { leaf: { type: "string" } };
  let target = "#/definitions/leaf";
  for (let i = 0; i < levels; i++) {
    const pair = {
      first: { $ref: target, title: "first", ...(mergeProperties && { properties: {} }) },
      second: { $ref: target, title: "second", ...(mergeProperties && { properties: {} }) },
    };
    definitions[i] = mergeProperties ? { properties: pair } : pair;
    target = `#/definitions/${i}`;
  }
  // Follow the outer reference before visiting the individual definitions.
  return { entry: { $ref: target }, definitions };
}

describe("bounded schema expansion", () => {
  it.each([false, true])("reuses completed sibling merges without mixing siblings (properties: %s)", async (nested) => {
    const levels = 8;
    let replacements = 0;
    interface Node {
      title: string;
      properties: Node;
      first: Node;
      second: Node;
    }
    const { entry } = await $RefParser.dereference<{ entry: Node }>(sharedReferences(levels, nested), {
      dereference: {
        onDereference() {
          replacements++;
        },
      },
    });
    const children = (node: Node) => (nested ? node.properties : node);
    const { first, second } = children(entry);
    expect(first.title).toBe("first");
    expect(second.title).toBe("second");
    expect(children(first).first).toBe(children(second).first);
    expect(replacements).toBeLessThanOrEqual(6 * levels);
  });

  it("counts nested properties across merges and resets the limit per operation", async () => {
    const schema = {
      target: { properties: { a: {}, b: {}, c: {} } },
      x: { $ref: "#/target", properties: { d: {} } },
      y: { $ref: "#/target", properties: { e: {} } },
    };
    const run = (maxMergedProperties: number) =>
      $RefParser.dereference(schema, {
        mutateInputSchema: false,
        dereference: { maxMergedProperties },
      });
    await expect(run(7)).rejects.toThrow(/maxMergedProperties/);
    await expect(run(20)).resolves.toMatchObject({
      x: { properties: { a: {}, d: {} } },
      y: { properties: { a: {}, e: {} } },
    });
  });

  it.each([false, true])("bounds path-dependent merges (cloneReferences: %s)", async (cloneReferences) => {
    await expect(
      $RefParser.dereference(sharedReferences(6, false), {
        dereference: { maxMergedProperties: 60, excludedPathMatcher: () => false, cloneReferences },
      }),
    ).rejects.toThrow(/maxMergedProperties/);
  });

  it.each([false, true])("counts each shared object once per clone (path matcher: %s)", async (matcher) => {
    const shared = { type: "string" };
    const schema = {
      first: { $ref: "#/target" },
      second: { $ref: "#/target" },
      target: { a: shared, b: shared },
    };
    const run = (maxClonedProperties: number) =>
      $RefParser.dereference<{ first: typeof schema.target; second: typeof schema.target }>(schema, {
        mutateInputSchema: false,
        dereference: {
          cloneReferences: true,
          maxClonedProperties,
          ...(matcher && { excludedPathMatcher: () => false }),
        },
      });

    await expect(run(5)).rejects.toThrow(/maxClonedProperties/);
    const result = await run(6);
    expect(result.first.a).toBe(result.first.b);
    expect(result.first.a).not.toBe(result.second.a);
  });

  it("does not revisit completed shared nodes when ignoring cycles", async () => {
    let reads = 0;
    let node: object = {
      get type() {
        reads++;
        return "string";
      },
    };
    for (let i = 0; i < 8; i++) {
      node = { first: node, second: node };
    }
    await $RefParser.dereference(node, { dereference: { circular: "ignore" } });
    expect(reads).toBeLessThan(10);
  });

  it("retains a shared resource under each of its distinct bases", async () => {
    const child = { $id: "item.json", type: "string" };
    const refs = await $RefParser.resolve({
      $id: "https://schemas.example/",
      first: { $id: "first/", child },
      second: { $id: "second/", child },
    });
    expect(refs.get("https://schemas.example/first/item.json")).toBe(child);
    expect(refs.get("https://schemas.example/second/item.json")).toBe(child);
  });

  it.each(["resolve", "bundle", "dereference"] as const)(
    "limits distinct scopes for YAML aliases in %s",
    async (operation) => {
      // A long base exercises the URI limit with a small, shallow graph.
      const lines = [`$id: https://schemas.example/${"a".repeat(8192)}/`, "item: &item { $id: item.json }"];
      for (let i = 0; i < 8; i++) {
        lines.push(
          `node${i}: &node${i}`,
          ...["left", "right"].map((key) => `  ${key}: { $id: ${key}/, child: *${i ? "node" + (i - 1) : "item"} }`),
        );
      }
      const parser = new $RefParser();
      await expect(
        parser[operation]("mem://schemas/root.yaml", {
          resolve: { memory: { canRead: /^mem:/, read: lines.join("\n") } },
        }),
      ).rejects.toThrow(/distinct URI scopes/);
    },
  );
});
