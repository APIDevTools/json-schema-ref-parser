import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { reopenBundle } from "../../utils/bundle.js";
import { inMemory, root } from "../stoplight/documents.js";

const offline = { file: false, http: false } as const;
const modern = "https://json-schema.org/draft/2020-12/schema";
const legacy = "http://json-schema.org/draft-07/schema#";

// Adapt the Test Suite's resource selection examples. Validation of instance data is outside this parser.
// https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/b66285956f2f5aa6115e2a320061a6151672c0c6/validation/tests/anchor-legacy.json
// https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/b66285956f2f5aa6115e2a320061a6151672c0c6/validation/tests/anchor.json
describe("location-independent schema identifiers", () => {
  it.each([
    ["draft-04", "id"],
    ["draft-06", "$id"],
    ["draft-07", "$id"],
  ])("selects the named subschema in its own resource under %s", async (draft, keyword) => {
    const outer = { [keyword]: "#value", type: "string" };
    const inner = { [keyword]: "#value", type: "integer" };
    const nested = { [keyword]: "child.json", definitions: { inner }, allOf: [{ $ref: "#value" }] };
    const schema = {
      $schema: `http://json-schema.org/${draft}/schema#`,
      definitions: { outer, nested },
      allOf: [{ $ref: "#value" }, { $ref: "child.json#value" }],
    };
    const refs = await $RefParser.resolve(root, schema, { resolve: offline });
    expect(refs.get("#value")).toBe(outer);
    expect(refs.get("child.json#value")).toBe(inner);
    expect(refs.get("#/definitions/nested/allOf/0")).toBe(inner);
    const result = await $RefParser.dereference<typeof schema>(root, schema, { resolve: offline });
    expect(result.allOf[0]).toBe(outer);
    expect(result.allOf[1]).toBe(inner);
    expect(nested.allOf[0]).toBe(inner);
  });

  it("finds the anchor on the root of an embedded resource on a different origin", async () => {
    const embedded = { $id: "https://other.example/part", $anchor: "value", type: "number" };
    const schema = { $schema: modern, $defs: { embedded }, property: { $ref: embedded.$id + "#value" } };
    const refs = await $RefParser.resolve(root, schema, { resolve: offline });
    expect(refs.paths()).toEqual([root]);
    expect(refs.get(embedded.$id + "#value")).toBe(embedded);
    expect(refs.exists("#value")).toBe(false);
    const result = await $RefParser.dereference<typeof schema>(root, schema, { resolve: offline });
    expect(result.property).toBe(embedded);
  });

  it("does not add another resource's anchors to the first registration of a duplicate id", async () => {
    const first = { $id: "part.json", $anchor: "first", type: "integer" };
    const second = { $id: "part.json", $anchor: "second", type: "string" };
    const refs = await $RefParser.resolve(root, { $schema: modern, anyOf: [first, second] }, { resolve: offline });
    expect(refs.get("part.json#first")).toBe(first);
    expect(refs.exists("part.json#second")).toBe(false);
    expect(refs.get("#/anyOf/1")).toBe(second);
  });
});

