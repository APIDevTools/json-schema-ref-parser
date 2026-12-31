import { expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import fixture from "./schema.json";

it("rewrites nested pointers through intermediate references", async () => {
  const schema = structuredClone(fixture);
  const bundled = await $RefParser.bundle(schema);
  expect(bundled).toBe(schema);
  expect(JSON.stringify(bundled)).toContain("/properties/purchaseRate/allOf/0/properties/amount");
});
