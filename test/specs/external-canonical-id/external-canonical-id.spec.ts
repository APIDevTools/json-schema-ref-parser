import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import type { FileInfo, ParserOptions } from "../../../lib/index.js";

const draft2020 = "https://json-schema.org/draft/2020-12/schema";

function memoryOptions(documents: Record<string, object>, reads: string[]): ParserOptions {
  return {
    resolve: {
      file: false,
      http: false,
      memory: {
        order: 1,
        canRead: /^mem:/,
        read(file: FileInfo) {
          reads.push(file.url);
          const document = documents[file.url];
          if (!document) {
            throw new Error(`Unexpected memory URL: ${file.url}`);
          }
          return document;
        },
      },
    },
  } as ParserOptions;
}

describe("references to a canonical $id declared by an external document", () => {
  it("resolves the canonical URI after its containing document has loaded", async () => {
    const canonical = "urn:example:external";
    const reads: string[] = [];
    const options = memoryOptions(
      {
        "mem://schemas/external.json": {
          $schema: draft2020,
          $id: canonical,
          type: "object",
          properties: { name: { type: "string" } },
        },
      },
      reads,
    );

    const schema = {
      $schema: draft2020,
      $id: "mem://schemas/root.json",
      properties: {
        byPath: { $ref: "external.json" },
        byId: { $ref: canonical },
      },
    };

    const result = (await $RefParser.dereference("mem://schemas/root.json", schema, options)) as any;

    expect(result.properties.byPath).toEqual({
      $schema: draft2020,
      $id: canonical,
      type: "object",
      properties: { name: { type: "string" } },
    });
    expect(result.properties.byId).toBe(result.properties.byPath);
    expect(reads).toEqual(["mem://schemas/external.json"]);
  });

  it("still reports an unresolvable canonical URI", async () => {
    const reads: string[] = [];
    const options = memoryOptions({ "mem://schemas/external.json": { type: "string" } }, reads);

    const schema = {
      $schema: draft2020,
      $id: "mem://schemas/root.json",
      properties: {
        byPath: { $ref: "external.json" },
        missing: { $ref: "urn:example:missing" },
      },
    };

    await expect($RefParser.dereference("mem://schemas/root.json", schema, options)).rejects.toThrow(
      'Unable to resolve $ref pointer "urn:example:missing"',
    );
  });
});