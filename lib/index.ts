import $Refs from "./refs.js";
import _parse, { registerDocument } from "./parse.js";
import normalizeArgs, {
  getCallback,
  copyInput,
  type NormalizedArguments,
  type OperationArguments,
  type InputArguments,
  type CallbackArguments,
  type ContinueOnErrorArguments,
} from "./normalize-args.js";
import resolveExternal from "./resolve-external.js";
import _bundle from "./bundle.js";
import _dereference from "./dereference.js";
import * as url from "./util/url.js";
import FileResolver from "./resolvers/file.js";
import HTTPResolver from "./resolvers/http.js";
import {
  JSONParserError,
  InvalidPointerError,
  MissingPointerError,
  ResolverError,
  ParserError,
  UnmatchedParserError,
  UnmatchedResolverError,
  isHandledError,
  isRecoverableError,
  TimeoutError,
  JSONParserErrorGroup,
} from "./util/errors.js";
import { isObject, isBuffer, schemaObject } from "./util/object.js";
import maybe, { type Callback } from "./util/maybe.js";
import { type ExcludedPathMatcher, type ParserOptions, getJsonSchemaRefParserDefaultOptions } from "./options.js";
import type {
  $RefsCallback,
  JSONSchema,
  SchemaCallback,
  ResolvedSchema,
  ResolvedSchemaCallback,
  FileInfo,
  ResolvedFileInfo,
  Plugin,
  ResolverOptions,
  HTTPResolverOptions,
} from "./types/index.js";
import { isUnsafeUrl } from "./util/url.js";

export type RefParserSchema = string | JSONSchema | boolean;

// A root pointer may replace an object with a scalar. In that case options
// still describe the document being read, not the referenced scalar.
type ResultOptions<T> = ParserOptions<T extends object ? T : JSONSchema>;

