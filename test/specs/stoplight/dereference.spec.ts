import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { inMemory, root } from "./documents.js";

// Stoplight's parser records a propertyMap. Our callback exposes each replacement and its parent.
// https://github.com/stoplightio/json-schema-ref-parser/blob/2299bcc3437cbcced50d2b0154838e46d6cc8c72/test/specs/usage/usage.spec.js
describe("dereferencing shared documents", () => {
  it("tracks query variants separately while sharing reads across fragments", async () => {
    const documents = {
      "https://spec.example/library.json": { sizes: { $ref: "choices.json" } },
      "https://spec.example/choices.json": {
        oneOf: [{ $ref: "size.json" }, { $ref: "size.json?revision=2" }, { $ref: "size.json?revision=2#/items" }],
      },
      "https://spec.example/size.json": { type: "number" },
      "https://spec.example/size.json?revision=2": { type: "array", items: { type: "integer" } },
    };
    const { reads, resolve } = inMemory(documents);
    const callbacks: string[] = [];
    const schema = { sizes: { $ref: "library.json#/sizes" }, library: { $ref: "library.json" } };
    const result = await $RefParser.dereference<{ sizes: { oneOf: { items?: object }[] }; library: { sizes: object } }>(
      root,
      schema,
      {
        resolve,
        dereference: {
          onDereference(ref, value, parent, key) {
            if (Array.isArray(parent)) {
              expect(parent[Number(key)]).toBe(value);
              callbacks.push(`${key}=${ref}`);
            }
          },
        },
      },
    );

    expect(reads.sort()).toEqual(Object.keys(documents).sort());
    expect(result.sizes).toBe(result.library.sizes);
    const [original, revised, items] = result.sizes.oneOf;
    expect(original).toEqual({ type: "number" });
    expect(revised).toEqual({ type: "array", items: { type: "integer" } });
    expect(items).toBe(revised.items);
    expect(callbacks).toEqual(["0=size.json", "1=size.json?revision=2", "2=size.json?revision=2#/items"]);
  });
});

