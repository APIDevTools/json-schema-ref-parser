import { describe, expect, it } from "vitest";
import $RefParser, { type FileInfo } from "../../../lib/index.js";

const root = "https://app.example/root.json";
const catalog = "https://catalog.example/schemas.json";
const item = "https://store.example/item.json";
const section = "https://store.example/section.json";
const draft = "https://json-schema.org/draft/2020-12/schema";

function fixture(withMatcher: boolean, id = item) {
  const reads: string[] = [];
  const documents: Record<string, object> = {
    [catalog]: {
      $schema: draft,
      $defs: { local: { $id: id, type: "string" } },
      label: { $ref: id },
      section: { $ref: section },
    },
    [section]: { product: { $ref: id } },
    [id]: { type: "number" },
  };
  const options = {
    ...(withMatcher ? { resolveExcludedPathMatcher: () => false } : {}),
    resolve: {
      file: false as const,
      http: {
        canRead: /^https?:/,
        read({ url }: FileInfo) {
          reads.push(url);
          if (!documents[url]) {
            throw new Error("Unexpected read of " + url);
          }
          return documents[url];
        },
      },
    },
  };
  return { schema: { entry: { $ref: catalog } }, options, reads, documents };
}

describe("HTTP resource identifiers", () => {
  for (const withMatcher of [false, true]) {
    describe(withMatcher ? "with a path matcher" : "without a path matcher", () => {
      it.each(["given", "loaded"])("keeps the canonical IDs of a %s root available to callers", async (source) => {
        const { options, documents, reads } = fixture(withMatcher);
        const name = "https://names.example/first";
        const schema = {
          $id: item,
          $defs: { first: { $id: name, type: "string" } },
          title: { $ref: name },
        };
        documents[catalog] = schema;
        const refs =
          source === "given"
            ? await $RefParser.resolve(catalog, schema, options)
            : await $RefParser.resolve(catalog, options);
        expect(refs.paths()).toEqual([catalog]);
        expect(refs.exists(item)).toBe(true);
        expect(refs.get(item)).toBe(refs.get(catalog));
        expect(refs.get(name)).toBe(refs.get(item + "#/title"));
        refs.set(name + "#/description", "First name");
        expect(refs.get(catalog + "#/$defs/first/description")).toBe("First name");
        expect(reads).toEqual(source === "given" ? [] : [catalog]);
      });

      it.each([true, false])(
        "preserves embedded IDs when bundling with optimizeInternalRefs=%s",
        async (optimizeInternalRefs) => {
          const { options, reads } = fixture(withMatcher);
          const schema = {
            $schema: draft,
            $defs: {
              entry: { $id: item, $defs: { value: { type: "string" } }, label: { $ref: "#/$defs/value" } },
            },
            name: { $ref: item + "#/$defs/value" },
          };
          const bundled = await $RefParser.bundle(catalog, schema, {
            ...options,
            mutateInputSchema: false,
            bundle: { optimizeInternalRefs },
          });
          expect(bundled).toEqual(schema);
          expect(reads).toEqual([]);
          const restored = await $RefParser.dereference(root, JSON.parse(JSON.stringify(bundled)), {
            resolve: { http: false, file: false },
          });
          expect(restored).toMatchObject({
            $defs: { entry: { label: { type: "string" } } },
            name: { type: "string" },
          });
        },
      );

      it.each([item, "https://catalog.example:8443/item.json", "http://catalog.example/item.json"])(
        "reads %s in its own origin outside the declaring document",
        async (id) => {
          const { schema, options, reads } = fixture(withMatcher, id);
          const refs = await $RefParser.resolve(root, schema, options);
          expect(reads).toEqual([catalog, section, id]);
          expect(refs.get(id)).toEqual({ type: "number" });
          expect(refs.get(catalog + "#/label")).toBe(refs.get(catalog + "#/$defs/local"));
          expect(refs.get(section + "#/product")).toBe(refs.get(id));
        },
      );

      it("keeps local and independently retrieved values separate when dereferencing", async () => {
        const { schema, options } = fixture(withMatcher);
        const result = await $RefParser.dereference(root, schema, options);
        expect(result).toMatchObject({
          entry: { label: { type: "string" }, section: { product: { type: "number" } } },
        });
      });

      it("preserves both ends of a cycle under a canonical ID", async () => {
        const { options, documents, schema } = fixture(withMatcher);
        const linked = { $id: item, first: { $ref: "#/second" }, second: { $ref: "#/first" } };
        documents[catalog] = linked;
        const local = await $RefParser.dereference(catalog, linked, { ...options, mutateInputSchema: false });
        expect(local).toEqual(linked);

        const bundled = await $RefParser.bundle(catalog, linked, { ...options, mutateInputSchema: false });
        expect(bundled).toEqual({ $id: item, first: { $ref: "#/first" }, second: { $ref: "#/second" } });

        const imported = await $RefParser.dereference(root, schema, options);
        expect(imported).toMatchObject({
          entry: { first: { $ref: item + "#/second" }, second: { $ref: item + "#/first" } },
        });
      });

      it("preserves pointer syntax when qualifying a document-local ID", async () => {
        const read = (fragment: string) => {
          const { schema, options, documents } = fixture(withMatcher);
          documents[catalog] = {
            $schema: draft,
            $defs: { local: { $id: item, name: { type: "string" } } },
            label: { $ref: item + fragment },
          };
          return $RefParser.dereference(root, schema, options);
        };
        await expect(read("#%2Fname")).resolves.toMatchObject({ entry: { label: { type: "string" } } });
        await expect(read("#name")).rejects.toMatchObject({ code: "EINVALIDPOINTER" });
      });

      it("preserves the local definition when the other document was read first", async () => {
        const { schema, options } = fixture(withMatcher);
        const result = await $RefParser.dereference(root, { first: { $ref: item }, ...schema }, options);
        expect(result).toMatchObject({
          first: { type: "number" },
          entry: { label: { type: "string" }, section: { product: { type: "number" } } },
        });
      });

      it("embeds the independently retrieved value when bundling", async () => {
        const { schema, options } = fixture(withMatcher);
        const bundled = await $RefParser.bundle(root, schema, options);
        expect(bundled).toMatchObject({ entry: { section: { product: { type: "number" } } } });
      });

      it.each(["plain", "schema", "catalog"])("preserves both definitions offline with a %s root", async (kind) => {
        const { schema, options, documents } = fixture(withMatcher);
        documents[catalog] = {
          $id: item,
          $defs: { name: { type: "string" } },
          label: { $ref: "#/$defs/name" },
          section: { $ref: section },
        };
        documents[item] = {
          $id: item,
          $defs: { name: { type: "integer" } },
          field: { $ref: "#/$defs/name" },
        };
        const bundled =
          kind === "catalog"
            ? await $RefParser.bundle(catalog, documents[catalog], options)
            : await $RefParser.bundle(root, kind === "schema" ? { $id: root, ...schema } : schema, options);
        if (kind === "catalog") {
          expect(bundled).toMatchObject({ $id: catalog });
        }
        const restored = await $RefParser.dereference(
          "https://offline.example/bundle.json",
          JSON.parse(JSON.stringify(bundled)),
          {
            resolve: { http: false, file: false },
          },
        );
        const expected = { label: { type: "string" }, section: { product: { field: { type: "integer" } } } };
        expect(restored).toMatchObject(kind === "catalog" ? expected : { entry: expected });
      });

      it("keeps two document-local uses of an ID independent after serialization", async () => {
        const { schema, options, documents, reads } = fixture(withMatcher);
        const document = (type: string) => ({
          $id: item,
          $defs: { field: { type } },
          value: { $ref: "#/$defs/field" },
        });
        documents[catalog] = document("string");
        documents[section] = document("number");
        const bundled = await $RefParser.bundle(
          root,
          { $id: root, ...schema, other: { $ref: section } },
          {
            ...options,
            bundle: { optimizeInternalRefs: false },
          },
        );
        expect(reads).not.toContain(item);
        const restored = await $RefParser.dereference(JSON.parse(JSON.stringify(bundled)), {
          resolve: { http: false, file: false },
        });
        expect(restored).toMatchObject({
          entry: { value: { type: "string" } },
          other: { value: { type: "number" } },
        });
      });

      it("does not satisfy an unmatched request with another origin's ID", async () => {
        const { schema, options } = fixture(withMatcher);
        options.resolve.http.canRead = /^https:\/\/(catalog\.example\/|store\.example\/section\.json$)/;
        await expect($RefParser.resolve(root, schema, options)).rejects.toThrow("Unable to resolve $ref pointer");
      });

      it("shares a canonical ID explicitly assigned to a trusted catalog", async () => {
        const { schema, options, reads } = fixture(withMatcher);
        const refs = await $RefParser.resolve(root, schema, {
          ...options,
          trustedSchemaIds: { [item]: catalog },
        });
        expect(reads).toEqual([catalog, section]);
        expect(refs.get(item)).toBe(refs.get(catalog + "#/$defs/local"));
        expect(refs.get(section + "#/product")).toBe(refs.get(item));
      });

      it("limits trust to the configured pair of URLs", async () => {
        const { schema, options, reads } = fixture(withMatcher);
        const refs = await $RefParser.resolve(root, schema, {
          ...options,
          trustedSchemaIds: {
            [item]: "https://catalog.example/other.json",
            "https://store.example/other.json": catalog,
          },
        });
        expect(reads).toEqual([catalog, section, item]);
        expect(refs.get(section + "#/product")).toEqual({ type: "number" });
        expect(refs.get(catalog + "#/label")).toMatchObject({ type: "string" });
      });

      it("shares identifiers from the same origin, including the default port", async () => {
        const id = "https://catalog.example:443/item.json";
        const { schema, options, reads } = fixture(withMatcher, id);
        const refs = await $RefParser.resolve(root, schema, options);
        expect(reads).toEqual([catalog, section]);
        expect(refs.get(section + "#/product")).toBe(refs.get(catalog + "#/$defs/local"));
      });
    });
  }
});
