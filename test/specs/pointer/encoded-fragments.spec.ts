import { describe, expect, it } from "vitest";
import $RefParser, { $Refs, MissingPointerError } from "../../../lib/index.js";
import Pointer from "../../../lib/pointer.js";

interface ResolvedFragment<T = { type: string }> {
  definitions: Record<string, T>;
  value: T;
}

interface RecursiveNode {
  type: string;
  properties: { self: RecursiveNode };
}

describe("encoded pointer fragments", () => {
  it("falls back to the pointer URL until an anonymous document has a scope", () => {
    const path = "mem://schemas/anonymous.json#/missing";
    const document = new $Refs()._add("");
    const pointer = new Pointer(document, path);
    expect(pointer.scopeBase).toBe("mem://schemas/anonymous.json");
    expect(pointer.legacyIdScope).toBe(false);
    expect(() => pointer.resolve({})).toThrow(MissingPointerError);
    expect(pointer.scopeBase).toBe("mem://schemas/anonymous.json");
  });

  it("reports invalid fragments against the referring URL or the document itself", () => {
    const document = new $Refs()._add("mem://schemas/child%20file.json");
    document.value = {};
    const path = document.path + "#bad";
    const pointer = new Pointer(document, path);
    expect(pointer.scopeBase).toBe(document.path);
    expect(document.resolve(path, { continueOnError: true }, "mem://schemas/root%20file.json#bad")).toBeNull();
    expect(document.resolve(path, { continueOnError: true })).toBeNull();
    expect(document.errors).toMatchObject([
      { code: "EINVALIDPOINTER", source: "mem://schemas/root file.json" },
      { code: "EINVALIDPOINTER", source: "mem://schemas/child file.json" },
    ]);
  });

  it.each(["%2F", "%2f"])("recognizes an encoded leading separator %s", async (separator) => {
    const schema = {
      definitions: { foo: { type: "string" } },
      value: { $ref: `#${separator}definitions/foo` },
    };

    const result = await $RefParser.dereference<ResolvedFragment>(schema);

    expect(result.value).toBe(result.definitions.foo);
  });

  it.each([true, false])(
    "preserves an encoded leading separator after bundling (optimizeInternalRefs: %s)",
    async (optimizeInternalRefs) => {
      const base = "https://example.com/root.json";
      const schema = {
        definitions: { foo: { type: "string" } },
        value: { $ref: `${base}#%2Fdefinitions/foo` },
      };

      const bundled = await $RefParser.bundle(base, schema, { bundle: { optimizeInternalRefs } });
      const result = await $RefParser.dereference<ResolvedFragment>(base, bundled, {
        resolve: { http: false, file: false },
      });

      expect(result.value).toBe(result.definitions.foo);
    },
  );

  it("decodes a percent-encoded fragment exactly once while dereferencing", async () => {
    const schema = {
      definitions: { "%41": { type: "string" }, A: { type: "number" } },
      value: { $ref: "#/definitions/%2541" },
    };

    const result = await $RefParser.dereference<ResolvedFragment>(schema);

    expect(result.value).toEqual({ type: "string" });
  });

  it.each(["%41", "%2F", "%25", "a b", "a/b", "a~b", "rate%", "a/b%"])(
    "preserves the property name %s through pointer creation, get, set, and dereference",
    async (key) => {
      const target = { type: "string" };
      const pointer = Pointer.join("#/definitions", key);
      const schema = { definitions: { [key]: target }, value: { $ref: pointer } };
      const refs = await $RefParser.resolve(schema);

      expect(Pointer.parse(pointer)).toEqual(["definitions", key]);
      expect(refs.get(pointer)).toBe(target);
      refs.set(Pointer.join(pointer, "title"), "Updated");
      expect(refs.get(Pointer.join(pointer, "title"))).toBe("Updated");

      const result = await $RefParser.dereference<ResolvedFragment>(schema);
      expect(result.value).toBe(target);
    },
  );

  it("preserves percent escapes through an indirect reference", async () => {
    const schema = {
      definitions: { "%41": { type: "string" }, A: { type: "number" } },
      alias: { $ref: "#/definitions/%2541" },
      value: { $ref: "#/alias" },
    };

    const result = await $RefParser.dereference<ResolvedFragment>(schema);

    expect(result.value).toBe(result.definitions["%41"]);
  });

  it("keeps bundled percent-containing references usable", async () => {
    const schema = {
      definitions: { "%41": { type: "string" }, A: { type: "number" } },
      value: { $ref: "#/definitions/%2541" },
    };

    const bundled = await $RefParser.bundle(schema);
    const result = await $RefParser.dereference<ResolvedFragment>(bundled);

    expect(result.value).toBe(result.definitions["%41"]);
  });

  it.each(["a b", "雪", "%41", "a/b"])("detects circular references at the key %s", async (key) => {
    const targetPath = Pointer.join("#/definitions", key);
    const createSchema = () => ({
      definitions: { [key]: { type: "object", properties: { self: { $ref: targetPath } } } },
      alias: { $ref: "#/definitions" },
      value: { $ref: Pointer.join("#/alias", key) },
    });
    const parser = new $RefParser<ResolvedFragment<RecursiveNode>>();
    const result = await parser.dereference(createSchema());

    expect(parser.$refs.circular).toBe(true);
    expect(result.value).toBe(result.definitions[key]);
    expect(result.value.properties.self).toBe(result.value);
    await expect($RefParser.dereference(createSchema(), { dereference: { circular: false } })).rejects.toBeInstanceOf(
      ReferenceError,
    );
  });
});
