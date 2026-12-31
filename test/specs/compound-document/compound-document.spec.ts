import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";

describe("Compound schema documents", () => {
  it("finds an embedded resource after a binary value without scanning the bytes", async () => {
    const root = "https://schemas.example/root.json";
    const bytes = new Uint8Array([0, 1, 255]);
    Object.defineProperty(bytes, "metadata", {
      enumerable: true,
      get() {
        throw new Error("Binary contents should be opaque");
      },
    });
    const resource = { $id: "part.json", type: "string" };
    const input = { $id: root, bytes, resource, alias: { $ref: "part.json" } };
    const bundled = await $RefParser.bundle<typeof input>(root, input, { resolve: { http: false, file: false } });
    expect(bundled.bytes).toBe(bytes);
    expect(bundled.resource).toBe(resource);
    expect(bundled.alias).toEqual({ $ref: "part.json" });
  });

  it("resolves repeated cross-origin identifiers to their first declaration in the document", async () => {
    const root = "https://schemas.example/root.json";
    const id = "https://shared.example/part.json";
    const first = { $id: id, type: "string" };
    const second = { $id: id, type: "boolean" };
    const refs = await $RefParser.resolve(
      root,
      { $id: root, first, second, item: { $ref: id } },
      {
        resolve: { http: false, file: false },
      },
    );
    expect(refs.get("#/item")).toBe(first);
    expect(refs.get("#/second")).toBe(second);
    expect(refs.paths()).toEqual([root]);
  });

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
