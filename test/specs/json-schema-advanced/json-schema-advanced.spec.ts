import { describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import type { DereferencedFixture } from "../../utils/dereferenced-fixture.js";

describe("JSON Schema Draft 7 advanced features", () => {
  describe("if/then/else with $ref", () => {
    const schema = {
      type: "object",
      properties: {
        type: { type: "string", enum: ["residential", "commercial"] },
      },
      if: {
        properties: {
          type: { const: "residential" },
        },
      },
      then: { $ref: "#/definitions/ResidentialAddress" },
      else: { $ref: "#/definitions/CommercialAddress" },
      definitions: {
        ResidentialAddress: {
          type: "object",
          properties: {
            street: { type: "string" },
            unit: { type: "string" },
            city: { type: "string" },
          },
          required: ["street", "city"],
        },
        CommercialAddress: {
          type: "object",
          properties: {
            street: { type: "string" },
            suite: { type: "string" },
            floor: { type: "integer" },
            city: { type: "string" },
            companyName: { type: "string" },
          },
          required: ["street", "city", "companyName"],
        },
      },
    } as const;

    it("should dereference if/then/else $refs", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.then).to.equal(result.definitions.ResidentialAddress);
      expect(result.else).to.equal(result.definitions.CommercialAddress);
      expect(parser.$refs.circular).to.equal(false);
    });

    it("should bundle if/then/else $refs", async () => {
      const parser = new $RefParser<typeof schema>();
      const result = await parser.bundle(structuredClone(schema));
      expect(result.then.$ref).to.equal("#/definitions/ResidentialAddress");
      expect(result.else.$ref).to.equal("#/definitions/CommercialAddress");
    });
  });

  describe("$defs (Draft 2019-09+)", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2019-09/schema",
      type: "object",
      properties: {
        name: { $ref: "#/$defs/Name" },
        email: { $ref: "#/$defs/Email" },
        role: { $ref: "#/$defs/Role" },
      },
      $defs: {
        Name: {
          type: "object",
          properties: {
            first: { $ref: "#/$defs/NonEmptyString" },
            last: { $ref: "#/$defs/NonEmptyString" },
          },
        },
        Email: {
          type: "string",
          format: "email",
        },
        Role: {
          type: "string",
          enum: ["admin", "user", "guest"],
        },
        NonEmptyString: {
          type: "string",
          minLength: 1,
        },
      },
    } as const;

    it("should dereference $defs with nested references", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      // Top-level properties should resolve
      expect(result.properties.name).to.equal(result.$defs.Name);
      expect(result.properties.email).to.equal(result.$defs.Email);
      expect(result.properties.role).to.equal(result.$defs.Role);

      // Nested refs within $defs should resolve
      const name = result.$defs.Name;
      expect(name.properties.first).to.equal(result.$defs.NonEmptyString);
      expect(name.properties.last).to.equal(result.$defs.NonEmptyString);
      expect(name.properties.first).to.deep.equal({ type: "string", minLength: 1 });
    });
  });

  describe("patternProperties with $ref", () => {
    const schema = {
      type: "object",
      patternProperties: {
        "^x-": { $ref: "#/definitions/Extension" },
        "^[a-z]+$": { $ref: "#/definitions/Field" },
      },
      additionalProperties: { $ref: "#/definitions/AnyValue" },
      definitions: {
        Extension: {
          type: "object",
          properties: {
            name: { type: "string" },
            value: {},
          },
        },
        Field: {
          type: "object",
          properties: {
            type: { type: "string" },
            required: { type: "boolean" },
          },
        },
        AnyValue: {
          oneOf: [
            { type: "string" },
            { type: "number" },
            { type: "boolean" },
            { type: "object" },
            { type: "array" },
            { type: "null" },
          ],
        },
      },
    } as const;

    it("should dereference $refs in patternProperties", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.patternProperties["^x-"]).to.equal(result.definitions.Extension);
      expect(result.patternProperties["^[a-z]+$"]).to.equal(result.definitions.Field);
      expect(parser.$refs.circular).to.equal(false);
    });

    it("should dereference $ref in additionalProperties", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.additionalProperties).to.equal(result.definitions.AnyValue);
    });
  });

  describe("dependencies with $ref", () => {
    const schema = {
      type: "object",
      properties: {
        creditCard: { type: "string" },
        billingAddress: { $ref: "#/definitions/Address" },
      },
      dependencies: {
        creditCard: { $ref: "#/definitions/BillingRequired" },
      },
      definitions: {
        Address: {
          type: "object",
          properties: {
            street: { type: "string" },
            city: { type: "string" },
            zip: { type: "string" },
          },
        },
        BillingRequired: {
          required: ["billingAddress"],
          properties: {
            billingAddress: { $ref: "#/definitions/Address" },
          },
        },
      },
    } as const;

    it("should dereference $refs in dependencies", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.dependencies.creditCard).to.equal(result.definitions.BillingRequired);
      // billingAddress refs should share the same object
      expect(result.properties.billingAddress).to.equal(result.definitions.Address);
    });
  });

  describe("items as array (tuple validation) with $ref", () => {
    const schema = {
      type: "object",
      properties: {
        coordinates: {
          type: "array",
          items: [
            { $ref: "#/definitions/Latitude" },
            { $ref: "#/definitions/Longitude" },
            { $ref: "#/definitions/Altitude" },
          ],
          additionalItems: false,
        },
      },
      definitions: {
        Latitude: {
          type: "number",
          minimum: -90,
          maximum: 90,
        },
        Longitude: {
          type: "number",
          minimum: -180,
          maximum: 180,
        },
        Altitude: {
          type: "number",
          minimum: 0,
        },
      },
    } as const;

    it("should dereference tuple items with $refs", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      const items = result.properties.coordinates.items;
      expect(items[0]).to.equal(result.definitions.Latitude);
      expect(items[1]).to.equal(result.definitions.Longitude);
      expect(items[2]).to.equal(result.definitions.Altitude);
      expect(items[0]).to.deep.equal({ type: "number", minimum: -90, maximum: 90 });
    });
  });

  describe("deeply nested $ref indirection", () => {
    it("should resolve $refs that point through intermediate definitions", async () => {
      const schema = {
        type: "object",
        properties: {
          value: { $ref: "#/definitions/Alias" },
        },
        definitions: {
          Alias: {
            allOf: [{ $ref: "#/definitions/Base" }],
          },
          Base: {
            type: "object",
            properties: {
              name: { type: "string" },
            },
          },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      // The Alias wraps Base via allOf
      expect(result.definitions.Alias.allOf[0]).to.equal(result.definitions.Base);
      expect(parser.$refs.circular).to.equal(false);
    });

    it("should handle $ref pointing to a property of another definition", async () => {
      const schema = {
        type: "object",
        properties: {
          firstName: { $ref: "#/definitions/Person/properties/name/properties/first" },
        },
        definitions: {
          Person: {
            type: "object",
            properties: {
              name: {
                type: "object",
                properties: {
                  first: { type: "string", minLength: 1 },
                  last: { type: "string", minLength: 1 },
                },
              },
            },
          },
        },
      } as const;

      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.properties.firstName).to.deep.equal({
        type: "string",
        minLength: 1,
      });
    });

    it("should bundle multi-level refs correctly", async () => {
      const schema = {
        type: "object",
        properties: {
          value: { $ref: "#/definitions/Wrapper" },
        },
        definitions: {
          Wrapper: {
            type: "object",
            properties: {
              inner: { $ref: "#/definitions/Inner" },
            },
          },
          Inner: {
            type: "object",
            properties: {
              deep: { $ref: "#/definitions/Deep" },
            },
          },
          Deep: {
            type: "string",
            format: "uri",
          },
        },
      } as const;

      const parser = new $RefParser<typeof schema>();
      const result = await parser.bundle(structuredClone(schema));
      expect(Object.keys(result.definitions)).to.have.lengthOf(3);
    });
  });

  describe("const and enum values with $ref siblings", () => {
    const schema = {
      type: "object",
      properties: {
        status: {
          allOf: [{ $ref: "#/definitions/StatusEnum" }, { description: "The current status" }],
        },
        priority: {
          allOf: [{ $ref: "#/definitions/PriorityConst" }, { default: "medium" }],
        },
      },
      definitions: {
        StatusEnum: {
          type: "string",
          enum: ["active", "inactive", "pending"],
        },
        PriorityConst: {
          type: "string",
          enum: ["low", "medium", "high", "critical"],
        },
      },
    } as const;

    it("should dereference allOf with $ref and non-$ref items", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      const statusAllOf = result.properties.status.allOf;
      expect(statusAllOf[0]).to.equal(result.definitions.StatusEnum);
      expect(statusAllOf[1]).to.deep.equal({ description: "The current status" });

      const priorityAllOf = result.properties.priority.allOf;
      expect(priorityAllOf[0]).to.equal(result.definitions.PriorityConst);
      expect(priorityAllOf[1]).to.deep.equal({ default: "medium" });
    });
  });

  describe("nested $defs at different schema levels", () => {
    const schema = {
      type: "object",
      properties: {
        config: {
          type: "object",
          properties: {
            database: { $ref: "#/properties/config/$defs/DatabaseConfig" },
            cache: { $ref: "#/properties/config/$defs/CacheConfig" },
          },
          $defs: {
            DatabaseConfig: {
              type: "object",
              properties: {
                host: { type: "string" },
                port: { type: "integer" },
                name: { type: "string" },
              },
            },
            CacheConfig: {
              type: "object",
              properties: {
                ttl: { type: "integer" },
                maxSize: { type: "integer" },
              },
            },
          },
        },
      },
    } as const;

    it("should dereference $refs pointing to nested $defs", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      const config = result.properties.config;
      expect(config.properties.database).to.equal(config.$defs.DatabaseConfig);
      expect(config.properties.cache).to.equal(config.$defs.CacheConfig);
      expect(config.properties.database.properties.host).to.deep.equal({ type: "string" });
    });
  });

  describe("propertyNames with $ref", () => {
    const schema = {
      type: "object",
      propertyNames: { $ref: "#/definitions/ValidKey" },
      definitions: {
        ValidKey: {
          type: "string",
          pattern: "^[a-zA-Z_][a-zA-Z0-9_]*$",
          maxLength: 64,
        },
      },
    } as const;

    it("should dereference propertyNames $ref", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));

      expect(result.propertyNames).to.equal(result.definitions.ValidKey);
      expect(result.propertyNames).to.deep.equal({
        type: "string",
        pattern: "^[a-zA-Z_][a-zA-Z0-9_]*$",
        maxLength: 64,
      });
    });
  });
});
