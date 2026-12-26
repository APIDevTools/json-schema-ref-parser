import { assert, describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";
import Pointer from "../../../lib/pointer.js";
import { isObject } from "../../../lib/util/reference-location.js";
import externalSchema from "./schemaB.json";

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

      function checkReferences(value: unknown) {
        if (!isObject(value)) {
          return;
        }
        if ("$ref" in value && typeof value.$ref === "string") {
          let target: unknown = schema;
          for (const token of Pointer.parse(value.$ref)) {
            assert(isObject(target), value.$ref);
            expect(Object.hasOwn(target, token), value.$ref).toBe(true);
            target = target[token];
          }
        }
        Object.values(value).forEach(checkReferences);
      }
      checkReferences(schema);
    },
  );

  it("should produce valid bundled output where no $ref path traverses through another $ref", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel("test/specs/bundle-ref-through-ref/schemaA.json"));

    const bundledStr = JSON.stringify(schema, null, 2);

    // Collect all $ref values in the bundled schema
    const refs: string[] = [];
    function collectRefs(obj: unknown, path: string) {
      if (!isObject(obj)) {
        return;
      }
      if (Array.isArray(obj)) {
        obj.forEach((item: unknown, i) => collectRefs(item, `${path}/${i}`));
        return;
      }
      for (const [key, val] of Object.entries(obj)) {
        if (key === "$ref" && typeof val === "string") {
          refs.push(val);
        } else {
          collectRefs(val, `${path}/${key}`);
        }
      }
    }
    collectRefs(schema, "#");

    // For each $ref, verify the path can be resolved by walking the literal
    // object structure (without following $ref indirection)
    for (const ref of refs) {
      if (!ref.startsWith("#/")) {
        continue;
      }

      const segments = ref.slice(2).split("/");
      let current: unknown = schema;
      let valid = true;
      let failedAt = "";

      for (const seg of segments) {
        if (!isObject(current)) {
          valid = false;
          failedAt = seg;
          break;
        }
        // If the current value at this path is itself a $ref, the path is invalid
        // (JSON pointer resolution doesn't follow $ref indirection)
        if ("$ref" in current && typeof current.$ref === "string" && seg !== "$ref") {
          // This position has a $ref - the pointer can't traverse through it
          valid = false;
          failedAt = `$ref at ${seg}`;
          break;
        }
        const idx = Array.isArray(current) ? parseInt(seg) : seg;
        current = current[idx];
      }

      expect(
        valid,
        `$ref "${ref}" traverses through another $ref (failed at: ${failedAt}). Bundled:\n${bundledStr}`,
      ).toBe(true);
    }
  });

  it("resolves multi-level nested $ref chains when bundling an external schema", async () => {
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

    interface BundledRoot {
      properties: {
        b: { properties: { sub: { properties: { mid: { $ref: string } } } } };
        aa: { p: { $ref: string } };
        longer: { properties: { mid: { properties: { leaf: { type: string } } } } };
        zzzzzz: {
          properties: {
            inner: {
              properties: {
                deep: {
                  properties: {
                    nested: { properties: { leaf: { $ref: string } } };
                  };
                };
              };
            };
          };
        };
      };
    }

    const schema = await $RefParser.bundle<BundledRoot>(
      { $ref: "mem://external#/definitions/Root" },
      { resolve: { file: false, http: false, memory: { canRead: /^mem:/, read: externalDocument } } },
    );

    expect(schema.properties.aa.p.$ref).toBe("#/properties/longer");
    expect(schema.properties.b.properties.sub.properties.mid.$ref).toBe("#/properties/longer/properties/mid");
    expect(schema.properties.zzzzzz.properties.inner.properties.deep.properties.nested.properties.leaf.$ref).toBe(
      "#/properties/longer/properties/mid/properties/leaf",
    );

    // Every internal $ref must walk literal properties without traversing through another $ref.
    function checkReferences(value: unknown) {
      if (!isObject(value)) {
        return;
      }
      if ("$ref" in value && typeof value.$ref === "string" && value.$ref.startsWith("#/")) {
        let target: unknown = schema;
        for (const token of Pointer.parse(value.$ref)) {
          assert(isObject(target), value.$ref);
          expect(Object.hasOwn(target, token), value.$ref).toBe(true);
          target = target[token];
        }
      }
      Object.values(value).forEach(checkReferences);
    }
    checkReferences(schema);

    const dereferenced = await $RefParser.dereference<{
      properties: {
        longer: { properties: { mid: { properties: { leaf: { type: string } } } } };
        zzzzzz: {
          properties: {
            inner: {
              properties: {
                deep: {
                  properties: {
                    nested: { properties: { leaf: { type: string } } };
                  };
                };
              };
            };
          };
        };
      };
    }>("mem://relocated/bundle.json", JSON.parse(JSON.stringify(schema)), {
      resolve: { file: false, http: false },
    });
    expect(dereferenced.properties.zzzzzz.properties.inner.properties.deep.properties.nested.properties.leaf).toBe(
      dereferenced.properties.longer.properties.mid.properties.leaf,
    );
  });

  for (const optimizeInternalRefs of [true, false]) {
    it(`resolves multi-hop chains and root "#" refs inside a nested $id resource (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      interface NestedResource {
        $defs: {
          Sub: {
            $id: string;
            properties: {
              self: { $ref: string };
              selfAlias: { $ref: string };
              alias1: { $ref: string };
              alias2: { $ref: string };
              extended: { $ref: string; sibling: { value: { type: string } } };
              leaf: { properties: { "name/value~%20": { type: string } } };
              viaSelf: { $ref: string };
              viaSelfAlias: { $ref: string };
              viaChainDeep: { $ref: string };
              viaChainShallow: { $ref: string };
              viaExtendedTarget: { $ref: string };
              viaExtendedSibling: { $ref: string };
            };
          };
        };
      }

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

      const bundled = await $RefParser.bundle<NestedResource>(structuredClone(input), {
        bundle: { optimizeInternalRefs },
        resolve: { file: false, http: false },
      });

      const sub = bundled.$defs.Sub.properties;
      expect(sub.viaSelf.$ref).toBe(optimizeInternalRefs ? "#/properties/leaf" : "#/properties/self/properties/leaf");
      expect(sub.viaSelfAlias.$ref).toBe(
        optimizeInternalRefs
          ? "#/properties/leaf/properties/name~1value~0%2520"
          : "#/properties/selfAlias/properties/leaf/properties/name~1value~0%2520",
      );
      expect(sub.viaChainDeep.$ref).toBe(
        optimizeInternalRefs
          ? "#/properties/leaf/properties/name~1value~0%2520"
          : "#/properties/alias2/properties/name~1value~0%2520",
      );
      expect(sub.viaChainShallow.$ref).toBe(
        optimizeInternalRefs ? "#/properties/leaf/properties" : "#/properties/alias2/properties",
      );
      expect(sub.viaExtendedTarget.$ref).toBe(
        optimizeInternalRefs
          ? "#/properties/leaf/properties/name~1value~0%2520"
          : "#/properties/extended/properties/name~1value~0%2520",
      );
      expect(sub.viaExtendedSibling.$ref).toBe("#/properties/extended/sibling/value");

      const dereferenced = await $RefParser.dereference<{
        $defs: {
          Sub: {
            properties: {
              leaf: { properties: { "name/value~%20": { type: string } } };
              viaSelf: { properties: { "name/value~%20": { type: string } } };
              viaSelfAlias: { type: string };
              viaChainDeep: { type: string };
              viaChainShallow: { "name/value~%20": { type: string } };
              viaExtendedTarget: { type: string };
              viaExtendedSibling: { type: string };
            };
          };
        };
      }>("https://example.com/relocated.json", JSON.parse(JSON.stringify(bundled)), {
        resolve: { file: false, http: false },
      });

      const resolvedSub = dereferenced.$defs.Sub.properties;
      expect(resolvedSub.viaSelf).toBe(resolvedSub.leaf);
      expect(resolvedSub.viaSelfAlias).toEqual({ type: "string" });
      expect(resolvedSub.viaChainDeep).toEqual({ type: "string" });
      expect(resolvedSub.viaChainShallow).toBe(resolvedSub.leaf.properties);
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

  it("does not cross nested $id resource boundaries when following chained $refs", async () => {
    const schema = {
      $id: "https://example.com/root.json",
      $defs: {
        decoy: { value: { type: "number" } },
        Sub: {
          $id: "https://example.com/sub.json",
          $defs: { decoy: { value: { type: "string" } } },
          properties: {
            inner: { $ref: "#/$defs/decoy" },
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

  it("resolves non-cyclic chains where intermediate $refs revisit a root ref at equal or greater suffix length", async () => {
    interface RevisitSchema {
      $defs: {
        Sub: {
          $id: string;
          properties: {
            self: { $ref: string };
            alias: { $ref: string };
            wrap: { $ref: string };
            leaf: { properties: { x: { type: string } } };
            viaAlias: { $ref: string };
            viaDoubleWrap: { $ref: string };
          };
        };
      };
    }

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

    const bundled = await $RefParser.bundle<RevisitSchema>(structuredClone(schema), {
      resolve: { file: false, http: false },
    });

    const sub = bundled.$defs.Sub.properties;
    expect(sub.alias.$ref).toBe("#/properties/leaf");
    expect(sub.wrap.$ref).toBe("#/properties/self");
    expect(sub.viaAlias.$ref).toBe("#/properties/leaf/properties/x");
    expect(sub.viaDoubleWrap.$ref).toBe("#/properties/leaf");

    const dereferenced = await $RefParser.dereference<{
      $defs: {
        Sub: {
          properties: {
            leaf: { properties: { x: { type: string } } };
            viaAlias: { type: string };
            viaDoubleWrap: { properties: { x: { type: string } } };
          };
        };
      };
    }>("https://example.com/relocated.json", JSON.parse(JSON.stringify(bundled)), {
      resolve: { file: false, http: false },
    });

    const resolvedSub = dereferenced.$defs.Sub.properties;
    expect(resolvedSub.viaAlias).toBe(resolvedSub.leaf.properties.x);
    expect(resolvedSub.viaDoubleWrap).toBe(resolvedSub.leaf);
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
    ).rejects.toThrow();
  });
});
