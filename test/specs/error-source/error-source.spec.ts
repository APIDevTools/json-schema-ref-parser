import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import {
  InvalidPointerError,
  JSONParserErrorGroup,
  ResolverError,
  MissingPointerError,
} from "../../../lib/util/errors.js";

describe("Report correct error source and path for", () => {
  it("schema with broken reference", async () => {
    const parser = new $RefParser();
    try {
      await parser.dereference({ foo: { bar: { $ref: "I do not exist" } } }, { continueOnError: true });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, JSONParserErrorGroup);
      expect(err.errors).to.containSubset([
        {
          name: ResolverError.name,
          source: (source: unknown) => typeof source === "string",
          path: ["foo", "bar"],
          message: (message: unknown) => typeof message === "string",
        },
      ]);
    }
  });

  it("schema with a local reference pointing at property with broken external reference", async () => {
    const parser = new $RefParser();
    try {
      await parser.dereference(path.abs("test/specs/error-source/broken-external.json"), { continueOnError: true });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, JSONParserErrorGroup);
      expect(err.errors).to.containSubset([
        {
          name: ResolverError.name,
          source: path.unixify(path.abs("test/specs/error-source/broken-external.json")),
          path: ["components", "schemas", "testSchema", "properties", "test"],
          message: (message: unknown) => typeof message === "string",
        },
      ]);
    }
  });

  it("schema with a missing local pointer and reference pointing at external file with broken external", async () => {
    const parser = new $RefParser();
    try {
      await parser.dereference(path.abs("test/specs/error-source/invalid-external.json"), { continueOnError: true });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, JSONParserErrorGroup);
      expect(err.errors).to.containSubset([
        {
          name: MissingPointerError.name,
          source: path.unixify(path.abs("test/specs/error-source/invalid-external.json")),
          path: ["foo", "bar"],
          message: (message: unknown) => typeof message === "string",
        },
        {
          name: ResolverError.name,
          source: path.unixify(path.abs("test/specs/error-source/broken-external.json")),
          path: ["components", "schemas", "testSchema", "properties", "test"],
          message: (message: unknown) => typeof message === "string",
        },
      ]);
    }
  });

  it("schema with an invalid pointer", async () => {
    const parser = new $RefParser();
    try {
      await parser.dereference(path.abs("test/specs/error-source/invalid-pointer.json"), { continueOnError: true });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, JSONParserErrorGroup);
      expect(err.errors).to.containSubset([
        {
          name: InvalidPointerError.name,
          source: path.unixify(path.abs("test/specs/error-source/invalid-pointer.json")),
          path: ["foo", "baz"],
          message: (message: unknown) => typeof message === "string",
        },
      ]);
    }
  });
});

describe("continueOnError with a document URL containing a malformed percent escape", () => {
  // `decodeURI` throws on a bare "%", which previously replaced the collected errors with a URIError.
  const failingResolver = {
    order: 1,
    canRead: /^https?:/,
    read() {
      throw new Error("cannot read");
    },
  };

  for (const base of ["http://example.com/100%/root.json", "http://example.com/a%zz/root.json"]) {
    it(`collects errors for ${base}`, async () => {
      try {
        await new $RefParser().dereference(
          base,
          { a: { $ref: "missing.json" }, b: { $ref: "#/nope" } },
          { continueOnError: true, resolve: { http: failingResolver } },
        );
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, JSONParserErrorGroup);
        expect(err.errors).to.containSubset([
          { name: ResolverError.name, source: base, path: ["a"] },
          { name: MissingPointerError.name, source: base, path: ["b"] },
        ]);
      }
    });
  }
});
