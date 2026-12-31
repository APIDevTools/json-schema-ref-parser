import { describe, expect, it } from "vitest";
import $RefParser, { MissingPointerError } from "../../lib/index.js";
import path from "../utils/path.js";
import parsedSchema from "./external/parsed.js";
import dereferencedSchema from "./external/dereferenced.js";
import bundledSchema from "./external/bundled.js";

describe("$Refs object", () => {
  const isBrowser = typeof window !== "undefined";
  const root = path.abs("test/specs/external/external.yaml");
  const definitions = path.abs("test/specs/external/definitions/definitions.json");
  const name = path.abs("test/specs/external/definitions/name.yaml");
  const requiredString = path.abs("test/specs/external/definitions/required-string.yaml");
  const documents = {
    [root]: parsedSchema.schema,
    [definitions]: parsedSchema.definitions,
    [name]: parsedSchema.name,
    [requiredString]: parsedSchema.requiredString,
  };
  const files = Object.keys(documents);

  it("distinguishes an empty registry from a loaded document", async () => {
    const parser = new $RefParser();
    expect(parser.$refs.paths()).toEqual([]);
    expect(parser.$refs.exists("#")).toBe(false);
    expect(() => parser.$refs.get("#")).toThrow("No root document has been registered.");
    const value = await parser.parse({ type: "object" });
    expect(parser.$refs.get("#")).toBe(value);
  });

  it("prefers a registered absolute path over the same path under the root URL", () => {
    const { $refs } = new $RefParser();
    $refs._add("mem://schemas/nested/root.json").value = {};
    $refs._add("mem://schemas/shared/item.json").value = { type: "string" };
    const pointer = "/shared/item.json#/type";
    expect($refs.get(pointer)).toBe("string");

    // A working-directory lookup can register a file after the URL was cached.
    const file = { type: "number" };
    $refs._add("/shared/item.json").value = file;
    expect($refs.get(pointer)).toBe("number");
    $refs.set(pointer, "integer");
    expect(file.type).toBe("integer");
    expect($refs.get("mem://schemas/shared/item.json#/type")).toBe("string");
  });

  it("does not match a prefix within a key containing a slash", async () => {
    const refs = await $RefParser.resolve({ "items/first": 1, "item/second": 2 });
    expect(refs.get("#/item/second")).toBe(2);
    expect(refs.get("#/items/first")).toBe(1);
    expect(() => refs.get("#/item/first")).toThrow(MissingPointerError);
  });

  it("rechecks shorter slash keys if a getter removes one during lookup", async () => {
    const data: Record<string, unknown> = {
      "a/b": { c: "old" },
      get "a/b/c"() {
        delete this["a/b"];
        return undefined;
      },
    };
    const parser = new $RefParser();
    await parser.parse(data);
    expect(() => parser.$refs.get("#/a/b/c")).toThrow(MissingPointerError);
    expect(Object.hasOwn(data, "a/b")).toBe(false);
  });

  describe("paths", () => {
    it("should only contain the main file when calling `parse()`", async () => {
      const parser = new $RefParser();
      await parser.parse(root);
      expect(parser.$refs.paths()).toEqual([root]);
    });

    it("should contain all files when calling `resolve()`", async () => {
      const parser = new $RefParser();
      const refs = await parser.resolve(root);
      expect(refs).toBe(parser.$refs);
      expect(refs.paths()).to.have.same.members(files);
    });

    it("should return only local files", async () => {
      const refs = await $RefParser.resolve(root);
      expect(refs.paths("file")).to.have.same.members(isBrowser ? [] : files);
    });

    it("should return only URLs", async () => {
      const refs = await $RefParser.resolve(root);
      expect(refs.paths(["http"])).to.have.same.members(isBrowser ? files : []);
    });
  });

  describe("values", () => {
    it("should return the same data as `toJSON()`", async () => {
      const $refs = await $RefParser.resolve(root);
      expect($refs.toJSON()).toEqual(documents);
    });

    it("should serialize correctly when nested in another object", async () => {
      const $refs = await $RefParser.resolve(root);
      const serialized: unknown = JSON.parse(JSON.stringify({ $refs }));

      expect(serialized).toEqual({ $refs: documents });
    });

    it("should return the paths and values of all resolved files", async () => {
      const refs = await $RefParser.resolve(root);
      expect(refs.values()).toEqual(documents);
    });

    it.each([
      ["dereference", dereferencedSchema],
      ["bundle", bundledSchema],
    ] as const)("should return all values after %s", async (method, expected) => {
      const parser = new $RefParser();
      await parser[method](root);
      expect(parser.$refs.values()).toEqual({
        [root]: expected,
        [definitions]: expected.definitions,
        [name]: expected.definitions.name,
        [requiredString]: expected.definitions["required string"],
      });
    });

    it("should return only local files and values", async () => {
      const refs = await $RefParser.resolve(root);
      expect(refs.values("file")).toEqual(isBrowser ? {} : documents);
    });

    it("should return only URLs and values", async () => {
      const refs = await $RefParser.resolve(root);
      expect(refs.values(["http"])).toEqual(isBrowser ? documents : {});
    });
  });

  describe("exists", () => {
    it("should work with absolute paths", async () => {
      const $refs = await $RefParser.resolve(root);
      for (const file of files) {
        expect($refs.exists(file)).toBe(true);
      }
    });

    it("should work with relative paths", async () => {
      const $refs = await $RefParser.resolve(root);
      expect($refs.exists("external.yaml")).to.equal(true);
      expect($refs.exists("definitions/definitions.json")).to.equal(true);
      expect($refs.exists("definitions/name.yaml")).to.equal(true);
      expect($refs.exists("definitions/required-string.yaml")).to.equal(true);
    });

    it("should return false if the $ref does not exist", async () => {
      const $refs = await $RefParser.resolve(root);
      expect($refs.exists("foo bar")).to.equal(false);
    });

    it("should return false instead of treating a collected pointer error as a match", async () => {
      const $refs = await $RefParser.resolve({ definitions: {} });

      expect($refs.exists("#/definitions/missing", { continueOnError: true })).to.equal(false);
      expect($refs.get("#/definitions/missing", { continueOnError: true })).to.equal(undefined);
    });
  });

  describe("get", () => {
    it("should work with absolute paths", async () => {
      const $refs = await $RefParser.resolve(root);
      for (const [file, value] of Object.entries(documents)) {
        expect($refs.get(file)).toEqual(value);
      }
    });

    it("should work with relative paths", async () => {
      const $refs = await $RefParser.resolve(root);
      expect($refs.get("external.yaml")).to.deep.equal(parsedSchema.schema);
      expect($refs.get("definitions/definitions.json")).to.deep.equal(parsedSchema.definitions);
      expect($refs.get("definitions/name.yaml")).to.deep.equal(parsedSchema.name);
      expect($refs.get("definitions/required-string.yaml")).to.deep.equal(parsedSchema.requiredString);
    });

    it("should get the entire file if there is no hash", async () => {
      const $refs = await $RefParser.resolve(root);
      const value = $refs.get("definitions/name.yaml");
      expect(value).to.deep.equal(parsedSchema.name);
    });

    it("should get the entire file if the hash is empty", async () => {
      const $refs = await $RefParser.resolve(root);
      const value = $refs.get("definitions/name.yaml#");
      expect(value).to.deep.equal(parsedSchema.name);
    });

    it('should try to get an empty key if the hash is "#/"', async () => {
      const $refs = await $RefParser.resolve(root);

      expect(() => $refs.get("definitions/name.yaml#/")).toThrow(
        expect.objectContaining({
          name: "MissingPointerError",
          message: 'Missing $ref pointer "#/". Token "" does not exist.',
        }),
      );
    });

    it("uses the default external resolution when given partial lookup options", async () => {
      const refs = await $RefParser.resolve(root);
      expect(refs.get("#/properties/name/properties/first/title", {})).toBe("required string");
    });

    it("should resolve values across multiple files if necessary", async () => {
      const $refs = await $RefParser.resolve(root);
      expect($refs.get("external.yaml#/properties/name/properties/first")).to.deep.equal({
        title: "required string",
        type: "string",
        minLength: 1,
      });
      expect($refs.get("external.yaml#/properties/name/properties/first/title")).to.equal("required string");
    });

    it("should throw an error if the file does not exist", async () => {
      const $refs = await $RefParser.resolve(root);

      const lookup = () => $refs.get("foo-bar.yaml#/some/value");
      expect(lookup).toThrow('Error resolving $ref pointer "foo-bar.yaml#/some/value".');
      expect(lookup).toThrow('foo-bar.yaml" not found.');
    });

    it("should throw an error if the JSON Pointer path does not exist", async () => {
      const $refs = await $RefParser.resolve(root);

      expect(() => $refs.get("external.yaml#/foo/bar")).toThrow(
        expect.objectContaining({
          name: "MissingPointerError",
          message: 'Missing $ref pointer "#/foo/bar". Token "foo" does not exist.',
        }),
      );
    });
  });

  describe("set", () => {
    it.each([null, false, 0, ""])(
      "leaves a scalar parent (%s) intact when a nested assignment fails",
      async (parent) => {
        const base = "mem://schemas/root.json";
        const refs = await $RefParser.resolve(base, { parent }, {});
        for (const pointer of ["#/parent/child", "#/parent/child/grandchild"]) {
          expect(() => refs.set(pointer, 123)).toThrow(
            expect.objectContaining({
              name: "JSONParserError",
              message: `Error assigning $ref pointer "${base}${pointer}". \nCannot set "child" of a non-object.`,
            }),
          );
        }
        expect(refs.get("#")).toEqual({ parent });
      },
    );

    it("should work with absolute paths", async () => {
      const $refs = await $RefParser.resolve(root);
      const $ref = root + "#/properties/name";
      $refs.set($ref, { foo: "bar" });
      expect($refs.get("external.yaml#/properties/name")).to.deep.equal({ foo: "bar" });
    });

    it("should work with relative paths", async () => {
      const $refs = await $RefParser.resolve(root);
      $refs.set("external.yaml#/properties/name", { foo: "bar" });
      expect($refs.get("external.yaml#/properties/name")).to.deep.equal({ foo: "bar" });
    });

    it("should resolve values across multiple files if necessary", async () => {
      const $refs = await $RefParser.resolve(root);
      $refs.set("external.yaml#/properties/name/properties/first/title", "foo bar");
      expect($refs.get("external.yaml#/properties/name/properties/first/title")).to.equal("foo bar");
    });

    it("should throw an error if the file does not exist", async () => {
      const $refs = await $RefParser.resolve(root);

      const lookup = () => $refs.set("foo-bar.yaml#/some/path", "some value");
      expect(lookup).toThrow('Error resolving $ref pointer "foo-bar.yaml#/some/path".');
      expect(lookup).toThrow('foo-bar.yaml" not found.');
    });

    it("should NOT throw an error if the JSON Pointer path does not exist (it creates the new value instead)", async () => {
      const $refs = await $RefParser.resolve(root);
      $refs.set("external.yaml#/foo/bar/baz", { hello: "world" });
      expect($refs.get("external.yaml#/foo/bar/baz")).to.deep.equal({ hello: "world" });
    });

    it("should reject prototype-polluting JSON Pointer path tokens", async () => {
      const $refs = await $RefParser.resolve(root);
      const dangerousPaths = [
        "external.yaml#/__proto__/polluted",
        "external.yaml#/constructor/prototype/polluted",
        "external.yaml#/prototype/polluted",
      ];

      for (const $ref of dangerousPaths) {
        try {
          expect(() => $refs.set($ref, "polluted")).toThrow("Unsafe JSON Pointer token");
          expect("polluted" in {}).toBe(false);
        } finally {
          Reflect.deleteProperty(Object.prototype, "polluted");
        }
      }
    });
  });
});
