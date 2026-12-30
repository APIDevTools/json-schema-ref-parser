import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";
import dereferencedSchema from "./dereferenced.js";

describe("Schema with literal $refs in examples", () => {
  it("matches an ordinary child once while also matching the resolved value of a reference", async () => {
    const paths: string[] = [];
    const schema = { first: { $ref: "#/target" }, target: { nested: { type: "string" } } };
    await $RefParser.dereference(schema, {
      dereference: {
        excludedPathMatcher(path) {
          paths.push(path);
          return false;
        },
      },
    });
    expect(paths).toEqual(["#", "#/first", "#/first", "#/first/nested", "#/first/nested/type", "#/target"]);
  });

  it.each(["bundle", "dereference"] as const)("reads an ordinary getter once during %s", async (operation) => {
    let reads = 0;
    const input = {
      get item() {
        reads++;
        return { type: "integer" };
      },
    };
    await new $RefParser()[operation](input, { resolve: { external: false } });
    expect(reads).toBe(1);
  });

  it.each(["bundle", "dereference"] as const)("uses the visited reference for the %s callback", async (operation) => {
    let reads = 0;
    let assigned: unknown;
    const calls: unknown[] = [];
    const record = (_ref: string, value: unknown) => calls.push(value);
    const schema = {
      target: { type: "integer" },
      get item() {
        return { $ref: "#/target", version: ++reads };
      },
      set item(value: unknown) {
        assigned = value;
      },
    };
    await new $RefParser()[operation](schema, {
      resolve: { external: false },
      bundle: { optimizeInternalRefs: false, onBundle: record },
      dereference: { onDereference: record },
    });
    expect(reads).toBe(1);
    expect(calls).toEqual([
      operation === "bundle" ? { $ref: "#/target", version: 1 } : { type: "integer", version: 1 },
    ]);
    expect(assigned).toBe(operation === "dereference" ? calls[0] : undefined);
  });

  it("should exclude the given paths from dereferencing", async () => {
    const parser = new $RefParser<typeof dereferencedSchema>();

    const schema = await parser.dereference(path.rel("test/specs/ref-in-excluded-path/ref-in-excluded-path.yaml"), {
      dereference: {
        excludedPathMatcher: (schemaPath) => {
          return /\/example(\/|$|s\/[^/]+\/value(\/|$))/.test(schemaPath);
        },
      },
    });
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
  });
});
