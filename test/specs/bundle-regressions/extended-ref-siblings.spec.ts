import { describe, expect, it } from "vitest";
import type { JSONSchema7 } from "json-schema";
import $RefParser from "../../../lib/index.js";
import { resolverFor } from "../../utils/helper.js";

const rootUrl = "mem://schemas/root.json";

interface Definitions<A, B> {
  $defs: { A: A; B: B };
}

interface Person {
  properties: { name: JSONSchema7 };
}

async function bundleAndDereference<Bundled extends object, Resolved extends object = Bundled>(
  documents: Record<string, unknown>,
  optimizeInternalRefs = true,
) {
  const resolve = resolverFor(documents);
  const bundled = await new $RefParser<Bundled>().bundle(rootUrl, { resolve, bundle: { optimizeInternalRefs } });
  const relocated: unknown = JSON.parse(JSON.stringify(bundled));
  const fromBundle = await new $RefParser<Resolved>().dereference("mem://relocated/bundle.json", relocated, {
    resolve: resolverFor({}),
  });
  const fromFiles = await new $RefParser<Resolved>().dereference(rootUrl, { resolve });
  return { bundled, fromBundle, fromFiles };
}

describe("bundling extended $refs to the same target (issue #440)", () => {
  it.each([true, false])(
    "shares untouched children across identical scalar overrides (optimizeInternalRefs %s)",
    async (optimize) => {
      const { bundled, fromBundle, fromFiles } = await bundleAndDereference<
        Definitions<Person, object>,
        Definitions<Person, Person>
      >(
        {
          "mem://schemas/person.json": { properties: { name: { type: "string" } } },
          [rootUrl]: {
            $defs: {
              A: { $ref: "person.json", title: "Customer" },
              B: { $ref: "person.json", title: "Customer" },
            },
          },
        },
        optimize,
      );

      expect(bundled.$defs.B).toEqual({ $ref: "#/$defs/A", title: "Customer" });
      expect(fromBundle).toEqual(fromFiles);
      expect(fromBundle.$defs.A).not.toBe(fromBundle.$defs.B);
      expect(fromBundle.$defs.A.properties).toBe(fromBundle.$defs.B.properties);
    },
  );

  it.each([
    [{ title: "Customer" }, { title: "Employee" }],
    [{ title: "Customer" }, { title: "Customer", description: "A person" }],
    [{ properties: { name: { maxLength: 4 } } }, { properties: { name: { maxLength: 4 } } }],
  ])("inlines different or nested overrides separately (%j, %j)", async (a, b) => {
    const { bundled, fromBundle, fromFiles } = await bundleAndDereference<Definitions<Person, Person>>({
      "mem://schemas/person.json": { properties: { name: { type: "string" } } },
      [rootUrl]: { $defs: { A: { $ref: "person.json", ...a }, B: { $ref: "person.json", ...b } } },
    });
    expect(bundled.$defs.B).not.toHaveProperty("$ref");
    expect(fromBundle).toEqual(fromFiles);
    expect(fromBundle.$defs.A).not.toBe(fromBundle.$defs.B);
  });

  it("does not point an extended $ref at another extended $ref", async () => {
    interface WithStatus {
      properties: { status: { type: string; description?: string; nullable?: boolean } };
    }
    const { bundled, fromBundle, fromFiles } = await bundleAndDereference<Definitions<WithStatus, WithStatus>>({
      "mem://schemas/status.json": { type: "string" },
      "mem://schemas/a.json": {
        type: "object",
        properties: { status: { $ref: "status.json", description: "A status" } },
      },
      "mem://schemas/b.json": {
        type: "object",
        properties: { status: { $ref: "status.json", nullable: true } },
      },
      [rootUrl]: {
        $defs: {
          A: { $ref: "a.json" },
          B: { $ref: "b.json" },
        },
      },
    });

    expect(bundled.$defs.A.properties.status).toEqual({ type: "string", description: "A status" });
    expect(bundled.$defs.B.properties.status).toEqual({ type: "string", nullable: true });
    expect(fromBundle.$defs.B.properties.status).toEqual({ type: "string", nullable: true });
    expect(fromBundle).toEqual(fromFiles);
  });

  it("does not point a sub-path $ref beneath a key that an extended $ref overrides", async () => {
    const { bundled, fromBundle, fromFiles } = await bundleAndDereference<Definitions<Person, JSONSchema7>>({
      "mem://schemas/person.json": {
        type: "object",
        properties: { name: { type: "string" } },
      },
      [rootUrl]: {
        $defs: {
          A: { $ref: "person.json", properties: { name: { description: "A name" } } },
          B: { $ref: "person.json#/properties/name" },
        },
      },
    });

    expect(bundled.$defs.B).toEqual({ type: "string" });
    expect(fromBundle.$defs.B).toEqual({ type: "string" });
    expect(fromBundle).toEqual(fromFiles);
  });

  it("still remaps a sub-path $ref beneath keys that an extended $ref leaves alone", async () => {
    const { bundled, fromBundle, fromFiles } = await bundleAndDereference<
      Definitions<Person, { $ref: string }>,
      Definitions<Person, JSONSchema7>
    >({
      "mem://schemas/person.json": {
        type: "object",
        properties: { name: { type: "string" } },
      },
      [rootUrl]: {
        $defs: {
          A: { $ref: "person.json", description: "A person" },
          B: { $ref: "person.json#/properties/name" },
        },
      },
    });

    expect(bundled.$defs.B).toEqual({ $ref: "#/$defs/A/properties/name" });
    expect(fromBundle).toEqual(fromFiles);
  });

  for (const optimizeInternalRefs of [true, false]) {
    it(`keeps recursive sibling overrides at their own locations (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      const root = { $defs: { A: { $ref: "node.json", description: "outer" } } };
      const resolve = resolverFor({
        "mem://schemas/node.json": {
          type: "object",
          properties: { left: { $ref: "#", title: "left" }, right: { $ref: "#", title: "right" } },
        },
      });
      const bundled = await $RefParser.bundle(rootUrl, root, { resolve, bundle: { optimizeInternalRefs } });
      interface RecursiveNode {
        description?: string;
        title?: string;
        properties: { left: RecursiveNode; right: RecursiveNode };
      }
      const restored = await $RefParser.dereference<{ $defs: { A: RecursiveNode } }>(
        "mem://elsewhere/round-trip.json",
        JSON.parse(JSON.stringify(bundled)),
        { resolve: resolverFor({}) },
      );
      const { A } = restored.$defs;
      expect(A.description).toBe("outer");
      expect(A.properties.left.title).toBe("left");
      expect(A.properties.right.title).toBe("right");
      expect(A.properties.left).not.toHaveProperty("description");
      expect(A.properties.right.properties.left).toBe(A.properties.left);
    });

    it(`preserves one canonical resource and its nested pointers (optimizeInternalRefs: ${optimizeInternalRefs})`, async () => {
      const nodeUrl = "mem://schemas/node.json";
      const resolve = resolverFor({
        [nodeUrl]: {
          $id: nodeUrl,
          properties: { first: { $ref: "leaf.json" }, second: { $ref: "leaf.json" } },
        },
        "mem://schemas/leaf.json": { type: "integer" },
      });
      const schema = {
        $id: rootUrl,
        $defs: {
          A: { $ref: "node.json", title: "first" },
          B: { $ref: "node.json", description: "second" },
          "node.json": { type: "boolean" },
        },
      };
      const bundled = await $RefParser.bundle<{ $defs: Record<string, JSONSchema7> }>(rootUrl, schema, {
        resolve,
        bundle: { optimizeInternalRefs },
      });
      const json = JSON.stringify(bundled);
      expect(json.split(nodeUrl)).toHaveLength(2);
      expect(bundled.$defs["node.json"]).toEqual({ type: "boolean" });
      interface WithLeaves {
        properties: { first: JSONSchema7; second: JSONSchema7 };
      }
      const restored = await $RefParser.dereference<
        Definitions<WithLeaves & { title: string }, WithLeaves & { description: string }>
      >("mem://elsewhere/round-trip.json", JSON.parse(json), {
        resolve: resolverFor({}),
      });
      expect(restored.$defs.A.title).toBe("first");
      expect(restored.$defs.B.description).toBe("second");
      expect(restored.$defs.B).not.toHaveProperty("title");
      expect(restored.$defs.A.properties.first).toEqual({ type: "integer" });
      expect(restored.$defs.B.properties.second).toEqual({ type: "integer" });
    });
  }

  it("preserves an identified resource within an overridden subpath", async () => {
    const id = "mem://schemas/nested.json";
    const schema = {
      $id: rootUrl,
      $defs: {
        A: { $ref: "node.json", properties: { nested: { description: "first" } } },
        B: { $ref: "node.json#/properties/nested" },
      },
    };
    const bundled = await $RefParser.bundle(rootUrl, schema, {
      resolve: resolverFor({
        "mem://schemas/node.json": { properties: { nested: { $id: id, type: "string" } } },
      }),
    });
    const json = JSON.stringify(bundled);
    expect(json.split(id)).toHaveLength(2);
    const restored = await $RefParser.dereference<Definitions<{ properties: { nested: JSONSchema7 } }, JSONSchema7>>(
      "mem://elsewhere/bundle.json",
      JSON.parse(json),
      {
        resolve: resolverFor({}),
      },
    );
    expect(restored.$defs.A.properties.nested.description).toBe("first");
    expect(restored.$defs.B).toEqual({ $id: id, type: "string" });
  });

  for (const rootShape of ["array", "reference"]) {
    it(`resolves a shared resource's self-reference within a bare ${rootShape}`, async () => {
      const outer = { $ref: "node.json", description: "outer" };
      const schema = rootShape === "array" ? [outer, { $ref: "node.json", title: "second" }] : outer;
      const resolve = resolverFor({
        "mem://schemas/node.json": {
          $id: "mem://schemas/node.json",
          type: "object",
          properties: { child: { $ref: "#", title: "inner" } },
        },
      });
      const bundled = await $RefParser.bundle(rootUrl, schema, { resolve });
      interface SelfReference {
        description?: string;
        title?: string;
        type: string;
        properties: { child: SelfReference };
      }
      const restored = await $RefParser.dereference<SelfReference | SelfReference[]>(
        "mem://relocated/bundle.json",
        JSON.parse(JSON.stringify(bundled)),
        { resolve: resolverFor({}) },
      );
      expect(Array.isArray(restored)).toBe(rootShape === "array");
      const value = Array.isArray(restored) ? restored[0] : restored;
      expect(value.description).toBe("outer");
      expect(value.properties.child.title).toBe("inner");
      expect(value.properties.child.type).toBe("object");
      expect(value.properties.child).not.toHaveProperty("description");
    });
  }

  it("preserves non-object $defs values when embedding a shared resource", async () => {
    const nodeUrl = "mem://schemas/node.json";
    const schema = {
      $defs: null,
      a: { $ref: nodeUrl, $defs: "reserved", title: "first" },
      b: { $ref: nodeUrl, title: "second" },
    };
    const bundled = await $RefParser.bundle(rootUrl, schema, {
      resolve: resolverFor({ [nodeUrl]: { $id: nodeUrl, type: "string" } }),
    });
    expect(bundled).toMatchObject({
      $defs: null,
      a: { $defs: "reserved", _$defs: { "node.json": { $id: nodeUrl, type: "string" } } },
    });
  });

  it("uses valid OpenAPI component names for shared resources", async () => {
    const nodeUrl = "mem://schemas/n%C3%B8de%20file.json";
    const root = {
      openapi: "3.1.0",
      components: {
        schemas: {
          A: { $ref: nodeUrl, title: "A" },
          B: { $ref: nodeUrl, title: "B" },
          "node.json": { type: "boolean" },
        },
      },
    };
    const resolve = resolverFor({ [nodeUrl]: { $id: nodeUrl, type: "string" } });
    interface OpenAPIDocument {
      components: { schemas: Record<string, JSONSchema7> };
    }
    const bundled = await $RefParser.bundle<OpenAPIDocument>(rootUrl, root, { resolve });
    expect(bundled).not.toHaveProperty("$defs");
    expect(bundled.components.schemas["node.json"]).toEqual({ type: "boolean" });
    expect(Object.keys(bundled.components.schemas).every((key) => /^[a-zA-Z0-9._-]+$/.test(key))).toBe(true);
    const definitions = Object.values(bundled.components.schemas).filter((schema) => schema.$id === nodeUrl);
    expect(definitions).toEqual([{ $id: nodeUrl, type: "string" }]);
    const restored = await $RefParser.dereference<OpenAPIDocument>(
      "mem://elsewhere/round-trip.json",
      JSON.parse(JSON.stringify(bundled)),
      { resolve: resolverFor({}) },
    );
    expect(restored.components.schemas.A).toEqual({ $id: nodeUrl, type: "string", title: "A" });
    expect(restored.components.schemas.B).toEqual({ $id: nodeUrl, type: "string", title: "B" });
  });
});
