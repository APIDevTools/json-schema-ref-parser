import { describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import type { DereferencedFixture } from "../../utils/dereferenced-fixture.js";

describe("Edge cases and option behaviors", () => {
  describe("mutateInputSchema: false", () => {
    it("should not mutate the original schema object", async () => {
      const original = {
        type: "object",
        properties: {
          name: { $ref: "#/definitions/Name" },
        },
        definitions: {
          Name: {
            type: "string",
            minLength: 1,
          },
        },
      };

      // Deep clone to compare later
      const originalCopy = structuredClone(original);

      const parser = new $RefParser();
      await parser.dereference(original, { mutateInputSchema: false });

      // The original schema should not have been modified
      expect(original).to.deep.equal(originalCopy);
      // The $ref should still be intact in the original
      expect(original.properties.name).to.have.property("$ref");
    });

    it("should mutate the original schema when mutateInputSchema is true (default)", async () => {
      const original = {
        type: "object",
        properties: {
          name: { $ref: "#/definitions/Name" },
        },
        definitions: {
          Name: {
            type: "string",
            minLength: 1,
          },
        },
      };

      const parser = new $RefParser();
      const result = await parser.dereference(original);

      // With default (mutateInputSchema: true), the original and result should be the same object
      expect(result).to.equal(original);
    });
  });

  describe("resolve.external: false", () => {
    it("should not resolve external $refs when external is false", async () => {
      const schema = {
        type: "object",
        properties: {
          internal: { $ref: "#/definitions/InternalDef" },
        },
        definitions: {
          InternalDef: {
            type: "string",
          },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema), {
        resolve: { external: false },
      });

      // Internal refs should still be resolved
      expect(result.properties.internal).to.equal(result.definitions.InternalDef);
    });
  });

  describe("reusing parser instances", () => {
    it("should work correctly when reusing a parser for multiple schemas", async () => {
      const parser = new $RefParser<{ properties: Partial<Record<"name" | "count", { type: string }>> }>();

      const schema1 = {
        type: "object",
        properties: {
          name: { $ref: "#/definitions/Name" },
        },
        definitions: {
          Name: { type: "string" },
        },
      };

      const schema2 = {
        type: "object",
        properties: {
          count: { $ref: "#/definitions/Count" },
        },
        definitions: {
          Count: { type: "integer" },
        },
      };

      // First dereference
      const result1 = await parser.dereference(structuredClone(schema1));
      expect(result1.properties.name).to.deep.equal({ type: "string" });

      // Second dereference with the same parser instance
      const result2 = await parser.dereference(structuredClone(schema2));
      expect(result2.properties.count).to.deep.equal({ type: "integer" });

      // The second result should not be contaminated by the first
      expect(result2).not.to.have.nested.property("definitions.Name");
    });
  });

  describe("preservedProperties with different value types", () => {
    it("should preserve description alongside a $ref that resolves to an object", async () => {
      const schema = {
        type: "object",
        properties: {
          address: {
            $ref: "#/definitions/Address",
            description: "Shipping address",
          },
        },
        definitions: {
          Address: {
            type: "object",
            properties: {
              street: { type: "string" },
            },
          },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema), {
        dereference: { preservedProperties: ["description"] },
      });

      const address = result.properties.address;
      expect(address.type).to.equal("object");
      expect(address.description).to.equal("Shipping address");
      expect(address.properties.street).to.deep.equal({ type: "string" });
    });

    it("should handle preservedProperties when $ref resolves to a non-object", async () => {
      const schema = {
        type: "object",
        properties: {
          name: {
            $ref: "#/definitions/StringType",
            description: "User name",
          },
        },
        definitions: {
          StringType: {
            type: "string",
            minLength: 1,
          },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema), {
        dereference: { preservedProperties: ["description"] },
      });

      const name = result.properties.name;
      // Even though the $ref target is an object with type: "string", it's still an object
      // so preservedProperties should work
      expect(name.type).to.equal("string");
      expect(name.description).to.equal("User name");
    });
  });

  describe("dereference.mergeKeys", () => {
    it("should deep-merge extended $ref siblings by default", async () => {
      const schema = {
        definitions: {
          Address: {
            type: "object",
            properties: {
              street: { type: "string" },
              metadata: {
                type: "object",
                properties: {
                  zone: { type: "string" },
                  country: { type: "string" },
                },
              },
            },
            required: ["street"],
          },
        },
        properties: {
          shipping: {
            $ref: "#/definitions/Address",
            properties: {
              postalCode: { type: "string" },
              metadata: {
                properties: {
                  zone: { const: "west" },
                },
              },
            },
            required: ["postalCode"],
          },
        },
      };

      type Shipping = typeof schema.definitions.Address & Omit<typeof schema.properties.shipping, "$ref">;
      const result = await $RefParser.dereference<{ properties: { shipping: Shipping } }>(structuredClone(schema));
      const shipping = result.properties.shipping;

      expect(shipping.properties.street).toEqual({ type: "string" });
      expect(shipping.properties.postalCode).toEqual({ type: "string" });
      expect(shipping.properties.metadata.properties.country).toEqual({ type: "string" });
      expect(shipping.properties.metadata.properties.zone).toEqual({ type: "string", const: "west" });
      expect(shipping.required).toEqual(["postalCode"]);
    });

    it("should not deep-merge overlapping keys when mergeKeys is false", async () => {
      const schema = {
        definitions: {
          Address: {
            type: "object",
            properties: {
              street: { type: "string" },
              metadata: {
                type: "object",
                properties: {
                  zone: { type: "string" },
                },
              },
            },
            required: ["street"],
          },
        },
        properties: {
          shipping: {
            $ref: "#/definitions/Address",
            properties: {
              postalCode: { type: "string" },
              metadata: {
                properties: {
                  zone: { const: "west" },
                },
              },
            },
            required: ["postalCode"],
          },
        },
      };

      type Shipping = Pick<typeof schema.properties.shipping, "properties" | "required">;
      const result = await $RefParser.dereference<{ properties: { shipping: Shipping } }>(structuredClone(schema), {
        dereference: { mergeKeys: false },
      });
      const shipping = result.properties.shipping;

      expect(shipping.properties).not.toHaveProperty("street");
      expect(shipping.properties.postalCode).toEqual({ type: "string" });
      expect(shipping.properties.metadata).toEqual({
        properties: {
          zone: { const: "west" },
        },
      });
      expect(shipping.required).toEqual(["postalCode"]);
    });

    it("should overwrite nested arrays when merging extended $ref siblings", async () => {
      const schema = {
        definitions: {
          StatusModel: {
            type: "object",
            properties: {
              status: {
                type: "string",
                enum: ["draft", "published"],
              },
              labels: {
                type: "array",
                examples: ["base"],
              },
            },
          },
        },
        properties: {
          article: {
            $ref: "#/definitions/StatusModel",
            properties: {
              status: {
                enum: ["archived"],
              },
              labels: {
                examples: ["override"],
              },
            },
          },
        },
      };

      const result = await $RefParser.dereference<{ properties: { article: typeof schema.definitions.StatusModel } }>(
        structuredClone(schema),
      );
      const article = result.properties.article;

      expect(article.properties.status).toEqual({
        type: "string",
        enum: ["archived"],
      });
      expect(article.properties.labels).toEqual({
        type: "array",
        examples: ["override"],
      });
    });
  });

  describe("onDereference callback", () => {
    it("should fire for each dereferenced $ref", async () => {
      const schema = {
        type: "object",
        properties: {
          name: { $ref: "#/definitions/Name" },
          email: { $ref: "#/definitions/Email" },
          address: { $ref: "#/definitions/Address" },
        },
        definitions: {
          Name: { type: "string" },
          Email: { type: "string", format: "email" },
          Address: {
            type: "object",
            properties: {
              street: { type: "string" },
            },
          },
        },
      };

      const dereferencedPaths: string[] = [];
      const parser = new $RefParser();
      await parser.dereference(structuredClone(schema), {
        dereference: {
          onDereference: (path: string) => {
            dereferencedPaths.push(path);
          },
        },
      });

      expect(dereferencedPaths).to.include("#/definitions/Name");
      expect(dereferencedPaths).to.include("#/definitions/Email");
      expect(dereferencedPaths).to.include("#/definitions/Address");
    });
  });

  describe("onBundle callback", () => {
    it("should fire for bundled $refs", async () => {
      const schema = {
        type: "object",
        properties: {
          a: { $ref: "#/definitions/TypeA" },
          b: { $ref: "#/definitions/TypeA" },
        },
        definitions: {
          TypeA: {
            type: "object",
            properties: {
              value: { type: "string" },
            },
          },
        },
      };

      const bundledPaths: string[] = [];
      const parser = new $RefParser();
      await parser.bundle(structuredClone(schema), {
        bundle: {
          onBundle: (path: string) => {
            bundledPaths.push(path);
          },
        },
      });

      // At least one bundled ref should be reported
      expect(bundledPaths.length).to.be.greaterThan(0);
    });
  });

  describe("excludedPathMatcher", () => {
    it("should skip dereferencing $refs in excluded paths", async () => {
      const schema = {
        type: "object",
        properties: {
          data: { $ref: "#/definitions/Data" },
          example: {
            $ref: "#/definitions/Data",
            description: "Example that should not be dereferenced",
          },
        },
        definitions: {
          Data: {
            type: "object",
            properties: {
              value: { type: "string" },
            },
          },
        },
      };

      const parser = new $RefParser<{
        properties: { data: typeof schema.definitions.Data; example: typeof schema.properties.example };
      }>();
      const result = await parser.dereference(structuredClone(schema), {
        dereference: {
          excludedPathMatcher: (path: string) => path.includes("/properties/example"),
        },
      });

      // data should be dereferenced
      expect(result.properties.data.type).to.equal("object");
      // example should NOT be dereferenced (should still have $ref)
      expect(result.properties.example).to.have.property("$ref");
    });
  });

  describe("schema with no $refs at all", () => {
    it("should return the schema unchanged for dereference", async () => {
      const schema = {
        type: "object",
        properties: {
          name: { type: "string" },
          age: { type: "integer", minimum: 0 },
          email: { type: "string", format: "email" },
          tags: {
            type: "array",
            items: { type: "string" },
          },
        },
        required: ["name", "email"],
      };

      const parser = new $RefParser();
      const result = await parser.dereference(structuredClone(schema));
      expect(result).to.deep.equal(schema);
      expect(parser.$refs.circular).to.equal(false);
    });

    it("should return the schema unchanged for bundle", async () => {
      const schema = {
        type: "object",
        properties: {
          name: { type: "string" },
          age: { type: "integer" },
        },
      };

      const parser = new $RefParser();
      const result = await parser.bundle(structuredClone(schema));
      expect(result).to.deep.equal(schema);
    });
  });

  describe("static method API", () => {
    it("should work with static dereference method", async () => {
      const schema = {
        type: "object",
        properties: {
          name: { $ref: "#/definitions/Name" },
        },
        definitions: {
          Name: { type: "string" },
        },
      } as const;

      const result = await $RefParser.dereference<DereferencedFixture<typeof schema>>(structuredClone(schema));
      expect(result.properties.name).to.deep.equal({ type: "string" });
    });

    it("should work with static bundle method", async () => {
      const schema = {
        type: "object",
        properties: {
          name: { $ref: "#/definitions/Name" },
        },
        definitions: {
          Name: { type: "string" },
        },
      };

      const result = await $RefParser.bundle(structuredClone(schema));
      expect(result).to.have.property("definitions");
    });

    it("should work with static resolve method", async () => {
      const schema = {
        type: "object",
        properties: {
          name: { $ref: "#/definitions/Name" },
        },
        definitions: {
          Name: { type: "string" },
        },
      };

      const $refs = await $RefParser.resolve(structuredClone(schema));
      expect($refs.paths().length).to.be.greaterThan(0);
    });
  });

  describe("$ref at schema root", () => {
    it("should dereference a root-level $ref", async () => {
      const schema = {
        $ref: "#/definitions/Root",
        definitions: {
          Root: {
            type: "object",
            properties: {
              name: { type: "string" },
              nested: { $ref: "#/definitions/Nested" },
            },
          },
          Nested: {
            type: "object",
            properties: {
              value: { type: "integer" },
            },
          },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.type).to.equal("object");
      expect(result.properties.name).to.deep.equal({ type: "string" });
      expect(result.properties.nested).to.deep.equal({
        type: "object",
        properties: { value: { type: "integer" } },
      });
    });
  });

  describe("special characters in $ref paths", () => {
    it("should handle $ref with spaces in definition names", async () => {
      const schema = {
        type: "object",
        properties: {
          value: { $ref: "#/definitions/my%20type" },
        },
        definitions: {
          "my type": {
            type: "string",
          },
        },
      };

      const parser = new $RefParser<{ properties: { value: (typeof schema.definitions)["my type"] } }>();
      const result = await parser.dereference(structuredClone(schema));
      expect(result.properties.value).to.deep.equal({ type: "string" });
    });

    it("should handle $ref with tilde-escaped characters", async () => {
      const schema = {
        type: "object",
        properties: {
          value: { $ref: "#/definitions/my~1nested~1type" },
        },
        definitions: {
          "my/nested/type": {
            type: "string",
          },
        },
      };

      const parser = new $RefParser<{ properties: { value: (typeof schema.definitions)["my/nested/type"] } }>();
      const result = await parser.dereference(structuredClone(schema));
      expect(result.properties.value).to.deep.equal({ type: "string" });
    });

    it("should handle $ref with tilde-zero escape (literal tilde)", async () => {
      const schema = {
        type: "object",
        properties: {
          value: { $ref: "#/definitions/type~0name" },
        },
        definitions: {
          "type~name": {
            type: "integer",
          },
        },
      };

      const parser = new $RefParser<{ properties: { value: (typeof schema.definitions)["type~name"] } }>();
      const result = await parser.dereference(structuredClone(schema));
      expect(result.properties.value).to.deep.equal({ type: "integer" });
    });
  });

  describe("falsy $ref targets", () => {
    it("should dereference local refs to 0, false, empty string, and null", async () => {
      const schema = {
        type: "object",
        properties: {
          zero: { $ref: "#/definitions/zero" },
          nope: { $ref: "#/definitions/nope" },
          empty: { $ref: "#/definitions/empty" },
          nil: { $ref: "#/definitions/nil" },
        },
        definitions: {
          zero: 0,
          nope: false,
          empty: "",
          nil: null,
        },
      };

      const result = await $RefParser.dereference<{ properties: typeof schema.definitions }>(structuredClone(schema));

      expect(result.properties.zero).toBe(0);
      expect(result.properties.nope).toBe(false);
      expect(result.properties.empty).toBe("");
      expect(result.properties.nil).toBe(null);
    });

    it("should dereference external refs to 0, false, empty string, and null", async () => {
      // Adapted from stoplightio/json-ref-resolver resolver.spec.ts: remote falsy JSON pointers
      const schema = {
        type: "object",
        properties: {
          zero: { $ref: "custom://falsy.json#/zero" },
          nope: { $ref: "custom://falsy.json#/nope" },
          empty: { $ref: "custom://falsy.json#/empty" },
          nil: { $ref: "custom://falsy.json#/nil" },
        },
      };

      const values = { zero: 0, nope: false, empty: "", nil: null };
      const result = await $RefParser.dereference<{ properties: typeof values }>(structuredClone(schema), {
        resolve: {
          custom: {
            order: 1,
            canRead: /^custom:\/\//i,
            read() {
              return { ...values };
            },
          },
        },
      });

      expect(result.properties.zero).toBe(0);
      expect(result.properties.nope).toBe(false);
      expect(result.properties.empty).toBe("");
      expect(result.properties.nil).toBe(null);
    });
  });

  describe("empty and minimal schemas", () => {
    it("should handle an empty object schema", async () => {
      const parser = new $RefParser();
      const result = await parser.dereference({});
      expect(result).to.deep.equal({});
    });

    it("should handle a schema with only definitions (no properties)", async () => {
      const schema = {
        definitions: {
          Unused: { type: "string" },
        },
      };

      const parser = new $RefParser();
      const result = await parser.dereference(structuredClone(schema));
      expect(result).to.deep.equal(schema);
    });

    it("should handle boolean schemas in properties", async () => {
      const schema = {
        type: "object",
        properties: {
          anything: true,
          nothing: false,
          typed: { $ref: "#/definitions/Name" },
        },
        definitions: {
          Name: { type: "string" },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));
      expect(result.properties.anything).to.equal(true);
      expect(result.properties.nothing).to.equal(false);
      expect(result.properties.typed).to.deep.equal({ type: "string" });
    });
  });

  describe("$refs pointing to arrays", () => {
    it("should dereference $ref pointing to an array value", async () => {
      const schema = {
        type: "object",
        properties: {
          tags: { $ref: "#/definitions/TagList" },
        },
        definitions: {
          TagList: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
          },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.properties.tags).to.equal(result.definitions.TagList);
      expect(result.properties.tags.type).to.equal("array");
      expect(result.properties.tags.items).to.deep.equal({ type: "string" });
    });
  });

  describe("$refs pointing to deeply nested values", () => {
    it("should resolve $ref pointing to a nested property", async () => {
      const schema = {
        type: "object",
        properties: {
          streetType: { $ref: "#/definitions/Address/properties/street/type" },
        },
        definitions: {
          Address: {
            type: "object",
            properties: {
              street: {
                type: "string",
                maxLength: 100,
              },
            },
          },
        },
      };

      const parser = new $RefParser<{ properties: { streetType: string } }>();
      const result = await parser.dereference(structuredClone(schema));
      // The $ref points to the string "string" (the type value)
      expect(result.properties.streetType).to.equal("string");
    });
  });

  describe("adapted upstream local-ref regressions", () => {
    it("should resolve definitions whose container has a similar name", async () => {
      // Adapted from whitlockjc/json-refs test-json-refs.js:
      // "should handle definition contains the same name as its own"
      const schema = {
        definitions: {
          SameName: {
            type: "string",
            minLength: 1,
          },
          SameNameContain: {
            type: "object",
            properties: {
              name: {
                $ref: "#/definitions/SameName",
              },
            },
          },
        },
        properties: {
          container: {
            $ref: "#/definitions/SameNameContain",
          },
        },
      } as const;

      const result = await $RefParser.dereference<DereferencedFixture<typeof schema>>(structuredClone(schema));

      expect(result.definitions.SameNameContain.properties.name).toBe(result.definitions.SameName);
      expect(result.properties.container).toBe(result.definitions.SameNameContain);
    });
  });
});
