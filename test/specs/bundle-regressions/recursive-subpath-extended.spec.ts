import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { resolverFor } from "../../utils/helper.js";
import { checkReferences, reopenBundle } from "../../utils/bundle.js";

const rootUrl = "mem://schemas/root.json";
const treeUrl = "mem://schemas/tree.json";

interface ChildArray<Key extends string = "children"> {
  type: "array";
  maxItems?: number;
  items: { title?: string; properties: Record<Key, ChildArray<Key>> };
}

interface NestedChildArray {
  maxItems?: number;
  items: {
    properties: {
      next: { properties: { children: NestedChildArray } };
      payload: { type: string; minLength: number };
    };
  };
}

function restoreBundle<Schema extends object>(schema: unknown) {
  checkReferences(schema);
  return reopenBundle<Schema>(schema);
}

describe("bundling extended recursive external sub-paths (issue #435)", () => {
  it("uses a Swagger definition for a recursive directory URL without a filename", async () => {
    const schema = {
      swagger: "2.0",
      definitions: {
        resource: { type: "string" },
        Annotated: { $ref: "trees/", description: "Root only" },
      },
    };
    const bundle = await $RefParser.bundle(rootUrl, schema, {
      resolve: resolverFor({
        "mem://schemas/trees/": { type: "object", properties: { next: { $ref: "#" } } },
      }),
    });
    expect(bundle).toMatchObject({
      definitions: {
        resource: { type: "string" },
        "resource-2": { type: "object", properties: { next: { $ref: "#/definitions/resource-2" } } },
        Annotated: { $ref: "#/definitions/resource-2", description: "Root only" },
      },
    });
    expect(bundle).not.toHaveProperty("$defs");
    interface Tree {
      properties: { next: Tree };
    }
    const { definitions } = await restoreBundle<{ definitions: { Annotated: Tree; "resource-2": Tree } }>(bundle);
    expect(definitions.Annotated.properties.next).toBe(definitions["resource-2"]);
    expect(definitions["resource-2"].properties.next).toBe(definitions["resource-2"]);
    expect(definitions["resource-2"]).not.toHaveProperty("description");
  });

  it("rewrites other internal pointers retained in a copied recursive ancestor", async () => {
    const bundled = await $RefParser.bundle(
      rootUrl,
      { children: { $ref: "tree.json#/properties/children", maxItems: 1 } },
      {
        resolve: resolverFor({
          [treeUrl]: {
            type: "object",
            definitions: { label: { type: "string" } },
            properties: {
              children: { type: "array", items: { $ref: "#" } },
              labels: { type: "array", items: { anyOf: [{ $ref: "#/definitions/label" }, { type: "null" }] } },
            },
          },
        }),
      },
    );
    interface Tree {
      definitions: { label: { type: string } };
      properties: {
        children: { items: Tree };
        labels: { items: { anyOf: object[] } };
      };
    }
    const { children } = await restoreBundle<{ children: { items: Tree; maxItems: number } }>(bundled);
    const tree = children.items;
    expect(children.maxItems).toBe(1);
    expect(tree.properties.children).not.toHaveProperty("maxItems");
    expect(tree.properties.children.items).toBe(tree);
    expect(tree.properties.labels.items.anyOf).toEqual([{ type: "string" }, { type: "null" }]);
    expect(tree.properties.labels.items.anyOf[0]).toBe(tree.definitions.label);
  });

  it("preserves an existing object cycle while converting reference cycles to pointers", async () => {
    interface Metadata {
      self?: Metadata;
    }
    const metadata: Metadata = {};
    metadata.self = metadata;
    const tree = {
      metadata,
      properties: { children: { type: "array", items: { $ref: "#" } } },
    };
    const bundled = await $RefParser.bundle<{ children: { items: typeof tree } }>(
      rootUrl,
      { children: { $ref: "tree.json#/properties/children", maxItems: 1 } },
      { resolve: { mem: { canRead: /^mem:/, read: () => tree } } },
    );
    const copied = bundled.children.items;
    expect(copied.metadata.self).toBe(copied.metadata);
    expect(copied.properties.children.items).toEqual({ $ref: "#/children/items" });
    expect(copied.properties.children).not.toHaveProperty("maxItems");
  });

  it("preserves escaped pointer tokens while retaining a recursive source", async () => {
    const bundled = await $RefParser.bundle(
      rootUrl,
      { "child/list~": { $ref: "tree.json#/properties/child~1list~0", maxItems: 1 } },
      {
        resolve: resolverFor({
          [treeUrl]: {
            type: "object",
            properties: {
              "child/list~": { type: "array", items: { $ref: "#" } },
            },
          },
        }),
      },
    );

    const dereferenced = await restoreBundle<{ "child/list~": ChildArray<"child/list~"> }>(bundled);
    const children = dereferenced["child/list~"];
    expect(children.maxItems).toBe(1);
    expect(children.items.properties["child/list~"]).not.toHaveProperty("maxItems");
    expect(children.items.properties["child/list~"].items).toBe(children.items);
  });

  it("does not propagate a sibling override along the recursive ancestor path", async () => {
    const directlyDereferenced = await $RefParser.dereference<{ children: ChildArray }>(
      rootUrl,
      { children: { $ref: "tree.json#/properties/children", items: { title: "Immediate item only" } } },
      {
        resolve: resolverFor({
          [treeUrl]: {
            type: "object",
            properties: {
              children: { type: "array", items: { $ref: "#" } },
            },
          },
        }),
      },
    );
    expect(directlyDereferenced.children.items.properties.children.items).not.toHaveProperty("title");

    const bundled = await $RefParser.bundle(
      rootUrl,
      { children: { $ref: "tree.json#/properties/children", items: { title: "Immediate item only" } } },
      {
        resolve: resolverFor({
          [treeUrl]: {
            type: "object",
            properties: {
              children: { type: "array", items: { $ref: "#" } },
            },
          },
        }),
      },
    );

    const dereferenced = await restoreBundle<{ children: ChildArray }>(bundled);
    const firstItem = dereferenced.children.items;
    const recursiveItem = firstItem.properties.children.items;
    expect(firstItem.title).toBe("Immediate item only");
    expect(recursiveItem).not.toHaveProperty("title");
    expect(recursiveItem.properties.children.items).toBe(recursiveItem);
  });

  for (const optimizeInternalRefs of [true, false]) {
    it(`retains a self-reference under an overridden child (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      interface Branch {
        name: string;
        next: Branch;
      }
      const schema = { tree: { $ref: "tree.json", left: { name: "Local left" }, right: { name: "Local right" } } };
      const options = {
        resolve: resolverFor({
          [treeUrl]: {
            left: { name: "Original left", next: { $ref: "#/left" } },
            right: { name: "Original right", next: { $ref: "#/right" } },
          },
        }),
        bundle: { optimizeInternalRefs },
        mutateInputSchema: false,
      };
      interface Schema {
        tree: { left: Branch; right: Branch };
      }
      const direct = await $RefParser.dereference<Schema>(rootUrl, schema, options);
      const bundled = await $RefParser.bundle(rootUrl, schema, options);
      const reopened = await restoreBundle<Schema>(bundled);
      for (const { tree } of [direct, reopened]) {
        for (const key of ["left", "right"] as const) {
          expect(tree[key].name).toBe(`Local ${key}`);
          expect(tree[key].next.name).toBe(`Original ${key}`);
          expect(tree[key].next.next).toBe(tree[key].next);
        }
        expect(tree.left.next).not.toBe(tree.right.next);
      }
    });

    it(`keeps sibling constraints out of the recursive source (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      const bundled = await $RefParser.bundle(
        rootUrl,
        { children: { $ref: "tree.json#/properties/children", maxItems: 1 } },
        {
          bundle: { optimizeInternalRefs },
          resolve: resolverFor({
            [treeUrl]: {
              type: "object",
              properties: {
                children: { type: "array", items: { $ref: "#" } },
              },
            },
          }),
        },
      );

      // Serialization also checks that bundling did not introduce an object cycle.
      const dereferenced = await restoreBundle<{ children: ChildArray }>(bundled);
      const children = dereferenced.children;
      const recursiveChildren = children.items.properties.children;
      expect(children.type).toBe("array");
      expect(children.maxItems).toBe(1);
      expect(recursiveChildren.type).toBe("array");
      expect(recursiveChildren).not.toHaveProperty("maxItems");
      expect(recursiveChildren.items).toBe(children.items);
    });

    it(`retains later external inlines along a deeper recursive path (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      const bundled = await $RefParser.bundle(
        rootUrl,
        { children: { $ref: "tree.json#/properties/children", maxItems: 1 } },
        {
          bundle: { optimizeInternalRefs },
          resolve: resolverFor({
            [treeUrl]: {
              type: "object",
              properties: {
                children: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      next: { $ref: "#" },
                      payload: { $ref: "z-payload.json" },
                    },
                  },
                },
              },
            },
            "mem://schemas/z-payload.json": { type: "string", minLength: 2 },
          }),
        },
      );

      const dereferenced = await restoreBundle<{ children: NestedChildArray }>(bundled);
      const children = dereferenced.children;
      const tree = children.items.properties.next;
      const recursiveChildren = tree.properties.children;
      expect(children.maxItems).toBe(1);
      expect(recursiveChildren).not.toHaveProperty("maxItems");
      expect(recursiveChildren.items.properties.next).toBe(tree);
      expect(children.items.properties.payload).toEqual({ type: "string", minLength: 2 });
      expect(recursiveChildren.items.properties.payload).toEqual({ type: "string", minLength: 2 });
    });
  }
});