/** Parses schemas and keeps the documents and references from the last operation. */
export class $RefParser<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  /** The result of the last operation, or null before a schema is loaded. */
  public schema: ResolvedSchema<S> = null;

  /** The resolved references, including the root document. */
  $refs = new $Refs<S, O>();

  /** Read a single schema without following its references. An explicit path supplies the base URI for an object. */
  public parse(...args: InputArguments<O, boolean>): Promise<boolean>;
  public parse(...args: CallbackArguments<O, SchemaCallback<S>>): Promise<void>;
  public parse(...args: ContinueOnErrorArguments<O>): Promise<S | boolean | null>;
  public parse(schema: unknown, options?: O): Promise<S>;
  public parse(path: string, schema: unknown, options: O): Promise<S>;
  public parse(...args: OperationArguments<O, SchemaCallback<S>>): Promise<S | boolean | null | void>;
  parse(...input: OperationArguments<O, SchemaCallback<S>>) {
    return run(this, input, parseSchema);
  }

  public static parse<O extends ParserOptions = ParserOptions>(...args: InputArguments<O, boolean>): Promise<boolean>;
  public static parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: CallbackArguments<O, SchemaCallback<S>, S | string>
  ): Promise<void>;
  public static parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: ContinueOnErrorArguments<O>
  ): Promise<S | boolean | null>;
  public static parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: InputArguments<O, S | string>
  ): Promise<S>;
  public static parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: CallbackArguments<O, SchemaCallback<S>>
  ): Promise<void>;
  public static parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: InputArguments<O>
  ): Promise<S>;
  static parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: OperationArguments<O, SchemaCallback<S>>
  ): Promise<S | boolean | null | void> {
    return new $RefParser<S, O>().parse(...args);
  }

  /** Load all referenced documents and return the registry without replacing pointers. */
  public resolve(...args: CallbackArguments<O, $RefsCallback<S, O>>): Promise<void>;
  public resolve(schema: unknown, options?: O): Promise<$Refs<S, O>>;
  public resolve(path: string, schema: unknown, options: O): Promise<$Refs<S, O>>;
  public resolve(...args: OperationArguments<O, $RefsCallback<S, O>>): Promise<$Refs<S, O> | void>;
  resolve(...input: OperationArguments<O, $RefsCallback<S, O>>) {
    return run(this, input, resolveSchema);
  }

  /** Load all referenced documents and return the registry without replacing pointers. */
  public static resolve<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: CallbackArguments<O, $RefsCallback<S, O>>
  ): Promise<void>;
  public static resolve<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: InputArguments<O>
  ): Promise<$Refs<S, O>>;
  static resolve<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: OperationArguments<O, $RefsCallback<S, O>>
  ): Promise<$Refs<S, O> | void> {
    return new $RefParser<S, O>().resolve(...args);
  }

  /** Embed external resources in one document, retaining internal references. */
  public static bundle<O extends ParserOptions = ParserOptions>(...args: InputArguments<O, boolean>): Promise<boolean>;
  public static bundle<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: CallbackArguments<O, ResolvedSchemaCallback<S>>
  ): Promise<void>;
  public static bundle<O extends ParserOptions = ParserOptions>(
    ...args: InputArguments<O, { $ref: string; [key: string]: unknown }>
  ): Promise<ResolvedSchema<JSONSchema>>;
  public static bundle<Result = JSONSchema, O extends ResultOptions<Result> = ResultOptions<Result>>(
    ...args: InputArguments<O>
  ): Promise<Result>;
  static bundle<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: OperationArguments<O, ResolvedSchemaCallback<S>>
  ): Promise<ResolvedSchema<S> | void> {
    return new $RefParser<S, O>().bundle(...args);
  }

  /** Embed external resources in one document, retaining internal references. */
  public bundle(...args: InputArguments<O, boolean>): Promise<boolean>;
  public bundle(...args: CallbackArguments<O, ResolvedSchemaCallback<S>>): Promise<void>;
  public bundle<Result extends ResolvedSchema<S> = S>(...args: InputArguments<O>): Promise<NoInfer<Result>>;
  public bundle(...args: OperationArguments<O, ResolvedSchemaCallback<S>>): Promise<ResolvedSchema<S> | void>;
  bundle(...input: OperationArguments<O, ResolvedSchemaCallback<S>>) {
    return run<S, O, ResolvedSchema<S>>(this, input, (parser, args, start) => transform(parser, args, start, _bundle));
  }

  /** Replace references with their values. Shared targets keep their identity and may form cycles. */
  public static dereference<O extends ParserOptions = ParserOptions>(
    ...args: InputArguments<O, boolean>
  ): Promise<boolean>;
  public static dereference<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: CallbackArguments<O, ResolvedSchemaCallback<S>>
  ): Promise<void>;
  public static dereference<O extends ParserOptions = ParserOptions>(
    ...args: InputArguments<O, { $ref: string; [key: string]: unknown }>
  ): Promise<ResolvedSchema<JSONSchema>>;
  public static dereference<Result = JSONSchema, O extends ResultOptions<Result> = ResultOptions<Result>>(
    ...args: InputArguments<O>
  ): Promise<Result>;
  static dereference<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    ...args: OperationArguments<O, ResolvedSchemaCallback<S>>
  ): Promise<ResolvedSchema<S> | void> {
    return new $RefParser<S, O>().dereference(...args);
  }

  /** Replace references with their values. Shared targets keep their identity and may form cycles. */
  public dereference(...args: InputArguments<O, boolean>): Promise<boolean>;
  public dereference(...args: CallbackArguments<O, ResolvedSchemaCallback<S>>): Promise<void>;
  public dereference<Result extends ResolvedSchema<S> = S>(...args: InputArguments<O>): Promise<NoInfer<Result>>;
  public dereference(...args: OperationArguments<O, ResolvedSchemaCallback<S>>): Promise<ResolvedSchema<S> | void>;
  dereference(...input: OperationArguments<O, ResolvedSchemaCallback<S>>) {
    return run<S, O, ResolvedSchema<S>>(this, input, (parser, args, start) =>
      transform(parser, args, start, _dereference),
    );
  }
}
export default $RefParser;

type SchemaInput<S extends object> = Pick<NormalizedArguments<S>, "path" | "schema" | "options">;

// Normalize options once, including for operations that need all three stages.
// Start the deadline before reading caller-supplied options or cloning the input.
async function run<S extends object, O extends ParserOptions<S>, T>(
  parser: $RefParser<S, O>,
  input: OperationArguments<O, Callback<T>>,
  operation: (parser: $RefParser<S, O>, args: SchemaInput<S>, start: number) => Promise<T>,
): Promise<T | void> {
  try {
    const start = Date.now();
    const args = normalizeArgs<S, O, T, unknown>(input, false);
    const result = await operation(parser, args, start);
    return args.callback ? maybe(args.callback, Promise.resolve(result)) : result;
  } catch (error) {
    // Even normalization failures must reach the caller's callback.
    return maybe(getCallback<T, O>(input), Promise.reject(error));
  }
}

