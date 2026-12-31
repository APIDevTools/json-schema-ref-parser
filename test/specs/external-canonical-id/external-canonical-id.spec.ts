import { describe, expect, it } from "vitest";
import $RefParser, { type FileInfo, type ParserOptions } from "../../../lib/index.js";

const root = "mem://schemas/root.json";
const external = "mem://schemas/external.json";
const canonical = "urn:example:external";
const draft2020 = "https://json-schema.org/draft/2020-12/schema";

type Aliases<T> = Record<"byPath" | "byId", T>;
interface CanonicalSchema {
  $id: string;
  type: string;
}

function memory(documents: Record<string, object>, withMatcher = false) {
  const checks: string[] = [];
  const reads: string[] = [];
  const options: ParserOptions = {
    ...(withMatcher ? { resolveExcludedPathMatcher: () => false } : {}),
    resolve: {
      file: false,
      http: false,
      memory: {
        canRead(file: FileInfo) {
          checks.push(file.url);
          return file.url.startsWith("mem:");
        },
        async read(file: FileInfo) {
          reads.push(file.url);
          const document = documents[file.url];
          if (!document) {
            throw new Error(`Unexpected memory URL: ${file.url}`);
          }
          return document;
        },
      },
    },
  };
  return { options, checks, reads };
}

