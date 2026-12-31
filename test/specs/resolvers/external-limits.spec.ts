import { describe, expect, it, vi } from "vitest";
import $RefParser from "../../../lib/index.js";

const root = "mem://examples/root.json";

describe.each([false, true])("external resolver limits (matcher %s)", (matcher) => {
  const match = matcher ? { resolveExcludedPathMatcher: () => false } : {};

  it("rejects a distinct document before reading it, even with continueOnError enabled", async () => {
    const read = vi.fn(() => "{}");
    const parser = new $RefParser();
    const options = {
      ...match,
      continueOnError: true,
      maxExternalDocuments: 1,
      resolve: { memory: { canRead: /^mem:/, read } },
    };
    await expect(parser.resolve(root, [{ $ref: "item.json?v=1" }, { $ref: "item.json?v=2" }], options)).rejects.toThrow(
      /maxExternalDocuments \(1\)/,
    );
    expect(read).toHaveBeenCalledOnce();
    await parser.resolve(root, { $ref: "item.json?v=2" }, options);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("totals text and binary responses across reads, excluding the root and cache hits", async () => {
    const run = (maxExternalBytes: number) =>
      $RefParser.resolve(root, {
        ...match,
        maxExternalBytes,
        resolve: {
          memory: {
            canRead: /^mem:/,
            read({ url }) {
              if (url === root) {
                return '[{"$ref":"a.json"},{"$ref":"b.json"},{"$ref":"b.json"}]';
              }
              return url.endsWith("a.json") ? "{}" : Buffer.from("{}");
            },
          },
        },
      });
    await expect(run(5)).rejects.toThrow(/maxExternalBytes/);
    const refs = await run(6);
    expect(refs.paths()).toHaveLength(3);
  });

  it("limits simultaneous reads without serializing independent documents", async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 19 }, (_, id) => ({ $ref: "item.json?" + id }));
    const refs = await $RefParser.resolve(root, items, {
      ...match,
      resolve: {
        memory: {
          canRead: /^mem:/,
          async read() {
            peak = Math.max(peak, ++active);
            await Promise.resolve();
            active--;
            return "{}";
          },
        },
      },
    });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(refs.paths()).toHaveLength(items.length + 1);
  });

  it("counts text and shared binary buffers in already parsed objects once per document", async () => {
    const data = new Uint8Array(8);
    const child = { x: "abc", y: data.subarray(0, 3), z: data.subarray(3, 5) };
    const read = () => ({ a: child, b: child });
    const run = (maxExternalBytes: number) =>
      $RefParser.resolve(
        root,
        { item: { $ref: "item.json" } },
        {
          ...match,
          maxExternalBytes,
          resolve: { memory: { canRead: /^mem:/, read } },
        },
      );

    // Five single-character keys, three characters of text and an 8-byte buffer.
    await expect(run(23)).rejects.toThrow(/maxExternalBytes/);
    const refs = await run(24);
    expect(refs.get("#/item/a")).toBe(refs.get("#/item/b"));
  });

  it("keeps query variants distinct and reuses a document across fragments", async () => {
    const read = vi.fn(({ url }: { url: string }) => ({ a: new URL(url).search, b: "two" }));
    const result = await $RefParser.dereference(
      root,
      {
        first: { $ref: "item.json?v=1#/a" },
        second: { $ref: "item.json?v=2#/a" },
        again: { $ref: "item.json?v=1#/b" },
      },
      {
        ...match,
        maxExternalDocuments: 2,
        resolve: { memory: { canRead: /^mem:/, read } },
      },
    );
    expect(result).toEqual({ first: "?v=1", second: "?v=2", again: "two" });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("releases a read slot before following a document's children", async () => {
    const read = vi.fn(({ url }: { url: string }) => {
      const n = Number(new URL(url).searchParams.get("n"));
      return n === 12 ? { type: "string" } : { $ref: "item.json?n=" + (n + 1) };
    });
    const refs = await $RefParser.resolve(
      root,
      { next: { $ref: "item.json?n=1" } },
      {
        ...match,
        maxExternalDocuments: 12,
        resolve: { memory: { canRead: /^mem:/, read } },
      },
    );
    expect(refs.get("#/next")).toEqual({ type: "string" });
    expect(read).toHaveBeenCalledTimes(12);
  });
});

it("checks each path across batches, including scalar values, and skips excluded reads", async () => {
  const visited: string[] = [];
  const read = vi.fn(() => "{}");
  const items = Array.from({ length: 34 }, (_, id) => ({ id, next: { $ref: "item.json?" + id } }));
  await $RefParser.resolve(
    root,
    { items },
    {
      resolve: { memory: { canRead: /^mem:/, read } },
      resolveExcludedPathMatcher(path, value) {
        if (typeof value === "number") {
          visited.push(path);
        }
        return path.endsWith("/next") && path !== "#/items/33/next";
      },
    },
  );
  expect(visited).toEqual(items.map((entry) => "#/items/" + entry.id + "/id"));
  expect(read).toHaveBeenCalledOnce();
});
