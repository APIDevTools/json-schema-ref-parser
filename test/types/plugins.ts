import type { ParserOptions, Plugin, ResolverOptions } from "../../lib/index.js";
import type { JSONSchema7 } from "json-schema";

interface Document {
  title: string;
}

const resolver: ResolverOptions<Document, string> = {
  canRead: true,
  read(file, callback) {
    callback(null, file.url);
    callback(new Error("missing"));
    // @ts-expect-error Successful resolution must provide contents for the parser.
    callback(null);
    // @ts-expect-error This resolver returns strings.
    callback(null, {});
  },
};

const parser: Plugin<Document, Document> = {
  parse(file, callback) {
    callback(null, { title: file.url });
    // @ts-expect-error The parsed value must have the declared result shape.
    callback(null, { title: 123 });
  },
};

const conditional: JSONSchema7 = { if: { type: "string" }, then: { maxLength: 20 } };
const options: ParserOptions<Document> = {
  resolve: { resolver, conditional: { read: async () => conditional } },
  parse: { parser },
};
void options;

const invalidResolver: ResolverOptions<Document, string> = {
  canRead: true,
  // @ts-expect-error The promised resolver output must be a string.
  read: async () => 42,
};
const invalidParser: Plugin<Document, Document> = {
  // @ts-expect-error The parser must return a document when it returns synchronously.
  parse: () => 42,
};
void invalidResolver;
void invalidParser;

const invalidDefaultResolver: ResolverOptions = {
  canRead: true,
  // @ts-expect-error A promise cannot disguise a non-document result as an object.
  read: async () => 42,
};
void invalidDefaultResolver;
