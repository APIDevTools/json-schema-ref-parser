import { describe, expect, it } from "vitest";
import $RefParser, { type ParserOptions, type Plugin, type ResolvedFileInfo } from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import parsedSchema from "./parsed.js";
import dereferencedSchema from "./dereferenced.js";
import { JSONParserErrorGroup, ParserError, UnmatchedParserError } from "../../../lib/util/errors.js";

interface FileSchema {
  definitions: Record<keyof typeof parsedSchema.schema.definitions, string | Buffer | undefined>;
}

function reverse(file: ResolvedFileInfo) {
  return file.data.toString().split("").reverse().join("");
}

describe("References to non-JSON files", () => {
  const baseUrl = path.rel("test/specs/parsers/parsers.yaml");
  it("should parse successfully", async () => {
    const schema = await $RefParser.parse(baseUrl);
    expect(schema).to.deep.equal(parsedSchema.schema);
  });

  it(
    "should resolve successfully",
    helper.testResolve(
      baseUrl,
      path.abs("test/specs/parsers/parsers.yaml"),
      parsedSchema.schema,
      path.abs("test/specs/parsers/files/README.md"),
      dereferencedSchema.defaultParsers.definitions.markdown,
      path.abs("test/specs/parsers/files/page.html"),
      dereferencedSchema.defaultParsers.definitions.html,
      path.abs("test/specs/parsers/files/style.css"),
      dereferencedSchema.defaultParsers.definitions.css,
      path.abs("test/specs/parsers/files/binary.png"),
      dereferencedSchema.defaultParsers.definitions.binary,
      path.abs("test/specs/parsers/files/unknown.foo"),
      dereferencedSchema.defaultParsers.definitions.unknown,
      path.abs("test/specs/parsers/files/empty"),
      dereferencedSchema.defaultParsers.definitions.empty,
    ),
  );

  it("should dereference successfully", async () => {
    const parser = new $RefParser<FileSchema>();
    const schema = await parser.dereference(baseUrl);
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema.defaultParsers);
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should bundle successfully", async () => {
    const schema = await $RefParser.bundle<FileSchema>(baseUrl);
    expect(schema).to.deep.equal(dereferencedSchema.defaultParsers);
  });

  it('should parse text as binary if "parse.text" is disabled', async () => {
    const opts = {
      parse: {
        // Disable the text parser
        text: false,
        // Parse all non-YAML files as binary
        binary: {
          canParse(file) {
            return !file.url.endsWith(".yaml");
          },
        },
      },
    } satisfies ParserOptions<FileSchema>;
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, opts);
    expect(schema).to.deep.equal(dereferencedSchema.binaryParser);
  });

  it.each([".css", ".png"])("ignores a %s extension in the query when selecting a parser", async (extension) => {
    const schema = await $RefParser.parse(`memory://host/schema?name=example${extension}`, {
      resolve: { memory: { canRead: true, read: Buffer.from('{"type":"object"}') } },
    });
    expect(schema).toEqual({ type: "object" });
  });

  it("should throw an error if no parser can be matched", async () => {
    const err = await helper.rejection(
      $RefParser.dereference(baseUrl, {
        parse: {
          yaml: false,
          json: false,
          text: false,
          binary: false,
        },
      }),
      SyntaxError,
    );
    expect(err.message).to.contain("Unable to parse ");
    expect(err.message).to.contain("parsers/parsers.yaml");
  });

  it("should throw an error if no parser returned a result", async () => {
    const err = await helper.rejection(
      $RefParser.dereference(baseUrl, {
        parse: {
          yaml: {
            canParse: true,
            parse: () => undefined,
          },
          json: false,
          text: false,
          binary: false,
        },
      }),
      ParserError,
    );
    expect(err.message).to.contain("No promise has been returned or callback has been called.");
  });

  it('should throw an error if "parse.text" and "parse.binary" are disabled', async () => {
    const err = await helper.rejection(
      $RefParser.dereference(baseUrl, {
        parse: { text: false, binary: false },
      }),
      ParserError,
    );
    expect(err.message).to.contain("Error parsing ");
  });

  it("should use a custom parser with static values", async () => {
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, {
      parse: {
        // A custom parser that always returns the same value
        staticParser: {
          order: 201,
          canParse: true,
          parse: "The quick brown fox jumped over the lazy dog",
        },
      },
    });
    expect(schema).to.deep.equal(dereferencedSchema.staticParser);
  });

  it.each([
    ["value", { canParse: (file) => file.url.endsWith(".foo"), parse: reverse }],
    [
      "callback",
      {
        canParse: /\.FOO$/i,
        parse(file, callback) {
          callback(null, reverse(file));
        },
      },
    ],
    [
      "promise",
      {
        canParse: [".foo"],
        async parse(file) {
          return reverse(file);
        },
      },
    ],
  ] satisfies [string, Plugin<FileSchema>][])("should use a custom parser with a %s", async (_, reverseFooParser) => {
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, { parse: { reverseFooParser } });
    expect(schema).to.deep.equal(dereferencedSchema.customParser);
  });

  it("should continue parsing if a custom parser fails", async () => {
    const attempts: string[] = [];
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, {
      parse: {
        // A custom parser that always fails,
        // so the built-in parsers will be used as a fallback
        badParser: {
          order: 1,
          canParse: /\.(md|html|css|png)$/i,
          parse(file, callback) {
            attempts.push(file.extension);
            callback(new Error("Try the next parser"));
          },
        },
      },
    });
    // Unknown extensions try every parser, including this one.
    expect(attempts).to.have.same.members([".md", ".html", ".css", ".png", ".foo", ""]);
    expect(schema).to.deep.equal(dereferencedSchema.defaultParsers);
  });

  it("should normalize errors thrown by parsers", async () => {
    const err = await helper.rejection(
      $RefParser.dereference(baseUrl, {
        parse: {
          yaml: {
            order: 1,
            parse() {
              throw new Error("Woops");
            },
          },
        },
      }),
      ParserError,
    );
    expect(err.message).to.contain("Error parsing");
    expect(err.message).to.contain("parsers/parsers.yaml: Woops");
  });

  it.each([new Error("Custom parser failed"), "Custom parser failed"])(
    "should preserve custom parser failure details (%s)",
    async (cause) => {
      await expect(
        $RefParser.parse("memory://schema.json", {
          resolve: {
            file: false,
            http: false,
            memory: { canRead: true, read: "ignored" },
          },
          parse: {
            json: {
              parse() {
                throw cause;
              },
            },
            yaml: false,
          },
        }),
      ).rejects.toMatchObject({
        name: "ParserError",
        code: "EPARSER",
        message: "Error parsing memory://schema.json: Custom parser failed",
        source: "memory://schema.json",
        cause,
      });
    },
  );

  it("should throw a grouped error if no parser can be matched and continueOnError is true", async () => {
    const parser = new $RefParser();

    const err = await helper.rejection(
      parser.dereference(baseUrl, {
        parse: {
          yaml: false,
          json: false,
          text: false,
          binary: false,
        },
        continueOnError: true,
      }),
      JSONParserErrorGroup,
    );
    expect(err.errors.length).to.equal(1);
    expect(err.errors).to.containSubset([
      {
        name: UnmatchedParserError.name,
        message: (message: string) => message.startsWith("Could not find parser for"),
        path: [],
        source: (message: string) =>
          message.endsWith("specs/parsers/parsers.yaml") || message.startsWith("http://localhost"),
      },
    ]);
  });
});
