import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import schemaA from "./schemaA.json";
import schemaB from "./schemaB.json";

describe("Defs", () => {
  it("definitions and $defs should both work", async () => {
    const parser = new $RefParser();

    for (const [name, schema] of Object.entries({ A: schemaA, B: schemaB })) {
      const result = await parser.dereference(schema, { mutateInputSchema: false });
      await expect(JSON.stringify(result, null, 2)).toMatchFileSnapshot(`dereferenced${name}.json`);
    }
  });
});