// Adapted from Stoplight's resolver tests for relative paths, escaped pointers, partial errors and cycles.
// https://github.com/stoplightio/json-ref-resolver/blob/e4e2410e86edcc7a96e01d309039ad319ca40f2c/src/__tests__/resolver.spec.ts
describe("references across document boundaries", () => {
  it("revisits two documents through different fragments without reporting a cycle", async () => {
    const { reads, resolve } = inMemory({
      "https://spec.example/routes.json": { first: { next: { $ref: "root.json#/local" } }, last: false },
      "https://spec.example/link.json": { end: { $ref: "routes.json#/last" } },
    });
    const source = { start: { $ref: "routes.json#/first" }, local: { link: { $ref: "link.json" } } };
    const parser = new $RefParser<{ start: { next: object }; local: object }>();
    const result = await parser.dereference(root, source, { resolve, dereference: { circular: false } });

    expect(result.start.next).toBe(result.local);
    expect(result.local).toEqual({ link: { end: false } });
    expect(parser.$refs.circular).toBe(false);
    expect(reads.sort()).toEqual(["https://spec.example/link.json", "https://spec.example/routes.json"]);
  });

  it("follows escaped OpenAPI paths and reuses the current file for same-document URLs", async () => {
    const { reads, resolve } = inMemory({
      "https://spec.example/api/paths.json": {
        paths: { "/parts/{id}": { get: { responses: { 200: { $ref: "./paths.json#/responses/ok" } } } } },
        responses: { ok: { description: "Found" } },
      },
    });
    const result = await $RefParser.dereference<{ request: object; getPart: object }>(
      root,
      {
        request: { $ref: "./root.json#/getPart" },
        getPart: { $ref: "api/paths.json#/paths/~1parts~1%7Bid%7D/get" },
      },
      { resolve },
    );

    expect(result.request).toBe(result.getPart);
    expect(result.request).toEqual({ responses: { 200: { description: "Found" } } });
    expect(reads).toEqual(["https://spec.example/api/paths.json"]);
  });

  it("reports a broken pointer at its source while keeping valid siblings in the partial result", async () => {
    const remote = "https://spec.example/catalog.json";
    const { resolve } = inMemory({
      [remote]: { detail: { good: { $ref: "#/price" }, bad: { $ref: "#/missing" } }, price: 0 },
    });
    const parser = new $RefParser();
    const input = { item: { $ref: "catalog.json#/detail" } };
    await expect(parser.dereference(root, input, { resolve, continueOnError: true })).rejects.toMatchObject({
      errors: [{ code: "EMISSINGPOINTER", source: remote, path: ["detail", "bad"] }],
    });
    expect(parser.schema).toEqual({ item: { good: 0, bad: null } });
  });

  it("distinguishes a root cycle from a pointer to the empty key", async () => {
    const input = { "": { type: "string" }, anyOf: [{ $ref: "#" }, { $ref: "#/" }] };
    const parser = new $RefParser<typeof input>();
    const result = await parser.dereference(input, { mutateInputSchema: false });

    expect(parser.$refs.circular).toBe(true);
    expect(result.anyOf[0]).toBe(result);
    expect(result.anyOf[1]).toBe(result[""]);

    const ignored = await parser.dereference(input, { dereference: { circular: "ignore" } });
    expect(ignored.anyOf[0]).toEqual({ $ref: "#" });
    expect(ignored.anyOf[1]).toBe(ignored[""]);
  });

  // Based on the resolver's circularlocalref.json and referencing-circular-remote-pointers.json fixtures.
  it("keeps a local reference cycle anchored in its definitions when other fields use it", async () => {
    const schema = {
      definitions: { left: { $ref: "#/definitions/right" }, right: { $ref: "#/definitions/left" } },
      items: [{ $ref: "#/definitions/left" }, { $ref: "#/definitions/right" }],
    };
    const result = await $RefParser.dereference<typeof schema>(schema);

    expect(result.definitions.left).toEqual({ $ref: "#/definitions/left" });
    expect(result.definitions.right).toBe(result.definitions.left);
    expect(result.items[0]).toBe(result.definitions.left);
    expect(result.items[1]).toBe(result.definitions.left);
  });

  it("does not redirect circular external fragments to same-named local definitions", async () => {
    const remote = "https://spec.example/shapes.json";
    const { resolve } = inMemory({
      [remote]: { definitions: { a: { $ref: "#/definitions/b" }, b: { $ref: "#/definitions/a" } } },
    });
    const input = {
      definitions: { a: { type: "string" }, b: { type: "number" } },
      oneOf: [{ $ref: "shapes.json#/definitions/a" }, { $ref: "shapes.json#/definitions/b" }],
    };
    const parser = new $RefParser<typeof input>();
    const first = await parser.dereference(root, input, { resolve });

    expect(parser.$refs.circular).toBe(true);
    expect(parser.$refs.get("#/oneOf/0")).toHaveProperty("$ref");
    const serialized: typeof input = JSON.parse(JSON.stringify(first));
    const second = await parser.dereference(root, serialized, { resolve });
    expect(parser.$refs.circular).toBe(true);
    expect(second.oneOf).toEqual(first.oneOf);
    expect(second.oneOf.map(({ $ref }) => new URL($ref, root).href)).toEqual([
      remote + "#/definitions/a",
      remote + "#/definitions/b",
    ]);
  });

  it("keeps repeated entries into a longer external cycle stable across passes", async () => {
    const { resolve } = inMemory({
      "https://spec.example/nodes.json": {
        a: { $ref: "#/b" },
        b: { $ref: "#/c" },
        c: { $ref: "#/a" },
      },
    });
    const input = { first: { $ref: "nodes.json#/a" }, again: { $ref: "./nodes.json#/a" } };
    const parser = new $RefParser<typeof input>();
    const circular: string[] = [];
    const first = await parser.dereference(root, input, {
      resolve,
      dereference: { onCircular: (path) => circular.push(path) },
    });
    expect(circular).toEqual([root + "#/first", root + "#/again"]);
    expect(first.again).toBe(first.first);
    expect(new URL(first.first.$ref, root).href).toBe("https://spec.example/nodes.json#/a");
    const second = await parser.dereference(root, structuredClone(first), { resolve });
    expect(second).toEqual(first);
  });

  it("honors the caller's circular policy for aliases of an external loop", async () => {
    const { resolve } = inMemory({
      "https://spec.example/nodes.json": { a: { $ref: "#/b" }, b: { $ref: "#/a" } },
    });
    const input = { first: { $ref: "nodes.json#/a" }, again: { $ref: "./nodes.json#/a" } };
    const parser = new $RefParser<typeof input>();
    const ignored = await parser.dereference(root, structuredClone(input), {
      resolve,
      dereference: { circular: "ignore" },
    });
    expect(ignored).toEqual(input);
    expect(parser.$refs.circular).toBe(true);
    await expect(parser.dereference(root, input, { resolve, dereference: { circular: false } })).rejects.toThrow(
      ReferenceError,
    );
  });

  it("keeps an imported self-reference relative to its own $id", async () => {
    const resource = "https://spec.example/child.json";
    const { reads, resolve } = inMemory({ [resource]: { $id: resource, self: { $ref: "#/self" } } });
    const input = { $id: root, child: { $ref: resource } };
    const first = await $RefParser.dereference<{ child: { self: { $ref: string } } }>(root, input, { resolve });
    expect(new URL(first.child.self.$ref, resource).href).toBe(resource + "#/self");
    const second = await $RefParser.dereference(root, structuredClone(first), { resolve });
    expect(second).toEqual(first);
    expect(reads).toEqual([resource]);
  });

  it("distinguishes a cycle in a nested resource from the document that contains it", async () => {
    const input = {
      $id: root,
      entry: { $ref: "child.json#/a" },
      child: { $id: "child.json", a: { $ref: "#/b" }, b: { $ref: "#/a" } },
      a: { type: "string" },
    };
    const parser = new $RefParser<typeof input>();
    const options = { resolve: { file: false, http: false } } as const;
    const first = await parser.dereference(root, input, options);
    const second = await parser.dereference(root, structuredClone(first), options);
    expect(second.entry).toHaveProperty("$ref");
    expect(second.entry).toEqual(first.entry);
  });
});
