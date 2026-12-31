import { describe, expect, it } from "vitest";
import $RefParser, { ResolverError } from "../../../../lib/index.js";
import path from "../../../utils/path.js";

describe("Working directory", () => {
  const file = path.rel("test/specs/working-directory/api/example.yaml");

  it("resolves relative references from the schema's directory", async () => {
    interface Api {
      paths: Record<string, { parameters: object[] }>;
    }
    const schema = await $RefParser.dereference<Api>(file);
    const v1 = schema.paths["/api/v1/create/{sensor_id}"].parameters;
    const v2 = schema.paths["/api/v2/create/{sensor_id}"].parameters;
    expect(v2[1]).toMatchObject({ in: "header", name: "X-Correlation-Id" });
    expect(v2[2]).toMatchObject({ in: "header", name: "X-Tenant-Id" });
    expect(v2[1]).toBe(v1[1]);
    expect(v2[2]).toBe(v1[2]);
    expect(schema).toHaveProperty("components.securitySchemes.BearerAuth.scheme", "bearer");
  });

  it("uses the working directory for an object without a retrieval path", async () => {
    const parsed = await $RefParser.parse(file);
    const result = $RefParser.dereference(parsed);
    await expect(result).rejects.toBeInstanceOf(ResolverError);
    await expect(result).rejects.toThrow(/common[/\\]components[/\\]/);
  });
});
