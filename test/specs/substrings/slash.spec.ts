import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";

describe("$refs that include slashes", () => {
  it("prefers exact tokens, then the longest matching slash key on token boundaries", async () => {
    const parser = new $RefParser();
    await parser.parse({
      "a/b": { c: "short" },
      "a/b/c": "long",
      "d/e": { f: "fallback" },
      "d/e/f": undefined,
      "g/h": "single",
      g: { h: "nested" },
      "i//j": { k: null },
    });
    expect(parser.$refs.get("#/a/b/c")).toBe("long");
    expect(parser.$refs.get("#/a/b~1c")).toBe("long");
    expect(parser.$refs.get("#/d/e/f")).toBe("fallback");
    expect(parser.$refs.get("#/g/h")).toBe("nested");
    expect(parser.$refs.get("#/i//j/k")).toBeNull();
    expect(parser.$refs.exists("#/a/b~1c~1d")).toBe(false);
  });

  it.each([false, true])("avoids probing every prefix of a missing pointer (matcher: %s)", async (matcher) => {
    let probes = 0;
    const parent = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          probes++;
          return undefined;
        },
      },
    );
    const schema = { parent, item: { $ref: "#/parent/" + "missing/".repeat(256) } };
    const options = matcher ? { resolveExcludedPathMatcher: () => false } : {};
    await expect($RefParser.dereference(schema, options)).rejects.toMatchObject({ code: "EMISSINGPOINTER" });
    expect(probes).toBeLessThan(10);
  });

  it("reports the matched slash key as a single token in the resolved prefix", async () => {
    const refs = await $RefParser.resolve({ "a/b": { "c/d": { inner: 1 } } });
    expect(() => refs.get("#/a/b/c/d/inner/missing")).toThrow(
      expect.objectContaining({ targetToken: "missing", targetFound: "#/a~1b/c~1d/inner" }),
    );
  });

  it("should parse successfully", async () => {
    const parser = new $RefParser();
    await parser.parse(path.rel("test/specs/substrings/definitions/slash-strings.yaml"));
    const $refs = parser.$refs;
    const ref = $refs.get(
      "#/channels/smartylighting/streetlights/1/0/event/{streetlightId}/lighting/measured/parameters",
    );
    expect(ref).to.deep.equal({
      streetlightId: {
        description: "The ID of the streetlight.",
        schema: {
          type: "string",
        },
      },
    });
  });

  it("should parse trailing spaces successfully", async () => {
    const parser = new $RefParser();
    const derefed = await parser.dereference({
      swagger: "2.0",
      paths: {
        somepath: {
          post: {
            $ref: "#/definitions/ABC ",
          },
        },
      },
      definitions: {
        "ABC ": {
          // tested removing space at the end of "ABC "
          type: "object",
          properties: {
            abc: {
              type: "string",
            },
          },
          title: "ABC ",
        },
      },
    });
    expect(derefed).to.deep.equal({
      swagger: "2.0",
      paths: {
        somepath: {
          post: {
            type: "object",
            properties: {
              abc: {
                type: "string",
              },
            },
            title: "ABC ",
          },
        },
      },
      definitions: {
        "ABC ": {
          type: "object",
          properties: {
            abc: {
              type: "string",
            },
          },
          title: "ABC ",
        },
      },
    });
  });
});
