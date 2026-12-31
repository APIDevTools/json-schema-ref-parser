import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";

describe("Compound schema documents", () => {
  it("uses the nested dialect once per pointer lookup", async () => {
    let reads = 0;
    const nested = {
      get $schema() {
        reads++;
        return "http://json-schema.org/draft-04/schema#";
      },
      id: "child.json",
      target: { type: "number" },
      use: { $ref: "#/target" },
    };
    const parser = new $RefParser();
    await parser.parse(
      "mem://example/schema.json",
      {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        nested,
      },
      {},
    );
    reads = 0;
    expect(parser.$refs.get("#/nested/use")).toBe(nested.target);
    expect(reads).toBe(1);
  });

  it("preserves references to embedded schema resources when bundling (issue #422)", async () => {
    const schema = {
      $id: "https://example.com/schemas/customer",
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        shipping_address: { $ref: "/schemas/address" },
        billing_address: { $ref: "/schemas/address" },
      },
      $defs: {
        address: {
          $id: "https://example.com/schemas/address",
          type: "object",
          properties: {
            state: { $ref: "#/definitions/state" },
          },
          definitions: {
            state: { enum: ["CA", "NY"] },
          },
        },
      },
    };

    const bundled = await $RefParser.bundle<typeof schema>(schema);

    expect(bundled.properties.shipping_address.$ref).toBe("/schemas/address");
    expect(bundled.properties.billing_address.$ref).toBe("/schemas/address");
    expect(bundled.$defs.address.properties.state.$ref).toBe("#/definitions/state");
  });
});
