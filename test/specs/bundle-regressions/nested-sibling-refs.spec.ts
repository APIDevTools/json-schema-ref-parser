import { describe, expect, it } from "vitest";
import type { JSONSchema7 } from "json-schema";
import $RefParser from "../../../lib/index.js";
import { resolverFor } from "../../utils/helper.js";
import { reopenBundle } from "../../utils/bundle.js";

const root = "mem://schemas/start/root.json";
const relocated = "mem://offline/bundle.json";

interface WithProperties<K extends string> {
  properties: Record<K, JSONSchema7>;
}

describe("references in the sibling properties of extended references", () => {
  it.each([true, false])(
    "moves a nested target with its containing resource (optimize: %s)",
    async (optimizeInternalRefs) => {
      const resolve = resolverFor({
        "mem://schemas/start/outer.json": {
          $id: "outer.json",
          record: { $ref: "record.json", properties: { hidden: false } },
          archive: { original: { $ref: "record.json" } },
        },
        "mem://schemas/start/record.json": {
          $id: "record.json",
          properties: { hidden: { items: { $ref: "label.json" } } },
          label: { $ref: "label.json", title: "Label" },
        },
        "mem://schemas/start/label.json": { type: "string" },
      });
      const schema = {
        $id: root,
        view: { $ref: "outer.json", archive: false },
        canonical: { $ref: "outer.json" },
      };
      const bundle = await $RefParser.bundle(root, schema, { resolve, bundle: { optimizeInternalRefs } });
      interface RecordSchema {
        label: JSONSchema7;
        properties: { hidden: { items: JSONSchema7 } };
      }
      const restored = await reopenBundle<{
        view: { archive: boolean; record: { label: JSONSchema7; properties: { hidden: boolean } } };
        canonical: { archive: { original: RecordSchema } };
      }>(bundle);
      expect(restored.view.archive).toBe(false);
      expect(restored.view.record.properties.hidden).toBe(false);
      expect(restored.view.record.label).toEqual({ type: "string", title: "Label" });
      expect(restored.canonical.archive.original.properties.hidden.items).toEqual({ type: "string" });
    },
  );

  it.each([{ hidden: false }, { hidden: null }, { hidden: [] }])(
    "preserves a reference below a nested key replaced by $hidden",
    async ({ hidden }) => {
      const schema = { use: { $ref: "record.json", properties: { hidden } } };
      const resolve = resolverFor({
        "mem://schemas/start/record.json": {
          properties: { hidden: { items: { $ref: "label.json" } } },
          label: { $ref: "label.json", title: "Label" },
        },
        "mem://schemas/start/label.json": { type: "string" },
      });
      const bundle = await $RefParser.bundle(root, schema, { resolve });
      const restored = await reopenBundle<{ use: object }>(bundle);
      expect(restored.use).toEqual({ properties: { hidden }, label: { type: "string", title: "Label" } });
    },
  );

  it.each([false, true])("keeps a shared target outside a replaced subtree (plain alias: %s)", async (plain) => {
    const schema = {
      use: { $ref: "record.json", properties: { local: { type: "integer" } } },
      ...(plain && { original: { $ref: "record.json" } }),
    };
    const resolve = resolverFor({
      "mem://schemas/start/record.json": {
        properties: { inherited: { $ref: "label.json" } },
        label: { $ref: "label.json", title: "Label" },
      },
      "mem://schemas/start/label.json": { type: "string" },
    });
    interface Schema {
      use: WithProperties<"local"> & { label: JSONSchema7 };
      original?: WithProperties<"inherited">;
    }
    const dereference = { mergeKeys: false };
    const options = { resolve, dereference, mutateInputSchema: false };
    const direct = await $RefParser.dereference<Schema>(root, schema, options);
    const bundle = await $RefParser.bundle(root, schema, options);
    const restored = await $RefParser.dereference<Schema>(relocated, JSON.parse(JSON.stringify(bundle)), {
      resolve: resolverFor({}),
      dereference,
    });
    expect(restored.use).toEqual({
      properties: { local: { type: "integer" } },
      label: { type: "string", title: "Label" },
    });
    expect(restored.use).toEqual(direct.use);
    expect(restored.original).toEqual(direct.original);
    if (plain) {
      expect(restored.original?.properties.inherited).toEqual({ type: "string" });
    }
  });

  it("keeps a pointer through an extended reference to a different resource", async () => {
    const schema = {
      $id: root,
      definition: { $id: "resource.json", properties: { label: { type: "string" } } },
      alias: { $ref: "resource.json", title: "Alias" },
      label: { $ref: "#/alias/properties/label" },
    };
    const bundle = await $RefParser.bundle(root, schema, { resolve: resolverFor({}) });
    expect(bundle).toMatchObject({ label: { $ref: "#/alias/properties/label" } });
    const restored = await reopenBundle<{ label: JSONSchema7; alias: WithProperties<"label"> }>(bundle);
    expect(restored.label).toEqual({ type: "string" });
    expect(restored.label).toBe(restored.alias.properties.label);
  });

  it("handles repeated pairs of shared objects without merging overridden reference targets", async () => {
    const shared = { $ref: "replacement.json" };
    const inherited = { $ref: "original.json" };
    const schema = {
      base: { a: inherited, b: inherited, c: { $ref: "other.json" } },
      use: { $ref: "#/base", a: shared, b: shared, c: shared },
    };
    const resolve = resolverFor({
      "mem://schemas/start/original.json": { type: "number", minimum: 1 },
      "mem://schemas/start/other.json": { type: "boolean" },
      "mem://schemas/start/replacement.json": { type: "string" },
    });
    const bundle = await $RefParser.bundle(root, schema, { resolve });
    const result = await reopenBundle<Record<"base" | "use", Record<"a" | "b" | "c", JSONSchema7>>>(bundle);
    expect(result.base).toEqual({
      a: { type: "number", minimum: 1 },
      b: { type: "number", minimum: 1 },
      c: { type: "boolean" },
    });
    expect(result.use).toEqual({ a: { type: "string" }, b: { type: "string" }, c: { type: "string" } });
    expect(result.use.a).toBe(result.use.b);
    expect(result.use.a).toBe(result.use.c);
  });

  for (const optimizeInternalRefs of [true, false]) {
    it(`retains the source of each child across an indirect merge (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      const schema = {
        a: { $ref: "../wrapper/record.json", description: "only on a" },
        original: { $ref: "../wrapper/record.json" },
      };
      const resolve = resolverFor({
        "mem://schemas/wrapper/record.json": {
          $ref: "../base/record.json",
          properties: { authored: { $ref: "child.json" } },
        },
        "mem://schemas/base/record.json": { properties: { inherited: { $ref: "child.json" } } },
        "mem://schemas/wrapper/child.json": { const: "wrapper" },
        "mem://schemas/base/child.json": { const: "base" },
      });
      const bundled = await $RefParser.bundle(root, schema, { resolve, bundle: { optimizeInternalRefs } });
      const restored = await $RefParser.dereference<{
        a: WithProperties<"authored" | "inherited"> & { description: string };
        original: WithProperties<"authored" | "inherited">;
      }>(relocated, JSON.parse(JSON.stringify(bundled)), {
        resolve: resolverFor({}),
      });
      const properties = { authored: { const: "wrapper" }, inherited: { const: "base" } };
      expect(restored.a).toEqual({ description: "only on a", properties });
      expect(restored.original).toEqual({ properties });
    });
  }

  it("keeps literal sibling references at their caller when the shared target moves", async () => {
    const id = "mem://schemas/shared/model.json";
    const rootResource = { type: "string", minLength: 1 };
    const schema = {
      $id: root,
      $defs: {
        A: {
          $ref: id,
          properties: {
            first: { $ref: "child.json" },
            second: { $ref: "child.json" },
            local: { $ref: "#/$defs/rootResource" },
            skipped: { $ref: "skipped.json" },
          },
        },
        B: { $ref: id, description: "only on B" },
        rootResource,
      },
    };
    const resolve = resolverFor({
      [id]: { $id: id, properties: { inherited: { $ref: "child.json" } } },
      "mem://schemas/shared/child.json": { const: "target" },
      "mem://schemas/start/child.json": { const: "caller" },
    });
    const skip = (path: string) => path.endsWith("/skipped");
    const bundled = await $RefParser.bundle(root, schema, {
      resolve,
      resolveExcludedPathMatcher: skip,
      bundle: { excludedPathMatcher: skip },
    });
    const restored = await $RefParser.dereference<{
      $defs: {
        A: WithProperties<"inherited" | "first" | "second" | "local" | "skipped">;
        B: WithProperties<"inherited">;
      };
    }>(relocated, JSON.parse(JSON.stringify(bundled)), {
      resolve: resolverFor({}),
      resolveExcludedPathMatcher: skip,
      dereference: { excludedPathMatcher: skip },
    });
    expect(restored.$defs.A.properties).toEqual({
      inherited: { const: "target" },
      first: { const: "caller" },
      second: { const: "caller" },
      local: rootResource,
      skipped: { $ref: "skipped.json" },
    });
    expect(restored.$defs.B.properties).toEqual({ inherited: { const: "target" } });
  });

  it("applies nested inline rewrites before deep-merging an outer reference", async () => {
    const schema = {
      selected: {
        $ref: "../base/record.json",
        properties: { authored: { $ref: "z.json", items: { $ref: "z-item.json" } } },
      },
    };
    const resolve = resolverFor({
      "mem://schemas/base/record.json": { properties: { inherited: { $ref: "z.json" } } },
      "mem://schemas/base/z.json": { const: "base" },
      "mem://schemas/start/z.json": { type: "array" },
      "mem://schemas/start/z-item.json": { type: "integer" },
    });
    const bundled = await $RefParser.bundle(root, schema, { resolve });
    const restored = await $RefParser.dereference<{ selected: WithProperties<"authored" | "inherited"> }>(
      relocated,
      JSON.parse(JSON.stringify(bundled)),
      {
        resolve: resolverFor({}),
      },
    );
    expect(restored.selected.properties).toEqual({
      inherited: { const: "base" },
      authored: { type: "array", items: { type: "integer" } },
    });
  });

  for (const keepOriginal of [false, true]) {
    it(`preserves the winning $ref across a deep merge (separate original: ${keepOriginal})`, async () => {
      const base = "../base/record.json";
      const schema = {
        selected: { $ref: base, properties: { value: { $ref: "new.json", title: "override" } } },
        ...(keepOriginal && { original: { $ref: base } }),
      };
      const resolve = resolverFor({
        "mem://schemas/base/record.json": { properties: { value: { $ref: "old.json", minimum: 0 } } },
        "mem://schemas/base/old.json": { type: "integer", description: "only in the old schema" },
        "mem://schemas/start/new.json": { type: "number" },
      });
      const bundled = await $RefParser.bundle(root, schema, { resolve });
      const restored = await $RefParser.dereference<{
        selected: WithProperties<"value">;
        original?: WithProperties<"value">;
      }>(relocated, JSON.parse(JSON.stringify(bundled)), {
        resolve: resolverFor({}),
      });
      expect(restored.selected.properties.value).toEqual({ type: "number", title: "override", minimum: 0 });
      if (keepOriginal) {
        expect(restored.original?.properties.value).toEqual({
          type: "integer",
          description: "only in the old schema",
          minimum: 0,
        });
      }
    });
  }
});