describe("canonical $id aliases declared by concurrent external loads (#444)", () => {
  for (const withMatcher of [false, true]) {
    describe(withMatcher ? "with a path matcher" : "without a path matcher", () => {
      for (const aliasFirst of [false, true]) {
        it(`resolves the path and the ID to the same object (alias first: ${aliasFirst})`, async () => {
          const document = {
            $schema: draft2020,
            $id: canonical,
            type: "object",
            properties: { name: { type: "string" } },
          };
          const { options, reads, checks } = memory({ [external]: document }, withMatcher);
          const byPath = { $ref: "external.json" };
          const byId = { $ref: canonical };
          const schema = {
            $schema: draft2020,
            $id: root,
            properties: aliasFirst ? { byId, byPath } : { byPath, byId },
          };

          const result = await $RefParser.dereference<{ properties: Aliases<typeof document> }>(root, schema, options);

          expect(result.properties.byPath).toEqual(document);
          expect(result.properties.byId).toBe(result.properties.byPath);
          expect(reads).toEqual([external]);
          expect(checks).toEqual(aliasFirst ? [canonical, external] : [external, canonical]);
        });
      }

      it("waits for transitive loads and keeps aliases out of the physical file list", async () => {
        const next = "mem://schemas/next.json";
        const { options, checks, reads } = memory(
          {
            [external]: { nested: { $ref: "next.json" } },
            [next]: { $schema: draft2020, $defs: { part: { $id: canonical, child: { type: "string" } } } },
          },
          withMatcher,
        );
        const refs = await $RefParser.resolve(
          root,
          {
            first: { $ref: canonical + "#/child" },
            second: { $ref: canonical },
            path: { $ref: external },
          },
          options,
        );

        expect(refs.get(canonical + "#/child")).toBe(refs.get(next + "#/$defs/part/child"));
        expect(refs.get(canonical)).toMatchObject({ $id: canonical });
        expect(refs.paths()).toEqual([root, external, next]);
        expect(reads).toEqual([external, next]);
        expect(checks).toEqual([canonical, external, next]);
      });

      it.each(["urn:absent", "mem://schemas/missing"])(
        "keeps the error location for %s with a literal percent in the source",
        async (ref) => {
          const { options } = memory({}, withMatcher);
          const source = "mem://schemas/100%/root.json";
          await expect(
            $RefParser.dereference(source, { use: { $ref: ref } }, { ...options, continueOnError: true }),
          ).rejects.toMatchObject({
            errors: [{ source, path: ["use"] }],
          });
        },
      );

      it("reports a genuinely unmatched URI after all documents load", async () => {
        const { options } = memory({ [external]: { type: "string" } }, withMatcher);
        const schema = { byPath: { $ref: external }, missing: { $ref: "urn:example:missing" } };
        await expect($RefParser.dereference(root, schema, options)).rejects.toThrow(
          'Unable to resolve $ref pointer "urn:example:missing"',
        );
      });

      it("bundles a resource reached by both ID and path only once", async () => {
        const { options } = memory({ [external]: { $id: canonical, type: "string" } }, withMatcher);
        const schema = { $id: root, byPath: { $ref: "external.json" }, byId: { $ref: canonical } };
        const bundled = await $RefParser.bundle(root, schema, options);
        const restored = await $RefParser.dereference<Aliases<CanonicalSchema>>(
          "mem://elsewhere/bundle.json",
          JSON.parse(JSON.stringify(bundled)),
          {
            resolve: { file: false, http: false },
          },
        );
        expect(restored.byId).toEqual({ $id: canonical, type: "string" });
        expect(restored.byId).toBe(restored.byPath);
      });

      it("preserves the error location and resolves extended siblings with continueOnError", async () => {
        const { options, reads } = memory({ [external]: { type: "string" } }, withMatcher);
        options.continueOnError = true;
        const schema = { use: { $ref: canonical, sibling: { $ref: external } } };
        await expect($RefParser.dereference(root, schema, options)).rejects.toMatchObject({
          errors: [{ code: "EUNMATCHEDRESOLVER", source: root, path: ["use"] }],
        });
        expect(reads).toEqual([external]);
      });

      it("propagates failures from a matching resolver even when a sibling declares the same ID", async () => {
        const { options } = memory({ [external]: { $id: "mem://schemas/missing.json" } }, withMatcher);
        const schema = { first: { $ref: "missing.json" }, path: { $ref: external } };
        await expect($RefParser.resolve(root, schema, options)).rejects.toMatchObject({
          code: "ERESOLVER",
          message: "Unexpected memory URL: mem://schemas/missing.json",
        });
      });
    });
  }

  it("recognizes a URN as a canonical ID with the built-in resolvers enabled", async () => {
    const schema = { byId: { $ref: canonical }, byPath: { $ref: external } };
    const result = await $RefParser.dereference<Aliases<CanonicalSchema>>("https://schemas.example/root.json", schema, {
      resolve: { memory: { canRead: /^mem:/, read: { $id: canonical, type: "string" } } },
    });
    expect(result.byId).toBe(result.byPath);
    expect(result.byId).toEqual({ $id: canonical, type: "string" });
  });

  it("can discover an ID through a sibling of the deferred reference", async () => {
    const { options, reads } = memory({ [external]: { $id: canonical, type: "string" } }, true);
    const schema = { use: { $ref: canonical, declaration: { $ref: external } } };
    const result = await $RefParser.dereference<{ use: CanonicalSchema & { declaration: CanonicalSchema } }>(
      root,
      schema,
      options,
    );
    expect(result.use).toMatchObject({ type: "string", declaration: { type: "string" } });
    expect(reads).toEqual([external]);
  });

  it("resumes a pointer crossing a late alias without rechecking the original reference", async () => {
    const { options, reads } = memory({
      [external]: { $id: canonical, part: { blocked: { $ref: "mem://blocked.json" } } },
    });
    const schema = {
      use: { $ref: "#/alias/part" },
      alias: { $ref: canonical },
      path: { $ref: external + "#/$id" },
    };
    let checks = 0;
    options.resolveExcludedPathMatcher = (path, value) => {
      if (path === "#/use" && value === schema.use) {
        checks++;
      }
      return path === "#/alias" || path === "#/use/blocked";
    };
    await $RefParser.resolve(root, schema, options);
    expect(checks).toBe(1);
    expect(reads).toEqual([external]);
  });

  it("applies logical exclusions at a late alias before scanning the rest of its document", async () => {
    const allowed = "mem://schemas/allowed.json";
    const { options, reads } = memory({
      [external]: {
        $schema: draft2020,
        selected: { type: "string" },
        hidden: { $id: canonical, blocked: { $ref: "mem://blocked.json" }, allowed: { $ref: allowed } },
      },
      [allowed]: { type: "number" },
    });
    options.resolveExcludedPathMatcher = (path) => path === "#/byId/blocked";
    const schema = { byId: { $ref: canonical }, byPath: { $ref: external + "#/selected" } };
    await $RefParser.resolve(root, schema, options);
    expect(reads).toEqual([external, allowed]);
  });

  it("waits for unmounted siblings before treating a missing ID as a handled error", async () => {
    const next = "mem://schemas/next.json";
    const { options, reads } = memory({
      [external]: { selected: { type: "string" }, other: { $ref: next } },
      [next]: { $id: canonical, blocked: { $ref: "mem://blocked.json" } },
    });
    options.continueOnError = true;
    options.resolveExcludedPathMatcher = (path) => path === "#/byId/blocked";
    const schema = { byId: { $ref: canonical }, byPath: { $ref: external + "#/selected" } };
    const refs = await $RefParser.resolve(root, schema, options);
    expect(refs.get(canonical)).toBe(refs.get(next));
    expect(reads).toEqual([external, next]);
  });
});
