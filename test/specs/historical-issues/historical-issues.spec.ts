import { CORE_SCHEMA, load, mergeTag } from "js-yaml";
import { describe, expect, it } from "vitest";
import $RefParser, { type FileInfo, MissingPointerError, ResolverError } from "../../../lib/index.js";
import type { DereferencedFixture } from "../../utils/dereferenced-fixture.js";
import type foo from "./fixtures/foo.json";
import type sub from "./fixtures/subfolder/sub.json";
import path from "../../utils/path.js";
import helper, { resolverFor } from "../../utils/helper.js";
import { inMemory, root } from "../stoplight/documents.js";
import { checkReferences, reopenBundle } from "../../utils/bundle.js";

/**
 * Regression tests for historical closed GitHub issues.
 * Each test references the original issue number and validates the fix.
 */
describe("Historical GitHub Issues", () => {
  describe("Circular References", () => {
    it("Issue #37: dereference() should handle self-referencing $ref", async () => {
      const schema = {
        type: "object",
        properties: {
          foo: {
            $ref: "#/properties/foo",
          },
        },
      };
      const parser = new $RefParser<typeof schema>();
      const result = await parser.dereference(schema, {
        dereference: { circular: true },
      });
      expect(parser.$refs.circular).to.equal(true);
      expect(result.properties.foo).toEqual({ $ref: "#/properties/foo" });
    });

    it("Issue #40: circular reference in array items should not cause stack overflow", async () => {
      const schema = {
        definitions: {
          MessagePart: {
            type: "object",
            properties: {
              parts: {
                type: "array",
                items: { $ref: "#/definitions/MessagePart" },
              },
            },
          },
        },
        title: "Message",
        type: "object",
        properties: {
          part: { $ref: "#/definitions/MessagePart" },
        },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(schema);
      expect(parser.$refs.circular).to.equal(true);
      expect(result.properties.part).toBe(result.definitions.MessagePart);
      expect(result.definitions.MessagePart.properties.parts.items).to.equal(result.definitions.MessagePart);
    });

    it("Issue #180: circular references should not cause infinite recursion", async () => {
      const schema = {
        definitions: {
          A: {
            type: "object",
            properties: {
              b: { $ref: "#/definitions/B" },
            },
          },
          B: {
            type: "object",
            properties: {
              a: { $ref: "#/definitions/A" },
            },
          },
        },
        type: "object",
        properties: {
          root: { $ref: "#/definitions/A" },
        },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(schema);
      expect(parser.$refs.circular).to.equal(true);
      expect(result.properties.root).toBe(result.definitions.A);
      expect(result.properties.root.properties.b).toBe(result.definitions.B);
      expect(result.properties.root.properties.b.properties.a).toBe(result.definitions.A);
    });

    it("Issue #217: pre-circular JS objects should be handled gracefully", async () => {
      interface LinkedSchema {
        type: string;
        properties: {
          pointer: LinkedSchema | null;
          [name: string]: { type: string } | null;
        };
      }

      const schema2: LinkedSchema = {
        type: "object",
        properties: {
          prop3: { type: "number" },
          prop4: { type: "number" },
          pointer: null,
        },
      };
      const schemaRoot = {
        type: "object",
        properties: {
          prop1: { type: "string" },
          prop2: { type: "string" },
          pointer: schema2,
        },
      };
      schema2.properties.pointer = schemaRoot;

      const parser = new $RefParser<typeof schemaRoot>();
      const result = await parser.dereference(schemaRoot);
      expect(parser.$refs.circular).to.equal(true);
      expect(result.properties.pointer.properties.pointer).to.equal(result);
    });

    it("Issue #219: can bundle a recursive schema before and after dereferencing", async () => {
      const schema = {
        definitions: { node: { properties: { child: { $ref: "#/definitions/node" } } } },
        properties: { root: { $ref: "#/definitions/node" } },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const bundled = await parser.bundle(structuredClone(schema));
      checkReferences(bundled);
      expect(bundled).toEqual(schema);

      // An existing JavaScript cycle stays a cycle when passed back to bundle().
      const graph = await parser.dereference(schema);
      const again = await parser.bundle(graph);
      expect(again.properties.root).toBe(again.definitions.node);
      expect(again.definitions.node.properties.child).toBe(again.definitions.node);
    });

    it("Issue #271: immediately circular schema should be detected without stack overflow", async () => {
      const schema = {
        components: {
          schemas: {
            responseSchema: {
              $ref: "#/components/schemas/responseSchema",
              description: "This is a description.",
            },
          },
        },
      };
      const parser = new $RefParser();
      const result = await parser.dereference(structuredClone(schema));
      expect(result).toEqual(schema);
      expect(parser.$refs.circular).to.equal(true);
    });

    it("Issue #104: circular ignore leaves recursive pointers intact and expands unrelated aliases", async () => {
      const schema = {
        definitions: {
          A: { properties: { prop: { $ref: "#/definitions/A" } } },
          label: { type: "string" },
        },
        properties: { b: { $ref: "#/definitions/A" }, name: { $ref: "#/definitions/label" } },
      };
      const parser = new $RefParser<typeof schema>();
      const result = await parser.dereference(structuredClone(schema), { dereference: { circular: "ignore" } });
      expect(parser.$refs.circular).toBe(true);
      expect(result.definitions.A.properties.prop).toEqual({ $ref: "#/definitions/A" });
      expect(result.properties.b).toEqual({ $ref: "#/definitions/A" });
      expect(result.properties.name).toBe(result.definitions.label);
      expect(JSON.parse(JSON.stringify(result))).toEqual({
        definitions: schema.definitions,
        properties: { b: schema.properties.b, name: { type: "string" } },
      });
    });

    it("Issue #407: onCircular callback should fire for all circular $ref occurrences", async () => {
      const schema = {
        $defs: {
          node: {
            type: "object",
            properties: {
              child: { $ref: "#/$defs/node" },
              sibling: { $ref: "#/$defs/node" },
            },
          },
        },
        $ref: "#/$defs/node",
      };
      const circularRefs: string[] = [];
      const parser = new $RefParser();
      await parser.dereference(root, schema, {
        dereference: {
          circular: "ignore",
          onCircular(refPath: string) {
            circularRefs.push(refPath);
          },
        },
      });
      expect(parser.$refs.circular).to.equal(true);
      // Both the root reference and its sibling $defs visit this pair.
      expect(new Set(circularRefs)).toEqual(
        new Set([root + "#/$defs/node/properties/child", root + "#/$defs/node/properties/sibling"]),
      );
    });

    // Reduced from https://spec.openapis.org/oas/3.2/schema/2025-09-17
    it("Issue #395: closes both callback and encoding cycles from the OpenAPI 3.2 schema", async () => {
      const schema = {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $defs: {
          "path-item": { properties: { get: { $ref: "#/$defs/operation" }, put: { $ref: "#/$defs/operation" } } },
          operation: {
            properties: { callbacks: { additionalProperties: { $ref: "#/$defs/callbacks-or-reference" } } },
          },
          "callbacks-or-reference": {
            if: { required: ["$ref"] },
            then: { $ref: "#/$defs/reference" },
            else: { $ref: "#/$defs/callbacks" },
          },
          reference: { required: ["$ref"] },
          callbacks: { $ref: "#/$defs/specification-extensions", additionalProperties: { $ref: "#/$defs/path-item" } },
          "specification-extensions": { patternProperties: { "^x-": true } },
          encoding: {
            properties: {
              encoding: { additionalProperties: { $ref: "#/$defs/encoding" } },
              prefixEncoding: { items: { $ref: "#/$defs/encoding" } },
              itemEncoding: { $ref: "#/$defs/encoding" },
            },
          },
        },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const { $defs } = await parser.dereference(schema);
      const pathItem = $defs["path-item"];
      expect(parser.$refs.circular).toBe(true);
      expect(pathItem.properties.get).toBe($defs.operation);
      expect(pathItem.properties.put).toBe($defs.operation);
      const callbacks = $defs.operation.properties.callbacks.additionalProperties;
      expect(callbacks.then).toBe($defs.reference);
      expect(callbacks.else.additionalProperties).toBe(pathItem);
      expect(callbacks.else.patternProperties).toEqual({ "^x-": true });
      const { encoding } = $defs;
      expect(encoding.properties.encoding.additionalProperties).toBe(encoding);
      expect(encoding.properties.prefixEncoding.items).toBe(encoding);
      expect(encoding.properties.itemEncoding).toBe(encoding);
    });
  });

  describe("Root-level $ref", () => {
    it("Issue #172: dereference should work when root object has $ref", async () => {
      const schema = {
        $schema: "http://json-schema.org/draft-06/schema#",
        $ref: "#/definitions/Row",
        definitions: {
          Row: {
            type: "object",
            additionalProperties: false,
            properties: {
              a: { type: "integer" },
              b: { type: "integer" },
            },
          },
        },
      };
      const parser = new $RefParser();
      const result = await parser.dereference(schema);
      expect(result).toEqual({
        $schema: schema.$schema,
        definitions: schema.definitions,
        type: "object",
        additionalProperties: false,
        properties: { a: { type: "integer" }, b: { type: "integer" } },
      });
    });

    it("Issue #174: $ref at root level should be fully replaced after dereference", async () => {
      const schema = {
        components: {
          schemas: {
            Pet: {
              type: "string",
            },
          },
        },
        $ref: "#/components/schemas/Pet",
      };
      const parser = new $RefParser();
      const result = await parser.dereference(schema);
      expect(result).not.toHaveProperty("$ref");
      expect(result).toEqual({ type: "string", components: schema.components });
    });

    it("Issue #201: resolves a root-level $ref and keeps the draft declaration", async () => {
      const schema = {
        $ref: "#/definitions/EmailConfig",
        $schema: "http://json-schema.org/draft-07/schema#",
        definitions: {
          EmailConfig: {
            additionalProperties: false,
            properties: {
              adminContact: {
                type: "string",
              },
            },
          },
        },
      };
      const parser = new $RefParser();
      const result = await parser.dereference(schema);
      expect(result).toEqual({
        $schema: schema.$schema,
        definitions: schema.definitions,
        additionalProperties: false,
        properties: { adminContact: { type: "string" } },
      });
    });

    it("Issue #279: top-level $ref to definition should be fully resolved", async () => {
      const schema = {
        $schema: "http://json-schema.org/draft-04/schema#",
        $ref: "#/definitions/PricingRuleDetail",
        definitions: {
          PricingRuleDetail: {
            type: "string",
          },
        },
      };
      const parser = new $RefParser();
      const result = await parser.dereference(schema);
      expect(result).toEqual({ $schema: schema.$schema, definitions: schema.definitions, type: "string" });
    });

    it("Issue #382: top-level $ref to $defs should not falsely detect circular reference", async () => {
      const schema = {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $ref: "#/$defs/TopLevelType",
        $defs: {
          PropType: {
            title: "Property",
            type: "string",
          },
          TopLevelType: {
            properties: {
              prop1: {
                $ref: "#/$defs/PropType",
              },
            },
            title: "Top Level Type",
            type: "object",
          },
        },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(schema);
      expect(result).to.have.property("title", "Top Level Type");
      expect(result).to.have.property("type", "object");
      expect(result.properties.prop1).to.have.property("type", "string");
      expect(result.properties.prop1).toBe(result.$defs.PropType);
      expect(JSON.parse(JSON.stringify(result))).toMatchObject({ properties: { prop1: { type: "string" } } });
      expect(parser.$refs.circular).toBe(false);
    });

    it("Issue #41: direct $ref at root should be resolved", async () => {
      const schema = {
        $schema: "http://json-schema.org/schema#",
        $id: "test-schema",
        definitions: {
          i_ref_obj: {
            type: "object",
            properties: {
              file: { type: "string" },
            },
            required: ["file"],
          },
        },
        $ref: "#/definitions/i_ref_obj",
      };
      const parser = new $RefParser<typeof schema.definitions.i_ref_obj>();
      const result = await parser.dereference(schema);
      expect(result).toEqual({
        $id: "test-schema",
        $schema: schema.$schema,
        definitions: schema.definitions,
        type: "object",
        required: ["file"],
        properties: { file: { type: "string" } },
      });
    });

    it("Issue #52: $ref in $ref should not cause path hash duplication", async () => {
      const schema = {
        $ref: "#/definitions/doc_node",
        definitions: {
          top_level_node: {
            type: "object",
          },
          doc_node: {
            type: "object",
            properties: {
              content: { $ref: "#/definitions/top_level_node" },
            },
          },
        },
      } as const;
      const bundle = await $RefParser.bundle(structuredClone(schema));
      expect(bundle).toEqual(schema);
      checkReferences(bundle);
      const result = await reopenBundle<DereferencedFixture<typeof schema>>(bundle);
      expect(result.properties.content).toBe(result.definitions.top_level_node);
      expect(result.properties.content).toEqual({ type: "object" });
    });

    it("Issue #259: complex schema with root $ref should dereference", async () => {
      const schema = {
        $schema: "http://json-schema.org/draft-04/schema#",
        $ref: "#/definitions/Example",
        definitions: {
          Example: {
            properties: {
              id: { type: "integer" },
              price: { type: "number" },
              byte: {
                type: "string",
                format: "binary",
              },
              items: {
                type: "array",
                items: { $ref: "#/definitions/Item" },
              },
            },
          },
          Item: {
            type: "object",
            properties: {
              name: { type: "string" },
            },
          },
        },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(schema);
      expect(result).not.toHaveProperty("$ref");
      expect(result.properties.items.items).toBe(result.definitions.Item);
      expect(result.properties).toEqual({
        id: { type: "integer" },
        price: { type: "number" },
        byte: { type: "string", format: "binary" },
        items: { type: "array", items: { type: "object", properties: { name: { type: "string" } } } },
      });
    });
  });

  describe("Null Values", () => {
    it("Issue #310: references to null values should resolve successfully", async () => {
      const schema = {
        type: "object",
        properties: {
          foo: { $ref: "#/definitions/nullable" },
        },
        definitions: {
          nullable: null,
        },
      };
      const parser = new $RefParser<{ properties: { foo: null } }>();
      const result = await parser.dereference(schema);
      expect(result.properties.foo).to.equal(null);
    });
  });

  describe("Bundle", () => {
    it("Issue #15: bundle should create valid internal $ref paths", async () => {
      const parser = new $RefParser<Pick<typeof foo, "properties">>();
      const schema = path.rel("test/specs/historical-issues/fixtures/foo.json");
      const bundled = await parser.bundle(schema);

      checkReferences(bundled);
      expect(bundled.properties.prop.$ref).toBe("#/definitions/foodef");
      expect(await reopenBundle(bundled)).toMatchObject({ properties: { prop: { type: "string" } } });
    });

    it("Issue #357: bundle with resolve.external=false leaves external and internal pointers usable", async () => {
      const input = {
        definitions: { name: { type: "string" } },
        properties: { name: { $ref: "#/definitions/name" }, other: { $ref: "other.json#/name" } },
      };
      const { reads, resolve } = inMemory({});
      const bundle = await $RefParser.bundle(root, structuredClone(input), {
        resolve: { ...resolve, external: false },
      });
      expect(reads).toEqual([]);
      expect(bundle).toEqual(input);
    });

    it("Issue #262: keeps $defs literal in generated pointers to imported definitions", async () => {
      const { resolve } = inMemory({
        "https://spec.example/content.json": {
          $defs: { signature: { type: "string" } },
          properties: { sig: { $ref: "#/$defs/signature" } },
        },
      });
      const bundled = await $RefParser.bundle(root, { content: { $ref: "content.json" } }, { resolve });
      expect(bundled).toMatchObject({ content: { properties: { sig: { $ref: "#/content/$defs/signature" } } } });
      checkReferences(bundled);
    });

    it.each([true, false])(
      "Issue #73: keeps the head description out of recursive nodes (optimize %s)",
      async (optimizeInternalRefs) => {
        interface ListNode {
          description?: string;
          properties: { data: { type: string }; next: ListNode };
        }
        interface List {
          definitions: { linkedList: { properties: { head: ListNode } } };
        }
        const schema = path.rel("test/specs/historical-issues/fixtures/linked-list-schema.json");
        const bundled = await $RefParser.bundle(schema, { bundle: { optimizeInternalRefs } });
        checkReferences(bundled);
        const restored = await reopenBundle<List>(bundled);
        const { head } = restored.definitions.linkedList.properties;
        expect(head.description).toBe("The head of the list");
        expect(head.properties.data.type).toBe("integer");
        const next = head.properties.next;
        expect(next).not.toHaveProperty("description");
        expect(next.properties.next).toBe(next);
      },
    );
  });

  describe("Dereference", () => {
    it("Issue #365: sibling properties alongside $ref should be preserved with preservedProperties", async () => {
      const schema = {
        required: ["name"],
        type: "object",
        definitions: {
          name: {
            type: "string",
            description: "Someone's name",
          },
        },
        properties: {
          name: {
            $ref: "#/definitions/name",
          },
          secretName: {
            $ref: "#/definitions/name",
            description: "Someone's secret name",
          },
        },
        title: "Person",
      };
      const parser = new $RefParser<{
        properties: Record<keyof typeof schema.properties, typeof schema.definitions.name>;
      }>();
      const result = await parser.dereference(schema, {
        dereference: {
          preservedProperties: ["description", "summary"],
        },
      });
      // The regular name should get the definition's description
      expect(result.properties.name.description).to.equal("Someone's name");
      // The secretName should preserve its own description
      expect(result.properties.secretName.description).to.equal("Someone's secret name");
    });

    it("Issue #370: recursive $ref with sibling keys should dereference correctly", async () => {
      const schema = {
        $defs: {
          RecursiveModel: {
            additionalProperties: false,
            properties: {
              value: {
                description: "A string",
                type: "string",
              },
              children: {
                description: "Children with strings",
                items: {
                  $ref: "#/$defs/RecursiveModel",
                },
                type: "array",
              },
            },
            type: "object",
          },
        },
        $ref: "#/$defs/RecursiveModel",
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(schema);
      expect(result).to.have.property("type", "object");
      expect(result).to.have.property("additionalProperties", false);
      expect(result.properties.value).to.deep.equal({
        description: "A string",
        type: "string",
      });
      expect(result.properties.children).to.have.property("type", "array");
      expect(parser.$refs.circular).to.equal(true);
      // The items should be a circular reference back to the RecursiveModel
      expect(result.properties.children.items).toBe(result.$defs.RecursiveModel);
      expect(result.properties.children.items.properties.children.items).toBe(result.$defs.RecursiveModel);
    });

    it("Issue #194: multiple references share one external read and one object", async () => {
      const color = { type: "string", enum: ["red", "green", "blue"] };
      const { reads, resolve } = inMemory({ "https://spec.example/color.json": color });
      const schema = {
        properties: { background: { $ref: "./color.json" }, foreground: { $ref: "./color.json" } },
      };
      const result = await $RefParser.dereference<{ properties: Record<"background" | "foreground", typeof color> }>(
        root,
        schema,
        { resolve },
      );
      expect(reads).toEqual(["https://spec.example/color.json"]);
      expect(result.properties.background).toEqual(color);
      expect(result.properties.foreground).toBe(result.properties.background);
    });

    it("Issue #164: reports the physical error path even when an alias visits the schema first", async () => {
      const schema = {
        components: {
          messages: { testMessage: { payload: { $ref: "#/components/schemas/Test" } } },
          schemas: { Test: { properties: { test: { $ref: "missing.json" } } } },
        },
      };
      await expect(
        $RefParser.dereference(root, schema, {
          resolve: { file: false, http: false },
          continueOnError: true,
        }),
      ).rejects.toMatchObject({
        name: "JSONParserErrorGroup",
        errors: [
          {
            code: "EUNMATCHEDRESOLVER",
            source: root,
            path: ["components", "schemas", "Test", "properties", "test"],
          },
        ],
      });
    });
  });

  describe("JSON Pointer", () => {
    it("Issue #81: distinguishes the document root from the empty key", async () => {
      const schema = { a: 7, b: "hello", "": { name: "empty" } };
      const refs = await $RefParser.resolve(schema);
      expect(refs.get("#")).toBe(schema);
      expect(refs.get("#/")).toBe(schema[""]);
      expect(refs.get("#//name")).toBe("empty");
      expect(refs.get("#/a")).toBe(7);
      expect(refs.get("#/b")).toBe("hello");
    });

    it("Issue #296: handles a literal percent alongside valid URI and pointer escapes", async () => {
      const definitions = { "c%d/my value": { type: "string" } };
      const schema = {
        definitions,
        raw: { $ref: "#/definitions/c%d~1my%20value" },
        encoded: { $ref: "#/definitions/c%25d~1my%20value" },
      };
      const result = await $RefParser.dereference<{ raw: object; encoded: object }>(schema);
      expect(result.raw).toBe(definitions["c%d/my value"]);
      expect(result.encoded).toBe(result.raw);
    });

    it("Issue #43: $ref with forward slashes in path segments should work", async () => {
      const schema = {
        selection: { $ref: "#/paths/~1airport~1HAM/get" },
        paths: {
          "/airport/HAM": {
            get: {
              summary: "Get airport",
              responses: {
                200: {
                  $ref: "#/definitions/Airport",
                },
              },
            },
          },
        },
        definitions: {
          Airport: {
            type: "object",
            properties: {
              code: { type: "string" },
            },
          },
        },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(schema);
      expect(result.selection).toBe(result.paths["/airport/HAM"].get);
      expect(result.paths["/airport/HAM"].get.responses[200]).to.deep.equal({
        type: "object",
        properties: { code: { type: "string" } },
      });
    });

    it("Issue #69: remaps a shared reference under a regex pattern key", async () => {
      const { resolve } = inMemory({ "https://spec.example/label.json": { type: "string" } });
      const input = {
        patternProperties: {
          "!(somePattern)": { $ref: "label.json" },
          "a much longer pattern": { $ref: "label.json" },
        },
      };
      const bundle = await $RefParser.bundle(root, input, { resolve });
      checkReferences(bundle);
      const result = await reopenBundle<{ patternProperties: Record<string, object> }>(bundle);
      const patterns = result.patternProperties;
      expect(patterns["!(somePattern)"]).toEqual({ type: "string" });
      expect(patterns["a much longer pattern"]).toBe(patterns["!(somePattern)"]);
    });

    it("Issue #333: remaps external fragments under a path containing both a slash and a tilde", async () => {
      const { resolve } = inMemory({
        "https://spec.example/route.json": { get: { summary: "Get foo bar" } },
      });
      const schema = {
        paths: {
          "/foo/~bar": { $ref: "route.json" },
          "/copy": { get: { $ref: "route.json#/get" } },
        },
      };
      const bundled = await $RefParser.bundle<typeof schema>(root, schema, { resolve });
      expect(bundled.paths["/copy"].get.$ref).toBe("#/paths/~1foo~1~0bar/get");
      checkReferences(bundled);
      const result = await reopenBundle<{ paths: Record<string, { get: object }> }>(bundled);
      expect(result.paths["/copy"].get).toEqual({ summary: "Get foo bar" });
      expect(result.paths["/copy"].get).toBe(result.paths["/foo/~bar"].get);
    });
  });

  describe("External References", () => {
    it("Issue #200: follows local pointers in a file reached through an extended external reference", async () => {
      const schema = path.rel("test/specs/historical-issues/fixtures/base-200.json");
      const result = await $RefParser.dereference(schema);
      expect(result).toMatchObject({
        properties: {
          some_value: {
            description: "From the intermediate file",
            oneOf: [{ type: "string", minLength: 1, maxLength: 100 }, { type: "number" }],
          },
        },
      });
    });

    it("Issue #35: relative $ref pointers to external files should work", async () => {
      const parser = new $RefParser<{ properties: { sub: typeof sub } }>();
      const schema = path.rel("test/specs/historical-issues/fixtures/relative-main.json");
      const result = await parser.dereference(schema);
      expect(result.properties.sub).to.deep.equal({
        type: "object",
        properties: {
          name: { type: "string" },
        },
      });
    });
  });

  describe("$id and URI handling", () => {
    it("Issue #136: resolves draft-07 fragment identifiers and pointers to the same address", async () => {
      const address = { $id: "#address", type: "object", properties: { city: { type: "string" } } };
      const schema = {
        $schema: "http://json-schema.org/draft-07/schema#",
        definitions: { address },
        properties: {
          billing: { $ref: "#address" },
          shipping: { $ref: "#address" },
          byPointer: { $ref: "#/definitions/address" },
        },
      };
      const result = await $RefParser.dereference<{ properties: Record<string, object> }>(schema);
      expect(result.properties.billing).toBe(address);
      expect(result.properties.shipping).toBe(address);
      expect(result.properties.byPointer).toBe(address);
    });
  });

  describe("Error Handling", () => {
    it("Issue #85: delivers a missing file error to both callback and promise callers", async () => {
      const file = path.rel("test/specs/historical-issues/fixtures/nonexistent.json");
      const callback = Promise.withResolvers<Error | null>();
      await $RefParser.dereference(file, (err) => callback.resolve(err));
      const error = await callback.promise;
      expect(error).toBeInstanceOf(ResolverError);
      expect(error).toMatchObject({ code: "ERESOLVER", source: expect.stringMatching(/[/\\]nonexistent\.json$/) });
      await expect($RefParser.dereference(file)).rejects.toMatchObject({
        code: "ERESOLVER",
        source: expect.stringMatching(/[/\\]nonexistent\.json$/),
      });
    });

    it("Issue #255: preserves trailing spaces in definition keys and missing tokens", async () => {
      const definitions = { ABC: { type: "number" }, "ABC ": { type: "string" } };
      const schema = {
        definitions,
        raw: { $ref: "#/definitions/ABC " },
        encoded: { $ref: "#/definitions/ABC%20" },
      };
      const result = await $RefParser.dereference<{ raw: object; encoded: object }>(schema);
      expect(result.raw).toBe(definitions["ABC "]);
      expect(result.encoded).toBe(result.raw);
      const error = await helper.rejection(
        $RefParser.dereference({ definitions: { ABC: {} }, property: { $ref: "#/definitions/ABC " } }),
        MissingPointerError,
      );
      expect(error.targetToken).toBe("ABC ");
      expect(error.message).toContain('Token "ABC " does not exist');
    });
  });

  describe("Bundled and Embedded Schemas", () => {
    it("Issue #376: resolves the absolute identifiers in a Hyperjump-style bundle offline", async () => {
      const money = "https://spec.example/monetary";
      const reference = "https://spec.example/reference";
      const definitions = {
        Monetary: { $ref: money },
        Reference: { $ref: reference },
        [money]: { $id: money, properties: { amount: { type: "number" } } },
        [reference]: { $id: reference, properties: { id: { type: "string" } } },
      };
      const schema = {
        $schema: "http://json-schema.org/draft-07/schema#",
        $id: root,
        definitions,
        properties: {
          monetary: { $ref: "#/definitions/Monetary" },
          reference: { $ref: "#/definitions/Reference" },
        },
      };
      const result = await $RefParser.dereference<typeof schema>(root, schema, {
        resolve: { file: false, http: false },
      });
      expect(result.properties.monetary).toBe(definitions[money]);
      expect(result.properties.reference).toBe(definitions[reference]);
    });

    it("Issue #178: resolves a relative draft-04 id and a pointer to the same local resource", async () => {
      const action = { id: "CodeDescription", properties: { code: { type: "string" } } };
      const schema = {
        $schema: "http://json-schema.org/draft-04/schema#",
        action,
        requestReason: { $ref: "CodeDescription" },
        byPointer: { $ref: "#/action" },
      };
      const result = await $RefParser.dereference<typeof schema>(root, schema, {
        resolve: { file: false, http: false },
      });
      expect(result.requestReason).toBe(action);
      expect(result.byPointer).toBe(action);
    });
  });

  describe("OpenAPI patterns", () => {
    it("Issue #243: finds parameters under a slash-delimited AsyncAPI channel", async () => {
      const channel = "smartylighting/streetlights/1/0/event/{streetlightId}/lighting/measured";
      const parameters = { streetlightId: { schema: { type: "string" } } };
      const refs = await $RefParser.resolve({ channels: { [channel]: { parameters } } });
      expect(refs.get(`#/channels/${channel.replaceAll("/", "~1")}/parameters`)).toBe(parameters);
      expect(refs.get(`#/channels/${channel}/parameters`)).toBe(parameters);
    });

    it("Issue #48: resolves both a top-level external $ref and its sibling reference", async () => {
      const { resolve } = inMemory({
        "https://spec.example/base.json": { type: "object" },
        "https://spec.example/extra.json": { nested: { type: "string" } },
      });
      const result = await $RefParser.dereference(
        root,
        { $ref: "base.json", anotherProperty: { $ref: "extra.json#/nested" } },
        { resolve },
      );
      expect(result).toEqual({ type: "object", anotherProperty: { type: "string" } });
    });

    it("Issue #92: keeps local and external pointers in an extended allOf entry in their own documents", async () => {
      const { resolve } = inMemory({
        "https://spec.example/base.json": {
          definitions: { label: { type: "integer" } },
          properties: { id: { $ref: "#/definitions/label" } },
        },
      });
      const label = { type: "string" };
      const schema = {
        definitions: { label },
        allOf: [{ $ref: "base.json", additionalProperties: { $ref: "#/definitions/label" } }],
      };
      const result = await $RefParser.dereference<typeof schema>(root, schema, { resolve });
      expect(result.allOf[0].additionalProperties).toBe(label);
      expect(result.allOf[0]).toMatchObject({ properties: { id: { type: "integer" } } });
    });

    it("Issue #74: remaps a shared external definition inside allOf to the imported body", async () => {
      const definition = { type: "number", minimum: 1 };
      const { resolve } = inMemory({
        "https://spec.example/base/definitions.json": { definitions: { auto_increment: definition } },
        "https://spec.example/foo.json": {
          properties: {
            foo: { $ref: "base/definitions.json#/definitions/auto_increment" },
            bar: { $ref: "base/definitions.json#/definitions/auto_increment" },
          },
        },
      });
      const schema = {
        $schema: "http://json-schema.org/draft-06/schema#",
        allOf: [{ properties: { body: { $ref: "foo.json" } } }],
      };
      const bundle = await $RefParser.bundle(root, schema, { resolve });
      checkReferences(bundle);
      interface Result {
        allOf: [{ properties: { body: { properties: { foo: object; bar: object } } } }];
      }
      const result = await reopenBundle<Result>(bundle);
      const { foo, bar } = result.allOf[0].properties.body.properties;
      expect(foo).toEqual(definition);
      expect(bar).toBe(foo);
    });
  });

  describe("Custom Resolvers", () => {
    it("Issue #49: custom resolver preserves URL casing", async () => {
      const ref = "custom://Path/Is/Case/Sensitive";
      const receivedUrls: string[] = [];
      const result = await $RefParser.dereference(
        { data: { $ref: ref } },
        {
          resolve: {
            custom: {
              canRead: /^custom:\/\//,
              read(file: FileInfo) {
                receivedUrls.push(file.url);
                return { type: "string" };
              },
            },
          },
        },
      );
      expect(receivedUrls).toEqual([ref]);
      expect(result).toEqual({ data: { type: "string" } });
    });

    it("Issue #63: passes the file URL and fragment separately to custom resolvers and parsers", async () => {
      const url = "custom://mydomain.com/schema";
      const received: FileInfo[] = [];
      const result = await $RefParser.dereference(
        { inner: { $ref: url + "#/inner" } },
        {
          resolve: {
            custom: {
              canRead: /^custom:/,
              read(file: FileInfo) {
                received.push({ ...file });
                return "custom data";
              },
            },
          },
          parse: {
            custom: {
              order: 1,
              canParse: /^custom:/,
              parse(file: FileInfo) {
                received.push({ ...file });
                return { inner: { type: "string" } };
              },
            },
          },
        },
      );
      const metadata = { url, reference: url, hash: "#/inner" };
      expect(received).toMatchObject([metadata, { ...metadata, data: "custom data" }]);
      expect(result).toEqual({ inner: { type: "string" } });
    });
  });

  describe("Miscellaneous", () => {
    it("Issue #24: references through other references should be fully resolved", async () => {
      const schema = {
        definitions: {
          base: {
            type: "string",
          },
          alias: {
            $ref: "#/definitions/base",
          },
        },
        type: "object",
        properties: {
          value: {
            $ref: "#/definitions/alias",
          },
        },
      } as const;
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(schema);
      expect(result.properties.value).to.deep.equal({ type: "string" });
    });

    it("Issue #389: resolves a fragment after a trailing slash in a custom URL", async () => {
      const resolve = resolverFor({
        "mem://example/common.yaml/": { components: { schemas: { ErrorResponse: { type: "object" } } } },
      });
      const error = { $ref: "./common.yaml/#/components/schemas/ErrorResponse" };
      const result = await $RefParser.dereference("mem://example/api.yaml", { error }, { resolve });
      expect(result).toEqual({ error: { type: "object" } });
    });

    it.skipIf(typeof window !== "undefined")(
      "Issue #389: opens a YAML file with a slash before the fragment",
      async () => {
        const file = path.rel("test/specs/historical-issues/fixtures/api.yaml");
        const data = { properties: { name: { $ref: "./binary-tag.yaml/#/Person/properties/name" } } };
        const result = await $RefParser.dereference(file, data, {});
        expect(result).toEqual({ properties: { name: { type: "string" } } });
      },
    );

    it.each(["!!merge <<", "<<"])("Issue #138: keeps local and imported responses separate after %s", async (merge) => {
      const resolve = resolverFor({
        "mem://example/api.yml": `
components:
  schemas:
    ${merge}: { $ref: 'common.yml#/components/schemas' }
    Here: { type: string }
  responses:
    ${merge}: { $ref: 'common.yml#/components/responses' }
    Local: { schema: { $ref: '#/components/schemas/Here' } }
paths:
  /example:
    get:
      responses:
        '200': { $ref: '#/components/responses/Local' }
        '400': { $ref: '#/components/responses/Remote' }
`,
        "mem://example/common.yml": `
components:
  schemas:
    There: { type: integer }
  responses:
    Remote: { schema: { $ref: '#/components/schemas/There' } }
`,
      });
      interface Result {
        components: { schemas: Record<string, object>; responses: Record<string, { schema: object }> };
        paths: { "/example": { get: { responses: Record<string, object> } } };
      }
      // The core schema treats plain << as a key. Enable implicit YAML merges
      // for the original issue's spelling. The built-in parser handles !!merge.
      const parse =
        merge === "<<"
          ? {
              yaml: { parse: (file: FileInfo) => load(String(file.data), { schema: CORE_SCHEMA.withTags(mergeTag) }) },
            }
          : {};
      const { components, paths } = await $RefParser.dereference<Result>("mem://example/api.yml", { resolve, parse });
      expect(components.schemas).toEqual({ Here: { type: "string" }, There: { type: "integer" } });
      expect(components.responses.Local.schema).toBe(components.schemas.Here);
      expect(components.responses.Remote.schema).toBe(components.schemas.There);
      expect(paths["/example"].get.responses["200"]).toBe(components.responses.Local);
      expect(paths["/example"].get.responses["400"]).toBe(components.responses.Remote);
    });

    it("Issue #336: treats names shared with Object as ordinary own data properties", async () => {
      const definitions = {
        ["__proto__"]: { type: "string" },
        constructor: { type: "number" },
        prototype: { type: "array" },
      };
      const schema = {
        definitions,
        properties: {
          ["__proto__"]: { $ref: "#/definitions/__proto__" },
          constructor: { $ref: "#/definitions/constructor" },
          prototype: { $ref: "#/definitions/prototype" },
        },
      };
      const result = await $RefParser.dereference<typeof schema>(schema);
      expect(Object.getPrototypeOf(result.properties)).toBe(Object.prototype);
      expect(Object.hasOwn(result.properties, "__proto__")).toBe(true);
      expect(result.properties).toEqual(definitions);
    });

    it("Issue #21: follows repeated external references across three files with a single read per file", async () => {
      const { reads, resolve } = inMemory({
        "https://spec.example/b.json": { child: { $ref: "./c.json" } },
        "https://spec.example/c.json": { type: "string" },
      });
      const schema = { first: { $ref: "b.json" }, second: { $ref: "./b.json#/child" }, third: { $ref: "c.json" } };
      const result = await $RefParser.dereference<{ first: { child: object }; second: object; third: object }>(
        root,
        schema,
        { resolve },
      );
      expect(reads.sort()).toEqual(["https://spec.example/b.json", "https://spec.example/c.json"]);
      expect(result.first.child).toEqual({ type: "string" });
      expect(result.first.child).toBe(result.second);
      expect(result.third).toBe(result.second);
    });

    it("Issue #67: remaps descendants of a shared external action nested under oneOf and allOf", async () => {
      const metaData = { type: "string" };
      const { resolve } = inMemory({
        "https://spec.example/action.json": { oneOf: [{ type: "null" }, { properties: { metaData } }] },
      });
      const properties = {
        prevAction: { $ref: "action.json" },
        affirmativeAction: { $ref: "action.json" },
        data: { $ref: "action.json#/oneOf/1/properties/metaData" },
      };
      const schema = { oneOf: [{ allOf: [{ properties }] }] };
      const bundle = await $RefParser.bundle(root, schema, { resolve });
      checkReferences(bundle);
      interface Action {
        oneOf: [object, { properties: { metaData: object } }];
      }
      interface Actions {
        prevAction: Action;
        affirmativeAction: Action;
        data: object;
      }
      const result = await reopenBundle<{ oneOf: [{ allOf: [{ properties: Actions }] }] }>(bundle);
      const actions = result.oneOf[0].allOf[0].properties;
      expect(actions.prevAction).toBe(actions.affirmativeAction);
      expect(actions.data).toEqual(metaData);
      expect(actions.data).toBe(actions.prevAction.oneOf[1].properties.metaData);
    });

    it("Issue #394: decodes a YAML !!binary tag into the expected bytes", async () => {
      const schema = path.rel("test/specs/historical-issues/fixtures/binary-tag.yaml");
      interface Result {
        Person: { properties: { data: { default: Uint8Array } } };
      }
      const result = await $RefParser.parse<Result>(schema);
      expect(result.Person.properties.data.default).toStrictEqual(new Uint8Array([72, 101, 108, 108, 111]));
    });

    it("Issue #258: dereference should not mutate input when mutateInputSchema is false", async () => {
      const original = {
        definitions: {
          name: {
            type: "string",
          },
        },
        type: "object",
        properties: {
          name: { $ref: "#/definitions/name" },
        },
      };
      const originalClone = structuredClone(original);
      interface Result {
        definitions: { name: object };
        properties: { name: object };
      }
      const result = await $RefParser.dereference<Result>(original, { mutateInputSchema: false });
      expect(result.properties.name).toEqual({ type: "string" });
      expect(result.properties.name).toBe(result.definitions.name);
      expect(result.properties.name).not.toBe(original.definitions.name);
      expect(original).to.deep.equal(originalClone);
    });
  });
});
