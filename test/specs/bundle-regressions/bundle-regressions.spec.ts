import { afterEach, describe, expect, it, vi } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";

describe("bundle regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["#/a/child", "#%2Fa%2Fchild", "#/%61/child"])(
    "keeps %s under its parent when other keys share the prefix",
    async (fragment) => {
      const schema = {
        whole: { $ref: "items.json#/a" },
        sibling: { $ref: "items.json#/a-b" },
        part: { $ref: "items.json" + fragment },
      };
      const items = { a: { child: { type: "string" } }, "a-b": { type: "number" } };
      const bundled = await $RefParser.bundle("mem://host/root", schema, {
        resolve: { memory: { canRead: /^mem:/, read: items } },
      });
      expect(bundled).toEqual({ whole: items.a, sibling: items["a-b"], part: { $ref: "#/whole/child" } });
      const restored = await $RefParser.dereference<{ whole: { child: object }; part: object }>(
        JSON.parse(JSON.stringify(bundled)),
      );
      expect(restored.part).toBe(restored.whole.child);
    },
  );

  it("leaves an unchanged frozen reference alone", async () => {
    const ref = Object.freeze({ $ref: "#/target" });
    const schema = { target: { type: "string" }, ref };
    await expect($RefParser.bundle(schema)).resolves.toBe(schema);
    expect(schema.ref).toBe(ref);
  });

  it("visits a shared parent once while bundling each slot that holds the same reference", async () => {
    const link = { $ref: "value.json" };
    const shared: { link: typeof link; self?: object } = { link };
    shared.self = shared;
    const schema = { a: shared, b: shared, c: link };
    const keys: string[] = [];

    const bundled = await $RefParser.bundle<{ a: typeof shared; b: typeof shared; c: { type: string } }>(
      "mem://host/root.json",
      schema,
      {
        resolve: { memory: { canRead: /^mem:/, read: { type: "string" } } },
        bundle: { onBundle: (_ref, _value, _parent, key) => keys.push(key) },
      },
    );

    expect(keys).toEqual(["link", "c"]);
    expect(bundled.a).toBe(bundled.b);
    expect(bundled.a.self).toBe(bundled.a);
    expect(bundled.a.link).toEqual({ $ref: "#/c" });
    expect(bundled.c).toEqual({ type: "string" });
  });

  it("rewrites a self-referencing imported root without creating a null key", async () => {
    const bundled = await $RefParser.bundle(
      "mem://host/root",
      { child: { $ref: "a" } },
      {
        resolve: {
          memory: { canRead: /^mem:/, read: { $ref: "#", title: "Title" } },
        },
      },
    );

    expect(bundled).toEqual({ child: { $ref: "#/child", title: "Title" } });
  });

  it("does not rewrite a pointer to an extended-ref sibling through the ref target", async () => {
    const schema = {
      $defs: {
        base: {
          type: "object",
          properties: {
            inherited: { type: "number" },
          },
        },
      },
      node: {
        $ref: "#/$defs/base",
        properties: {
          own: { type: "string" },
        },
      },
      use: { $ref: "#/node/properties/own" },
    };

    const bundled = await $RefParser.bundle<typeof schema>(structuredClone(schema));

    expect(bundled.use.$ref).toBe("#/node/properties/own");
    await expect($RefParser.dereference(structuredClone(bundled))).resolves.toMatchObject({
      use: { type: "string" },
    });
  });

  it("leaves actual external refs untouched when resolve.external is false", async () => {
    const schema = {
      definitions: {
        local: { type: "string" },
      },
      local: { $ref: "#/definitions/local" },
      external: { $ref: "missing.json#/definition" },
    };

    const bundled = await $RefParser.bundle<typeof schema>(structuredClone(schema), {
      resolve: { external: false },
    });

    expect(bundled.local.$ref).toBe("#/definitions/local");
    expect(bundled.external.$ref).toBe("missing.json#/definition");
  });

  it("qualifies duplicate refs that are remapped inside an inline nested $id scope", async () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "mem://root",
      first: { $ref: "mem://base" },
      nested: {
        $id: "mem://nested",
        second: { $ref: "mem://base" },
      },
    };
    const options = {
      resolve: {
        mem: {
          canRead: /^mem:/,
          read: { type: "string" },
        },
      },
    };

    const bundled = await $RefParser.bundle<{ first: { type: string }; nested: typeof schema.nested }>(
      structuredClone(schema),
      options,
    );

    expect(bundled.first).toEqual({ type: "string" });
    expect(bundled.nested.second.$ref).toBe("mem://root#/first");
    await expect($RefParser.dereference(structuredClone(bundled), options)).resolves.toMatchObject({
      nested: { second: { type: "string" } },
    });
  });

  it("uses an external document's root $id while inventorying its nested refs", async () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: "mem://root",
      entry: { $ref: "mem://retrieval" },
    };
    const options = {
      resolve: {
        mem: {
          canRead: /^mem:/,
          read(file: { url: string }) {
            if (file.url === "mem://retrieval") {
              return {
                $schema: "https://json-schema.org/draft/2020-12/schema",
                $id: "mem://canonical/external",
                type: "object",
                properties: {
                  child: { $ref: "child" },
                },
              };
            }
            if (file.url === "mem://canonical/child") {
              return { type: "integer" };
            }
            throw new Error(`Unexpected memory URL: ${file.url}`);
          },
        },
      },
    };

    const bundled = await $RefParser.bundle(structuredClone(schema), options);

    expect(bundled).toMatchObject({
      entry: {
        $id: "mem://canonical/external",
        properties: {
          child: { type: "integer" },
        },
      },
    });
  });

  it.skipIf(typeof window !== "undefined")(
    'uses the cwd consistently while bundling with externalReferenceResolution: "root"',
    async () => {
      vi.spyOn(process, "cwd").mockReturnValue(path.abs("test/specs/relative-path"));
      const parser = new $RefParser();

      const bundled = await parser.bundle("schemas/accountList.json", {
        dereference: { externalReferenceResolution: "root" },
      });

      expect(bundled).toMatchObject({
        properties: {
          data: {
            items: {
              title: "Account",
              properties: {
                accountOwner: {
                  title: "User",
                },
              },
            },
          },
        },
      });
    },
  );

  it("preserves pre-existing JavaScript object cycles without overflowing", async () => {
    interface CyclicSchema {
      definitions: { local: { type: string } };
      local: { $ref: string };
      self?: CyclicSchema;
    }
    const schema: CyclicSchema = {
      definitions: {
        local: { type: "string" },
      },
      local: { $ref: "#/definitions/local" },
    };
    schema.self = schema;

    const bundled = await $RefParser.bundle<CyclicSchema>(schema);

    expect(bundled).toBe(schema);
    expect(bundled.self).toBe(bundled);
    expect(bundled.local.$ref).toBe("#/definitions/local");
  });
});
