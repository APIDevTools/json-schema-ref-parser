import { describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";

interface RecursiveModel {
  title: string;
  properties: { children: { items: RecursiveModel } };
  $ref?: string;
}

interface RecursiveSchema {
  $defs: { RecursiveModel: RecursiveModel };
}

describe("Issue #370: $ref with sibling keys and recursive model", () => {
  it("should dereference when $ref is wrapped in allOf (old Pydantic format)", async () => {
    const schema = await $RefParser.dereference<RecursiveSchema & { allOf: [RecursiveModel] }>({
      $defs: {
        RecursiveModel: {
          additionalProperties: false,
          properties: {
            value: { description: "A string", type: "string" },
            children: {
              description: "Children with strings",
              items: { $ref: "#/$defs/RecursiveModel" },
              type: "array",
            },
          },
          required: ["value", "children"],
          title: "RecursiveModel",
          type: "object",
        },
      },
      allOf: [{ $ref: "#/$defs/RecursiveModel" }],
    });

    // The children.items should be a circular reference to the RecursiveModel
    const properties = schema.$defs.RecursiveModel.properties;
    expect(schema.allOf[0]).toBe(schema.$defs.RecursiveModel);
    expect(properties.children.items).toBe(schema.$defs.RecursiveModel);
    expect(properties.children.items.title).toBe("RecursiveModel");
    // Should not contain unresolved $ref
    expect(properties.children.items.$ref).toBeUndefined();
  });

  it("should dereference when $ref is a sibling alongside $defs (new Pydantic format)", async () => {
    const schema = await $RefParser.dereference<RecursiveSchema & RecursiveModel>({
      $defs: {
        RecursiveModel: {
          additionalProperties: false,
          properties: {
            value: { description: "A string", type: "string" },
            children: {
              description: "Children with strings",
              items: { $ref: "#/$defs/RecursiveModel" },
              type: "array",
            },
          },
          required: ["value", "children"],
          title: "RecursiveModel",
          type: "object",
        },
      },
      $ref: "#/$defs/RecursiveModel",
    });

    expect(schema).not.toHaveProperty("$ref");
    expect(schema.title).toBe("RecursiveModel");
    const properties = schema.$defs.RecursiveModel.properties;
    expect(schema.properties.children.items).toBe(schema.$defs.RecursiveModel);
    expect(properties.children.items).toBe(schema.$defs.RecursiveModel);
    expect(properties.children.items.title).toBe("RecursiveModel");
    // Should NOT contain unresolved $ref with %24defs encoding
    expect(properties.children.items.$ref).toBeUndefined();
  });
});
