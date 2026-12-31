import { describe, expect, it } from "vitest";
import helper from "../../utils/helper.js";
import $RefParser, { JSONParserErrorGroup, ParserError, ResolverError } from "../../../lib/index.js";
import path from "../../utils/path.js";

const missing = "this file does not exist";
const yaml = "test/specs/invalid/invalid.yaml";
const json = "test/specs/invalid/invalid.json";
const textOnly = { parse: { yaml: false, json: false } };
const cases = [
  { title: "YAML", file: yaml, options: {}, detail: /invalid\.yaml: deficient indentation[\s\S]*1 \| foo: \[bar/ },
  {
    title: "JSON",
    file: json,
    options: {},
    detail: /invalid\.json: unexpected end of the stream within a flow collection \(2:1\)/,
  },
  {
    title: "JSON with YAML disabled",
    file: json,
    options: { parse: { yaml: false } },
    // The host's JSON.parse supplies the diagnostic.
    detail:
      /invalid\.json: (?:Unexpected end of JSON input|Expected property name or '}' in JSON|JSON\.parse: end of data while reading object contents|JSON Parse error: Expected '}'|JSON\.parse Error: Invalid character|Syntax error)/,
  },
];

describe.each(["main", "referenced"])("Invalid syntax in a %s file", (location) => {
  const main = location === "main";
  function input(file: string) {
    return main ? file : { foo: { $ref: file } };
  }

  it("reports a missing file", async () => {
    const result = $RefParser.dereference(input(missing));
    await expect(result).rejects.toBeInstanceOf(ResolverError);
    if (typeof window === "undefined") {
      await expect(result).rejects.toMatchObject({
        ioErrorCode: "ENOENT",
        message: expect.stringContaining("Error opening file "),
      });
    } else {
      await expect(result).rejects.toThrow("HTTP ERROR 404");
    }
  });

  it.each(cases)("reports invalid $title", async ({ file, options, detail }) => {
    const error = await helper.rejection($RefParser.dereference(input(path.rel(file)), options), ParserError);
    expect(error.message).toContain("Error parsing ");
    expect(error.message).toContain(file);
    expect(error.message).toMatch(detail);
    expect(path.unixify(error.source ?? "")).toBe(path.unixify(path.abs(file)));
  });

  it.each([
    { title: "missing file", file: missing, options: {}, detail: /^Error opening file|HTTP ERROR 404$/ },
    ...cases,
  ])("groups errors for $title with continueOnError", async ({ file, options, detail }) => {
    const parser = new $RefParser();
    const source = file === missing ? missing : path.rel(file);
    const error = await helper.rejection(
      parser.dereference(input(source), { ...options, continueOnError: true }),
      JSONParserErrorGroup,
    );
    expect(error.files).toBe(parser);
    expect(error.errors).toHaveLength(1);
    const [issue] = error.errors;
    expect(issue).toBeInstanceOf(file === missing ? ResolverError : ParserError);
    expect(issue.message).toMatch(detail);
    expect(issue.path).toEqual(main ? [] : ["foo"]);
    if (main) {
      const message = error.message.replaceAll("\\", "/");
      if (file === missing) {
        expect(message).toMatch(/^1 error occurred while reading '.*this file does not exist'$/);
        expect(path.unixify(issue.source ?? "")).toBe(path.unixify(path.abs(missing)));
      } else {
        expect(message).toBe(`1 error occurred while reading '${path.abs(file)}'`);
        expect(path.unixify(issue.source ?? "")).toBe(path.unixify(path.abs(file)));
      }
    } else {
      expect(path.unixify(issue.source ?? "")).toBe(path.unixify(path.cwd()));
      expect(error.files.$refs._root$Ref?.value).toEqual({ foo: null });
    }
  });

  it.each([false, true])(
    "falls back to text when JSON and YAML are disabled (continueOnError %s)",
    async (continueOnError) => {
      const result = $RefParser.dereference(input(path.rel(yaml)), { ...textOnly, continueOnError });
      if (main && !continueOnError) {
        await expect(result).rejects.toBeInstanceOf(SyntaxError);
        await expect(result).rejects.toThrow('invalid/invalid.yaml" is not a valid JSON Schema');
      } else {
        await expect(result).resolves.toEqual(main ? null : { foo: "foo: [bar\n" });
      }
    },
  );
});
