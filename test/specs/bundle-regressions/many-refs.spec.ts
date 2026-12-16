import { expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";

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
