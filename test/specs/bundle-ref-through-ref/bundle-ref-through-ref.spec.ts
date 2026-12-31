import { assert, describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";
import Pointer from "../../../lib/pointer.js";
import { isObject } from "../../../lib/util/reference-location.js";
import externalSchema from "./schemaB.json";

// A JSON Pointer must work by literal lookup, without following a $ref on the way.
function lookup(schema: unknown, pointer: string) {
  let target = schema;
  for (const token of Pointer.parse(pointer)) {
    assert(isObject(target), pointer);
    expect(Object.hasOwn(target, token), pointer).toBe(true);
    target = target[token];
  }
  return target;
}

function checkReferences(schema: unknown) {
  function visit(value: unknown) {
    if (!isObject(value)) {
      return;
    }
    if (typeof value.$ref === "string") {
      expect(value.$ref).toMatch(/^#/);
      lookup(schema, value.$ref);
    }
    Object.values(value).forEach(visit);
  }
  visit(schema);
}

async function reopenNestedResource(bundle: object) {
  const resolved = await $RefParser.dereference(
    "https://example.com/relocated.json",
    JSON.parse(JSON.stringify(bundle)),
    { resolve: { file: false, http: false } },
  );
  const properties = lookup(resolved, "#/$defs/Sub/properties");
  assert(isObject(properties));
  return properties;
}

describe("Issue #338: bundle() should not create refs through refs", () => {
  it.each(["purchase Rate", "purchase%20Rate", "purchase/Rate", "purchase~Rate"])(
    "optimizes references through property names containing special characters (%s)",
    async (propertyName) => {
      const document = structuredClone(externalSchema);
      const properties: Record<string, { $ref: string }> = document.definitions.SupplierPriceElement.properties;
      properties[propertyName] = properties.purchaseRate;
      delete properties.purchaseRate;

      const schema = await $RefParser.bundle(
        { $ref: "mem://external#/definitions/SupplierPriceElement" },
        { resolve: { memory: { canRead: /^mem:/, read: document } } },
      );

      checkReferences(schema);
    },
  );

  it("should produce valid bundled output where no $ref path traverses through another $ref", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel("test/specs/bundle-ref-through-ref/schemaA.json"));

    checkReferences(schema);
  });

  it("resolves multi-level nested $ref chains when bundling an external schema", async () => {
    // The different path lengths make the bundler relocate Box, Mid and Leaf
    // in the same pass. Each proposed rewrite still sees the previous aliases.
    const externalDocument = {
      definitions: {
        Root: {
          type: "object",
          properties: {
            b: { $ref: "#/definitions/WrapB" },
            aa: { p: { $ref: "#/definitions/Box" } },
            longer: { $ref: "#/definitions/Box" },
            zzzzzz: { $ref: "#/definitions/WrapZ" },
          },
        },
        WrapB: {
          properties: {
            sub: {
              properties: {
                mid: { $ref: "#/definitions/Mid" },
              },
            },
          },
        },
        Box: {
          properties: {
            mid: { $ref: "#/definitions/Mid" },
          },
        },
        Mid: {
          properties: {
            leaf: { $ref: "#/definitions/Leaf" },
          },
        },
        WrapZ: {
          properties: {
            inner: {
              properties: {
                deep: {
                  properties: {
                    nested: { $ref: "#/definitions/WrapZ2" },
                  },
                },
              },
            },
          },
        },
        WrapZ2: {
          properties: {
            leaf: { $ref: "#/definitions/Leaf" },
          },
        },
        Leaf: { type: "string" },
      },
    };

    const schema = await $RefParser.bundle(
      { $ref: "mem://external#/definitions/Root" },
      { resolve: { file: false, http: false, memory: { canRead: /^mem:/, read: externalDocument } } },
    );

    const mid = "#/properties/longer/properties/mid";
    const leaf = mid + "/properties/leaf";
    const use = "#/properties/zzzzzz/properties/inner/properties/deep/properties/nested/properties/leaf";
    expect(lookup(schema, "#/properties/aa/p")).toEqual({ $ref: "#/properties/longer" });
    expect(lookup(schema, "#/properties/b/properties/sub/properties/mid")).toEqual({ $ref: mid });
    expect(lookup(schema, use)).toEqual({ $ref: leaf });
    checkReferences(schema);

    const dereferenced = await $RefParser.dereference(
      "mem://relocated/bundle.json",
      JSON.parse(JSON.stringify(schema)),
      {
        resolve: { file: false, http: false },
      },
    );
    expect(lookup(dereferenced, use)).toBe(lookup(dereferenced, leaf));
  });

  for (const optimizeInternalRefs of [true, false]) {
    it(`resolves multi-hop chains and root "#" refs inside a nested $id resource (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      const input = {
        $id: "https://example.com/root.json",
        $defs: {
          Sub: {
            $id: "https://example.com/sub.json",
            properties: {
              self: { $ref: "#" },
              selfAlias: { $ref: "#/properties/self" },
              alias1: { $ref: "#/properties/leaf" },
              alias2: { $ref: "#/properties/alias1" },
              extended: { $ref: "#/properties/alias2", sibling: { value: { type: "number" } } },
              leaf: { properties: { "name/value~%20": { type: "string" } } },
              viaSelf: { $ref: "#/properties/self/properties/leaf" },
              viaSelfAlias: { $ref: "#/properties/selfAlias/properties/leaf/properties/name~1value~0%2520" },
              viaChainDeep: { $ref: "#/properties/alias2/properties/name~1value~0%2520" },
              viaChainShallow: { $ref: "#/properties/alias2/properties" },
              viaExtendedTarget: { $ref: "#/properties/extended/properties/name~1value~0%2520" },
              viaExtendedSibling: { $ref: "#/properties/extended/sibling/value" },
            },
          },
        },
      };

      const bundled = await $RefParser.bundle<typeof input>(structuredClone(input), {
        bundle: { optimizeInternalRefs },
        resolve: { file: false, http: false },
      });

      const sub = bundled.$defs.Sub.properties;
      if (optimizeInternalRefs) {
        const name = "#/properties/leaf/properties/name~1value~0%2520";
        expect(sub.viaSelf.$ref).toBe("#/properties/leaf");
        expect(sub.viaSelfAlias.$ref).toBe(name);
        expect(sub.viaChainDeep.$ref).toBe(name);
        expect(sub.viaChainShallow.$ref).toBe("#/properties/leaf/properties");
        expect(sub.viaExtendedTarget.$ref).toBe(name);
        expect(sub.viaExtendedSibling.$ref).toBe("#/properties/extended/sibling/value");
        checkReferences(bundled.$defs.Sub);
      } else {
        expect(sub).toEqual(input.$defs.Sub.properties);
      }

      const resolvedSub = await reopenNestedResource(bundled);
      expect(resolvedSub.viaSelf).toBe(resolvedSub.leaf);
      expect(resolvedSub.viaSelfAlias).toEqual({ type: "string" });
      expect(resolvedSub.viaChainDeep).toEqual({ type: "string" });
      expect(resolvedSub.viaChainShallow).toBe(lookup(resolvedSub, "#/leaf/properties"));
      expect(resolvedSub.viaExtendedTarget).toEqual({ type: "string" });
      expect(resolvedSub.viaExtendedSibling).toEqual({ type: "number" });
    });
  }

  it("terminates safely when a nested resource has cyclic intermediate $refs", async () => {
    const schema = {
      $id: "https://example.com/root.json",
      $defs: {
        Sub: {
          $id: "https://example.com/sub.json",
          properties: {
            a: { $ref: "#/properties/b" },
            b: { $ref: "#/properties/a" },
            direct: { $ref: "#/properties/a" },
            self: { $ref: "#" },
            leaf: { type: "string" },
            doubleSelf: { $ref: "#/properties/self/properties/self/properties/leaf" },
          },
        },
      },
    };

    const bundled = await $RefParser.bundle<typeof schema>(structuredClone(schema), {
      resolve: { file: false, http: false },
    });
    expect(bundled.$defs.Sub.properties.a.$ref).toBe("#/properties/b");
    expect(bundled.$defs.Sub.properties.b.$ref).toBe("#/properties/a");
    expect(bundled.$defs.Sub.properties.direct.$ref).toBe("#/properties/a");
    expect(bundled.$defs.Sub.properties.self.$ref).toBe("#");
    expect(bundled.$defs.Sub.properties.doubleSelf.$ref).toBe("#/properties/leaf");
  });

  it.each([false, true])("respects nested $id boundaries through aliases (extended: %s)", async (extended) => {
    const schema = {
      $id: "https://example.com/root.json",
      $defs: {
        decoy: { value: { type: "number" } },
        Sub: {
          $id: "https://example.com/sub.json",
          $defs: { decoy: { value: { type: "string" } } },
          properties: {
            // The extended form retains its path until the final optimization pass.
            inner: { $ref: "#/$defs/decoy", ...(extended && { title: "Nested" }) },
          },
        },
        outerAlias: { $ref: "#/$defs/Sub" },
      },
      properties: {
        crossResource: { $ref: "#/$defs/outerAlias/properties/inner/value" },
      },
    };

    const bundled = await $RefParser.bundle<typeof schema>(structuredClone(schema), {
      resolve: { file: false, http: false },
    });

    // Must not resolve Sub's inner "#/$defs/decoy" against the root resource's decoy.
    expect(bundled.properties.crossResource.$ref).not.toBe("#/$defs/decoy/value");
    const dereferenced = await $RefParser.dereference<{ properties: { crossResource: { type: string } } }>(
      "https://example.com/relocated.json",
      JSON.parse(JSON.stringify(bundled)),
      { resolve: { file: false, http: false } },
    );
    expect(dereferenced.properties.crossResource).toEqual({ type: "string" });
  });

  it("can revisit a root reference after consuming a pointer token", async () => {
    const schema = {
      $id: "https://example.com/root.json",
      $defs: {
        Sub: {
          $id: "https://example.com/sub.json",
          properties: {
            self: { $ref: "#" },
            alias: { $ref: "#/properties/self/properties/leaf" },
            wrap: { $ref: "#/properties/self/properties/self" },
            leaf: { properties: { x: { type: "string" } } },
            viaAlias: { $ref: "#/properties/self/properties/alias/properties/x" },
            viaDoubleWrap: { $ref: "#/properties/wrap/properties/wrap/properties/leaf" },
          },
        },
      },
    };

    const bundled = await $RefParser.bundle<typeof schema>(structuredClone(schema), {
      resolve: { file: false, http: false },
    });

    const sub = bundled.$defs.Sub.properties;
    expect(sub.alias.$ref).toBe("#/properties/leaf");
    expect(sub.wrap.$ref).toBe("#/properties/self");
    expect(sub.viaAlias.$ref).toBe("#/properties/leaf/properties/x");
    expect(sub.viaDoubleWrap.$ref).toBe("#/properties/leaf");

    const resolvedSub = await reopenNestedResource(bundled);
    expect(resolvedSub.viaAlias).toBe(lookup(resolvedSub, "#/leaf/properties/x"));
    expect(resolvedSub.viaDoubleWrap).toBe(resolvedSub.leaf);
  });

  it.each([true, false])("preserves merged siblings behind aliases (mergeKeys: %s)", async (mergeKeys) => {
    const sub = {
      $id: "https://example.com/sub.json",
      use: { $ref: "#/alias2/properties/shared/properties/value" },
      selectedType: { $ref: "#/alias2/properties/shared/properties/value/type" },
      alias2: { $ref: "#/alias1" },
      alias1: { $ref: "#/overlay" },
      overlay: { $ref: "#/base", properties: { shared: { $ref: "#/other" } } },
      base: { properties: { shared: { properties: { value: { type: "string" } } } } },
      other: { properties: { value: { type: "number" } } },
    };
    const schema = { $id: "https://example.com/root.json", $defs: { sub } };
    const options = { resolve: { file: false, http: false }, dereference: { mergeKeys } } as const;
    const direct = await $RefParser.dereference(structuredClone(schema), options);
    const bundled = await $RefParser.bundle(schema, options);
    const restored = await $RefParser.dereference(
      "https://elsewhere.example/bundle.json",
      JSON.parse(JSON.stringify(bundled)),
      options,
    );
    const type = mergeKeys ? "string" : "number";
    expect(direct).toMatchObject({ $defs: { sub: { use: { type }, selectedType: type } } });
    expect(restored).toEqual(direct);
  });

  it("terminates safely on expanding cyclic pointers with continueOnError", async () => {
    const schema = {
      $id: "https://example.com/root.json",
      $defs: {
        Sub: {
          $id: "https://example.com/sub.json",
          properties: {
            a: { $ref: "#/properties/b/sub" },
            b: { $ref: "#/properties/a/sub" },
            target: { $ref: "#/properties/a/x" },
          },
        },
      },
    };

    await expect(
      $RefParser.bundle(structuredClone(schema), {
        continueOnError: true,
        resolve: { file: false, http: false },
      }),
    ).rejects.toMatchObject({
      name: "JSONParserErrorGroup",
      errors: expect.arrayContaining([expect.objectContaining({ code: "EMISSINGPOINTER" })]),
    });
  });
});
