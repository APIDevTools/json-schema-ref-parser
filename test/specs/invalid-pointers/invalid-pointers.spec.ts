import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import { InvalidPointerError, JSONParserErrorGroup } from "../../../lib/util/errors.js";

describe("Schema with invalid pointers", () => {
  it("should throw an error for an invalid pointer", async () => {
    try {
      await $RefParser.dereference(path.rel("test/specs/invalid-pointers/invalid.json"));
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, InvalidPointerError);
      expect(err.message).to.contain('Invalid $ref pointer "f". Pointers must begin with "#/"');
    }
  });

  it("should throw a grouped error for an invalid pointer if continueOnError is true", async () => {
    const parser = new $RefParser();
    try {
      await parser.dereference(path.rel("test/specs/invalid-pointers/invalid.json"), { continueOnError: true });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, JSONParserErrorGroup);
      expect(err.files).to.equal(parser);
      expect(path.unixify(err.message)).to.equal(
        `1 error occurred while reading '${path.abs("test/specs/invalid-pointers/invalid.json")}'`,
      );
      expect(err.errors).to.containSubset([
        {
          name: InvalidPointerError.name,
          message: 'Invalid $ref pointer "f". Pointers must begin with "#/"',
          path: ["foo"],
          source: path.unixify(path.abs("test/specs/invalid-pointers/invalid.json")),
        },
      ]);
    }
  });
});
