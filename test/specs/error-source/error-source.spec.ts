import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import {
  InvalidPointerError,
  JSONParserErrorGroup,
  ResolverError,
  MissingPointerError,
  UnmatchedResolverError,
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

describe("continueOnError with percent escapes in the source URL", () => {
  // `decodeURI` throws on a bare "%", which previously replaced the collected errors with a URIError.
  const failingResolver = {
    order: 1,
    canRead: /^https?:/,
    read() {
      throw new Error("cannot read");
    },
  };

  for (const withMatcher of [false, true]) {
    it.each([
      ["100%", "100%"],
      ["a%zz", "a%zz"],
      ["%E1%80", "%E1%80"],
      ["a%20b%23%2F", "a b%23%2F"],
    ])(`collects errors for %s (path matcher: ${withMatcher})`, async (encoded, expected) => {
      const source = `http://example.com/${expected}/root.json`;
      try {
        await new $RefParser().dereference(
          `http://example.com/${encoded}/root.json`,
          { remote: { $ref: "missing.json" }, local: { $ref: "#/nope" }, unmatched: { $ref: "urn:example:missing" } },
          {
            continueOnError: true,
            resolve: { file: false, http: failingResolver },
            ...(withMatcher ? { resolveExcludedPathMatcher: () => false } : {}),
          },
        );
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, JSONParserErrorGroup);
        expect(err.errors).toHaveLength(3);
        expect(err.errors).to.containSubset([
          { name: ResolverError.name, source, path: ["remote"] },
          { name: MissingPointerError.name, source, path: ["local"] },
          { name: UnmatchedResolverError.name, source, path: ["unmatched"] },
        ]);
      }
    });
  }
});
