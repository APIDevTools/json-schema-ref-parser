import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";

// https://github.com/gazpachoking/jsonref/blob/e523f3e15cc4ff41f30eba8a586a09c26da04728/tests/test_jsonref.py#L31-L33
describe("non-string $ref members in referenced data", () => {
  function document() {
    return { metadata: { $ref: ["revision", "source"] }, alias: { $ref: "#/metadata" } };
  }

  it("returns the same data through a direct pointer and an alias", async () => {
    const input = document();
    const refs = await $RefParser.resolve(input);
    expect(refs.get("#/metadata")).toBe(input.metadata);
    expect(refs.get("#/alias")).toBe(input.metadata);
  });

  it("preserves the data and its pointer when bundling", async () => {
    const refs: string[] = [];
    const result = await $RefParser.bundle(document(), { bundle: { onBundle: (ref) => refs.push(ref) } });
    expect(result).toEqual(document());
    expect(refs).toEqual(["#/metadata"]);
  });

  it("dereferences an alias without treating its target's data as a URI", async () => {
    const result = await $RefParser.dereference<ReturnType<typeof document>>(document());
    expect(result.alias).toBe(result.metadata);
    expect(result.metadata).toEqual(document().metadata);
  });
});

// https://github.com/gazpachoking/jsonref/blob/e523f3e15cc4ff41f30eba8a586a09c26da04728/tests/test_jsonref.py#L106-L146
describe("references with siblings", () => {
  // This parser merges sibling keys into an object even when the target is an array.
  // Python's jsonref returns the array unchanged in this case.
  it("merges array indices with siblings without changing the plain reference", async () => {
    const input = {
      states: ["open", "closed"],
      plain: { $ref: "#/states" },
      choices: { $ref: "#/states", title: "States" },
      alias: { $ref: "#/choices" },
    };
    const expected = { 0: "open", 1: "closed", title: "States" };
    const refs = await $RefParser.resolve(input);
    expect(refs.get("#/choices")).toStrictEqual(expected);
    const result = await $RefParser.dereference<typeof input>(input);
    expect(result.plain).toBe(result.states);
    expect(result.choices).toStrictEqual(expected);
    expect(result.alias).toStrictEqual(expected);
    expect(result.states).toStrictEqual(["open", "closed"]);
  });

  it("resolves a sibling's reference through a chain without changing its base object", async () => {
    const input = {
      required: { $ref: "#/labelled", minLength: 1 },
      labelled: { $ref: "#/base", title: { $ref: "#/caption" } },
      base: { type: "string" },
      caption: "Name",
    };
    const result = await $RefParser.dereference<typeof input>(input);
    expect(result.required).toEqual({ type: "string", title: "Name", minLength: 1 });
    expect(result.labelled).toEqual({ type: "string", title: "Name" });
    expect(result.base).toEqual({ type: "string" });
  });
});

// https://github.com/python-jsonschema/referencing/blob/da335d1687ba6e8dbf58e4b76f1a70316b2d495a/referencing/tests/test_core.py#L898-L921
it("uses the nested base URI after following a pointer through an array", async () => {
  const outer = { $id: "unit.json", type: "string" };
  const inner = { $id: "unit.json", type: "integer" };
  const refs = await $RefParser.resolve({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "mem://catalog/root.json",
    $defs: { unit: outer },
    allOf: [{ $id: "metric/", $defs: { unit: inner }, properties: { weight: { $ref: "unit.json#" } } }],
    properties: { sku: { $ref: "unit.json" } },
  });
  expect(refs.get("#/allOf/0/properties/weight")).toBe(inner);
  expect(refs.get("mem://catalog/metric/unit.json")).toBe(inner);
  expect(refs.get("#/properties/sku")).toBe(outer);
});

// https://github.com/stefankoegl/python-json-pointer/blob/72e81d892dcd9dda9596e4b3703cb6286fa53e7f/tests.py#L87-L115
it("keeps distinct Unicode spellings and escaped tildes intact when updating a pointer", async () => {
  const labels = { "\u00e9~1": "composed", "e\u0301~1": "decomposed", "e\u0301/": "slash" };
  const refs = await $RefParser.resolve({ labels });
  const pointer = "#/labels/e%CC%81~01";
  expect(refs.get(pointer)).toBe("decomposed");
  refs.set(pointer, "updated");
  expect(labels).toEqual({ "\u00e9~1": "composed", "e\u0301~1": "updated", "e\u0301/": "slash" });
});
