import { describe, expect, it } from "vitest";
import $RefParser from "../../lib/index.js";

const root = "mem://schemas/root.json";

describe("reference copy limits", () => {
  it.each([false, true])("charges string and binary data once per clone (path matcher %s)", async (matcher) => {
    const buffer = new ArrayBuffer(16);
    const child = { x: "a😀", y: new Uint8Array(buffer, 2, 1), z: new Uint8Array(buffer, 3, 1) };
    const target = { a: child, b: child };
    const run = (maxClonedBytes: number) =>
      $RefParser.dereference<{ first: typeof target; second: typeof target }>(
        { first: { $ref: "#/target" }, second: { $ref: "#/target" }, target },
        {
          dereference: {
            cloneReferences: true,
            maxClonedBytes,
            ...(matcher && { excludedPathMatcher: () => false }),
          },
        },
      );

    // Each copy contains 5 one-character keys, 3 UTF-16 code units and the whole 16-byte backing store.
    await expect(run(63)).rejects.toThrow(/maxClonedBytes \(63\)/);
    const result = await run(64);
    expect(result.first.a).toBe(result.first.b);
    expect(result.first.a.y.buffer).toBe(result.first.a.z.buffer);
    expect(result.first.a.y.buffer).not.toBe(result.second.a.y.buffer);
  });

  it("does not charge data that stays shared", async () => {
    const target = { title: "title" };
    const result = await $RefParser.dereference(
      { ref: { $ref: "#/target" }, target },
      { dereference: { maxClonedBytes: 0 } },
    );
    expect(result).toEqual({ ref: target, target });
  });

  it("shares the property limit across separate external bundle merges", async () => {
    const run = (maxMergedProperties: number) =>
      $RefParser.bundle(
        root,
        {
          first: { $ref: "items.json#/a", title: "A" },
          second: { $ref: "items.json#/b", title: "B" },
        },
        {
          resolve: { memory: { canRead: /^mem:/, read: () => ({ a: { type: "string" }, b: { type: "number" } }) } },
          dereference: { maxMergedProperties },
        },
      );
    await expect(run(3)).rejects.toThrow(/maxMergedProperties/);
    await expect(run(4)).resolves.toEqual({
      first: { type: "string", title: "A" },
      second: { type: "number", title: "B" },
    });
  });

  it("charges copies of recursive bundles even when the reference has no siblings", async () => {
    const run = (maxMergedProperties: number) =>
      $RefParser.bundle(
        root,
        { list: { $ref: "tree.json#/list" } },
        {
          resolve: { memory: { canRead: /^mem:/, read: () => ({ list: { items: { $ref: "#" } } }) } },
          dereference: { maxMergedProperties },
        },
      );
    await expect(run(0)).rejects.toThrow(/maxMergedProperties/);
    const bundle = await run(10);
    expect(JSON.parse(JSON.stringify(bundle))).toEqual({ list: { items: { list: { $ref: "#/list" } } } });
  });

  it("preserves the original resource under an escaped override when relocating a bundle", async () => {
    const id = "mem://schemas/child.json";
    const source = { group: { "a/b": { nested: { $id: id, type: "string" } } } };
    const bundle = await $RefParser.bundle(
      root,
      {
        $id: root,
        edited: { $ref: "doc.json#/group", "a/b": { nested: { title: "local" } } },
        original: { $ref: "doc.json#/group/a~1b/nested" },
      },
      { resolve: { memory: { canRead: /^mem:/, read: () => source } } },
    );
    const serialized = JSON.stringify(bundle);
    expect(serialized.split(id)).toHaveLength(2);
    const restored = await $RefParser.dereference("mem://elsewhere/bundle.json", JSON.parse(serialized), {});
    expect(restored).toMatchObject({
      edited: { "a/b": { nested: { title: "local", type: "string" } } },
      original: { $id: id, type: "string" },
    });
    expect(restored).not.toMatchObject({ original: { title: "local" } });
  });
});
