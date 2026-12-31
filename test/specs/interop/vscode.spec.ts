import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import $RefParser, { type FileInfo, ResolverError } from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import { inMemory, root } from "../stoplight/documents.js";

const dialect = "https://json-schema.org/draft/2020-12/schema";

// VS Code shares a cache across schema handles. Here the cache is shared by references within one operation.
// https://github.com/microsoft/vscode-json-languageservice/blob/51f7edb5a9a74b9679e89559c5d046914e1c493e/src/test/schema.test.ts#L157-L226
describe.each([false, true])("shared schema resolution (matcher %s)", (matcher) => {
  it.each([false, true])("waits for the nested read and reports its outcome once (failure %s)", async (fail) => {
    const shared = "https://spec.example/shared.json";
    const nested = "https://spec.example/nested.json";
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<string>();
    const reads: string[] = [];
    const schema = {
      first: { $ref: "shared.json#payload" },
      second: { $ref: "shared.json#pay%6Coad" },
      byPointer: { $ref: "shared.json#/$defs/payload" },
    };
    const operation = $RefParser.dereference<typeof schema>(root, schema, {
      ...(matcher && { resolveExcludedPathMatcher: () => false }),
      resolve: {
        file: false,
        http: false,
        memory: {
          canRead: /^https:/,
          read({ url }: FileInfo) {
            reads.push(url);
            if (url === shared) {
              return { $schema: dialect, $defs: { payload: { $anchor: "payload", items: { $ref: "nested.json" } } } };
            }
            if (url !== nested) {
              throw new Error(`Unexpected document ${url}`);
            }
            started.resolve();
            return pending.promise;
          },
        },
      },
    });

    // Let promise handlers run while the dependency is explicitly held open.
    const settled = operation.then(
      () => true,
      () => true,
    );
    await Promise.race([started.promise, settled]);
    const early = await Promise.race([settled, setImmediate(false)]);
    expect(early).toBe(false);
    if (fail) {
      pending.reject(new Error("Nested schema unavailable"));
      const error = await helper.rejection(operation, ResolverError);
      expect(error.source).toBe(nested);
      expect(error.message).toContain("Nested schema unavailable");
    } else {
      pending.resolve('{"type":"string"}');
      const result = await operation;
      expect(result.first).toEqual({ $anchor: "payload", items: { type: "string" } });
      expect(result.second).toBe(result.first);
      expect(result.byPointer).toBe(result.first);
    }
    expect(reads).toEqual([shared, nested]);
  });
});

// https://github.com/microsoft/vscode-json-languageservice/blob/51f7edb5a9a74b9679e89559c5d046914e1c493e/src/test/schema.test.ts#L396-L502
it("applies the relative schema base once and retains the origins of both sides of a merge", async () => {
  const { reads, resolve } = inMemory({
    "https://spec.example/sub/schema.json": {
      $id: "remote/",
      properties: { other: { $ref: "child.json" } },
    },
    "https://spec.example/sub/remote/child.json": { type: "boolean" },
    "https://spec.example/sub/child.json": { type: "string" },
  });
  const result = await $RefParser.dereference(
    root,
    {
      $id: "sub/",
      $schema: dialect,
      $ref: "schema.json",
      properties: { local: { $ref: "child.json" } },
    },
    { resolve },
  );
  expect(reads.sort()).toEqual([
    "https://spec.example/sub/child.json",
    "https://spec.example/sub/remote/child.json",
    "https://spec.example/sub/schema.json",
  ]);
  expect(result).toEqual({
    $schema: dialect,
    $id: "sub/",
    properties: { local: { type: "string" }, other: { type: "boolean" } },
  });
});
