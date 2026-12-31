import { assert, expect } from "vitest";
import $RefParser from "../../lib/index.js";

/** Follow a literal JSON Pointer independently of the parser, including empty tokens. */
export function lookup(schema: unknown, pointer: string) {
  const fragment = decodeURIComponent(pointer.slice(1));
  assert(pointer.startsWith("#") && (!fragment || fragment.startsWith("/")), pointer);
  let target = schema;
  for (const part of fragment.split("/").slice(1)) {
    // A literal tilde can accidentally select the right key even when the
    // generated pointer is malformed. Check its spelling before decoding.
    assert(!/~(?![01])/.test(part), pointer);
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    assert(target !== null && typeof target === "object", pointer);
    if (Array.isArray(target)) {
      expect(key, pointer).toMatch(/^(0|[1-9]\d*)$/);
    }
    expect(Object.hasOwn(target, key), pointer).toBe(true);
    target = Reflect.get(target, key);
  }
  return target;
}

/** For optimized, single-resource bundles expected to retain at least one internal pointer. */
export function checkReferences(schema: unknown) {
  const serialized: unknown = JSON.parse(JSON.stringify(schema));
  let count = 0;
  function visit(value: unknown) {
    if (value !== null && typeof value === "object") {
      if ("$ref" in value && typeof value.$ref === "string") {
        lookup(serialized, value.$ref);
        count++;
      }
      Object.values(value).forEach(visit);
    }
  }
  visit(serialized);
  expect(count).toBeGreaterThan(0);
}

/** Move the serialized bundle and let any unresolved external dependency fail. */
export function reopenBundle<Schema extends object>(bundle: unknown) {
  const serialized: unknown = JSON.parse(JSON.stringify(bundle));
  return $RefParser.dereference<Schema>("https://offline.example/bundle.json", serialized, {
    resolve: { file: false, http: false },
  });
}
