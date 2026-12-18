import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { inMemory, root } from "../stoplight/documents.js";

describe("Swagger Parser (Java) reference resolution", () => {
  // https://github.com/swagger-api/swagger-parser/blob/3d35d26280772c9ecca8c5b646d12f11313c8062/modules/swagger-parser-v3/src/test/java/io/swagger/v3/parser/test/ResolverCacheTest.java#L321-L406
  it("reuses the root across dot segments while distinguishing its query and directory", async () => {
    const documents = {
      [root + "?revision=2"]: { item: { type: "number" } },
      "https://spec.example/sub/root.json?revision=1": { item: { type: "boolean" } },
    };
    const { reads, resolve } = inMemory(documents);
    const schema = {
      item: { type: "string" },
      same: { $ref: "sub/../root.json?revision=1#/item" },
      newer: { $ref: "?revision=2#/item" },
      alternate: { $ref: "root.json?revision=2#/item" },
      nested: { $ref: "sub/root.json?revision=1#/item" },
    };
    const result = await $RefParser.dereference<typeof schema>(root + "?revision=1", schema, { resolve });
    expect(reads.sort()).toEqual(Object.keys(documents).sort());
    expect(result.same).toBe(result.item);
    expect(result.newer).toEqual({ type: "number" });
    expect(result.alternate).toBe(result.newer);
    expect(result.nested).toEqual({ type: "boolean" });
  });

  // https://github.com/swagger-api/swagger-parser/blob/3d35d26280772c9ecca8c5b646d12f11313c8062/modules/swagger-parser-v3/src/test/java/io/swagger/v3/parser/test/ResolverCacheTest.java#L135-L161
  it("preserves a literal ~1 in a path when bundling a path and its operation together", async () => {
    const { resolve } = inMemory({
      "https://spec.example/routes.json": {
        paths: {
          "/item~v~1": { get: { operationId: "literal" } },
          "/item~v/": { get: { operationId: "slash" } },
        },
      },
    });
    const target = "routes.json#/paths/~1item~0v~01";
    const schema = {
      paths: {
        "/outer~1": { $ref: target },
        "/outer/": { get: { operationId: "other" } },
        "/copy": { get: { $ref: target + "/get" } },
      },
    };
    const bundle = await $RefParser.bundle(root, schema, { resolve });
    const { paths } = await $RefParser.dereference<{ paths: Record<string, { get: object }> }>(
      "https://offline.example/api.json",
      JSON.parse(JSON.stringify(bundle)),
      { resolve: { file: false, http: false } },
    );
    expect(paths["/outer~1"].get).toEqual({ operationId: "literal" });
    expect(paths["/copy"].get).toBe(paths["/outer~1"].get);
  });

  // https://github.com/swagger-api/swagger-parser/blob/3d35d26280772c9ecca8c5b646d12f11313c8062/modules/swagger-parser-v3/src/test/java/io/swagger/v3/parser/test/Issue1961PhantomBackRefTest.java#L20-L42
  it("reports a missing root component even if the referring file defines it", async () => {
    const pointer = "#/components/schemas/Box";
    const { resolve } = inMemory({
      "https://spec.example/sub/index.json": {
        components: {
          schemas: { Box: { properties: { nested: { $ref: "../root.json" + pointer } } } },
        },
      },
    });
    const schema = {
      components: { schemas: { Item: { type: "integer" } } },
      request: { $ref: "sub/index.json" + pointer },
    };
    await expect($RefParser.bundle(root, schema, { resolve })).rejects.toMatchObject({
      code: "EMISSINGPOINTER",
      source: root,
      targetRef: pointer,
    });
  });
});

