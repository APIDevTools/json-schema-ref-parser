import { describe, expect, it } from "vitest";
import { lookup } from "../utils/bundle.js";
import { assertPathsFit } from "../../lib/util/limits.js";
import $RefParser, { $Refs, JSONParserError, JSONParserErrorGroup } from "../../lib/index.js";

const root = "mem://schemas/root.json";

function nestedPointers() {
  // The endpoint of each lookup is one level deeper in the same object.
  // The intermediate references must use the outer lookup's allowance.
  let value: object = { type: "string" };
  const nodes: object[] = [];
  for (let i = 0; i < 15; i++) {
    value = { child: value };
    nodes.push({ $ref: `#/nodes/${i + 1}/child` });
  }
  nodes.push(value);
  return { entry: { $ref: "#/nodes/0" }, nodes };
}

describe("reference work per operation", () => {
  it("uses the escaped child key when a scalar is on the path length boundary", () => {
    const parent = "#" + "/a".repeat(499);
    const prefix = "x".repeat(98_999);
    // At depth 500 there is room for 100,000 characters including the separator.
    expect(() => assertPathsFit(500, parent, prefix + "x")).not.toThrow();
    for (const suffix of ["~", "/", "%"]) {
      expect(() => assertPathsFit(500, parent, prefix + suffix)).toThrow(
        new RangeError(`The paths of nested references are too long at ${parent.slice(0, 100)}...`),
      );
    }
  });

  it("counts the final check of long direct bundle pointers", async () => {
    const path = Array.from({ length: 50 }, () => "a");
    const target = path.reduce<object>((value, key) => ({ [key]: value }), { type: "string" });
    const schema = { ...target, item: { $ref: "#/" + path.join("/") } };
    const run = (maxReferenceSteps: number) =>
      $RefParser.bundle(root, schema, { mutateInputSchema: false, dereference: { maxReferenceSteps } });
    // Both the original lookup and the final pointer walk exceed the free allowance by one token.
    await expect(run(19)).rejects.toThrow(/maxReferenceSteps/);
    await expect(run(20)).resolves.toEqual(schema);
  });

  it("counts repeated root hops in the final bundle rewrite, including cached hops", async () => {
    const schema = {
      $id: root,
      part: {
        $id: "part.json",
        self: { $ref: "#" },
        leaf: { type: "string" },
        item: { $ref: "#" + "/self".repeat(25) + "/leaf" },
      },
    };
    const run = (maxReferenceSteps: number) =>
      $RefParser.bundle(schema, { mutateInputSchema: false, dereference: { maxReferenceSteps } });

    // The inventory and the rewrite each walk 26 tokens plus the initial pointer and 25 root hops.
    await expect(run(39)).rejects.toThrow(/maxReferenceSteps/);
    await expect(run(40)).resolves.toMatchObject({ part: { item: { $ref: "#/leaf" } } });
  });

  it("reports the escaped path when a scalar exceeds maxDepth", async () => {
    const schema = { nested: { "a/b~%": false } };
    await expect($RefParser.dereference(schema, { dereference: { maxDepth: 1 } })).rejects.toThrow(
      "Maximum dereference depth (1) exceeded at #/nested/a~1b~0%25",
    );
    await expect($RefParser.dereference(schema, { dereference: { maxDepth: 2 } })).resolves.toBe(schema);
  });

  it("counts long URI bases before returning a cached dereference", async () => {
    const schema = {
      $id: "https://schemas.example/" + "a".repeat(1024),
      target: { type: "string" },
      items: [{ $ref: "#/target" }, { $ref: "#/target" }, { $ref: "#/target" }],
    };
    const run = (maxReferenceSteps: number) =>
      $RefParser.dereference(root, schema, { mutateInputSchema: false, dereference: { maxReferenceSteps } });
    await expect(run(8)).rejects.toThrow(/maxReferenceSteps/);
    await expect(run(12)).resolves.toMatchObject({ items: [schema.target, schema.target, schema.target] });
  });

  for (const operation of ["bundle", "dereference"] as const) {
    it(`shares the allowance across nested pointer lookups in ${operation}`, async () => {
      const run = (maxReferenceSteps: number) =>
        $RefParser[operation]<ReturnType<typeof nestedPointers>>(root, nestedPointers(), {
          dereference: { maxReferenceSteps },
          continueOnError: true,
        });
      await expect(run(0)).rejects.toThrow(/maxReferenceSteps \(0\)/);
      const result = await run(1000);
      if (operation === "bundle") {
        expect(result.entry.$ref).toBe("#/nodes/15" + "/child".repeat(15));
        expect(lookup(result, result.entry.$ref)).toEqual({ type: "string" });
      } else {
        expect(result.entry).toEqual({ type: "string" });
        expect(result.entry).toBe(result.nodes[0]);
      }
    });

    it(`allows independent short lookups in ${operation}`, async () => {
      const target = { type: "string" };
      const list = Array.from({ length: 64 }, (_, i) => ({ $ref: "#/target", title: String(i) }));
      const expected =
        operation === "bundle" ? structuredClone(list) : list.map(({ title }) => ({ type: "string", title }));
      const result = await $RefParser[operation](root, { list, target }, { dereference: { maxReferenceSteps: 0 } });
      expect(result).toEqual({ target: { type: "string" }, list: expected });
    });
  }

  it("does not charge a first shallow merge for repeated work", async () => {
    const target = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ["field" + i, i]));
    const schema = { target, item: { $ref: "#/target", title: "merged" } };
    await expect(
      $RefParser.dereference(root, schema, { dereference: { maxReferenceSteps: 0 } }),
    ).resolves.toMatchObject({ item: { title: "merged", field59: 59 } });
  });

  it("shares the lookup allowance when resolving intermediate references for a matcher", async () => {
    const run = (maxReferenceSteps: number) =>
      $RefParser.resolve(root, nestedPointers(), {
        // Only the entry pointer is traversed. Its intermediate lookups still share one allowance.
        resolveExcludedPathMatcher: (path) => path === "#/nodes",
        dereference: { maxReferenceSteps },
      });
    await expect(run(0)).rejects.toThrow(/maxReferenceSteps/);
    const refs = await run(1000);
    expect(refs.get("#/entry")).toEqual({ type: "string" });
  });

  it("shares one merge limit between resolution and dereferencing", async () => {
    const run = (maxMergedProperties: number) =>
      $RefParser.dereference(
        root,
        { target: { type: "string" }, item: { $ref: "#/target", title: "merged" } },
        { resolveExcludedPathMatcher: () => false, dereference: { maxMergedProperties } },
      );
    await expect(run(3)).rejects.toThrow(/maxMergedProperties/);
    await expect(run(4)).resolves.toMatchObject({ item: { type: "string", title: "merged" } });
  });

  it("uses a fresh limit for each public lookup and still allows writes through a reference", async () => {
    const refs = await $RefParser.resolve(root, nestedPointers(), {});
    const low = { dereference: { maxReferenceSteps: 0 } };
    expect(() => refs.get("#/entry", low)).toThrow(/maxReferenceSteps/);
    expect(refs.exists("#/entry", low)).toBe(false);
    expect(refs.exists("#/entry")).toBe(true);
    refs.set("#/entry/title", "updated");
    expect(refs.get("#/entry")).toEqual({ type: "string", title: "updated" });
  });

  it("counts the property names scanned for legacy unescaped slashes", async () => {
    const values = { "a/b": 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 };
    const refs = await $RefParser.resolve({ values });
    const options = { dereference: { maxReferenceSteps: 0 } };
    expect(() => refs.get("#/values/a/b", options)).toThrow(/maxReferenceSteps/);
    expect(refs.get("#/values/a~1b", options)).toBe(1);
    expect(refs.get("#/values/a/b", { dereference: { maxReferenceSteps: 1 } })).toBe(1);
  });

  it("bounds repeated visits to a wide object with path-specific resolution", async () => {
    const item = { a: 1, b: 2, c: 3, d: 4 };
    const schema = { first: item, second: item };
    await expect(
      $RefParser.resolve(schema, { resolveExcludedPathMatcher: () => false, dereference: { maxReferenceSteps: 3 } }),
    ).rejects.toThrow(/maxReferenceSteps/);
    const refs = await $RefParser.resolve(schema, {
      resolveExcludedPathMatcher: (path) => path === "#/second",
      dereference: { maxReferenceSteps: 0 },
    });
    expect(refs.get("#/first")).toBe(item);
    expect(refs.get("#/second")).toBe(item);
  });

  it("counts keys revisited when an alias inherits another schema base", async () => {
    const item = { a: 1, b: 2, c: 3, d: 4 };
    const schema = { $id: root, left: { $id: "a/", item }, right: { $id: "b/", item } };
    await expect($RefParser.parse(schema, { dereference: { maxReferenceSteps: 3 } })).rejects.toThrow(
      /maxReferenceSteps/,
    );
    await expect($RefParser.parse(schema, { dereference: { maxReferenceSteps: 4 } })).resolves.toBe(schema);
  });

  it("shares the cost of registering expanded identifiers across documents", () => {
    const refs = new $Refs();
    const base = "https://schemas.example/" + "a".repeat(100_000);
    for (let i = 0; i < 49; i++) {
      refs._addAlias(base, {});
    }
    expect(() => refs._addAlias(base, {})).toThrow(/distinct URI scopes/);
  });

  it("bounds the work of resolving inherited properties through successive merges", async () => {
    const nodes: object[] = [{ type: "string" }];
    for (let i = 1; i <= 12; i++) {
      nodes.push({ $ref: `#/nodes/${i - 1}`, [`tag${i}`]: i });
    }
    const run = (maxReferenceSteps: number) =>
      $RefParser.dereference<{ nodes: object[] }>(
        { nodes },
        {
          mutateInputSchema: false,
          dereference: { maxReferenceSteps },
        },
      );
    await expect(run(0)).rejects.toThrow(/maxReferenceSteps/);
    const result = await run(2000);
    expect(result.nodes.at(-1)).toMatchObject({ type: "string", tag1: 1, tag12: 12 });
  });

  it("counts repeated sibling merges when paths can have different exclusions", async () => {
    const ref = { $ref: "#/target", title: "merged" };
    const schema = { first: ref, second: ref, target: { type: "string" } };
    await expect(
      $RefParser.dereference(schema, {
        dereference: { excludedPathMatcher: () => false, maxReferenceSteps: 0 },
      }),
    ).rejects.toThrow(/maxReferenceSteps/);
  });

  it("deduplicates errors in order without recomputing previous error paths", () => {
    let calls = 0;
    class CountedError extends JSONParserError {
      override get footprint() {
        calls++;
        return super.footprint;
      }
    }
    const document = new $Refs()._add(root);
    for (const name of ["first", "second", "first", "third"]) {
      document.addError(new CountedError(name, root));
    }
    expect(document.errors.map((error) => error.message)).toEqual(["first", "second", "third"]);
    expect(calls).toBe(4);
  });

  it("keeps a comma in a property name distinct from two path segments", async () => {
    const schema = { "a,b": { $ref: "#/missing" }, a: { b: { $ref: "#/missing" } } };
    await expect($RefParser.dereference(schema, { continueOnError: true })).rejects.toMatchObject({
      errors: [{ path: ["a,b"] }, { path: ["a", "b"] }],
    });
  });

  it("keeps distinct errors with long common paths when combining documents", () => {
    const parser = new $RefParser();
    const primary = parser.$refs._add(root);
    const external = parser.$refs._add("mem://schemas/item.json");
    const parent = "section".repeat(2400);
    for (const [file, name] of [
      [primary, "a"],
      [primary, "b"],
      [external, "a"],
    ] as const) {
      const error = new JSONParserError("Missing property", root);
      error.path = [parent, name];
      file.addError(error);
    }
    const group = new JSONParserErrorGroup(parser);
    expect(group.errors.map((error) => error.path?.at(-1))).toEqual(["a", "b"]);
  });

  it("flattens error groups once and only collects errors on registered documents", () => {
    const source = new $RefParser();
    const document = source.$refs._add(root);
    const first = new JSONParserError("First", root);
    const second = new JSONParserError("Second", root);
    document.addError(first);
    document.addError(second);
    const group = new JSONParserErrorGroup(source);

    const parser = new $RefParser();
    const destination = parser.$refs._add(root);
    destination.addError(first);
    destination.addError(group);
    const inherited = source.$refs._add("mem://schemas/unrelated.json");
    inherited.addError(new JSONParserError("Unrelated", inherited.path));
    Object.setPrototypeOf(parser.$refs._$refs, { [inherited.path]: inherited });

    expect(destination.errors).toEqual([first, second]);
    expect(new JSONParserErrorGroup(parser).errors).toEqual([first, second]);
  });
});
