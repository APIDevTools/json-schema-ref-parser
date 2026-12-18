import { assert, describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";
import Pointer from "../../../lib/pointer.js";
import { isObject } from "../../../lib/util/reference-location.js";
import externalSchema from "./schemaB.json";

describe("Issue #338: bundle() should not create refs through refs", () => {
  it.each(["purchase Rate", "purchase%20Rate", "purchase/Rate", "purchase~Rate"])(
    "optimizes references through property names containing special characters (%s)",
    async (propertyName) => {
      const document = structuredClone(externalSchema);
      const properties: Record<string, { $ref: string }> = document.definitions.SupplierPriceElement.properties;
      properties[propertyName] = properties.purchaseRate;
      delete properties.purchaseRate;

      const schema = await $RefParser.bundle(
        { $ref: "mem://external#/definitions/SupplierPriceElement" },
        { resolve: { memory: { canRead: /^mem:/, read: document } } },
      );

      function checkReferences(value: unknown) {
        if (!isObject(value)) {
          return;
        }
        if ("$ref" in value && typeof value.$ref === "string") {
          let target: unknown = schema;
          for (const token of Pointer.parse(value.$ref)) {
            assert(isObject(target), value.$ref);
            expect(Object.hasOwn(target, token), value.$ref).toBe(true);
            target = target[token];
          }
        }
        Object.values(value).forEach(checkReferences);
      }
      checkReferences(schema);
    },
  );

  it("should produce valid bundled output where no $ref path traverses through another $ref", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel("test/specs/bundle-ref-through-ref/schemaA.json"));

    const bundledStr = JSON.stringify(schema, null, 2);

    // Collect all $ref values in the bundled schema
    const refs: string[] = [];
    function collectRefs(obj: unknown, path: string) {
      if (!isObject(obj)) {
        return;
      }
      if (Array.isArray(obj)) {
        obj.forEach((item: unknown, i) => collectRefs(item, `${path}/${i}`));
        return;
      }
      for (const [key, val] of Object.entries(obj)) {
        if (key === "$ref" && typeof val === "string") {
          refs.push(val);
        } else {
          collectRefs(val, `${path}/${key}`);
        }
      }
    }
    collectRefs(schema, "#");

    // For each $ref, verify the path can be resolved by walking the literal
    // object structure (without following $ref indirection)
    for (const ref of refs) {
      if (!ref.startsWith("#/")) {
        continue;
      }

      const segments = ref.slice(2).split("/");
      let current: unknown = schema;
      let valid = true;
      let failedAt = "";

      for (const seg of segments) {
        if (!isObject(current)) {
          valid = false;
          failedAt = seg;
          break;
        }
        // If the current value at this path is itself a $ref, the path is invalid
        // (JSON pointer resolution doesn't follow $ref indirection)
        if ("$ref" in current && typeof current.$ref === "string" && seg !== "$ref") {
          // This position has a $ref - the pointer can't traverse through it
          valid = false;
          failedAt = `$ref at ${seg}`;
          break;
        }
        const idx = Array.isArray(current) ? parseInt(seg) : seg;
        current = current[idx];
      }

      expect(
        valid,
        `$ref "${ref}" traverses through another $ref (failed at: ${failedAt}). Bundled:\n${bundledStr}`,
      ).toBe(true);
    }
  });
});
