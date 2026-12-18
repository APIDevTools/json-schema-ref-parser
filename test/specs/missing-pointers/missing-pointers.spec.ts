import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { JSONParserErrorGroup, MissingPointerError } from "../../../lib/util/errors.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";

describe("Schema with missing pointers", () => {
  it("should throw an error for missing pointer", async () => {
    try {
      await $RefParser.dereference({ foo: { $ref: "#/baz" } });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, MissingPointerError);
      expect(err.message).to.contain('Token "baz" does not exist.');
    }
  });

  it("should throw an error for missing pointer in external file", async () => {
    try {
      await $RefParser.dereference({
        foo: { $ref: path.abs("test/specs/missing-pointers/external-from-internal.yaml") },
      });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, MissingPointerError);
      expect(err.message).to.contain('Missing $ref pointer "#/external". Token "external" does not exist.');
    }
  });

  describe("when continueOnError is true", () => {
    it("should throw a grouped error for missing pointer", async () => {
      const parser = new $RefParser();
      try {
        await parser.dereference({ foo: { $ref: "#/baz" } }, { continueOnError: true });
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, JSONParserErrorGroup);
        expect(err.files).to.equal(parser);
        expect(err.files.$refs._root$Ref?.value).to.deep.equal({ foo: null });
        expect(err.message).to.have.string("1 error occurred while reading '");
        expect(err.errors).to.containSubset([
          {
            name: MissingPointerError.name,
            message: 'Missing $ref pointer "#/baz". Token "baz" does not exist.',
            path: ["foo"],
            // source: message => message.endsWith("/test/") || message.startsWith("http://localhost"),
          },
        ]);
      }
    });

    it("should throw an error for missing pointer in external file", async () => {
      const parser = new $RefParser();
      try {
        await parser.dereference(
          { foo: { $ref: path.abs("test/specs/missing-pointers/external-from-internal.yaml") } },
          { continueOnError: true },
        );
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, JSONParserErrorGroup);
        expect(err.files).to.equal(parser);
        expect(err.files.$refs._root$Ref?.value).to.deep.equal({
          foo: {
            internal1: null,
            internal2: null,
          },
        });
        expect(err.message).to.have.string("1 error occurred while reading '");
        expect(err.errors).to.containSubset([
          {
            name: MissingPointerError.name,
            message: 'Missing $ref pointer "#/external". Token "external" does not exist.',
            path: ["internal2"],
            source: (message: string) =>
              message.endsWith("missing-pointers/external-from-internal.yaml") ||
              message.startsWith("http://localhost"),
          },
        ]);
      }
    });

    it("should throw an missing pointer error with details for target and parent", async () => {
      const parser = new $RefParser();
      try {
        await parser.dereference(
          { foo: { $ref: path.abs("test/specs/missing-pointers/error-details.yaml") } },
          { continueOnError: true },
        );
        helper.shouldNotGetCalled();
      } catch (err) {
        assert.instanceOf(err, JSONParserErrorGroup);
        expect(err.files).to.equal(parser);
        expect(err.message).to.have.string("1 error occurred while reading '");
        expect(err.errors).to.containSubset([
          {
            name: MissingPointerError.name,
            message:
              'Missing $ref pointer "#/components/parameters/ThisIsMissing". Token "ThisIsMissing" does not exist.',
            targetToken: "ThisIsMissing",
            targetRef: "#/components/parameters/ThisIsMissing",
            targetFound: "#/components/parameters",
            parentPath: "#/paths/~1pet/post/parameters/0",
          },
        ]);
      }
    });
  });
});
