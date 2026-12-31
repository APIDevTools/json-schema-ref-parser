import { describe, expect, it, vi } from "vitest";
import $RefParser from "../../../lib/index.js";
import $Refs from "../../../lib/refs.js";
import { resolveReferencePath } from "../../../lib/resolve-external/reference-path.js";
import { ResolverError } from "../../../lib/util/errors.js";
import path from "../../utils/path.js";

const remote = "https://schemas.example/root.json";
const local = "file:///schemas/local.json";
const noReaders = { resolve: { file: false, http: false } };

describe.skipIf(typeof window !== "undefined")("reference document origin", () => {
  it("reports a blocked reference in an unselected part of an external document", async () => {
    const library = "https://schemas.example/library.json";
    const fileRead = vi.fn(() => "{}");
    const load = $RefParser.resolve(
      remote,
      { entry: { $ref: "library.json#/selected" } },
      {
        continueOnError: true,
        resolveExcludedPathMatcher: () => false,
        resolve: {
          file: { read: fileRead },
          http: false,
          memory: {
            canRead: (file) => file.url === library,
            read: { selected: { type: "number" }, unselected: { $ref: local } },
          },
        },
      },
    );
    await expect(load).rejects.toMatchObject({
      errors: [{ code: "ERESOLVER", source: library, path: ["unselected"] }],
    });
    expect(fileRead).not.toHaveBeenCalled();
  });

  for (const operation of ["resolve", "bundle", "dereference"] as const) {
    it(`respects resolve.file: false for a schema object during ${operation}`, async () => {
      const file = path.url("test/specs/resolvers/definitions/pet.yaml");
      const parser = new $RefParser();
      await expect(parser[operation]({ pet: { $ref: file } }, { resolve: { file: false } })).rejects.toThrow(
        "Unable to resolve $ref pointer",
      );
    });

    it(`blocks file reads from an object with an HTTP retrieval URL during ${operation}`, async () => {
      const read = vi.fn(() => "{}");
      const parser = new $RefParser();
      await expect(
        parser[operation](remote, { item: { $ref: local } }, { resolve: { file: { read } } }),
      ).rejects.toMatchObject({ code: "ERESOLVER", source: remote });
      expect(read).not.toHaveBeenCalled();
    });
  }

  it("resolves internal pointers without reading files or URLs when external resolution is disabled", async () => {
    const read = vi.fn(() => "{}");
    const schema = {
      $defs: { value: { type: "string" } },
      internal: { $ref: "#/$defs/value" },
      file: { $ref: local },
      network: { $ref: remote },
    };
    const result = await $RefParser.dereference(schema, {
      resolve: { external: false, file: { read }, http: { read } },
    });
    expect(result).toMatchObject({
      internal: { type: "string" },
      file: { $ref: local },
      network: { $ref: remote },
    });
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects a local alias when the loader would look up a different document", () => {
    const refs = new $Refs();
    refs._add(remote);
    refs._addAlias("/schemas/local.json", {}, "http", true, false, remote + "#/resource");
    expect(() => resolveReferencePath("/schemas/", "local.json", remote, refs, {})).toThrow(ResolverError);
  });

  it("checks access independently for each referring document before or after a target is registered", () => {
    const refs = new $Refs();
    const origin = refs._add(remote);
    const source = remote + "#/properties/item";
    const options = { continueOnError: true };

    expect(resolveReferencePath(remote, local, source, refs, options)).toBeUndefined();
    expect(refs._$refs[local]).toBeUndefined();
    expect(resolveReferencePath(local, local, local, refs, options)).toBe(local);
    const cached = refs._add(local);
    cached.value = { type: "string" };
    expect(resolveReferencePath(remote, local, source, refs, options)).toBeUndefined();
    expect(resolveReferencePath(local, local, local, refs, options)).toBe(local);
    expect(() => resolveReferencePath(remote, local, source, refs, {})).toThrow(ResolverError);
    expect(origin.errors).toMatchObject([{ source: remote, path: ["properties", "item"], code: "ERESOLVER" }]);
    expect(cached.errors).toEqual([]);
    expect(cached.value).toEqual({ type: "string" });
  });

  for (const withMatcher of [false, true]) {
    const options = { ...noReaders, ...(withMatcher ? { resolveExcludedPathMatcher: () => false } : {}) };
    const mode = withMatcher ? "with a matcher" : "without a matcher";

    it(`keeps an explicit HTTP resource ID away from the file resolver ${mode}`, async () => {
      const read = vi.fn(() => "{}");
      const id = "https://aaa.nonexistanturl.com/schemas/item.json";
      const resource = { $id: id, type: "string" };
      const schema = { $id: remote, resource, item: { $ref: id } };
      const parser = new $RefParser<{ item: typeof resource }>();
      const result = await parser.dereference(remote, schema, {
        ...options,
        resolve: { http: false, file: { read } },
      });

      expect(read).not.toHaveBeenCalled();
      expect(parser.$refs.paths()).toEqual([remote]);
      expect(result.item).toBe(resource);
    });

    it(`reports the referring property when root-relative resolution selects a local path ${mode}`, async () => {
      const schema = { properties: { item: { $ref: "item.json" } } };
      await expect(
        $RefParser.resolve(remote, schema, {
          ...options,
          dereference: { externalReferenceResolution: "root" },
          continueOnError: true,
        }),
      ).rejects.toMatchObject({
        errors: [{ code: "ERESOLVER", source: remote, path: ["properties", "item"] }],
      });
    });

    it(`uses embedded resource IDs in a remote document ${mode}`, async () => {
      const schema = {
        $id: remote,
        $defs: { item: { $id: local, type: "string" } },
        properties: { item: { $ref: local } },
      };
      const result = await $RefParser.dereference<{
        $defs: typeof schema.$defs;
        properties: { item: typeof schema.$defs.item };
      }>(remote, schema, options);
      expect(result.properties.item).toBe(result.$defs.item);
    });

    it(`preserves local file resolution through an HTTP canonical ID ${mode}`, async () => {
      const schema = {
        $id: "https://schemas.example/canonical-root.json",
        properties: { selected: { $ref: remote } },
        $defs: { resource: { $id: remote, properties: { item: { $ref: local } } } },
      };
      const result = await $RefParser.dereference<{
        properties: { selected: { properties: { item: { type: string } } } };
      }>("file:///schemas/root.json", schema, {
        ...options,
        resolve: {
          ...options.resolve,
          memory: { canRead: (file) => file.url === local, read: () => '{"type":"string"}' },
        },
      });
      expect(result.properties.selected.properties.item).toEqual({ type: "string" });
    });
  }
});