// https://github.com/microsoft/vscode-json-languageservice/blob/51f7edb5a9a74b9679e89559c5d046914e1c493e/src/test/schema.test.ts#L723-L753
// https://github.com/microsoft/vscode-json-languageservice/blob/51f7edb5a9a74b9679e89559c5d046914e1c493e/src/test/schema.test.ts#L782-L969
describe("VS Code JSON language service anchor examples", () => {
  it.each([true, false])(
    "decodes fragments once and keeps scoped names separate (optimize %s)",
    async (optimizeInternalRefs) => {
      const local = { $anchor: "label", type: "string" };
      const remote = { $anchor: "label", type: "boolean" };
      const schema = {
        $schema: "https://json-schema.org/draft/2019-09/schema",
        $defs: {
          "a/b~": local,
          "%20": { type: "number" },
          nested: { $id: "nested.json", $defs: { remote } },
        },
        properties: {
          byPointer: { $ref: "#/$defs/a~1b~0" },
          local: { $ref: "#l%61bel" },
          nested: { $ref: "nested.json#l%61bel" },
          percent: { $ref: "#%2F$defs%2F%2520" },
        },
      };
      const bundle = await $RefParser.bundle<typeof schema>(root, schema, {
        resolve: offline,
        bundle: { optimizeInternalRefs },
      });
      if (!optimizeInternalRefs) {
        expect(bundle.properties.local.$ref).toBe("#l%61bel");
      }
      const result = await reopenBundle<typeof schema>(bundle);
      expect(result.properties.local).toBe(result.$defs["a/b~"]);
      expect(result.properties.local).toBe(result.properties.byPointer);
      expect(result.properties.nested).toBe(result.$defs.nested.$defs.remote);
      expect(result.properties.percent).toEqual({ type: "number" });
    },
  );

  it("leaves unregistered local fragments alone and respects each dialect's naming keyword", async () => {
    const schema = {
      $schema: legacy,
      definitions: {
        wrong: { $anchor: "wrong", type: "integer" },
        sibling: { $id: "#ignored", $ref: "#/definitions/wrong" },
      },
      first: { $ref: "#wrong" },
      second: { $ref: "#ignored" },
    };
    const result = await $RefParser.dereference<typeof schema>(root, schema, { resolve: offline });
    expect(result.first).toEqual({ $ref: "#wrong" });
    expect(result.second).toEqual({ $ref: "#ignored" });
    const data = { value: { $anchor: "onlyData" }, ref: { $ref: "#onlyData" } };
    expect(await $RefParser.dereference(data)).toEqual({ value: { $anchor: "onlyData" }, ref: { $ref: "#onlyData" } });
  });

  it("uses the same physical pointer for public read and write operations through a canonical root id", async () => {
    const schema = { $schema: modern, $id: "canonical.json", $defs: { entry: { $anchor: "name", type: "string" } } };
    const refs = await $RefParser.resolve(root, schema, { resolve: offline });
    expect(refs.exists("#name")).toBe(true);
    expect(refs.get("canonical.json#name")).toBe(schema.$defs.entry);
    expect(() => refs.get("missing.json#name")).toThrow('Error resolving $ref pointer "missing.json#name"');
    refs.set("#name", { $anchor: "name", type: "integer" });
    expect(schema.$defs.entry.type).toBe("integer");
    expect(refs.get("#name")).toBe(refs.get("#/$defs/entry"));
  });

  it.each(["item.json#item", "#/$defs/item", "#/%24defs/item", "canonical.json#/$defs/item", "#/alias/item"])(
    "keeps the anchor, resource and physical document in sync after a write to %s",
    async (path) => {
      const item = { $id: "item.json", $anchor: "item", type: "string" };
      const schema = { $schema: modern, $id: "canonical.json", $defs: { item }, alias: { $ref: "#/$defs" } };
      const refs = await $RefParser.resolve(root, schema, { resolve: offline });
      const updated = { ...item, type: "integer" };
      refs.set(path, updated);
      expect(schema.$defs.item).toBe(updated);
      expect(refs.get("item.json")).toBe(updated);
      expect(refs.get("item.json#item")).toBe(refs.get("#/$defs/item"));
    },
  );

  it("replaces a document through its retrieval path and reads it through its canonical name", async () => {
    const schema = { $schema: modern, $id: "canonical.json", $anchor: "root", type: "string" };
    const refs = await $RefParser.resolve(root, schema, { resolve: offline });
    const updated = { ...schema, type: "integer" };
    refs.set("#", updated);
    expect(refs.get("#root")).toBe(updated);
    expect(refs.get("canonical.json#root")).toBe(updated);
  });

  it("resolves a named back edge when external resolution is disabled", async () => {
    const node = { $anchor: "node", properties: { next: { $ref: "#node" } } };
    const schema = { $schema: modern, $defs: { node }, properties: { first: { $ref: "#node" } } };
    const parser = new $RefParser<typeof schema>();
    const result = await parser.dereference(root, schema, { resolve: { external: false } });
    expect(parser.$refs.circular).toBe(true);
    expect(result.properties.first).toBe(node);
    expect(node.properties.next).toBe(node);
  });

  it.each([false, true])("loads a named external target and its relative dependency (matcher %s)", async (matcher) => {
    const { reads, resolve } = inMemory({
      "https://spec.example/dir/schema.json": {
        $schema: modern,
        $defs: { label: { $anchor: "label", items: { $ref: "item.json" } } },
      },
      "https://spec.example/dir/item.json": { type: "string" },
    });
    const result = await $RefParser.dereference(
      root,
      { entry: { $ref: "dir/schema.json#label" } },
      {
        resolve,
        ...(matcher && { resolveExcludedPathMatcher: () => false }),
      },
    );
    expect(reads).toEqual(["https://spec.example/dir/schema.json", "https://spec.example/dir/item.json"]);
    expect(result).toEqual({ entry: { $anchor: "label", items: { type: "string" } } });
  });
});

