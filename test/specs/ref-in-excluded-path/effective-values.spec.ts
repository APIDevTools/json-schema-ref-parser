import { describe, expect, it, vi } from "vitest";
import $RefParser from "../../../lib/index.js";
import { inMemory, root } from "../stoplight/documents.js";

describe("exclusions on the root and on resolved values", () => {
  it("falls back to a shorter slash key when the longest match is undefined", async () => {
    const schema = {
      "a/b/c": undefined,
      "a/b": { c: { type: "string" } },
      entry: { $ref: "#/a/b/c" },
      scalar: 42,
      missing: { $ref: "#/scalar/nested/key" },
    };
    const matched: unknown[] = [];
    const refs = await $RefParser.resolve(root, schema, {
      resolveExcludedPathMatcher(path, value) {
        if (path === "#/entry/type") {
          matched.push(value);
        }
        return false;
      },
    });
    expect(matched).toEqual(["string"]);
    expect(refs.get("#/entry")).toBe(schema["a/b"].c);
    expect(refs.exists("#/missing")).toBe(false);
  });

  it("still visits siblings when an explicit pointer selects an unregistered resource", async () => {
    const { reads, resolve } = inMemory({ "https://spec.example/view/label.json": { type: "string" } });
    const schema = { $id: root, use: { $ref: "#/hidden" } };
    // Non-enumerable properties are addressable by a pointer but are not part
    // of the initial walk that registers resource identifiers.
    Object.defineProperty(schema, "hidden", {
      value: {
        $id: "view/schema.json",
        data: { $ref: "#/unavailable", label: { $ref: "label.json" } },
      },
    });
    const refs = await $RefParser.resolve(root, schema, { resolve, resolveExcludedPathMatcher: () => false });
    expect(reads).toEqual(["https://spec.example/view/label.json"]);
    expect(refs.get("view/label.json")).toEqual({ type: "string" });
    expect(refs.paths()).toHaveLength(2);
  });

  it("keeps an excluded accessor unread while rewriting the final bundled pointers", async () => {
    const { reads, resolve } = inMemory({ "https://spec.example/label.json": { type: "string" } });
    const schema = {
      first: { $ref: "label.json" },
      second: { $ref: "label.json" },
      get example() {
        throw new Error("The excluded example was read");
      },
    };
    const exclude = (path: string) => path === "#/example";
    const result = await $RefParser.bundle<typeof schema>(root, schema, {
      resolve,
      resolveExcludedPathMatcher: exclude,
      bundle: { excludedPathMatcher: exclude },
    });
    expect(result.first).toEqual({ type: "string" });
    expect(result.second).toEqual({ $ref: "#/first" });
    expect(Object.getOwnPropertyDescriptor(result, "example")?.get).toBeDefined();
    expect(reads).toEqual(["https://spec.example/label.json"]);
  });

  it("ignores annotations attached by a matcher to a temporary merged object", async () => {
    const { reads, resolve } = inMemory({ "https://spec.example/label.json": { type: "string" } });
    const schema = {
      base: { label: { $ref: "label.json" } },
      entry: { $ref: "#/base", title: "Entry" },
    };
    const annotated: object[] = [];
    await $RefParser.resolve(root, schema, {
      resolve,
      resolveExcludedPathMatcher(path, value) {
        if (path === "#/entry" && value && typeof value === "object" && "label" in value) {
          annotated.push(Object.assign(value, { annotation: { $ref: "unavailable.json" } }));
        }
        return false;
      },
    });
    expect(annotated).toHaveLength(1);
    expect(schema.base).not.toHaveProperty("annotation");
    expect(schema.entry).not.toHaveProperty("annotation");
    expect(reads).toEqual(["https://spec.example/label.json"]);
  });

  it("handles a getter deleting a later sibling of an indirect merged target", async () => {
    const { reads, resolve } = inMemory({});
    const entry: { $ref: string; first: number; later?: object } = {
      $ref: "#/intermediate/group",
      get first() {
        delete this.later;
        return 1;
      },
      later: { $ref: "deleted.json" },
    };
    const schema = {
      base: { group: { inherited: true } },
      intermediate: { $ref: "#/base", group: { local: true } },
      entry,
    };
    const seen = new Map<string, unknown>();
    await $RefParser.resolve(root, schema, {
      resolve,
      resolveExcludedPathMatcher(path, value) {
        if (path.startsWith("#/entry/")) {
          seen.set(path, value);
        }
        return false;
      },
    });
    expect(seen).toEqual(
      new Map<string, unknown>([
        ["#/entry/first", 1],
        ["#/entry/later", undefined],
        ["#/entry/local", true],
        ["#/entry/inherited", true],
      ]),
    );
    expect(reads).toEqual([]);
  });

  it.each(["bundle", "dereference"] as const)("can exclude the whole document during %s", async (operation) => {
    const schema = { link: { $ref: "unavailable.json" } };
    const { reads, resolve } = inMemory({});
    const skip = vi.fn((path: string) => path === "#");
    const result = await $RefParser[operation](root, schema, {
      resolve,
      resolveExcludedPathMatcher: skip,
      [operation]: { excludedPathMatcher: skip },
    });
    expect(result).toBe(schema);
    expect(result).toEqual({ link: { $ref: "unavailable.json" } });
    expect(skip.mock.calls).toEqual([
      ["#", schema],
      ["#", schema],
    ]);
    expect(reads).toEqual([]);
  });

  it.each([false, true])("excludes a loaded document by its contents (with siblings %s)", async (extended) => {
    const { reads, resolve } = inMemory({
      "https://spec.example/sample.json": { example: true, nested: { $ref: "not-a-schema.json" } },
      "https://spec.example/label.json": { type: "string" },
    });
    const schema = {
      sample: { $ref: "sample.json", ...(extended && { title: "Illustration" }) },
      label: { $ref: "label.json" },
    };
    const refs = await $RefParser.resolve(root, schema, {
      resolve,
      resolveExcludedPathMatcher(path, value) {
        return path === "#/sample" && !!value && typeof value === "object" && "example" in value;
      },
    });
    // The full-document pass must respect the decision made at #/sample.
    expect(reads.sort()).toEqual(["https://spec.example/label.json", "https://spec.example/sample.json"]);
    expect(refs.get("#/label")).toEqual({ type: "string" });
    expect(refs.get("#/sample")).toMatchObject({ example: true, nested: { $ref: "not-a-schema.json" } });
  });

  it("reads a merged accessor once and leaves its excluded sibling untouched", async () => {
    const { reads, resolve } = inMemory({ "https://spec.example/value.json": { type: "number" } });
    const getLink = vi.fn(() => ({ $ref: "value.json" }));
    const schema = {
      base: { title: "Base" },
      entry: {
        $ref: "#/base",
        get link() {
          return getLink();
        },
        get skipped() {
          throw new Error("The matcher should run before this getter");
        },
      },
    };
    const seen: unknown[] = [];
    await $RefParser.resolve(root, schema, {
      resolve,
      resolveExcludedPathMatcher(path, value) {
        if (path === "#/entry" && value && typeof value === "object" && "title" in value && "link" in value) {
          seen.push(value.link);
        }
        return path === "#/entry/skipped";
      },
    });
    expect(seen).toEqual([{ $ref: "value.json" }]);
    expect(getLink).toHaveBeenCalledOnce();
    expect(reads).toEqual(["https://spec.example/value.json"]);
  });

  it("closes a cycle while matching a deep merge of two recursive objects", async () => {
    const inherited: Record<string, unknown> = { first: { $ref: "first.json" } };
    const local: Record<string, unknown> = { second: { $ref: "second.json" } };
    inherited["self"] = inherited;
    local["self"] = local;
    const { reads, resolve } = inMemory({
      "https://spec.example/first.json": { type: "string" },
      "https://spec.example/second.json": { type: "integer" },
    });
    const schema = { base: { node: inherited }, entry: { $ref: "#/base", node: local } };
    const merged: unknown[] = [];
    await $RefParser.resolve(root, schema, {
      resolve,
      resolveExcludedPathMatcher(path, value) {
        if (path === "#/entry/node" || path === "#/entry/node/self") {
          merged.push(value);
        }
        return path === "#/base";
      },
    });
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ first: inherited["first"], second: local["second"] });
    expect(merged[1]).toBe(merged[0]);
    expect(reads.sort()).toEqual(["https://spec.example/first.json", "https://spec.example/second.json"]);
  });
});

it.each(["getter", "matcher"])("keeps a %s error when an earlier read fails later", async (failure) => {
  const pending = Promise.withResolvers<string>();
  const read = vi.fn(() => pending.promise);
  const error = new Error("Traversal stopped");
  const schema = {
    first: { $ref: "pending.json" },
    get second() {
      if (failure === "getter") {
        throw error;
      }
      return "value";
    },
  };
  const operation = $RefParser.resolve(root, schema, {
    resolve: { http: false, file: false, memory: { canRead: ".json", read } },
    ...(failure === "matcher" && {
      resolveExcludedPathMatcher(path: string) {
        if (path === "#/second") {
          throw error;
        }
        return false;
      },
    }),
  });
  await expect(operation).rejects.toBe(error);
  expect(read).toHaveBeenCalledOnce();
  // The pending load must still have a rejection handler after traversal stops.
  pending.reject(new Error("Late resolver failure"));
});
