import { expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";

it("uses the first traversal for direct pointers in a single resource", async () => {
  const keys = Array.from({ length: 256 }, (_, i) => "d" + i);
  let scans = 0;
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $defs: new Proxy(Object.fromEntries(keys.map((key) => [key, { title: key }])), {
      ownKeys(target) {
        scans++;
        return Reflect.ownKeys(target);
      },
    }),
    items: keys.map((key) => ({ $ref: "#/%24defs/" + key })),
  };
  const bundled = await $RefParser.bundle<typeof schema>(schema, { resolve: { external: false } });
  expect(bundled.items).toEqual(keys.map((key) => ({ $ref: "#/$defs/" + key })));
  // Resource registration and inventory each read the mapping once.
  expect(scans).toBe(2);
});

it("finishes a plain document once all external references have been inlined", async () => {
  const keys = Array.from({ length: 256 }, (_, i) => "d" + i);
  const types = Object.fromEntries(keys.map((key) => [key, { title: key }]));
  let scans = 0;
  const schema = new Proxy(
    { items: keys.map((key) => ({ $ref: "types.json#/" + key })) },
    {
      ownKeys(target) {
        scans++;
        return Reflect.ownKeys(target);
      },
    },
  );
  const bundled = await $RefParser.bundle("mem://schemas/root.json", schema, {
    resolve: { memory: { canRead: /^mem:/, read: types } },
  });
  expect(bundled.items).toEqual(keys.map((title) => ({ title })));
  // External resolution and inventory each read the root once.
  expect(scans).toBe(2);
});

it("remaps siblings and descendants of a recursive target by whole pointer segments", async () => {
  const names = ["part", "part-2", "part/~", ...Array.from({ length: 256 }, (_, i) => "d" + i)];
  const tokens = names.map((name) => name.replace(/~/g, "~0").replace(/\//g, "~1"));
  const fields = Object.fromEntries(names.map((name) => [name, { type: "string", title: name }]));
  const tree = { properties: { children: { type: "array", items: { $ref: "#" } }, ...fields } };
  const schema = {
    children: { $ref: "tree.json#/properties/children" },
    fields: tokens.map((token) => ({ $ref: "tree.json#/properties/" + token })),
    titles: tokens.map((token) => ({ $ref: "tree.json#/properties/" + token + "/title" })),
  };
  const bundled = await $RefParser.bundle<typeof schema>("mem://schemas/root.json", schema, {
    resolve: { memory: { canRead: /^mem:/, read: tree } },
  });
  expect(bundled.fields).toEqual(tokens.map((token) => ({ $ref: "#/children/items/properties/" + token })));
  expect(bundled.titles).toEqual(tokens.map((token) => ({ $ref: "#/children/items/properties/" + token + "/title" })));
  interface Tree {
    children: { items: { properties: Record<string, object> } };
    fields: object[];
    titles: string[];
  }
  const restored = await $RefParser.dereference<Tree>(JSON.parse(JSON.stringify(bundled)), {
    resolve: { file: false, http: false },
  });
  expect(restored.titles).toEqual(names);
  expect(restored.children.items.properties.children).toBe(restored.children);
  for (const [i, name] of names.entries()) {
    expect(restored.fields[i]).toBe(restored.children.items.properties[name]);
  }
});

it("remaps every reference in a large array to its own definition", async () => {
  const keys = Array.from({ length: 2048 }, (_, i) => "d" + i);
  const schema = {
    definitions: Object.fromEntries(keys.map((key) => [key, { type: "string" }])),
    alias: { $ref: "#/definitions" },
    items: keys.map((key) => ({ $ref: "#/alias/" + key })),
  };

  const bundled = await $RefParser.bundle<typeof schema>(schema);

  expect(bundled.items).toEqual(keys.map((key) => ({ $ref: "#/definitions/" + key })));
});

it("does not rescan the definitions for each embedded resource", async () => {
  const names = Array.from({ length: 256 }, (_, i) => `resource-${i}.json`);
  async function bundle(refs: string[]) {
    let scans = 0;
    const definitions = Object.fromEntries(names.map(($id) => [$id, { $id, type: "string" }]));
    const schema = {
      $id: "https://example.com/root.json",
      $defs: new Proxy(definitions, {
        ownKeys(target) {
          scans++;
          return Reflect.ownKeys(target);
        },
      }),
      anyOf: refs.map(($ref) => ({ $ref })),
    };
    const bundled = await $RefParser.bundle(schema, { resolve: { file: false, http: false } });
    expect(bundled.anyOf).toEqual(refs.map(($ref) => ({ $ref })));
    return scans;
  }

  const one = await bundle([names[0]]);
  const many = await bundle([...names, ...names.toReversed()]);
  expect(many).toBe(one);
});
