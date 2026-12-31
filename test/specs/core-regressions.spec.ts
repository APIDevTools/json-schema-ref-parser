import { assert, describe, expect, it } from "vitest";
import $RefParser, {
  FileResolver,
  dereferenceInternal,
  getJsonSchemaRefParserDefaultOptions,
  InvalidPointerError,
  MissingPointerError,
  ParserError,
  ResolverError,
  type FileInfo,
} from "../../lib/index.js";
import helper from "../utils/helper.js";
import binaryParser from "../../lib/parsers/binary.js";
import jsonParser from "../../lib/parsers/json.js";
import textParser from "../../lib/parsers/text.js";
import yamlParser from "../../lib/parsers/yaml.js";
import { getNewOptions } from "../../lib/options.js";
import { all, sort } from "../../lib/util/plugins.js";

describe("core regressions", () => {
  it("uses the documented reference resolution default", () => {
    expect(getJsonSchemaRefParserDefaultOptions().dereference.externalReferenceResolution).toBe("relative");
  });

  it("supports the exported dereference helper with an already resolved registry and partial options", async () => {
    const schema = {
      base: { properties: { first: { type: "string" } } },
      alias: { $ref: "#/base", properties: { second: { type: "number" } } },
    };
    const parser = new $RefParser();
    await parser.resolve(schema);
    dereferenceInternal(parser, {});
    expect(schema.alias).toEqual({ properties: { first: { type: "string" }, second: { type: "number" } } });
    expect(schema.base).toEqual({ properties: { first: { type: "string" } } });
  });

  it("reports malformed file URIs with their original encoded path", async () => {
    const url = "file:///schemas/%FF.json";
    await expect(FileResolver.read({ url, extension: ".json", hash: "" })).rejects.toMatchObject({
      code: "ERESOLVER",
      source: url,
      message: expect.stringContaining(`Malformed URI: ${url}`),
    });
  });

  it("provides a file-specific fallback for resolver errors without a message", () => {
    const source = "mem://fixtures/schema.json";
    expect(new ResolverError({ code: 404 }, source)).toMatchObject({
      source,
      message: `Error reading file "${source}"`,
      ioErrorCode: "404",
    });
  });

  it.each(["bundle", "dereference"] as const)("allows callers to extend the default %s matcher", async (operation) => {
    const match = getJsonSchemaRefParserDefaultOptions()[operation].excludedPathMatcher;
    assert(match);
    const schema = {
      label: { type: "string" },
      alias: { $ref: "#/label" },
      used: { $ref: "#/alias" },
      example: { $ref: "#/alias" },
    };
    const excludedPathMatcher = (path: string, value?: unknown) => match(path, value) || path === "#/example";
    const result = await $RefParser[operation]<typeof schema>(schema, { [operation]: { excludedPathMatcher } });
    expect(result.used).toEqual(operation === "bundle" ? { $ref: "#/label" } : { type: "string" });
    expect(result.example).toEqual({ $ref: "#/alias" });
  });

  it("ignores reserved option names while retaining ordinary plugin settings", () => {
    const options = getNewOptions({ resolve: { prototype: false, constructor: false, file: false } });
    expect(options.resolve.file).toBe(false);
    expect(Object.hasOwn(options.resolve, "prototype")).toBe(false);
    expect(Object.hasOwn(options.resolve, "constructor")).toBe(false);
  });

  it.each([undefined, null])(
    "rejects a missing schema (%s) before replacing the last parsed document",
    async (input) => {
      const parser = new $RefParser();
      const previous = await parser.parse({ title: "Previous schema" });
      await expect(parser.parse(input)).rejects.toThrow(`Expected a file path, URL, or object. Got ${input}`);
      expect(parser.schema).toBe(previous);
      expect(parser.$refs.get("#")).toBe(previous);
    },
  );

  describe("boolean schemas", () => {
    it.each([false, true])("accepts %s through every public operation", async (input) => {
      const parsed: boolean = await $RefParser.parse(input);
      const bundled: boolean = await $RefParser.bundle(input);
      const dereferenced: boolean = await $RefParser.dereference(input);
      const $refs = await $RefParser.resolve(input);

      expect(parsed).toBe(input);
      expect(bundled).toBe(input);
      expect(dereferenced).toBe(input);
      expect($refs.paths()).toHaveLength(1);
      expect($refs.get($refs.paths()[0])).toBe(input);
      expect($refs.exists("#")).toBe(true);
      expect($refs.get("#")).toBe(input);
    });
  });

  describe("JSON pointers", () => {
    it.each(["dereference", "bundle"] as const)("allows %s to replace the root with a scalar", async (operation) => {
      const parser = new $RefParser();
      const value = await parser[operation]<number>(
        { $ref: "memory://example/data.json#/count" },
        { resolve: { memory: { canRead: /^memory:/, read: { count: 42 } } } },
      );
      expect(value).toBe(42);
      expect(parser.schema).toBe(value);
    });

    it("reports a missing pointer when traversal reaches a primitive", async () => {
      const error = await helper.rejection(
        $RefParser.dereference({
          definitions: { answer: 42 },
          use: { $ref: "#/definitions/answer/value" },
        }),
        MissingPointerError,
      );
      expect(error).toMatchObject({
        targetToken: "value",
        targetFound: "#/definitions/answer",
        parentPath: "#/use",
      });
    });

    it("resolves property names containing a literal percent sign", async () => {
      const result = await $RefParser.dereference<{ use: { type: string } }>({
        definitions: { "rate%": { type: "number" } },
        use: { $ref: "#/definitions/rate%" },
      });

      expect(result.use).toEqual({ type: "number" });
    });

    it("reports an invalid pointer through the public registry lookup", async () => {
      const refs = await $RefParser.resolve({ type: "string" });
      expect(refs.exists("#bad")).toBe(false);
      const lookup = () => refs.get("#bad");
      expect(lookup).toThrow(InvalidPointerError);
      expect(lookup).toThrow(expect.objectContaining({ code: "EINVALIDPOINTER" }));
    });
  });

  describe("plugin execution", () => {
    it("places unordered plugins last in registration order and skips disabled entries", () => {
      expect(all(undefined)).toEqual([]);
      const plugins = all<{ order?: number; name?: string }>({
        first: {},
        disabled: false,
        zero: { order: 0 },
        second: {},
        default: true,
        middle: { order: 50 },
      });
      expect(sort(plugins).map(({ name }) => name)).toEqual(["zero", "middle", "first", "second"]);
    });

    it("keeps explicitly enabled built-in plugins", async () => {
      const result = await $RefParser.parse("memory://host/schema.json", {
        resolve: { memory: { canRead: /^memory:/, read: '{"type":"number"}' } },
        parse: { json: true, yaml: false, text: false, binary: false },
      });
      expect(result).toEqual({ type: "number" });
    });

    it("keeps the built-in YAML extension list local to each options object", () => {
      const first = getJsonSchemaRefParserDefaultOptions().parse.yaml;
      const second = getJsonSchemaRefParserDefaultOptions().parse.yaml;
      if (typeof first !== "object" || typeof second !== "object") {
        throw new Error("Missing YAML parser");
      }
      expect(first.canParse).not.toBe(second.canParse);
    });

    it("tries the next resolver after a falsy rejection and preserves static buffer data", async () => {
      const schema = await $RefParser.parse("memory://example/schema.json", {
        resolve: {
          failed: { order: 1, canRead: true, read: () => Promise.reject(null) },
          memory: { order: 2, canRead: true, read: Buffer.from('{"title":"example"}') },
        },
      });
      expect(schema).toEqual({ title: "example" });
    });

    it("accepts only the first result from a plugin using both APIs", async () => {
      const result = await $RefParser.parse("memory://host/schema.json", {
        resolve: {
          memory: {
            canRead: /^memory:/,
            read(_file, callback) {
              callback(null, '{"type":"string"}');
              callback(new Error("Late failure"));
              return Promise.reject(new Error("Late rejection"));
            },
          },
        },
      });
      expect(result).toEqual({ type: "string" });
    });

    it("waits for an asynchronous callback from the only parser", async () => {
      const result = await $RefParser.parse("memory://schema.json", {
        resolve: {
          file: false,
          http: false,
          memory: {
            canRead: /^memory:/,
            read: "ignored",
          },
        },
        parse: {
          json: false,
          yaml: false,
          text: false,
          binary: false,
          delayed: {
            canParse: true,
            parse(_file, callback) {
              setTimeout(() => callback(null, { selected: "callback" }), 0);
            },
          },
        },
      });

      expect(result).toEqual({ selected: "callback" });
    });

    it("waits for an asynchronous callback from the only resolver", async () => {
      const result = await $RefParser.parse("memory://schema.json", {
        resolve: {
          file: false,
          http: false,
          memory: {
            canRead: /^memory:/,
            read(_file, callback) {
              setTimeout(() => callback(null, '{"selected":"callback"}'), 0);
            },
          },
        },
      });

      expect(result).toEqual({ selected: "callback" });
    });

    it("preserves order zero as the highest-priority parser", async () => {
      const result = await $RefParser.parse("memory://schema.data", {
        resolve: {
          file: false,
          http: false,
          memory: { canRead: true, read: "ignored" },
        },
        parse: {
          json: false,
          yaml: false,
          text: false,
          binary: false,
          first: { order: 0, canParse: true, parse: { selected: 0 } },
          second: { order: 1, canParse: true, parse: { selected: 1 } },
        },
      });

      expect(result).toEqual({ selected: 0 });
    });

    it.each([/^memory:/, /^memory:/g, /^memory:/y])("matches every file without altering %s", async (pattern) => {
      pattern.lastIndex = 3;
      const canRead = Object.freeze(pattern);
      const documents: Record<string, object> = {
        "memory://one.json": { type: "string" },
        "memory://two.json": { type: "number" },
      };
      const result = await $RefParser.dereference<{ one: { type: string }; two: { type: string } }>(
        "memory://root.json",
        {
          one: { $ref: "memory://one.json" },
          two: { $ref: "memory://two.json" },
        },
        {
          resolve: {
            file: false,
            http: false,
            memory: {
              canRead,
              read(file: { url: string }) {
                return structuredClone(documents[file.url]);
              },
            },
          },
        },
      );

      expect(result.one).toEqual({ type: "string" });
      expect(result.two).toEqual({ type: "number" });
      expect(pattern.lastIndex).toBe(3);
    });
  });

  describe("built-in parsers", () => {
    function jsonFile(url: string, data: string): FileInfo {
      return { url, data, extension: ".json", hash: "" };
    }

    it("reads the resolver's contents once per parse", async () => {
      const source = '{"type":"string"}';
      for (const parser of [jsonParser, yamlParser, textParser]) {
        let reads = 0;
        const value = await parser.parse({
          url: "schema.json",
          extension: ".json",
          hash: "",
          get data() {
            reads++;
            return Buffer.from(source);
          },
        });
        expect(reads).toBe(1);
        expect(value).toEqual(parser === textParser ? source : { type: "string" });
      }
    });

    it("distinguishes an empty YAML stream from multiple documents", async () => {
      const parse = (read: string) =>
        $RefParser.parse("memory://host/schema.yaml", {
          resolve: { memory: { canRead: /^memory:/, read } },
          parse: { yaml: { allowEmpty: false } },
        });
      await expect(parse("# no documents")).rejects.toThrow("Parsed value is empty");
      await expect(parse("a: 1\n---\nb: 2")).rejects.toThrow("expected a single document");
    });

    it.each([
      { kind: "array", value: [1, 2] },
      { kind: "object", value: { enabled: false } },
      { kind: "boolean", value: false },
      { kind: "string", value: "kept\uFEFFinside" },
      { kind: "number", value: -1.25 },
      { kind: "null", value: null },
    ])("strips a leading BOM before a JSON $kind", async ({ kind, value }) => {
      const file = jsonFile(kind + ".json", "\uFEFF" + JSON.stringify(value));
      await expect(jsonParser.parse(file)).resolves.toStrictEqual(value);
    });

    it("rejects a BOM after whitespace or another BOM", async () => {
      for (const prefix of [" ", "\uFEFF"]) {
        const error = await helper.rejection(
          jsonParser.parse(jsonFile("extra.json", prefix + "\uFEFFtrue")),
          ParserError,
        );
        expect(error).toMatchObject({ code: "EPARSER", source: "extra.json" });
      }
    });

    it("does not accept arbitrary junk before a JSON object", async () => {
      const error = await helper.rejection(jsonParser.parse(jsonFile("junk.json", 'junk {"valid":true}')), ParserError);
      expect(error.source).toBe("junk.json");
      expect(error.code).toBe("EPARSER");
    });

    it("matches text and binary extensions before a query string", () => {
      expect(textParser.canParse({ url: "asset.txt?download=1", data: "text", extension: ".txt", hash: "" })).toBe(
        true,
      );
      expect(
        binaryParser.canParse({ url: "image.png?download=1", data: Buffer.from([1]), extension: ".png", hash: "" }),
      ).toBe(true);
    });

    it("reports the file when a custom matcher sends non-text data to the text parser", async () => {
      const url = "mem://docs/notes.txt";
      const error = await helper.rejection(
        $RefParser.parse(url, {
          resolve: { memory: { canRead: ".txt", read: { content: "already parsed" } } },
          parse: { text: { canParse: true } },
        }),
        ParserError,
      );
      expect(error).toMatchObject({ code: "EPARSER", source: url, message: `Error parsing ${url}: data is not text` });
    });

    it("accepts binary resolver output without coercing invalid objects to bytes", () => {
      const file = { url: "image.png", extension: ".png", hash: "" };
      const bytes = Buffer.from([65, 66]);
      const view = new Uint8Array(bytes);
      expect(binaryParser.parse({ ...file, data: bytes })).toBe(bytes);
      for (const data of ["AB", view, view.buffer, [65, 66], { 0: 65, 1: 66, length: 2 }, bytes.toJSON()]) {
        expect(binaryParser.parse({ ...file, data })).toEqual(bytes);
      }
      for (const data of [{}, { length: -1 }, { 0: "invalid", length: 1 }, [65, null]]) {
        expect(() => binaryParser.parse({ ...file, data })).toThrow(TypeError);
      }
    });
  });

  describe("schema identifier scopes", () => {
    interface WithChild {
      child: { type: string };
    }

    it.each([
      {
        name: "draft-04 id",
        schema: {
          $schema: "http://json-schema.org/draft-04/schema#",
          id: "scoped/",
          child: { $ref: "child.json" },
        },
      },
      {
        name: "draft-07 $id",
        schema: {
          $schema: "http://json-schema.org/draft-07/schema#",
          $id: "scoped/",
          child: { $ref: "child.json" },
        },
      },
    ])("uses a $name as the base for nested references", async ({ schema }) => {
      const expectedUrl = "https://schemas.example/scoped/child.json";
      const result = await $RefParser.dereference<WithChild>(
        "https://schemas.example/root.json",
        schema,
        virtualOptions({ [expectedUrl]: { type: "integer" } }),
      );

      expect(result.child).toEqual({ type: "integer" });
    });

    it("uses a schema-only root $id path instead of dropping it to the origin", async () => {
      const expectedUrl = "https://schemas.example/base/child.json";
      const result = await $RefParser.dereference<WithChild>(
        {
          $id: "https://schemas.example/base/root.json",
          child: { $ref: "child.json" },
        },
        virtualOptions({ [expectedUrl]: { type: "string" } }),
      );

      expect(result.child).toEqual({ type: "string" });
    });

    it("inherits draft-04 id semantics into nested schemas", async () => {
      const expectedUrl = "https://schemas.example/scoped/nested/child.json";
      const result = await $RefParser.dereference<{ nested: WithChild }>(
        "https://schemas.example/root.json",
        {
          $schema: "http://json-schema.org/draft-04/schema#",
          id: "scoped/",
          nested: {
            id: "nested/",
            child: { $ref: "child.json" },
          },
        },
        virtualOptions({ [expectedUrl]: { type: "null" } }),
      );

      expect(result.nested.child).toEqual({ type: "null" });
    });

    it("qualifies bundled references out of a nested draft-04 id scope with the root id", async () => {
      const result = await $RefParser.bundle<{ nested: { second: { $ref: string } } }>(
        "https://retrieval.example/dir/input.json",
        {
          $schema: "http://json-schema.org/draft-04/schema#",
          id: "root.json",
          first: { $ref: "mem://base" },
          nested: {
            id: "nested.json",
            second: { $ref: "mem://base" },
          },
        },
        virtualOptions({ "mem://base": { type: "string" } }),
      );

      expect(result.nested.second.$ref).toBe("root.json#/first");
    });

    it("does not treat an ordinary id property as $id in modern drafts", async () => {
      const expectedUrl = "https://schemas.example/base/child.json";
      const result = await $RefParser.dereference<{ nested: WithChild }>(
        "https://schemas.example/retrieval.json",
        {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          $id: "https://schemas.example/base/root.json",
          nested: {
            id: "wrong/",
            child: { $ref: "child.json" },
          },
        },
        virtualOptions({ [expectedUrl]: { type: "array" } }),
      );

      expect(result.nested.child).toEqual({ type: "array" });
    });

    it("uses an external document root $id while resolving its children", async () => {
      const documents = {
        "https://schemas.example/external/root.json": {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          $id: "./scoped/",
          child: { $ref: "child.json" },
        },
        "https://schemas.example/external/scoped/child.json": { type: "boolean" },
      };
      const result = await $RefParser.dereference<{ external: WithChild }>(
        "https://schemas.example/root.json",
        { external: { $ref: "./external/root.json" } },
        virtualOptions(documents),
      );

      expect(result.external.child).toEqual({ type: "boolean" });
    });
  });
});

function virtualOptions(documents: Record<string, object>) {
  return {
    resolve: {
      file: false,
      http: false,
      virtual: {
        order: 1,
        canRead(file: { url: string }) {
          return Object.hasOwn(documents, file.url);
        },
        read(file: { url: string }) {
          return structuredClone(documents[file.url]);
        },
      },
    },
  };
}
