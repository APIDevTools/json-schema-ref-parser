import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";

describe("Empty schema", () => {
  it("should parse successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.parse(path.rel("test/specs/empty/empty.json"));
    expect(schema).to.be.an("object");
    expect(parser.schema).to.equal(schema);
    expect(parser.$refs.paths()).to.deep.equal([path.abs("test/specs/empty/empty.json")]);
  });

  it(
    "should resolve successfully",
    helper.testResolve(path.rel("test/specs/empty/empty.json"), path.abs("test/specs/empty/empty.json"), {}),
  );

  it("should dereference successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.dereference(path.rel("test/specs/empty/empty.json"));
    expect(schema).to.be.an("object");
    expect(parser.schema).to.equal(schema);
    expect(parser.$refs.paths()).to.deep.equal([path.abs("test/specs/empty/empty.json")]);
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should bundle successfully", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(path.rel("test/specs/empty/empty.json"));
    expect(schema).to.be.an("object");
    expect(parser.schema).to.equal(schema);
    expect(parser.$refs.paths()).to.deep.equal([path.abs("test/specs/empty/empty.json")]);
  });

  it('should throw an error if "parse.json.allowEmpty" is disabled', async () => {
    const err = await helper.rejection(
      $RefParser.parse(path.rel("test/specs/empty/empty.json"), { parse: { json: { allowEmpty: false } } }),
      SyntaxError,
    );
    expect(err.message).to.contain("Error parsing ");
    expect(err.message).to.contain('empty/empty.json"');
    expect(err.message).to.contain("Parsed value is empty");
  });

  it("uses byte length to check custom parser results", async () => {
    const parse = (data: ArrayBuffer) =>
      $RefParser.parse("memory://schema.bin", {
        resolve: { memory: { canRead: true, read: "bytes" } },
        parse: { bytes: { order: 1, canParse: true, allowEmpty: false, parse: () => data } },
      });
    const data = new ArrayBuffer(4);
    await expect(parse(data)).resolves.toBe(data);
    await expect(parse(new ArrayBuffer(0))).rejects.toThrow("Parsed value is empty");
  });

  it.each(["json", "yaml"])("should report null as empty when parse.%s.allowEmpty is disabled", async (type) => {
    await expect(
      $RefParser.parse(`memory://schema.${type}`, {
        resolve: {
          file: false,
          http: false,
          memory: { canRead: true, read: "null" },
        },
        parse: { [type]: { allowEmpty: false } },
      }),
    ).rejects.toThrow(`Error parsing "memory://schema.${type}" as ${type}. \nParsed value is empty`);
  });
});
