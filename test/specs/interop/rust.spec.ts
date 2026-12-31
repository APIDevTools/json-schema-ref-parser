import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { checkReferences, reopenBundle } from "../../utils/bundle.js";
import { inMemory, root } from "../stoplight/documents.js";

interface NodeSchema {
  title?: string;
  properties: { left: NodeSchema; right: NodeSchema };
}

// Adapted from the two spellings of a cycle and the annotated recursive target in jsonschema-rs.
// https://github.com/Stranger6667/jsonschema/blob/066423f3dfaf2d27817fb2f16766263c81a0d422/crates/jsonschema/tests/dereference.rs#L582-L601
// https://github.com/Stranger6667/jsonschema/blob/066423f3dfaf2d27817fb2f16766263c81a0d422/crates/jsonschema/tests/dereference.rs#L1173-L1199
describe.each([true, false])("recursive external resources (optimize %s)", (optimizeInternalRefs) => {
  it("uses the imported document's resource scopes when it replaces the root", async () => {
    const { resolve } = inMemory({
      "https://spec.example/tree.json": {
        $id: "tree.json",
        properties: { node: { $ref: "node.json" } },
      },
      "https://spec.example/node.json": {
        $id: "node.json",
        properties: { left: { $ref: "#" }, right: { $ref: "node.json" } },
      },
    });
    const bundle = await $RefParser.bundle(root, { $ref: "tree.json" }, { resolve, bundle: { optimizeInternalRefs } });
    const result = await reopenBundle<{ properties: { node: NodeSchema } }>(bundle);
    const { node } = result.properties;
    expect(node.properties.left).toBe(node);
    expect(node.properties.right).toBe(node);
  });

  it.each([true, false])(
    "keeps a local title off both recursive edges (separate plain reference %s)",
    async (plain) => {
      const { reads, resolve } = inMemory({
        "https://spec.example/node.json": {
          $id: "node.json",
          properties: { left: { $ref: "#" }, right: { $ref: "node.json" } },
        },
      });
      const input = {
        annotated: { $ref: "node.json", title: "First only" },
        ...(plain && { original: { $ref: "node.json" } }),
      };
      const bundle = await $RefParser.bundle(root, input, { resolve, bundle: { optimizeInternalRefs } });
      expect(reads).toEqual(["https://spec.example/node.json"]);
      const result = await reopenBundle<{ annotated: NodeSchema; original?: NodeSchema }>(bundle);
      const { left, right } = result.annotated.properties;
      expect(result.annotated.title).toBe("First only");
      expect(left).not.toHaveProperty("title");
      expect(left).toBe(right);
      expect(left.properties.left).toBe(left);
      if (plain) {
        expect(left).toBe(result.original);
      }
    },
  );

  it("embeds at the plain reference even when it takes more hops than the recursive edge", async () => {
    const { resolve } = inMemory({
      "https://spec.example/alias.json": { $ref: "intermediate.json" },
      "https://spec.example/intermediate.json": { $ref: "node.json" },
      "https://spec.example/node.json": { properties: { left: { $ref: "#" }, right: { $ref: "#" } } },
    });
    const input = {
      head: { $ref: "node.json", title: "First only" },
      original: { $ref: "alias.json" },
    };
    const bundle = await $RefParser.bundle(root, input, { resolve, bundle: { optimizeInternalRefs } });
    checkReferences(bundle);
    const { head, original } = await reopenBundle<{ head: NodeSchema; original: NodeSchema }>(bundle);
    expect(head.title).toBe("First only");
    expect(original).not.toHaveProperty("title");
    expect(head.properties.left).toBe(original);
    expect(original.properties.right).toBe(original);
  });

  it("uses a separate unmodified target for a recursive root with siblings", async () => {
    const { resolve } = inMemory({
      "https://spec.example/node.json": { properties: { left: { $ref: "#" }, right: { $ref: "#" } } },
    });
    const bundle = await $RefParser.bundle(
      root,
      { $ref: "node.json", title: "Root" },
      {
        resolve,
        bundle: { optimizeInternalRefs },
      },
    );
    checkReferences(bundle);
    const result = await reopenBundle<NodeSchema>(bundle);
    expect(result.title).toBe("Root");
    expect(result.properties.left).not.toHaveProperty("title");
    expect(result.properties.left).toBe(result.properties.right);
    expect(result.properties.left.properties.left).toBe(result.properties.left);
  });
});

// https://github.com/Stranger6667/jsonschema/blob/066423f3dfaf2d27817fb2f16766263c81a0d422/crates/jsonschema/tests/dereference.rs#L545-L580
it("distinguishes the same pointer in a nested resource with a sibling $ref", async () => {
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $defs: { a: { $id: "own.json", $ref: "#/$defs/a", $defs: { a: { type: "string" } } } },
    properties: { value: { $ref: "#/$defs/a" } },
  };
  const parser = new $RefParser<typeof schema>();
  const result = await parser.dereference(root, schema, { resolve: { file: false, http: false } });
  expect(parser.$refs.circular).toBe(false);
  expect(result.properties.value).toEqual({ $id: "own.json", $defs: { a: { type: "string" } }, type: "string" });
  expect(result.$defs.a).toEqual(result.properties.value);
});
