import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { inMemory, root } from "../stoplight/documents.js";

describe("external references in parser forks", () => {
  // https://github.com/sorohan/json-schema-ref-parser/blob/28f12ffdfed25f50f9889423d39487d1b683c713/test/specs/refs.spec.js#L227-L235
  it("follows a pointer across a reference with siblings and back up a directory", async () => {
    const { resolve } = inMemory({
      "https://spec.example/models/account.json": { properties: { id: { $ref: "../types/id.json" } } },
      "https://spec.example/types/id.json": { type: "integer" },
    });
    const schema = { items: { title: "Account", $ref: "models/account.json" } };
    const refs = await $RefParser.resolve(root, schema, { resolve });
    expect(refs.get("#/items/properties/id")).toEqual({ type: "integer" });
  });

  // https://github.com/mummybot/json-schema-ref-parser/blob/84fc4d39cf8edf8d4f4537ccbd446d476448ed85/test/specs/external-from-external/page-one.yaml
  it("keeps nested sibling references local when the main reference points back to the root file", async () => {
    const field = () => ({
      $ref: "../root.json#/definitions/status",
      not: { enum: { $ref: "values.json" } },
      metadata: [[{ $ref: "values.json" }]],
    });
    const { resolve } = inMemory({
      "https://spec.example/values.json": ["open", "closed"],
      "https://spec.example/forms/values.json": ["closed"],
      "https://spec.example/forms/page.json": { first: field(), second: field() },
    });
    const schema = {
      definitions: { status: { enum: { $ref: "values.json" } } },
      page: { $ref: "forms/page.json" },
    };
    const bundle = await $RefParser.bundle(root, schema, { resolve });
    const result = await $RefParser.dereference(JSON.parse(JSON.stringify(bundle)), {
      resolve: { file: false, http: false },
    });
    const expected = { enum: ["open", "closed"], not: { enum: ["closed"] }, metadata: [[["closed"]]] };
    expect(result).toMatchObject({ page: { first: expected, second: expected } });
  });
});

// https://github.com/LittleChenLiya/json-schema-ref-parser/blob/d470b103456e4b2939372bfbd89db32066499490/test/specs/bundle-provenance/bundle-provenance.spec.ts#L300-L364
describe("identically named nested resources in separate directories", () => {
  function inputs(relative: boolean) {
    const resource = (side: string) => ({
      $id: relative ? "index.json" : `https://spec.example/${side}/index.json`,
      $defs: { token: { $id: "token", const: side } },
      properties: { value: { $ref: "token" } },
    });
    const { resolve } = inMemory({
      "https://spec.example/left/index.json": resource("left"),
      "https://spec.example/right/index.json": resource("right"),
    });
    const schema = { $id: root, oneOf: [{ $ref: "left/index.json" }, { $ref: "right/index.json" }] };
    return { schema, resolve };
  }

  const expected = {
    oneOf: [{ properties: { value: { const: "left" } } }, { properties: { value: { const: "right" } } }],
  };

  async function reload(relative: boolean) {
    const { schema, resolve } = inputs(relative);
    const bundle = await $RefParser.bundle(root, schema, { resolve });
    return $RefParser.dereference("https://offline.example/bundle.json", JSON.parse(JSON.stringify(bundle)), {
      resolve: { file: false, http: false },
    });
  }

  it("distinguishes relative resource IDs before bundling and absolute IDs after bundling", async () => {
    const { schema, resolve } = inputs(true);
    expect(await $RefParser.dereference(root, schema, { resolve })).toMatchObject(expected);
    expect(await reload(false)).toMatchObject(expected);
  });

  it("preserves both relative resource IDs after a bundle is reloaded", async () => {
    expect(await reload(true)).toMatchObject(expected);
  });
});

it.each([true, false])(
  "keeps parent and child paths separate after moving a bundle to the host root (optimize: %s)",
  async (optimizeInternalRefs) => {
    const resource = (side: string) => ({
      $id: "index.json",
      $defs: { token: { $id: "token", const: side } },
      properties: { value: { $ref: "token" } },
    });
    const { resolve } = inMemory({
      "https://spec.example/items/index.json": resource("outside"),
      "https://spec.example/project/items/index.json": resource("inside"),
    });
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      oneOf: [{ $ref: "../items/index.json", title: "external" }, { $ref: "items/index.json" }],
    };
    const bundle = await $RefParser.bundle("https://spec.example/project/root.json", schema, {
      resolve,
      bundle: { optimizeInternalRefs },
    });
    const restored = await $RefParser.dereference(
      "https://offline.example/bundle.json",
      JSON.parse(JSON.stringify(bundle)),
      {
        resolve: { file: false, http: false },
      },
    );
    expect(restored).toMatchObject({
      oneOf: [
        { title: "external", properties: { value: { const: "outside" } } },
        { properties: { value: { const: "inside" } } },
      ],
    });
  },
);
