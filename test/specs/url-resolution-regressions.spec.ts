import { describe, expect, it } from "vitest";
import $RefParser from "../../lib/index.js";
import { ReferenceUrlResolver, resolve } from "../../lib/util/url.js";

describe("URL resolution regressions", () => {
  it("matches full URL resolution as consecutive references change fragment, document and base", () => {
    const resolver = new ReferenceUrlResolver();
    for (const base of ["https://example.com/a/root.json?q=1", "/schemas/root.json", "mem://docs/b/root.json"]) {
      for (const document of ["", "../common.json?q=2", "https://cdn.example.com/lib.json", "urn:schemas:person"]) {
        for (const fragment of [
          "#",
          "#/$defs/a",
          "#/$defs/b~1c",
          "#/%25",
          "#/a b",
          "#/café",
          "#/a#b",
          "#/x  ",
          "#/z",
        ]) {
          const reference = document + fragment;
          const expected = resolve(base, reference);
          expect(resolver.resolve(base + "#/first", reference)).toBe(expected);
          expect(resolver.resolve(base + "#/second", reference)).toBe(expected);
        }
      }
    }
  });

  it("uses the current value for a lookup even after the same URL was resolved", async () => {
    const refs = await $RefParser.resolve({ values: { item: { title: "before" } } });
    expect(refs.get("#/values/item")).toEqual({ title: "before" });
    refs.set("#/values/item", { title: "after" });
    expect(refs.get("#/values/item")).toEqual({ title: "after" });
  });

  it("resolves the same relative identifier separately for each parent resource", async () => {
    const group = (name: string) => ({
      $id: name + "/",
      $defs: { item: { $id: "item.json", title: name } },
      first: { $ref: "item.json" },
      second: { $ref: "item.json" },
    });
    const schema = { $id: "mem://schemas/root.json", left: group("left"), right: group("right") };
    const result = await $RefParser.dereference<typeof schema>(schema, { resolve: { file: false, http: false } });
    for (const resource of [result.left, result.right]) {
      expect(resource.first).toBe(resource.$defs.item);
      expect(resource.second).toBe(resource.$defs.item);
    }
    expect(result.left.first).not.toBe(result.right.first);
  });

  it("still validates malformed target URLs when external resolution is disabled", async () => {
    const schema = { target: { $ref: "http://[invalid" }, value: { $ref: "#/target" } };
    await expect($RefParser.dereference(schema, { resolve: { external: false } })).rejects.toThrow(TypeError);
  });

  it.each(["a#b#c", "a\\b"])("resolves HTTP schema references to the property %s", async (key) => {
    const target = { type: "string" };
    const schema = {
      definitions: { [key]: target },
      properties: { value: { $ref: `#/definitions/${key}` } },
    };

    const result = await $RefParser.dereference<{ properties: { value: typeof target } }>(
      "https://example.com/schema.json",
      schema,
      {},
    );

    expect(result.properties.value).toBe(target);
  });
});