describe("Networknt JSON Schema Validator (Java) reference scopes", () => {
  const $schema = "https://json-schema.org/draft/2020-12/schema";

  // https://github.com/networknt/json-schema-validator/blob/2d6f7557abf9d1c2bcf7b9953c33f3a5be00ded4/src/test/java/com/networknt/schema/RefValidatorTest.java#L140-L195
  it.each([
    { dialect: "http://json-schema.org/draft-04/schema#", id: "id", expected: "number" },
    { dialect: "http://json-schema.org/draft-06/schema#", id: "$id", expected: "number" },
    { dialect: "http://json-schema.org/draft-07/schema#", id: "$id", expected: "number" },
    { dialect: "https://json-schema.org/draft/2019-09/schema", id: "$id", expected: "string" },
    { dialect: $schema, id: "$id", expected: "string" },
    { dialect: undefined, id: "$id", expected: "string" },
  ])("resolves references with sibling identifiers under $dialect", async ({ dialect, id, expected }) => {
    const schema = {
      ...(dialect && { $schema: dialect }),
      [id]: root,
      definitions: {
        outer: { [id]: "part.json", type: "number" },
        inner: { [id]: "nested/part.json", type: "string" },
      },
      allOf: [{ [id]: "nested/", $ref: "part.json", description: "local" }],
    };
    const options = { resolve: { file: false, http: false }, mutateInputSchema: false } as const;
    const resolved = { allOf: [{ type: expected, description: "local" }] };
    expect(await $RefParser.dereference(root, schema, options)).toMatchObject(resolved);
    const bundle = await $RefParser.bundle(root, schema, options);
    const restored = await $RefParser.dereference(
      "https://offline.example/bundle.json",
      JSON.parse(JSON.stringify(bundle)),
      options,
    );
    expect(restored).toMatchObject(resolved);
  });

  it.each(["04", "06", "07"])("keeps a sibling ID inactive after inlining in draft-%s", async (draft) => {
    const id = draft === "04" ? "id" : "$id";
    const { resolve } = inMemory({ "https://spec.example/part.json": { type: "integer" } });
    const schema = {
      $schema: `http://json-schema.org/draft-${draft}/schema#`,
      [id]: root,
      properties: { a: { $ref: "part.json", [id]: "nested/" }, b: { $ref: "nested/" } },
      definitions: { inner: { [id]: "nested/", type: "string" } },
    };
    const expected = { properties: { a: { type: "integer" }, b: { type: "string" } } };
    expect(await $RefParser.dereference(root, schema, { resolve, mutateInputSchema: false })).toMatchObject(expected);
    const bundle = await $RefParser.bundle(root, schema, { resolve });
    const restored = await $RefParser.dereference(
      "https://offline.example/bundle.json",
      JSON.parse(JSON.stringify(bundle)),
      {
        resolve: { file: false, http: false },
      },
    );
    expect(restored).toMatchObject(expected);
  });

  it("inherits draft-07 inside an embedded resource and resolves its sibling reference from that resource", async () => {
    const { reads, resolve } = inMemory({
      "https://spec.example/legacy/part.json": { type: "integer" },
    });
    const schema = {
      $schema,
      $id: root,
      $defs: {
        legacy: {
          $schema: "http://json-schema.org/draft-07/schema#",
          $id: "legacy/schema.json",
          properties: { item: { $id: "unused/", $ref: "part.json" } },
        },
      },
      entry: { $ref: "legacy/schema.json#/properties/item" },
    };
    const parser = new $RefParser();
    const refs = await parser.resolve(root, schema, { resolve, resolveExcludedPathMatcher: () => false });
    expect(reads).toEqual(["https://spec.example/legacy/part.json"]);
    expect(refs.get("#/entry")).toMatchObject({ type: "integer" });
  });

  // https://github.com/networknt/json-schema-validator/blob/2d6f7557abf9d1c2bcf7b9953c33f3a5be00ded4/src/test/java/com/networknt/schema/RefValidatorTest.java#L198-L231
  it("follows a root $ref into an embedded resource that refers into its own $defs", async () => {
    const schema = {
      $schema,
      $id: root,
      $defs: { part: { properties: { key: { type: "boolean" } } } },
      properties: {
        shape: {
          $id: "shape.json",
          $defs: { part: { properties: { key: { type: "number" } } } },
          $ref: "#/$defs/part",
        },
      },
      $ref: "shape.json",
    };
    const result = await $RefParser.dereference(root, schema, { resolve: { file: false, http: false } });
    expect(result).toMatchObject({
      properties: {
        key: { type: "number" },
        shape: { properties: { key: { type: "number" } } },
      },
    });
  });
});
