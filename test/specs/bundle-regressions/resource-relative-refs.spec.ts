import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { resolverFor } from "../../utils/helper.js";

const rootUrl = "mem://schemas/root.json";
const relocatedUrl = "mem://relocated/bundle.json";
const draft2020 = "https://json-schema.org/draft/2020-12/schema";
const payload = { type: "object", properties: { name: { type: "string" } } };

interface Ref {
  $ref: string;
}

interface Resource<P> {
  $id: string;
  properties: P;
}

interface SearchDocument<P, Siblings = unknown> {
  properties: { search: Resource<P> } & Siblings;
}

interface PayloadPair<T = typeof payload> {
  test1: typeof payload;
  test2: T;
}

async function relocate<T extends object>(schema: unknown) {
  return $RefParser.dereference<T>(relocatedUrl, JSON.parse(JSON.stringify(schema)), {
    resolve: resolverFor({}),
  });
}

describe("bundling resource-relative references", () => {
  it.each([
    ["../", "./"],
    ["../team:blue", "mem://schemas/api/team:blue"],
  ])("keeps the canonical resource address when moving %s", async (id, expected) => {
    const root = "mem://schemas/api/root.json";
    const input = { $id: root, imported: { $ref: "nested/child.json" } };
    const bundled = await $RefParser.bundle(root, input, {
      resolve: resolverFor({
        "mem://schemas/api/nested/child.json": {
          $id: id,
          label: { type: "string" },
          selected: { $ref: "#/label" },
        },
      }),
    });
    expect(bundled).toMatchObject({ imported: { $id: expected } });
    const { imported } = await relocate<{ imported: { label: object; selected: object } }>(bundled);
    expect(imported.selected).toEqual({ type: "string" });
    expect(imported.selected).toBe(imported.label);
  });

  it("uses the draft of the inlined root when locating nested resources", async () => {
    interface InnerDocument<T> {
      definitions: { inner: { properties: { a: typeof payload; b: T } } };
    }
    const bundled = await $RefParser.bundle<InnerDocument<Ref>>(
      rootUrl,
      { $id: rootUrl, $ref: "mem://other/index.json" },
      {
        resolve: resolverFor({
          "mem://other/index.json": {
            $schema: "http://json-schema.org/draft-04/schema#",
            definitions: {
              inner: {
                id: "nested.json",
                properties: { a: { $ref: "child.json" }, b: { $ref: "child.json" } },
              },
            },
          },
          "mem://other/child.json": payload,
        }),
      },
    );

    expect(bundled.definitions.inner.properties.b.$ref).toBe("#/properties/a");
    const { a, b } = (await relocate<InnerDocument<typeof payload>>(bundled)).definitions.inner.properties;
    expect(a).toEqual(payload);
    expect(b).toBe(a);
  });

  for (const optimizeInternalRefs of [true, false]) {
    describe(`optimizeInternalRefs: ${optimizeInternalRefs}`, () => {
      it("preserves a deeply shared schema while remapping references", async () => {
        type Shared = { type: string } | { properties: { left: Shared; right: Shared } };
        let shared: Shared = { type: "string" };
        for (let depth = 0; depth < 26; depth++) {
          shared = { properties: { left: shared, right: shared } };
        }
        const bundled = await $RefParser.bundle<{ definitions: { b: Ref }; properties: { shared: Shared } }>(
          rootUrl,
          {
            $schema: draft2020,
            definitions: { a: { $ref: "payload.json" }, b: { $ref: "payload.json" } },
            properties: { shared },
          },
          {
            bundle: { optimizeInternalRefs },
            resolve: resolverFor({ "mem://schemas/payload.json": payload }),
          },
        );
        expect(bundled.definitions.b.$ref).toBe("#/definitions/a");
        expect(bundled.properties.shared).toBe(shared);
        assert("properties" in shared);
        expect(shared.properties.left).toBe(shared.properties.right);
      });

      for (const pageRef of ["#/$defs/page", "resource.json#/$defs/page"]) {
        it(`keeps repeated refs portable without a root $id and preserves ${pageRef}`, async () => {
          const bundled = await $RefParser.bundle<SearchDocument<PayloadPair<Ref> & { page: Ref }>>(
            rootUrl,
            {
              $schema: draft2020,
              properties: { search: { $ref: "source.json" } },
            },
            {
              bundle: { optimizeInternalRefs },
              resolve: resolverFor({
                "mem://schemas/source.json": {
                  $id: "resource.json",
                  $defs: { page: { type: "integer" } },
                  properties: {
                    test1: { $ref: "payload.json" },
                    test2: { $ref: "payload.json" },
                    page: { $ref: pageRef },
                  },
                },
                "mem://schemas/payload.json": payload,
              }),
            },
          );

          expect(bundled.properties.search.$id).toBe("resource.json");
          expect(bundled.properties.search.properties.test2.$ref).toBe("#/properties/test1");
          expect(bundled.properties.search.properties.page.$ref).toBe(pageRef);
          expect(JSON.stringify(bundled)).not.toContain(rootUrl);

          const dereferenced = await relocate<SearchDocument<PayloadPair & { page: { type: string } }>>(bundled);
          const search = dereferenced.properties.search;
          expect(search.properties.test2).toEqual(payload);
          expect(search.properties.test2).toBe(search.properties.test1);
          expect(search.properties.page).toEqual({ type: "integer" });
        });
      }

      it("uses the innermost resource root after relocating nested relative identifiers", async () => {
        const bundled = await $RefParser.bundle<SearchDocument<{ inner: Resource<PayloadPair<Ref>> }>>(
          rootUrl,
          { $schema: draft2020, properties: { search: { $ref: "source.json" } } },
          {
            bundle: { optimizeInternalRefs },
            resolve: resolverFor({
              "mem://schemas/source.json": {
                $id: "outer/resource.json",
                properties: {
                  inner: {
                    $id: "inner/resource.json",
                    properties: {
                      test1: { $ref: "../../payload.json" },
                      test2: { $ref: "../../payload.json" },
                    },
                  },
                },
              },
              "mem://schemas/payload.json": payload,
            }),
          },
        );

        expect(bundled.properties.search.$id).toBe("outer/resource.json");
        const inner = bundled.properties.search.properties.inner;
        expect(inner.$id).toBe("inner/resource.json");
        expect(inner.properties.test2.$ref).toBe("#/properties/test1");
        expect(JSON.stringify(bundled)).not.toContain(rootUrl);
        const dereferenced = await relocate<SearchDocument<{ inner: Resource<PayloadPair> }>>(bundled);
        const restoredInner = dereferenced.properties.search.properties.inner;
        expect(restoredInner.properties.test2).toEqual(payload);
        expect(restoredInner.properties.test2).toBe(restoredInner.properties.test1);
      });

      it("preserves escaped tokens in resource-relative target paths", async () => {
        const bundled = await $RefParser.bundle<SearchDocument<{ repeat: Ref }>>(
          rootUrl,
          { $schema: draft2020, properties: { search: { $ref: "source.json" } } },
          {
            bundle: { optimizeInternalRefs },
            resolve: resolverFor({
              "mem://schemas/source.json": {
                $id: "resource.json",
                properties: {
                  "a/b~c": { $ref: "payload.json" },
                  repeat: { $ref: "payload.json#/properties/name~1value~0" },
                },
              },
              "mem://schemas/payload.json": {
                type: "object",
                properties: { "name/value~": { type: "string" } },
              },
            }),
          },
        );

        expect(bundled.properties.search.properties.repeat.$ref).toBe("#/properties/a~1b~0c/properties/name~1value~0");
        const dereferenced = await relocate<SearchDocument<{ repeat: { type: string } }>>(bundled);
        expect(dereferenced.properties.search.properties.repeat).toEqual({ type: "string" });
      });

      it("optimizes resource-relative pointers against that resource instead of a matching root path", async () => {
        const bundled = await $RefParser.bundle(
          rootUrl,
          {
            $id: rootUrl,
            $defs: { decoy: { type: "object", properties: { name: { type: "number" } } } },
            properties: {
              test1: { $ref: "#/$defs/decoy" },
              search: { $ref: "source.json" },
            },
          },
          {
            bundle: { optimizeInternalRefs },
            resolve: resolverFor({
              "mem://schemas/source.json": {
                $id: "resource.json",
                properties: {
                  test1: { $ref: "payload.json" },
                  test2: { $ref: "payload.json#/properties/name" },
                },
              },
              "mem://schemas/payload.json": payload,
            }),
          },
        );

        const dereferenced =
          await relocate<SearchDocument<PayloadPair<{ type: string }>, { test1: typeof payload }>>(bundled);
        expect(dereferenced.properties.search.properties.test2).toEqual({ type: "string" });
        expect(dereferenced.properties.test1.properties.name).toEqual({ type: "number" });
      });

      it("optimizes authored local pointers within their own resource", async () => {
        const bundled = await $RefParser.bundle<SearchDocument<{ b: Ref }>>(
          rootUrl,
          {
            $id: rootUrl,
            $defs: { decoy: { properties: { name: { type: "number" } } } },
            properties: {
              a: { $ref: "#/$defs/decoy" },
              search: {
                $id: "resource.json",
                $defs: { own: { properties: { name: { type: "string" } } } },
                properties: {
                  a: { $ref: "#/$defs/own" },
                  b: { $ref: "#/properties/a/properties/name" },
                },
              },
            },
          },
          { bundle: { optimizeInternalRefs }, resolve: resolverFor({}) },
        );

        expect(bundled.properties.search.properties.b.$ref).toBe(
          optimizeInternalRefs ? "#/$defs/own/properties/name" : "#/properties/a/properties/name",
        );
        const dereferenced =
          await relocate<SearchDocument<{ b: { type: string } }, { a: Pick<typeof payload, "properties"> }>>(bundled);
        expect(dereferenced.properties.search.properties.b).toEqual({ type: "string" });
        expect(dereferenced.properties.a.properties.name).toEqual({ type: "number" });
      });

      it("keeps a shared ref valid in different resource scopes", async () => {
        interface SharedDocument<T> {
          $defs: {
            a: Resource<{ a: typeof payload; repeat: T }>;
            b: Resource<{ repeat: T }>;
          };
        }
        const shared = { $ref: "mem://schemas/payload.json" };
        const bundled = await $RefParser.bundle<SharedDocument<Ref>>(
          rootUrl,
          {
            $id: rootUrl,
            $defs: {
              a: {
                $id: "a.json",
                properties: { a: { $ref: "mem://schemas/payload.json" }, repeat: shared },
              },
              b: { $id: "b.json", properties: { repeat: shared } },
            },
          },
          {
            bundle: { optimizeInternalRefs },
            resolve: resolverFor({ "mem://schemas/payload.json": payload }),
          },
        );

        expect(bundled.$defs.a.properties.repeat).toBe(bundled.$defs.b.properties.repeat);
        expect(bundled.$defs.a.properties.repeat.$ref).not.toMatch(/^#/);
        const dereferenced = await relocate<SharedDocument<typeof payload>>(bundled);
        expect(dereferenced.$defs.a.properties.repeat).toBe(dereferenced.$defs.a.properties.a);
        expect(dereferenced.$defs.b.properties.repeat).toBe(dereferenced.$defs.a.properties.a);
        expect(dereferenced.$defs.b.properties.repeat).toEqual(payload);
      });

      it("keeps recursive external subtrees portable inside a nested resource", async () => {
        const bundled = await $RefParser.bundle(
          rootUrl,
          { $schema: draft2020, properties: { search: { $ref: "source.json" } } },
          {
            bundle: { optimizeInternalRefs },
            resolve: resolverFor({
              "mem://schemas/source.json": {
                $id: "resource.json",
                properties: {
                  children: { $ref: "tree.json#/properties/children", maxItems: 1 },
                },
              },
              "mem://schemas/tree.json": {
                type: "object",
                properties: { children: { type: "array", items: { $ref: "#" } } },
              },
            }),
          },
        );

        expect(JSON.stringify(bundled)).not.toContain(rootUrl);
        interface Tree {
          properties: { children: { items: Tree } };
        }
        const dereferenced = await relocate<SearchDocument<{ children: { maxItems: number; items: Tree } }>>(bundled);
        const children = dereferenced.properties.search.properties.children;
        expect(children.maxItems).toBe(1);
        expect(children.items.properties.children).not.toHaveProperty("maxItems");
        expect(children.items.properties.children.items).toBe(children.items);
      });

      it("keeps document-relative behavior when the root does not enable schema identifier scopes", async () => {
        const bundled = await $RefParser.bundle(
          rootUrl,
          { properties: { search: { $ref: "source.json" } } },
          {
            bundle: { optimizeInternalRefs },
            resolve: resolverFor({
              "mem://schemas/source.json": {
                $id: "mem://schemas/resource.json",
                properties: {
                  test1: { $ref: "payload.json" },
                  test2: { $ref: "payload.json" },
                },
              },
              "mem://schemas/payload.json": payload,
            }),
          },
        );

        // Generic JSON does not activate nested $id semantics on subsequent
        // reads, even when an external document used those semantics itself.
        const dereferenced = await $RefParser.dereference<SearchDocument<PayloadPair>>(
          rootUrl,
          JSON.parse(JSON.stringify(bundled)),
          {
            resolve: resolverFor({}),
          },
        );
        const search = dereferenced.properties.search;
        expect(search.properties.test2).toEqual(payload);
        expect(search.properties.test2).toBe(search.properties.test1);
      });

      for (const draft of ["draft-04", "draft-07"]) {
        for (const nestedResource of [false, true]) {
          it(`keeps ${draft} plain-name identifiers in their containing ${nestedResource ? "nested" : "root"} resource`, async () => {
            const identifier = draft === "draft-04" ? "id" : "$id";
            const named = {
              [identifier]: "#foo",
              properties: {
                a: { $ref: "payload.json" },
                b: { $ref: "payload.json" },
              },
            };
            const definitions = nestedResource
              ? { resource: { [identifier]: "resource.json", definitions: { named } } }
              : { named };
            const bundled = await $RefParser.bundle(
              rootUrl,
              {
                $schema: `http://json-schema.org/${draft}/schema#`,
                [identifier]: rootUrl,
                definitions,
              },
              {
                bundle: { optimizeInternalRefs },
                resolve: resolverFor({ "mem://schemas/payload.json": { type: "string" } }),
              },
            );

            interface NamedDocument {
              definitions: {
                named: { id?: string; $id?: string; properties: Record<"a" | "b", { type: string }> };
              };
            }
            const containingResource = nestedResource
              ? (await relocate<{ definitions: { resource: NamedDocument } }>(bundled)).definitions.resource
              : await relocate<NamedDocument>(bundled);
            const restored = containingResource.definitions.named;
            expect(restored[identifier]).toBe("#foo");
            expect(restored.properties.b).toEqual({ type: "string" });
            expect(restored.properties.b).toBe(restored.properties.a);
          });
        }
      }

      for (const rootId of [undefined, rootUrl]) {
        it(`qualifies targets outside a nested resource ${rootId ? "with" : "without"} a root $id`, async () => {
          const bundled = await $RefParser.bundle<SearchDocument<Record<"test1" | "test2", Ref>>>(
            rootUrl,
            {
              $schema: draft2020,
              ...(rootId === undefined ? {} : { $id: rootId }),
              properties: { a: { $ref: "payload.json" }, search: { $ref: "source.json" } },
            },
            {
              bundle: { optimizeInternalRefs },
              resolve: resolverFor({
                "mem://schemas/source.json": {
                  $id: "resource.json",
                  properties: { test1: { $ref: "payload.json" }, test2: { $ref: "payload.json" } },
                },
                "mem://schemas/payload.json": payload,
              }),
            },
          );

          const search = bundled.properties.search;
          expect(search.$id).toBe("resource.json");
          expect(new URL(search.properties.test1.$ref, "mem://schemas/resource.json").href).toBe(
            `${rootUrl}#/properties/a`,
          );
          expect(search.properties.test2.$ref).toBe(search.properties.test1.$ref);
          if (rootId !== undefined) {
            const dereferenced = await relocate<SearchDocument<PayloadPair, { a: typeof payload }>>(bundled);
            expect(dereferenced.properties.search.properties.test1).toBe(dereferenced.properties.a);
            expect(dereferenced.properties.search.properties.test2).toEqual(payload);
          }
        });
      }
    });
  }
});
