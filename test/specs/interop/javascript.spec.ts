import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { inMemory, root } from "../stoplight/documents.js";

const offline = "https://offline.example/bundle.json";
const noReads = { resolve: { file: false, http: false } } as const;

describe("json-refs (JavaScript)", () => {
  // https://github.com/whitlockjc/json-refs/blob/3371c1ee0eaf027314ebc321ac311c586f966dd4/test/test-json-refs.js#L1834
  it("carries dependencies of a remote path fragment into a replacement root", async () => {
    const { resolve } = inMemory({
      "https://spec.example/routes.json": {
        paths: { "/orders/{id}": { get: { responses: { 404: { $ref: "#/errors/missing" } } } } },
        errors: { missing: { description: "Order not found" } },
      },
    });
    const bundle = await $RefParser.bundle(root, { $ref: "routes.json#/paths/~1orders~1{id}" }, { resolve });
    const restored = await $RefParser.dereference(offline, JSON.parse(JSON.stringify(bundle)), noReads);
    expect(restored).toEqual({ get: { responses: { 404: { description: "Order not found" } } } });
  });

  // https://github.com/whitlockjc/json-refs/blob/3371c1ee0eaf027314ebc321ac311c586f966dd4/test/test-json-refs.js#L2100
  it("keeps encoded delimiters distinct from literal escape sequences after bundling", async () => {
    const keys = [...":/?#[]@!$&'()*+,;=", "%2F", "%23", "~1", " "];
    const labels = Object.fromEntries(keys.map((key) => [key, { const: key }]));
    const links = keys.map((key) => ({
      $ref: "labels.json#/" + encodeURIComponent(key.replaceAll("~", "~0").replaceAll("/", "~1")),
    }));
    const { resolve } = inMemory({ "https://spec.example/labels.json": labels });
    const bundle = await $RefParser.bundle(root, { labels: { $ref: "labels.json" }, links }, { resolve });
    const restored = await $RefParser.dereference<{ labels: Record<string, object>; links: object[] }>(
      offline,
      JSON.parse(JSON.stringify(bundle)),
      noReads,
    );
    expect(restored.labels).toEqual(labels);
    keys.forEach((key, i) => expect(restored.links[i], key).toBe(restored.labels[key]));
  });
});

// https://github.com/json-schema-org/JSON-Schema-Test-Suite/blob/b529d5fbf5e200f4723c3a7f895ca1e8aeb07572/validation/tests/ref.json
describe("JSON Schema Test Suite reference scenarios", () => {
  it.each([true, false])("resolves a root pointer to the boolean schema %s in its own $defs", async (flag) => {
    const input = { $ref: "#/$defs/flag", $defs: { flag } };
    const refs = await $RefParser.resolve(input);
    expect(refs.get("#/$defs/flag")).toBe(flag);
    expect(await $RefParser.dereference(structuredClone(input))).toBe(flag);
    const bundle = await $RefParser.bundle(input);
    expect(await $RefParser.dereference(offline, JSON.parse(JSON.stringify(bundle)), noReads)).toBe(flag);
  });

  it("follows a reference inside a property named $ref when a path matcher is configured", async () => {
    const { reads, resolve } = inMemory({ "https://spec.example/field.json": { type: "string" } });
    const input = { properties: { $ref: { $ref: "field.json" } } };
    const restored = await $RefParser.dereference(root, input, { resolve, resolveExcludedPathMatcher: () => false });
    expect(reads).toEqual(["https://spec.example/field.json"]);
    expect(restored).toEqual({ properties: { $ref: { type: "string" } } });
  });
});

describe("pointers through references to primitive values", () => {
  it("updates a boolean's literal sibling without changing the final target type", async () => {
    const input = { $ref: "#/$defs/flag", $defs: { flag: true } };
    const refs = await $RefParser.resolve(input);
    refs.set("#/$defs/flag", false);
    expect(input.$defs.flag).toBe(false);
    expect(refs.get("#/$defs/flag")).toBe(false);
    expect(await $RefParser.dereference(input)).toBe(false);
  });

  it.each([true, false])(
    "keeps a sibling addressable across an external boolean reference (alias first: %s)",
    async (aliasFirst) => {
      const { resolve } = inMemory({
        "https://spec.example/flags.json": { enabled: false },
        "https://spec.example/label.json": { type: "string" },
      });
      const target = { slot: { $ref: "flags.json#/enabled", label: { $ref: "label.json" } } };
      const alias = { view: { $ref: "#/slot/label" } };
      const input = aliasFirst ? { ...alias, ...target } : { ...target, ...alias };
      const opts = { resolve, resolveExcludedPathMatcher: () => false, mutateInputSchema: false };
      const expected = { slot: false, view: { type: "string" } };
      expect(await $RefParser.dereference(root, input, opts)).toEqual(expected);
      const bundle = await $RefParser.bundle(root, input, opts);
      expect(await $RefParser.dereference(offline, JSON.parse(JSON.stringify(bundle)), noReads)).toMatchObject(
        expected,
      );
    },
  );
});
