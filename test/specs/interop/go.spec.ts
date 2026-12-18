import { describe, expect, it } from "vitest";
import $RefParser, { MissingPointerError } from "../../../lib/index.js";
import { inMemory, root } from "../stoplight/documents.js";

// https://github.com/go-openapi/jsonpointer/blob/731c479bd167690b610f1986a0c41175bea719b6/array_index_test.go
describe("array indices and ordinary object keys", () => {
  it("replaces by index, appends with a dash and keeps object keys literal", async () => {
    const schema = { rows: ["old"], labels: {} };
    const refs = await $RefParser.resolve(schema);
    refs.set("#/rows/0", "first");
    refs.set("#/rows/-", "second");
    expect(schema.rows).toEqual(["first", "second"]);
    expect(refs.get("#/rows/1")).toBe("second");
    expect(refs.exists("#/rows/-")).toBe(false);

    for (const key of ["-", "01", "+1", "-0", "length"]) {
      refs.set(`#/labels/${key}`, key);
      expect(refs.get(`#/labels/${key}`)).toBe(key);
    }
  });

  it("creates missing parents at a numeric index and through append", async () => {
    const schema = { rows: [] };
    const refs = await $RefParser.resolve(schema);
    refs.set("#/rows/0/count", 2);
    refs.set("#/rows/-/count", 3);
    expect(schema.rows).toEqual([{ count: 2 }, { count: 3 }]);
  });

  it("does not expose JavaScript array properties as JSON elements", async () => {
    const rows = Object.assign(["first"], { "01": { count: 1 }, "1/count": 2 });
    const refs = await $RefParser.resolve({ rows });
    for (const path of ["length", "01/count", "1/count"]) {
      expect(refs.exists(`#/rows/${path}`)).toBe(false);
      expect(() => refs.get(`#/rows/${path}`)).toThrow(MissingPointerError);
    }
    expect(() => refs.set("#/rows/01/count", 0)).toThrow("Invalid array index");
    expect(rows["01"].count).toBe(1);
  });

  it("rejects invalid array writes without adding hidden properties or truncating rows", async () => {
    const schema = { rows: [{ count: 1 }, { count: 2 }] };
    const refs = await $RefParser.resolve(schema);
    for (const path of ["01/count", "01", "+1", "-0", "4294967295", "length"]) {
      expect(() => refs.set(`#/rows/${path}`, 0), path).toThrow("Invalid array index");
    }
    expect(Object.keys(schema.rows)).toEqual(["0", "1"]);
    expect(schema.rows).toEqual([{ count: 1 }, { count: 2 }]);
  });
});

async function reloadBundle(schema: object, documents: Record<string, object>) {
  const { resolve } = inMemory(documents);
  const bundle = await $RefParser.bundle(root, schema, { resolve });
  return $RefParser.dereference("https://offline.example/api.json", JSON.parse(JSON.stringify(bundle)), {
    resolve: { file: false, http: false },
  });
}

describe("external aliases", () => {
  // https://github.com/getkin/kin-openapi/blob/0ad2f6902bcfccc9c9dbad2c8b5ec77a146e89c6/openapi3/loader_schema_ref_local_fragment_test.go
  const ink = "https://spec.example/colors/ink.json";
  const tone = "#/definitions/Tone";

  it("resolves a whole file's local fragment in that file with or without a trailing hash", async () => {
    const external = { type: "string", pattern: "^#" };
    const restored = await reloadBundle(
      {
        definitions: { Tone: { type: "boolean" } },
        paper: { $ref: "colors/ink.json" },
        text: { $ref: "colors/ink.json#" },
      },
      { [ink]: { $ref: tone, definitions: { Tone: external } } },
    );
    expect(restored).toMatchObject({ definitions: { Tone: { type: "boolean" } }, paper: external, text: external });
  });

  it("reports a missing local fragment even when a matching definition exists in the importing document", async () => {
    const { resolve } = inMemory({ [ink]: { $ref: tone, definitions: {} } });
    const schema = { definitions: { Tone: { type: "boolean" } }, paper: { $ref: "colors/ink.json#" } };
    await expect($RefParser.dereference(root, schema, { resolve })).rejects.toMatchObject({
      code: "EMISSINGPOINTER",
      source: ink,
      targetRef: tone,
    });
  });

  // https://github.com/pb33f/libopenapi/blob/6ea36434b632a49d8ae0a2fac66cc9409e8ed116/bundler/sibling_alias_test.go
  it("preserves separate descriptions on an alias, its target and a local override after bundling", async () => {
    const restored = await reloadBundle(
      {
        meters: { $ref: "units.json#/distance", description: "meters" },
        distance: { $ref: "units.json#/distance" },
        decimal: { $ref: "units.json#/decimal" },
      },
      {
        "https://spec.example/units.json": {
          distance: { $ref: "#/decimal", description: "distance" },
          decimal: { type: "number", description: "decimal" },
        },
      },
    );
    expect(restored).toEqual({
      meters: { type: "number", description: "meters" },
      distance: { type: "number", description: "distance" },
      decimal: { type: "number", description: "decimal" },
    });
  });
});
