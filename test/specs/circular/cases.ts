import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";

interface CircularCase {
  file: string;
  parsed: object;
  bundled?: object;
  external?: Record<string, object>;
  dereferenced: { definitions: object } | { fullyDereferenced: object; ignoreCircular$Refs: object };
  circularPath: string;
}

// Deep equality alone would accept a copy of a shared target. Check each link
// in the fixture, stopping at an already matched object to allow cycles.
function expectGraph(actual: unknown, expected: object) {
  expect(actual).toEqual(expected);
  const seen = new Map<object, unknown>();
  function visit(value: unknown, node: object) {
    if (seen.has(node)) {
      expect(value).toBe(seen.get(node));
      return;
    }
    assert(value !== null && typeof value === "object");
    seen.set(node, value);
    for (const [key, child] of Object.entries(node)) {
      if (child !== null && typeof child === "object") {
        visit(Reflect.get(value, key), child);
      }
    }
  }
  visit(actual, expected);
}

export function testCircular({
  file,
  parsed,
  bundled = parsed,
  external = {},
  dereferenced,
  circularPath,
}: CircularCase) {
  const relative = path.rel(file);
  const absolute = path.abs(file);
  const directory = file.slice(0, file.lastIndexOf("/") + 1);
  const documents = Object.entries(external).flatMap(([name, value]) => [
    path.abs(directory + "definitions/" + name + ".yaml"),
    value,
  ]);
  const location = (circularPath.startsWith("#") ? file : directory) + circularPath;
  const { fullyDereferenced: full, ignoreCircular$Refs: ignored } =
    "definitions" in dereferenced
      ? { fullyDereferenced: dereferenced, ignoreCircular$Refs: dereferenced }
      : dereferenced;

  describe(file, () => {
    it.each(["parse", "bundle"] as const)("%s retains the circular pointers", async (method) => {
      const parser = new $RefParser();
      const schema = await parser[method](relative);
      expect(schema).toBe(parser.schema);
      expect(schema).toEqual(method === "parse" ? parsed : bundled);
      if (method === "parse") {
        expect(parser.$refs.paths()).toEqual([absolute]);
      }
      expect(parser.$refs.circular).toBe(false);
    });

    it("resolves every document", helper.testResolve(relative, absolute, parsed, ...documents));

    it.each([1, 2])("preserves shared targets after %i dereference passes", async (passes) => {
      const parser = new $RefParser();
      const input = passes === 1 ? relative : await parser.dereference(relative);
      const schema = await parser.dereference(input);
      expect(schema).toBe(parser.schema);
      expectGraph(schema, full);
      expect(parser.$refs.circular).toBe(true);
    });

    it("leaves circular references in place when ignored", async () => {
      const parser = new $RefParser();
      const schema = await parser.dereference(relative, { dereference: { circular: "ignore" } });
      expect(schema).toBe(parser.schema);
      expectGraph(schema, ignored);
      expect(parser.$refs.circular).toBe(true);
    });

    it("reports the circular pointer when cycles are forbidden", async () => {
      const parser = new $RefParser();
      const err = await helper.rejection(
        parser.dereference(relative, { dereference: { circular: false } }),
        ReferenceError,
      );
      expect(err.message).toContain("Circular $ref pointer found at ");
      expect(err.message).toContain(location);
      expect(parser.$refs.circular).toBe(true);
    });

    it("calls onCircular once with the source location", async () => {
      const parser = new $RefParser();
      const paths: string[] = [];
      const schema = await parser.dereference(relative, { dereference: { onCircular: (path) => paths.push(path) } });
      expect(schema).toBe(parser.schema);
      expectGraph(schema, full);
      expect(parser.$refs.circular).toBe(true);
      expect(paths).toHaveLength(1);
      expect(paths[0]).toContain(location);
    });
  });
}
