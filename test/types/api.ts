import { expectTypeOf } from "vitest";
import $RefParser, {
  type $Refs,
  type $RefsCallback,
  type FileInfo,
  type ParserOptions,
  type ResolvedFileInfo,
  type ResolvedSchema,
  type JSONSchema,
  type SchemaCallback,
  FileResolver,
  HTTPResolver,
  jsonSchemaParserNormalizeArgs,
} from "../../lib/index.js";

const input = { title: "Example", count: 1 };
type Document = typeof input;
const parser = new $RefParser<Document>();

expectTypeOf($RefParser.parse(input)).toEqualTypeOf<Promise<Document>>();
expectTypeOf($RefParser.parse("example.json", input, {})).toEqualTypeOf<Promise<Document>>();
expectTypeOf($RefParser.bundle<Document>("example.json")).toEqualTypeOf<Promise<Document>>();
expectTypeOf($RefParser.dereference(false)).toEqualTypeOf<Promise<boolean>>();
expectTypeOf(parser.bundle("example.json", true, {})).toEqualTypeOf<Promise<boolean>>();
expectTypeOf(parser.resolve(input)).toEqualTypeOf<Promise<$Refs<Document>>>();
expectTypeOf(parser.$refs.get("#/title")).toBeUnknown();
expectTypeOf(parser.parse("example.json", { continueOnError: true })).toEqualTypeOf<
  Promise<Document | boolean | null>
>();
expectTypeOf($RefParser.parse("example.json", { continueOnError: true })).toEqualTypeOf<
  Promise<JSONSchema | boolean | null>
>();
const rootPointer = { $ref: "#/count", count: 1 };
expectTypeOf($RefParser.dereference(rootPointer)).toEqualTypeOf<Promise<ResolvedSchema<JSONSchema>>>();
expectTypeOf($RefParser.dereference<number>(rootPointer)).toEqualTypeOf<Promise<number>>();
expectTypeOf(parser.dereference<number>(rootPointer)).toEqualTypeOf<Promise<number>>();
expectTypeOf($RefParser.bundle<number>({ $ref: "count.json#/count" })).toEqualTypeOf<Promise<number>>();
expectTypeOf(parser.$refs.values()).toEqualTypeOf<Record<string, unknown>>();
expectTypeOf(parser.$refs._resolve("#", "")?.value).toBeUnknown();
expectTypeOf(jsonSchemaParserNormalizeArgs<Document>([input]).callback).toEqualTypeOf<
  SchemaCallback<Document> | undefined
>();

expectTypeOf<SchemaCallback<Document>>().returns.toBeVoid();
expectTypeOf<$RefsCallback<Document>>().returns.toBeVoid();
const parsed = $RefParser.parse(input, (error, schema) => {
  expectTypeOf(error).toEqualTypeOf<Error | null>();
  expectTypeOf(schema).toEqualTypeOf<Document | boolean | null | undefined>();
});
expectTypeOf(parsed).toEqualTypeOf<Promise<void>>();

const resolved = parser.resolve("example.json", input, {}, (error, refs) => {
  expectTypeOf(error).toEqualTypeOf<Error | null>();
  expectTypeOf(refs).toEqualTypeOf<$Refs<Document> | undefined>();
});
expectTypeOf(resolved).toEqualTypeOf<Promise<void>>();

const options: ParserOptions<Document> = {
  resolve: {
    memory: {
      read(file, callback, refs) {
        expectTypeOf(file).toEqualTypeOf<FileInfo>();
        expectTypeOf(refs).toEqualTypeOf<$Refs<Document>>();
        expectTypeOf(callback).returns.toBeVoid();
        callback(null, input);
      },
    },
  },
  parse: {
    custom: {
      parse(file, callback, refs) {
        expectTypeOf(refs).toEqualTypeOf<$Refs<Document>>();
        expectTypeOf(file).toEqualTypeOf<ResolvedFileInfo>();
        expectTypeOf(callback).returns.toBeVoid();
        callback(null, { result: file.data });
      },
    },
  },
  dereference: {
    onDereference(path, value, parent, key) {
      expectTypeOf(parent).toEqualTypeOf<Record<string, unknown>>();
      expectTypeOf(key).toBeString();
      expectTypeOf(path).toBeString();
      expectTypeOf(value).toBeUnknown();
    },
  },
};
expectTypeOf(parser.dereference(input, options)).toEqualTypeOf<Promise<Document>>();
expectTypeOf(FileResolver.read).returns.toEqualTypeOf<Promise<Buffer>>();
expectTypeOf(HTTPResolver.read).returns.toEqualTypeOf<Promise<Buffer>>();

const invalidPlugins: ParserOptions = {
  resolve: {
    // @ts-expect-error Resolver contents must be text or an object.
    numeric: { read: 42 },
    // @ts-expect-error A resolver takes file information as its first parameter.
    custom: { read: (file: number) => String(file) },
  },
  parse: {
    // @ts-expect-error A static parser result cannot be mistaken for an invalid function.
    custom: { parse: (file: number) => file },
  },
};
void invalidPlugins;

const byPath = $RefParser.resolve("example.json", (error, refs) => {
  expectTypeOf(error).toEqualTypeOf<Error | null>();
  expectTypeOf(refs).toEqualTypeOf<$Refs | undefined>();
});
expectTypeOf(byPath).toEqualTypeOf<Promise<void>>();

const byPathWithOptions = $RefParser.dereference<Document>("example.json", options, (error, schema) => {
  expectTypeOf(error).toEqualTypeOf<Error | null>();
  expectTypeOf(schema).toEqualTypeOf<ResolvedSchema<Document>>();
});
expectTypeOf(byPathWithOptions).toEqualTypeOf<Promise<void>>();
