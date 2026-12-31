import { describe, expect, it } from "vitest";
import $RefParser, { type FileInfo } from "../../../lib/index.js";

describe("cloned references with path exclusions", () => {
  it("discards deferred child writes when a circular clone is ignored", async () => {
    const schema = {
      entry: { $ref: "#/node" },
      node: { label: { $ref: "#/label" }, next: { $ref: "#/node" } },
      label: { type: "string" },
    };
    const original = structuredClone(schema);
    const replacements: string[] = [];
    const parser = new $RefParser();
    const result = await parser.dereference(schema, {
      dereference: {
        cloneReferences: true,
        circular: "ignore",
        excludedPathMatcher: (path) => path === "#/node",
        onDereference: (ref) => replacements.push(ref),
      },
    });
    expect(parser.$refs.circular).toBe(true);
    expect(result).toEqual(original);
    expect(replacements).toEqual([]);
  });

  for (const definitionFirst of [false, true]) {
    for (const excludedFirst of [false, true]) {
      it(`matches each clone independently (definition first: ${definitionFirst}, excluded first: ${excludedFirst})`, async () => {
        const partial = { $ref: "#/payload" };
        const full = { $ref: "#/payload" };
        const aliases = excludedFirst ? { partial, full } : { full, partial };
        const payload = { nested: { item: { $ref: "#/target" } } };
        const target = { type: "string" };
        const input = definitionFirst ? { payload, target, ...aliases } : { ...aliases, payload, target };
        const original = structuredClone(input);

        interface Expanded {
          nested: { item: typeof target };
        }
        const result = await $RefParser.dereference<{
          partial: typeof payload;
          full: Expanded;
          payload: Expanded;
          target: typeof target;
        }>(input, {
          mutateInputSchema: false,
          dereference: {
            cloneReferences: true,
            excludedPathMatcher: (path) => path === "#/partial/nested/item",
          },
        });

        expect(result.partial).toEqual(original.payload);
        expect(result.full.nested.item).toEqual(original.target);
        expect(result.payload.nested.item).toEqual(original.target);

        result.full.nested.item.type = "number";
        expect(result.payload.nested.item).toEqual(original.target);
        expect(result.target).toEqual(original.target);
        expect(result.partial).toEqual(original.payload);
        expect(input).toEqual(original);
      });
    }
  }

  it("resolves different children of each external clone relative to their source with one read per file", async () => {
    const reads: string[] = [];
    const documents: Record<string, object> = {
      "mem://schemas/models/pair.json": { left: { $ref: "value.json" }, right: { $ref: "value.json" } },
      "mem://schemas/models/value.json": { type: "integer" },
    };
    const input = { first: { $ref: "models/pair.json" }, second: { $ref: "models/pair.json" } };
    const result = await $RefParser.dereference("mem://schemas/root.json", input, {
      resolve: {
        file: false,
        http: false,
        memory: {
          canRead: /^mem:/,
          read({ url }: FileInfo) {
            reads.push(url);
            return JSON.stringify(documents[url]);
          },
        },
      },
      dereference: {
        cloneReferences: true,
        excludedPathMatcher: (path) => path === "#/first/left" || path === "#/second/right",
      },
    });

    expect(result).toEqual({
      first: { left: { $ref: "value.json" }, right: { type: "integer" } },
      second: { left: { type: "integer" }, right: { $ref: "value.json" } },
    });
    expect(reads).toEqual(Object.keys(documents));
  });

  it("keeps a circular target shared when only one occurrence excludes the back-reference", async () => {
    const node = { self: { $ref: "#/node" }, label: { $ref: "#/label" } };
    const input = { node, label: "example", full: { $ref: "#/node" }, partial: { $ref: "#/node" } };
    const parser = new $RefParser<{ node: { self: object }; full: object; partial: object }>();
    const result = await parser.dereference(input, {
      dereference: {
        cloneReferences: true,
        excludedPathMatcher: (path) => path === "#/partial/self",
      },
    });

    expect(result).toBe(input);
    expect(parser.$refs.circular).toBe(true);
    expect(result.full).toBe(node);
    expect(result.node.self).toBe(node);
    expect(result.partial).toEqual({ self: { $ref: "#/node" }, label: "example" });
  });

  it("shares the same imported circular reference between included occurrences", async () => {
    const input = {
      first: { $ref: "loop.json#/a" },
      skipped: { $ref: "loop.json#/a" },
      last: { $ref: "./loop.json#/a" },
    };
    const result = await $RefParser.dereference<typeof input>("mem://schemas/root.json", input, {
      resolve: {
        file: false,
        http: false,
        memory: { canRead: /^mem:/, read: () => ({ a: { $ref: "#/b" }, b: { $ref: "#/a" } }) },
      },
      dereference: { cloneReferences: true, excludedPathMatcher: (path) => path === "#/skipped" },
    });

    expect(result.skipped).toEqual({ $ref: "loop.json#/a" });
    expect(result.first.$ref).toBe("mem://schemas/loop.json#/a");
    expect(result.last).toBe(result.first);
  });

  it("reports a shared field once per clone even when it resolves to null", async () => {
    const item = { prop: { $ref: "#/value" } };
    const input = { alias: { $ref: "#/target" }, target: { first: item, second: item }, value: null };
    const paths: string[] = [];
    const result = await $RefParser.dereference<{ alias: { first: { prop: null }; second: { prop: null } } }>(input, {
      dereference: {
        cloneReferences: true,
        circular: "ignore",
        excludedPathMatcher: () => false,
        onDereference(path) {
          paths.push(path);
        },
      },
    });

    expect(result.alias.first).toBe(result.alias.second);
    expect(result.alias.first.prop).toBeNull();
    expect(paths).toEqual(["#/value", "#/target", "#/value"]);
  });

  it("passes the actual cloned parent and replacement to callbacks for included array entries", async () => {
    const input = {
      list: [{ $ref: "#/item" }],
      item: { type: "boolean" },
      partial: { $ref: "#/list" },
      full: { $ref: "#/list" },
    };
    const parents: unknown[] = [];
    const result = await $RefParser.dereference<{ list: object[]; partial: object[]; full: object[] }>(input, {
      dereference: {
        cloneReferences: true,
        excludedPathMatcher: (path) => path === "#/partial/0",
        onDereference(ref, value, parent, key) {
          if (ref === "#/item" && Array.isArray(parent)) {
            expect(key).toBe("0");
            expect(value).toBe(parent[0]);
            parents.push(parent);
          }
        },
      },
    });

    expect(result.partial).toEqual([{ $ref: "#/item" }]);
    expect(result.full[0]).toEqual(input.item);
    expect(result.full[0]).not.toBe(result.list[0]);
    expect(parents).toHaveLength(2);
    expect(parents.includes(result.list)).toBe(true);
    expect(parents.includes(result.full)).toBe(true);
  });
});
