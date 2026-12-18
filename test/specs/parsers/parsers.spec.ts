import { assert, describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import helper from "../../utils/helper.js";
import path from "../../utils/path.js";
import parsedSchema from "./parsed.js";
import dereferencedSchema from "./dereferenced.js";
import { JSONParserErrorGroup, ParserError, UnmatchedParserError } from "../../../lib/util/errors.js";
import type { ParserOptions } from "../../../lib/options";

interface FileSchema {
  definitions: Record<keyof typeof parsedSchema.schema.definitions, string | Buffer | undefined>;
}

function normalizeBuffers(schema: FileSchema) {
  const entries = Object.entries(schema.definitions).map(
    ([name, value]) => [name, helper.convertNodeBuffersToPOJOs(value)] as const,
  );
  return { ...schema, definitions: Object.fromEntries(entries) };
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
    expect(normalizeBuffers(schema)).to.deep.equal(dereferencedSchema.defaultParsers);
    // The "circular" flag should NOT be set
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should bundle successfully", async () => {
    const schema = await $RefParser.bundle<FileSchema>(baseUrl);
    expect(normalizeBuffers(schema)).to.deep.equal(dereferencedSchema.defaultParsers);
  });

  it('should parse text as binary if "parse.text" is disabled', async () => {
    const opts = {
      parse: {
        // Disable the text parser
        text: false,
        // Parse all non-YAML files as binary
        binary: {
          canParse(file) {
            return file.url.substr(-5) !== ".yaml";
          },
        },
      },
    } satisfies ParserOptions<FileSchema>;
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, opts);
    expect(normalizeBuffers(schema)).to.deep.equal(dereferencedSchema.binaryParser);
  });

  it("should throw an error if no parser can be matched", async () => {
    try {
      await $RefParser.dereference(baseUrl, {
        parse: {
          yaml: false,
          json: false,
          text: false,
          binary: false,
        },
      });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, SyntaxError);
      expect(err.message).to.contain("Unable to parse ");
      expect(err.message).to.contain("parsers/parsers.yaml");
    }
  });

  it("should throw an error if no parser returned a result", async () => {
    try {
      await $RefParser.dereference(baseUrl, {
        parse: {
          yaml: {
            canParse: true,
            parse() {
              return;
            },
          },
          json: false,
          text: false,
          binary: false,
        },
      });
      helper.shouldNotGetCalled();
    } catch (err) {
      // would time out otherwise
      assert.instanceOf(err, ParserError);
      expect(err.message).to.contain("No promise has been returned or callback has been called.");
    }
  });

  it('should throw an error if "parse.text" and "parse.binary" are disabled', async () => {
    try {
      await $RefParser.dereference(baseUrl, {
        parse: { text: false, binary: false },
      });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, ParserError);
      expect(err.message).to.contain("Error parsing ");
    }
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

  it("should use a custom parser that returns a value", async () => {
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, {
      parse: {
        // A custom parser that returns the contents of ".foo" files, in reverse
        reverseFooParser: {
          canParse(file) {
            return file.url.substr(-4) === ".foo";
          },
          parse(file) {
            return file.data.toString().split("").reverse().join("");
          },
        },
      },
    });
    expect(normalizeBuffers(schema)).to.deep.equal(dereferencedSchema.customParser);
  });

  it("should use a custom parser that calls a callback", async () => {
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, {
      parse: {
        // A custom parser that returns the contents of ".foo" files, in reverse
        reverseFooParser: {
          canParse: /\.FOO$/i,
          parse(file, callback) {
            const reversed = file.data.toString().split("").reverse().join("");
            callback(null, reversed);
          },
        },
      },
    });
    expect(normalizeBuffers(schema)).to.deep.equal(dereferencedSchema.customParser);
  });

  it("should use a custom parser that returns a promise", async () => {
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, {
      parse: {
        // A custom parser that returns the contents of ".foo" files, in reverse
        reverseFooParser: {
          canParse: [".foo"],
          async parse(file) {
            const reversed = await new Promise<string>((resolve) => {
              resolve(file.data.toString().split("").reverse().join(""));
            });
            return reversed;
          },
        },
      },
    });
    expect(normalizeBuffers(schema)).to.deep.equal(dereferencedSchema.customParser);
  });

  it("should continue parsing if a custom parser fails", async () => {
    const schema = await $RefParser.dereference<FileSchema>(baseUrl, {
      parse: {
        // A custom parser that always fails,
        // so the built-in parsers will be used as a fallback
        badParser: {
          order: 1,
          canParse: /\.(md|html|css|png)$/i,
          parse(_file, callback) {
            callback(new Error("BOMB!!!"));
          },
        },
      },
    });
    expect(normalizeBuffers(schema)).to.deep.equal(dereferencedSchema.defaultParsers);
  });

  it("should normalize errors thrown by parsers", async () => {
    try {
      await $RefParser.dereference(baseUrl, {
        parse: {
          // A custom parser that always fails,
          // so the built-in parsers will be used as a fallback
          yaml: {
            order: 1,
            parse() {
              throw new Error("Woops");
            },
          },
        },
      });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, ParserError);
      expect(err.message).to.contain("Error parsing");
      expect(err.message).to.contain("arsers/parsers.yaml: Woops");
    }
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
    try {
      const parser = new $RefParser();

      await parser.dereference(baseUrl, {
        parse: {
          yaml: false,
          json: false,
          text: false,
          binary: false,
        },
        continueOnError: true,
      });
      helper.shouldNotGetCalled();
    } catch (err) {
      assert.instanceOf(err, JSONParserErrorGroup);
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
    }
  });
});
