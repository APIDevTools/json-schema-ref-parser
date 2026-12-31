import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";

const root = "https://example.com/source/root.json";
const target = "https://example.com/target/schema.json";

interface Leaf {
  type: string;
}

interface ExtendedProperties<T> {
  extended: { properties: T };
}

function options(documents: Record<string, object>) {
  return {
    resolve: {
      file: false as const,
      http: false as const,
      memory: {
        canRead: true,
        read(file: { url: string }) {
          if (!Object.hasOwn(documents, file.url)) {
            throw new Error(`Unexpected document: ${file.url}`);
          }
          return structuredClone(documents[file.url]);
        },
      },
    },
  };
}

describe("extended reference sibling scopes", () => {
  for (const cloneReferences of [false, true]) {
    it.each([false, true])(
      `resolves the overriding reference in its own document (base first: %s, clone: ${cloneReferences})`,
      async (baseFirst) => {
        const base = { $ref: target };
        const extended = { $ref: target, properties: { field: { $ref: "child.json" } } };
        const selected = { $ref: "#/extended/properties/field" };
        const input = baseFirst ? { base, selected, extended } : { extended, selected, base };
        const result = await $RefParser.dereference<{
          base: { properties: { field: Leaf } };
          extended: { properties: { field: Leaf } };
          selected: Leaf;
        }>(root, input, {
          ...options({
            [target]: { properties: { field: { $ref: "child.json", description: "Inherited" } } },
            "https://example.com/target/child.json": { type: "number", minimum: 1 },
            "https://example.com/source/child.json": { type: "string", minLength: 2 },
          }),
          dereference: { cloneReferences },
        });
        expect(result.base.properties.field).toEqual({ type: "number", minimum: 1, description: "Inherited" });
        expect(result.extended.properties.field).toEqual({ type: "string", minLength: 2, description: "Inherited" });
        expect(result.selected).toEqual(result.extended.properties.field);
        expect(result.extended.properties.field).not.toBe(result.base.properties.field);
      },
    );
  }

  it.each([false, true])("keeps source and inherited nested scopes (cached: %s)", async (cached) => {
    const result = await $RefParser.dereference<ExtendedProperties<{ sibling: Leaf; inherited: Leaf }>>(
      root,
      {
        ...(cached ? { plain: { $ref: target } } : {}),
        extended: { $ref: target, properties: { sibling: { $ref: "child.json" } } },
      },
      options({
        [target]: { properties: { inherited: { $ref: "child.json" } } },
        "https://example.com/source/child.json": { type: "number" },
        "https://example.com/target/child.json": { type: "string" },
      }),
    );

    expect(result.extended.properties).toEqual({ sibling: { type: "number" }, inherited: { type: "string" } });
  });

  it("keeps siblings of a cached circular target in the source document", async () => {
    interface CircularTarget {
      properties: { self: CircularTarget };
    }
    const result = await $RefParser.dereference<{
      plain: CircularTarget;
      extended: CircularTarget & { sibling: Leaf };
    }>(
      root,
      {
        plain: { $ref: target },
        extended: { $ref: target, sibling: { $ref: "child.json" } },
      },
      {
        ...options({
          [target]: { properties: { self: { $ref: target } } },
          "https://example.com/source/child.json": { type: "number" },
        }),
        dereference: { cloneReferences: true },
      },
    );

    expect(result.extended.sibling).toEqual({ type: "number" });
    expect(result.extended.properties.self).toBe(result.plain);
  });

  it("preserves each origin through a chain of extended references", async () => {
    const intermediate = "https://example.com/intermediate/schema.json";
    const result = await $RefParser.dereference<
      ExtendedProperties<{ source: Leaf; intermediate: Leaf; inherited: Leaf }>
    >(
      root,
      { extended: { $ref: intermediate, properties: { source: { $ref: "child.json" } } } },
      options({
        [intermediate]: { $ref: target, properties: { intermediate: { $ref: "child.json" } } },
        [target]: { properties: { inherited: { $ref: "child.json" } } },
        "https://example.com/source/child.json": { type: "number" },
        "https://example.com/intermediate/child.json": { type: "boolean" },
        "https://example.com/target/child.json": { type: "string" },
      }),
    );

    expect(result.extended.properties).toEqual({
      source: { type: "number" },
      intermediate: { type: "boolean" },
      inherited: { type: "string" },
    });
  });

  it.each([
    ["https://json-schema.org/draft/2020-12/schema", "$id"],
    ["http://json-schema.org/draft-04/schema#", "id"],
  ])("keeps nested source and target identifier scopes separate (%s)", async ($schema, keyword) => {
    const result = await $RefParser.dereference<ExtendedProperties<{ config: { source: Leaf; inherited: Leaf } }>>(
      root,
      {
        $schema,
        extended: {
          $ref: target,
          properties: {
            config: { [keyword]: "source-scope/", source: { $ref: "child.json" } },
          },
        },
      },
      options({
        [target]: {
          $schema,
          properties: {
            config: { [keyword]: "target-scope/", inherited: { $ref: "child.json" } },
          },
        },
        "https://example.com/source/source-scope/child.json": { type: "number" },
        "https://example.com/target/target-scope/child.json": { type: "string" },
      }),
    );

    expect(result.extended.properties.config.source).toEqual({ type: "number" });
    expect(result.extended.properties.config.inherited).toEqual({ type: "string" });
  });

  it("keeps sibling provenance when a merged child inherits another reference", async () => {
    const result = await $RefParser.dereference<
      ExtendedProperties<{ config: { properties: { source: Leaf; inherited: Leaf } } }>
    >(
      root,
      {
        extended: {
          $ref: target,
          properties: { config: { properties: { source: { $ref: "child.json" } } } },
        },
      },
      options({
        [target]: { properties: { config: { $ref: "details.json" } } },
        "https://example.com/target/details.json": { properties: { inherited: { $ref: "child.json" } } },
        "https://example.com/source/child.json": { type: "number" },
        "https://example.com/target/child.json": { type: "string" },
      }),
    );

    expect(result.extended.properties.config.properties).toEqual({
      source: { type: "number" },
      inherited: { type: "string" },
    });
  });

  it("preserves origins while walking a pointer through an extended reference", async () => {
    const parser = new $RefParser();
    await parser.resolve(
      root,
      { extended: { $ref: target, properties: { source: { $ref: "child.json" } } } },
      options({
        [target]: { properties: { inherited: { $ref: "child.json" } } },
        "https://example.com/source/child.json": { type: "number" },
        "https://example.com/target/child.json": { type: "string" },
      }),
    );

    expect(parser.$refs.get("#/extended/properties/source")).toEqual({ type: "number" });
    expect(parser.$refs.get("#/extended/properties/inherited")).toEqual({ type: "string" });
  });

  it("leaves excluded sibling references unchanged", async () => {
    const ignored = { $ref: "unavailable.json" };
    const excludedPathMatcher = (path: string) => path.endsWith("/ignored");
    const resolverOptions = options({
      [target]: { inherited: { $ref: "child.json" } },
      "https://example.com/source/child.json": { type: "number" },
      "https://example.com/target/child.json": { type: "string" },
    });
    const result = await $RefParser.dereference<{
      extended: { ignored: typeof ignored; sibling: Leaf; inherited: Leaf };
    }>(
      root,
      { extended: { $ref: target, ignored, sibling: { $ref: "child.json" } } },
      {
        ...resolverOptions,
        resolveExcludedPathMatcher: excludedPathMatcher,
        dereference: { excludedPathMatcher },
      },
    );

    expect(result.extended.ignored).toBe(ignored);
    expect(ignored).toEqual({ $ref: "unavailable.json" });
    expect(result.extended.sibling).toEqual({ type: "number" });
    expect(result.extended.inherited).toEqual({ type: "string" });
  });

  it("does not inspect an overridden target accessor when merging is disabled", async () => {
    const base = {
      get field(): unknown {
        throw new Error("Overridden accessor was read");
      },
    };
    const excludedPathMatcher = (path: string) => path === "#/target";
    const result = await $RefParser.dereference<{ value: { field: { own: boolean } } }>(
      {
        target: base,
        value: { $ref: "#/target", field: { own: true } },
      },
      {
        resolveExcludedPathMatcher: excludedPathMatcher,
        dereference: {
          mergeKeys: false,
          excludedPathMatcher,
        },
      },
    );

    expect(result.value.field).toEqual({ own: true });
  });
});
