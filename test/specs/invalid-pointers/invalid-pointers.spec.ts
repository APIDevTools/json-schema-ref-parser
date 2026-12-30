import { describe, expect, it, vi } from "vitest";
import * as platform from "../../../lib/util/is-windows.js";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import { InvalidPointerError, JSONParserErrorGroup } from "../../../lib/util/errors.js";

describe("Schema with invalid pointers", () => {
  it("should throw an error for an invalid pointer", async () => {
    const err = await helper.rejection(
      $RefParser.dereference(path.rel("test/specs/invalid-pointers/invalid.json")),
      InvalidPointerError,
    );
    expect(err.message).to.contain('Invalid $ref pointer "f". Pointers must begin with "#/"');
  });

  it("preserves the encoded document URL in grouped errors on Windows", async () => {
    const windows = vi.spyOn(platform, "isWindows").mockReturnValue(true);
    const url = "https://example.com/schemas/a%23b.json";
    try {
      await expect(
        $RefParser.dereference(url, { invalid: { $ref: `${url}#not-a-pointer` } }, { continueOnError: true }),
      ).rejects.toMatchObject({
        name: "JSONParserErrorGroup",
        message: `1 error occurred while reading '${url}'`,
      });
    } finally {
      windows.mockRestore();
    }
  });

  it("should throw a grouped error for an invalid pointer if continueOnError is true", async () => {
    const parser = new $RefParser();
    const err = await helper.rejection(
      parser.dereference(path.rel("test/specs/invalid-pointers/invalid.json"), { continueOnError: true }),
      JSONParserErrorGroup,
    );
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
  });
});