// https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/b66285956f2f5aa6115e2a320061a6151672c0c6/validation/tests/anchor.json
// https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/b66285956f2f5aa6115e2a320061a6151672c0c6/validation/tests/anchor-legacy.json
describe.each([
  { draft: "04", dialect: "http://json-schema.org/draft-04/schema#", anchor: { id: "#count" } },
  { draft: "06", dialect: "http://json-schema.org/draft-06/schema#", anchor: { $id: "#count" } },
  { draft: "07", dialect: legacy, anchor: { $id: "#count" } },
  { draft: "2020-12", dialect: modern, anchor: { $anchor: "count" } },
])("detached anchors in imported schemas (draft $draft)", ({ dialect, anchor }) => {
  it.each([false, true])("applies the default dialect to a document without $schema (matcher %s)", async (matcher) => {
    const target = { ...anchor, type: "integer" };
    const documents = {
      "https://spec.example/common.json": { definitions: { indirect: { $ref: "#count" }, target } },
    };
    const schema = {
      $schema: dialect,
      properties: {
        direct: { $ref: "common.json#count" },
        indirect: { $ref: "common.json#/definitions/indirect" },
      },
    };
    const { reads, resolve } = inMemory(documents);
    const options = { resolve, mutateInputSchema: false, ...(matcher && { resolveExcludedPathMatcher: () => false }) };
    const result = await $RefParser.dereference<typeof schema>(root, schema, options);
    expect(reads).toEqual(Object.keys(documents));
    expect(result.properties.direct).toEqual(target);
    expect(result.properties.indirect).toBe(result.properties.direct);
    const bundle = await $RefParser.bundle(root, schema, options);
    const moved = await reopenBundle<typeof schema>(bundle);
    expect(moved.properties.direct).toMatchObject({ type: "integer" });
    expect(moved.properties.indirect).toBe(moved.properties.direct);
  });
});

it("respects an imported document's explicit dialect when it differs from the root", async () => {
  const { resolve } = inMemory({
    "https://spec.example/legacy.json": {
      $schema: legacy,
      definitions: {
        current: { $id: "#label", type: "string" },
        other: { $anchor: "label", type: "number" },
      },
    },
  });
  const result = await $RefParser.dereference(
    root,
    { $schema: modern, label: { $ref: "legacy.json#label" } },
    { resolve },
  );
  expect(result).toMatchObject({ label: { type: "string" } });
});

it("finds a named target by URN and through the retrieval URL", async () => {
  const id = "urn:example:schema";
  const item = { $anchor: "item", type: "number" };
  const schema = { $schema: modern, $id: id, $defs: { item }, selected: { $ref: id + "#item" } };
  const refs = await $RefParser.resolve(root, schema, { resolve: offline });
  expect(refs.get("#item")).toBe(item);
  expect(refs.get(id + "#item")).toBe(item);
  expect(refs.get("#/selected")).toBe(item);
});

it.each([false, true])(
  "isolates anchors when documents reuse a different origin's id (matcher %s)",
  async (matcher) => {
    const id = "https://shared.example/thing.json";
    const first = "https://first.example/item.json";
    const second = "https://second.example/item.json";
    const part = (type: string) => ({
      $id: id,
      $defs: { item: { $anchor: "key", type } },
      local: { $ref: "#key" },
      full: { $ref: id + "#key" },
    });
    const { resolve } = inMemory({ [first]: part("integer"), [second]: part("string"), [id]: part("boolean") });
    const schema = { $schema: modern, first: { $ref: first }, second: { $ref: second }, original: { $ref: id } };
    const options = { resolve, mutateInputSchema: false, ...(matcher && { resolveExcludedPathMatcher: () => false }) };
    const types = { first: "integer", second: "string", original: "boolean" };
    type Result = Record<keyof typeof types, ReturnType<typeof part>>;
    const direct = await $RefParser.dereference<Result>(root, schema, options);
    const bundle = await $RefParser.bundle(root, schema, options);
    const moved = await reopenBundle<Result>(bundle);
    for (const result of [direct, moved]) {
      for (const key of ["first", "second", "original"] as const) {
        const { $defs, local, full } = result[key];
        expect($defs.item.type).toBe(types[key]);
        expect(local).toBe($defs.item);
        expect(full).toBe(local);
      }
    }
  },
);

it.each([
  { dialect: legacy, anchor: { $id: "#entry" } },
  { dialect: modern, anchor: { $anchor: "entry" } },
])(
  "keeps local names distinct when imports share an anchor but omit resource ids ($dialect)",
  async ({ dialect, anchor }) => {
    const part = (type: string) => ({ definitions: { value: { ...anchor, type } }, local: { $ref: "#entry" } });
    const { resolve } = inMemory({
      "https://spec.example/first.json": part("integer"),
      "https://spec.example/second.json": part("string"),
    });
    const schema = {
      $schema: dialect,
      first: { $ref: "first.json" },
      second: { $ref: "second.json" },
      ...part("boolean"),
    };
    const bundle = await $RefParser.bundle(root, schema, { resolve, bundle: { optimizeInternalRefs: false } });
    type Part = ReturnType<typeof part>;
    const result = await reopenBundle<Part & { first: Part; second: Part }>(bundle);
    expect(result.local).toBe(result.definitions.value);
    expect(result.first.local).toBe(result.first.definitions.value);
    expect(result.second.local).toBe(result.second.definitions.value);
    expect(result.local).toMatchObject({ type: "boolean" });
  },
);
