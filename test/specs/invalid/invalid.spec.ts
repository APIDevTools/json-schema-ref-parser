import { assert, describe, expect, it } from "vitest";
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

  it.each(cases)("reports invalid $title", async ({ file, options }) => {
    const result = $RefParser.dereference(input(path.rel(file)), options);
    await expect(result).rejects.toBeInstanceOf(ParserError);
    await expect(result).rejects.toThrow("Error parsing ");
    await expect(result).rejects.toThrow(file);
  });

  it.each([
    { title: "missing file", file: missing, options: {}, detail: /^Error opening file|HTTP ERROR 404$/ },
    ...cases,
  ])("groups errors for $title with continueOnError", async ({ file, options, detail }) => {
    const parser = new $RefParser();
    const source = file === missing ? missing : path.rel(file);
    const error = await parser
      .dereference(input(source), { ...options, continueOnError: true })
      .catch((err: unknown) => err);
    assert.instanceOf(error, JSONParserErrorGroup);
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
        expect(issue.source).toMatch(/this file does not exist$|^http:\/\/localhost/);
      } else {
        expect(message).toBe(`1 error occurred while reading '${path.abs(file)}'`);
        expect(issue.source?.endsWith(file)).toBe(true);
      }
    } else {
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
