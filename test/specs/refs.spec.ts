import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../lib/index.js";
import helper from "../utils/helper.js";
import path from "../utils/path.js";
import parsedSchema from "./external/parsed.js";
import dereferencedSchema from "./external/dereferenced.js";
import bundledSchema from "./external/bundled.js";

describe("$Refs object", () => {
  const isBrowser = typeof window !== "undefined";
  describe("paths", () => {
    it("should only contain the main file when calling `parse()`", async () => {
      const parser = new $RefParser();
      await parser.parse(path.abs("test/specs/external/external.yaml"));
      const paths = parser.$refs.paths();
      expect(paths).to.have.same.members([path.abs("test/specs/external/external.yaml")]);
    });

    it("should contain all files when calling `resolve()`", async () => {
      const parser = new $RefParser();
      const $refs = await parser.resolve(path.abs("test/specs/external/external.yaml"));
      expect($refs).to.equal(parser.$refs);
      const paths = $refs.paths();
      expect(paths).to.have.same.members([
        path.abs("test/specs/external/external.yaml"),
        path.abs("test/specs/external/definitions/definitions.json"),
        path.abs("test/specs/external/definitions/name.yaml"),
        path.abs("test/specs/external/definitions/required-string.yaml"),
      ]);
    });

    it("should return only local files", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const paths = $refs.paths("file");
      if (!isBrowser) {
        expect(paths).to.have.same.members([
          path.abs("test/specs/external/external.yaml"),
          path.abs("test/specs/external/definitions/definitions.json"),
          path.abs("test/specs/external/definitions/name.yaml"),
          path.abs("test/specs/external/definitions/required-string.yaml"),
        ]);
      } else {
        expect(paths).to.be.an("array").with.lengthOf(0);
      }
    });

    it("should return only URLs", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const paths = $refs.paths(["http"]);

      if (isBrowser) {
        expect(paths).to.have.same.members([
          path.url("test/specs/external/external.yaml"),
          path.url("test/specs/external/definitions/definitions.json"),
          path.url("test/specs/external/definitions/name.yaml"),
          path.url("test/specs/external/definitions/required-string.yaml"),
        ]);
      } else {
        expect(paths).to.be.an("array").with.lengthOf(0);
      }
    });
  });

  describe("values", () => {
    it("should return the same data as `toJSON()`", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      expect($refs.toJSON()).to.deep.equal($refs.values());
    });

    it("should serialize correctly when nested in another object", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const serialized: unknown = JSON.parse(JSON.stringify({ $refs }));

      expect(serialized).toHaveProperty("$refs", $refs.values());
    });

    it("should return the paths and values of all resolved files", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const expected: Record<string, unknown> = {};
      expected[path.abs("test/specs/external/external.yaml")] = parsedSchema.schema;
      expected[path.abs("test/specs/external/definitions/definitions.json")] = parsedSchema.definitions;
      expected[path.abs("test/specs/external/definitions/name.yaml")] = parsedSchema.name;
      expected[path.abs("test/specs/external/definitions/required-string.yaml")] = parsedSchema.requiredString;
      const values = $refs.values();
      expect(values).to.deep.equal(expected);
    });

    it("should return the paths and values of all dereferenced files", async () => {
      const parser = new $RefParser();
      await parser.dereference(path.abs("test/specs/external/external.yaml"));
      const expected: Record<string, unknown> = {};
      expected[path.abs("test/specs/external/external.yaml")] = dereferencedSchema;
      expected[path.abs("test/specs/external/definitions/definitions.json")] = dereferencedSchema.definitions;
      expected[path.abs("test/specs/external/definitions/name.yaml")] = dereferencedSchema.definitions.name;
      expected[path.abs("test/specs/external/definitions/required-string.yaml")] =
        dereferencedSchema.definitions["required string"];
      const values = parser.$refs.values();
      expect(values).to.deep.equal(expected);
    });

    it("should return the paths and values of all bundled files", async () => {
      const parser = new $RefParser();
      await parser.bundle(path.abs("test/specs/external/external.yaml"));
      const expected: Record<string, unknown> = {};
      expected[path.abs("test/specs/external/external.yaml")] = bundledSchema;
      expected[path.abs("test/specs/external/definitions/definitions.json")] = bundledSchema.definitions;
      expected[path.abs("test/specs/external/definitions/name.yaml")] = bundledSchema.definitions.name;
      expected[path.abs("test/specs/external/definitions/required-string.yaml")] =
        bundledSchema.definitions["required string"];
      const values = parser.$refs.values();
      expect(values).to.deep.equal(expected);
    });

    it("should return only local files and values", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      let values = $refs.values("file");
      if (typeof window === "undefined") {
        const expected: Record<string, unknown> = {};
        expected[path.abs("test/specs/external/external.yaml")] = parsedSchema.schema;
        expected[path.abs("test/specs/external/definitions/definitions.json")] = parsedSchema.definitions;
        expected[path.abs("test/specs/external/definitions/name.yaml")] = parsedSchema.name;
        expected[path.abs("test/specs/external/definitions/required-string.yaml")] = parsedSchema.requiredString;
        values = $refs.values();
        expect(values).to.deep.equal(expected);
      } else {
        expect(values).to.be.an("object");
      }
    });

    it("should return only URLs and values", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      let values = $refs.values(["http"]);
      if (isBrowser) {
        const expected: Record<string, unknown> = {};
        expected[path.url("test/specs/external/external.yaml")] = parsedSchema.schema;
        expected[path.url("test/specs/external/definitions/definitions.json")] = parsedSchema.definitions;
        expected[path.url("test/specs/external/definitions/name.yaml")] = parsedSchema.name;
        expected[path.url("test/specs/external/definitions/required-string.yaml")] = parsedSchema.requiredString;
        values = $refs.values();
        expect(values).to.deep.equal(expected);
      } else {
        expect(values).to.be.an("object");
      }
    });
  });

  describe("exists", () => {
    it("should work with absolute paths", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      expect($refs.exists(path.abs("test/specs/external/external.yaml"))).to.equal(true);
      expect($refs.exists(path.abs("test/specs/external/definitions/definitions.json"))).to.equal(true);
      expect($refs.exists(path.abs("test/specs/external/definitions/name.yaml"))).to.equal(true);
      expect($refs.exists(path.abs("test/specs/external/definitions/required-string.yaml"))).to.equal(true);
    });

    it("should work with relative paths", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      expect($refs.exists("external.yaml")).to.equal(true);
      expect($refs.exists("definitions/definitions.json")).to.equal(true);
      expect($refs.exists("definitions/name.yaml")).to.equal(true);
      expect($refs.exists("definitions/required-string.yaml")).to.equal(true);
    });

    it("should return false if the $ref does not exist", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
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
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      expect($refs.get(path.abs("test/specs/external/external.yaml"))).to.deep.equal(parsedSchema.schema);
      expect($refs.get(path.abs("test/specs/external/definitions/definitions.json"))).to.deep.equal(
        parsedSchema.definitions,
      );
      expect($refs.get(path.abs("test/specs/external/definitions/name.yaml"))).to.deep.equal(parsedSchema.name);
      expect($refs.get(path.abs("test/specs/external/definitions/required-string.yaml"))).to.deep.equal(
        parsedSchema.requiredString,
      );
    });

    it("should work with relative paths", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      expect($refs.get("external.yaml")).to.deep.equal(parsedSchema.schema);
      expect($refs.get("definitions/definitions.json")).to.deep.equal(parsedSchema.definitions);
      expect($refs.get("definitions/name.yaml")).to.deep.equal(parsedSchema.name);
      expect($refs.get("definitions/required-string.yaml")).to.deep.equal(parsedSchema.requiredString);
    });

    it("should get the entire file if there is no hash", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const value = $refs.get("definitions/name.yaml");
      expect(value).to.deep.equal(parsedSchema.name);
    });

    it("should get the entire file if the hash is empty", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const value = $refs.get("definitions/name.yaml#");
      expect(value).to.deep.equal(parsedSchema.name);
    });

    it('should try to get an empty key if the hash is "#/"', async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));

      try {
        $refs.get("definitions/name.yaml#/");
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, Error);
        expect(err.message).to.equal('Missing $ref pointer "#/". Token "" does not exist.');
      }
    });

    it("should resolve values across multiple files if necessary", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      expect($refs.get("external.yaml#/properties/name/properties/first")).to.deep.equal({
        title: "required string",
        type: "string",
        minLength: 1,
      });
      expect($refs.get("external.yaml#/properties/name/properties/first/title")).to.equal("required string");
    });

    it("should throw an error if the file does not exist", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));

      try {
        $refs.get("foo-bar.yaml#/some/value");
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, Error);
        expect(err.message).to.contain('Error resolving $ref pointer "foo-bar.yaml#/some/value".');
        expect(err.message).to.contain('foo-bar.yaml" not found.');
      }
    });

    it("should throw an error if the JSON Pointer path does not exist", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));

      try {
        $refs.get("external.yaml#/foo/bar");
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, Error);
        expect(err.message).to.equal('Missing $ref pointer "#/foo/bar". Token "foo" does not exist.');
      }
    });
  });

  describe("set", () => {
    it("should work with absolute paths", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const $ref = path.abs("test/specs/external/external.yaml") + "#/properties/name";
      $refs.set($ref, { foo: "bar" });
      expect($refs.get("external.yaml#/properties/name")).to.deep.equal({ foo: "bar" });
    });

    it("should work with relative paths", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      $refs.set("external.yaml#/properties/name", { foo: "bar" });
      expect($refs.get("external.yaml#/properties/name")).to.deep.equal({ foo: "bar" });
    });

    it("should resolve values across multiple files if necessary", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      $refs.set("external.yaml#/properties/name/properties/first/title", "foo bar");
      expect($refs.get("external.yaml#/properties/name/properties/first/title")).to.equal("foo bar");
    });

    it("should throw an error if the file does not exist", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));

      try {
        $refs.set("foo-bar.yaml#/some/path", "some value");
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, Error);
        expect(err.message).to.contain('Error resolving $ref pointer "foo-bar.yaml#/some/path".');
        expect(err.message).to.contain('foo-bar.yaml" not found.');
      }
    });

    it("should NOT throw an error if the JSON Pointer path does not exist (it creates the new value instead)", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      $refs.set("external.yaml#/foo/bar/baz", { hello: "world" });
      expect($refs.get("external.yaml#/foo/bar/baz")).to.deep.equal({ hello: "world" });
    });

    it("should reject prototype-polluting JSON Pointer path tokens", async () => {
      const $refs = await $RefParser.resolve(path.abs("test/specs/external/external.yaml"));
      const dangerousPaths = [
        "external.yaml#/__proto__/polluted",
        "external.yaml#/constructor/prototype/polluted",
        "external.yaml#/prototype/polluted",
      ];

      for (const $ref of dangerousPaths) {
        try {
          $refs.set($ref, "polluted");
          helper.shouldNotGetCalled();
        } catch (err) {
          assert.instanceOf(err, Error);
          expect(err.message).to.contain("Unsafe JSON Pointer token");
          expect("polluted" in {}).toBe(false);
        } finally {
          Reflect.deleteProperty(Object.prototype, "polluted");
        }
      }
    });
  });
});
