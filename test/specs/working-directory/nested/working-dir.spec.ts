import { describe, expect, it } from "vitest";
import $RefParser, { JSONParserError } from "../../../../lib/index.js";
import path from "../../../utils/path.js";

describe("Working directory", () => {
  const file = path.rel("test/specs/working-directory/api/example.yaml");

  it("resolves relative references from the schema's directory", async () => {
    const schema = await $RefParser.dereference(file);
    expect(schema).toHaveProperty("components.securitySchemes.BearerAuth.scheme", "bearer");
  });

  it("uses the working directory for an object without a retrieval path", async () => {
    const parsed = await $RefParser.parse(file);
    const result = $RefParser.dereference(parsed);
    await expect(result).rejects.toBeInstanceOf(JSONParserError);
    await expect(result).rejects.toThrow(/common[/\\]components[/\\]/);
  });
});