async function parseSchema<S extends object>(
  parser: $RefParser<S>,
  { path, schema, options }: SchemaInput<S>,
  start: number,
): Promise<S | boolean | null> {
  if (!path && (schema === undefined || schema === null)) {
    throw new Error(`Expected a file path, URL, or object. Got ${schema}`);
  }
  schema = copyInput(schema, options.mutateInputSchema);
  parser.schema = null;
  const refs = new $Refs<S>(options, start);
  parser.$refs = refs;
  try {
    refs._limits.check();
    const hasRetrievalPath = Boolean(path);
    const file = url.isFileSystemPath(path);
    path = url.resolve(url.cwd(), file ? url.fromFileSystemPath(path) : path);

    let result: unknown;
    if (isObject(schema) || typeof schema === "boolean") {
      const root = refs._add(path);
      root.pathType = file ? "file" : "http";
      registerDocument(root, schema, options, hasRetrievalPath);
      result = schema;
    } else {
      result = await _parse(path, refs, options);
    }
    refs._limits.check();
    if (typeof result === "boolean" || (isObject(result) && !isBuffer(result))) {
      parser.schema = typeof result === "boolean" ? result : schemaObject<S>(result);
    } else if (!options.continueOnError) {
      throw new SyntaxError(`"${refs._getRoot().path || result}" is not a valid JSON Schema`);
    }
  } catch (error) {
    if (!options.continueOnError || !isRecoverableError(error)) {
      throw error;
    }
    refs._root$Ref?.addError(error);
  }
  return parser.schema;
}

async function resolveSchema<S extends object, O extends ParserOptions<S>>(
  parser: $RefParser<S, O>,
  args: SchemaInput<S>,
  start: number,
) {
  // Subclasses may override either public loading method.
  if (parser.parse === $RefParser.prototype.parse) {
    await parseSchema<S>(parser, args, start);
  } else {
    await delegate<S>(parser, "parse", args);
  }
  await resolveExternal<S>(parser, args.options);
  finalize(parser);
  return parser.$refs;
}

async function transform<S extends object>(
  parser: $RefParser<S>,
  args: SchemaInput<S>,
  start: number,
  apply: (parser: $RefParser<S>, options: ParserOptions<S>, limits: $Refs<S>["_limits"]) => void,
) {
  if (parser.resolve === $RefParser.prototype.resolve) {
    await resolveSchema(parser, args, start);
  } else {
    await delegate(parser, "resolve", args);
  }
  apply(parser, args.options, parser.$refs._limits);
  finalize(parser);
  return parser.schema;
}

function delegate<S extends object>(
  parser: $RefParser<S>,
  method: "parse" | "resolve",
  { path, schema, options }: SchemaInput<S>,
) {
  return parser[method](path, schema, options);
}

function finalize<S extends object, O extends ParserOptions<S>>(parser: $RefParser<S, O>) {
  parser.$refs._limits.check();
  if (JSONParserErrorGroup.getParserErrors(parser).length) {
    throw new JSONParserErrorGroup(parser);
  }
}

export const parse = $RefParser.parse;
export const resolve = $RefParser.resolve;
export const bundle = $RefParser.bundle;
export const dereference = $RefParser.dereference;

export {
  UnmatchedResolverError,
  JSONParserError,
  JSONSchema,
  InvalidPointerError,
  MissingPointerError,
  ResolverError,
  ParserError,
  UnmatchedParserError,
  ParserOptions,
  ExcludedPathMatcher,
  $RefsCallback,
  isHandledError,
  TimeoutError,
  JSONParserErrorGroup,
  SchemaCallback,
  ResolvedSchema,
  ResolvedSchemaCallback,
  FileInfo,
  ResolvedFileInfo,
  Plugin,
  ResolverOptions,
  HTTPResolverOptions,
  _dereference as dereferenceInternal,
  normalizeArgs as jsonSchemaParserNormalizeArgs,
  getJsonSchemaRefParserDefaultOptions,
  $Refs,
  isUnsafeUrl,
  FileResolver,
  HTTPResolver,
};
