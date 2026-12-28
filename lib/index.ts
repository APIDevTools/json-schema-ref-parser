import $Refs from "./refs.js";
import _parse from "./parse.js";
import normalizeArgs, {
  getCallback,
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
import { schemaObject } from "./util/object.js";
import maybe, { type Callback } from "./util/maybe.js";
import { getSchemaIdMode, registerSchemaResources, usesDynamicIdScope } from "./util/schema-resources.js";
import type { ExcludedPathMatcher, ParserOptions } from "./options.js";
import { getJsonSchemaRefParserDefaultOptions } from "./options.js";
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

/**
 * This class parses a JSON schema, builds a map of its JSON references and their resolved values,
 * and provides methods for traversing, manipulating, and dereferencing those references.
 *
 * @class
 */
export class $RefParser<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  /**
   * The parsed (and possibly dereferenced) JSON schema object
   *
   * @type {object}
   * @readonly
   */
  public schema: ResolvedSchema<S> = null;

  /**
   * The resolved JSON references
   *
   * @type {$Refs}
   * @readonly
   */
  $refs = new $Refs<S, O>();

  /**
   * Parses the given JSON schema.
   * This method does not resolve any JSON references.
   * It just reads a single file in JSON or YAML format, and parse it as a JavaScript object.
   *
   * @param [path] - The file path or URL of the JSON schema
   * @param [schema] - A JSON schema object. This object will be used instead of reading from `path`.
   * @param [options] - Options that determine how the schema is parsed
   * @param [callback] - An error-first callback. The second parameter is the parsed JSON schema object.
   * @returns - The returned promise resolves with the parsed JSON schema object.
   */
  public parse(...args: InputArguments<O, boolean>): Promise<boolean>;
  public parse(...args: CallbackArguments<O, SchemaCallback<S>>): Promise<void>;
  public parse(...args: ContinueOnErrorArguments<O>): Promise<S | boolean | null>;
  public parse(schema: unknown, options?: O): Promise<S>;
  public parse(path: string, schema: unknown, options: O): Promise<S>;
  public parse(...args: OperationArguments<O, SchemaCallback<S>>): Promise<S | boolean | null | void>;
  async parse(...input: OperationArguments<O, SchemaCallback<S>>): Promise<S | boolean | null | void> {
    const start = Date.now();
    let args: NormalizedArguments<S>;
    try {
      args = normalizeArgs<S, O, S | boolean | null, unknown>(input);
    } catch (err) {
      return rejectNormalizationError<S | boolean | null, O>(input, err);
    }
    let promise: Promise<unknown>;

    const hasSchema = args.schema !== undefined && args.schema !== null;
    if (!args.path && !hasSchema) {
      const err = new Error(`Expected a file path, URL, or object. Got ${args.path || args.schema}`);
      return maybe(args.callback, Promise.reject(err));
    }

    // Reset everything
    this.schema = null;
    this.$refs = new $Refs(args.options, start);

    try {
      this.$refs._limits.check();
      // If the path is a filesystem path, then convert it to a URL.
      // NOTE: According to the JSON Reference spec, these should already be URLs,
      // but, in practice, many people use local filesystem paths instead.
      // So we're being generous here and doing the conversion automatically.
      // This is not intended to be a 100% bulletproof solution.
      // If it doesn't work for your use-case, then use a URL instead.
      const hasRetrievalPath = Boolean(args.path);
      let pathType = "http";
      if (url.isFileSystemPath(args.path)) {
        args.path = url.fromFileSystemPath(args.path);
        pathType = "file";
      }

      // Resolve the absolute path of the schema
      args.path = url.resolve(url.cwd(), args.path);

      if (hasSchema && (typeof args.schema === "object" || typeof args.schema === "boolean")) {
        // A schema object was passed-in.
        // So immediately add a new $Ref with the schema object as its value
        const $ref = this.$refs._add(args.path);
        $ref.value = args.schema;
        $ref.pathType = pathType;
        $ref.dynamicIdScope = usesDynamicIdScope($ref.value);
        $ref.legacyIdScope = getSchemaIdMode($ref.value);
        registerSchemaResources(
          this.$refs,
          $ref.path,
          $ref.value,
          $ref.pathType,
          $ref.dynamicIdScope,
          args.options.trustedSchemaIds,
          hasRetrievalPath,
        );
        promise = Promise.resolve(args.schema);
      } else {
        // Parse the schema file/url
        promise = _parse<S>(args.path, this.$refs, args.options);
      }

      const result = await promise;
      this.$refs._limits.check();

      if (typeof result === "boolean" || (result !== null && typeof result === "object" && !isBuffer(result))) {
        this.schema = typeof result === "boolean" ? result : schemaObject<S>(result);
        return maybe(args.callback, Promise.resolve(this.schema));
      } else if (args.options.continueOnError) {
        return maybe(args.callback, Promise.resolve(null));
      } else {
        throw new SyntaxError(`"${this.$refs._getRoot().path || result}" is not a valid JSON Schema`);
      }
    } catch (err) {
      if (!args.options.continueOnError || !isRecoverableError(err)) {
        return maybe(args.callback, Promise.reject(err));
      }

      if (this.$refs._$refs[url.stripHash(args.path)]) {
        this.$refs._$refs[url.stripHash(args.path)].addError(err);
      }

      return maybe(args.callback, Promise.resolve(null));
    }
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

  /**
   * *This method is used internally by other methods, such as `bundle` and `dereference`. You probably won't need to call this method yourself.*
   *
   * Resolves all JSON references (`$ref` pointers) in the given JSON Schema file. If it references any other files/URLs, then they will be downloaded and resolved as well. This method **does not** dereference anything. It simply gives you a `$Refs` object, which is a map of all the resolved references and their values.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#resolveschema-options-callback
   *
   * @param schema A JSON Schema object, or the file path or URL of a JSON Schema file. See the `parse` method for more info.
   * @param options (optional)
   * @param callback (optional) A callback that will receive a `$Refs` object
   */
  public resolve(...args: CallbackArguments<O, $RefsCallback<S, O>>): Promise<void>;
  public resolve(schema: unknown, options?: O): Promise<$Refs<S, O>>;
  public resolve(path: string, schema: unknown, options: O): Promise<$Refs<S, O>>;
  public resolve(...args: OperationArguments<O, $RefsCallback<S, O>>): Promise<$Refs<S, O> | void>;
  async resolve(...input: OperationArguments<O, $RefsCallback<S, O>>): Promise<$Refs<S, O> | void> {
    let args: NormalizedArguments<S, $Refs<S, O>>;
    try {
      args = normalizeArgs<S, O, $Refs<S, O>, unknown>(input, false);
    } catch (err) {
      return rejectNormalizationError<$Refs<S, O>, O>(input, err);
    }

    try {
      await loadSchema<S>(this, "parse", args);
      await resolveExternal<S>(this, args.options);
      finalize(this);
      return maybe(args.callback, Promise.resolve(this.$refs));
    } catch (err) {
      return maybe(args.callback, Promise.reject(err));
    }
  }

  /**
   * *This method is used internally by other methods, such as `bundle` and `dereference`. You probably won't need to call this method yourself.*
   *
   * Resolves all JSON references (`$ref` pointers) in the given JSON Schema file. If it references any other files/URLs, then they will be downloaded and resolved as well. This method **does not** dereference anything. It simply gives you a `$Refs` object, which is a map of all the resolved references and their values.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#resolveschema-options-callback
   *
   * @param schema A JSON Schema object, or the file path or URL of a JSON Schema file. See the `parse` method for more info.
   * @param options (optional)
   * @param callback (optional) A callback that will receive a `$Refs` object
   */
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

  /**
   * Bundles all referenced files/URLs into a single schema that only has internal `$ref` pointers. This lets you split-up your schema however you want while you're building it, but easily combine all those files together when it's time to package or distribute the schema to other people. The resulting schema size will be small, since it will still contain internal JSON references rather than being fully-dereferenced.
   *
   * This also eliminates the risk of circular references, so the schema can be safely serialized using `JSON.stringify()`.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#bundleschema-options-callback
   *
   * @param schema A JSON Schema object, or the file path or URL of a JSON Schema file. See the `parse` method for more info.
   * @param options (optional)
   * @param callback (optional) A callback that will receive the bundled schema object
   */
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

  /**
   * Bundles all referenced files/URLs into a single schema that only has internal `$ref` pointers. This lets you split-up your schema however you want while you're building it, but easily combine all those files together when it's time to package or distribute the schema to other people. The resulting schema size will be small, since it will still contain internal JSON references rather than being fully-dereferenced.
   *
   * This also eliminates the risk of circular references, so the schema can be safely serialized using `JSON.stringify()`.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#bundleschema-options-callback
   *
   * @param schema A JSON Schema object, or the file path or URL of a JSON Schema file. See the `parse` method for more info.
   * @param options (optional)
   * @param callback (optional) A callback that will receive the bundled schema object
   */
  public bundle(...args: InputArguments<O, boolean>): Promise<boolean>;
  public bundle(...args: CallbackArguments<O, ResolvedSchemaCallback<S>>): Promise<void>;
  public bundle<Result extends ResolvedSchema<S> = S>(...args: InputArguments<O>): Promise<NoInfer<Result>>;
  public bundle(...args: OperationArguments<O, ResolvedSchemaCallback<S>>): Promise<ResolvedSchema<S> | void>;
  async bundle(...input: OperationArguments<O, ResolvedSchemaCallback<S>>): Promise<ResolvedSchema<S> | void> {
    let args: NormalizedArguments<S, ResolvedSchema<S>>;
    try {
      args = normalizeArgs<S, O, ResolvedSchema<S>, unknown>(input, false);
    } catch (err) {
      return rejectNormalizationError<ResolvedSchema<S>, O>(input, err);
    }
    try {
      await loadSchema<S>(this, "resolve", args);
      _bundle<S>(this, args.options);
      finalize(this);
      return maybe(args.callback, Promise.resolve(this.schema));
    } catch (err) {
      return maybe(args.callback, Promise.reject(err));
    }
  }

  /**
   * Dereferences all `$ref` pointers in the JSON Schema, replacing each reference with its resolved value. This results in a schema object that does not contain any `$ref` pointers. Instead, it's a normal JavaScript object tree that can easily be crawled and used just like any other JavaScript object. This is great for programmatic usage, especially when using tools that don't understand JSON references.
   *
   * The dereference method maintains object reference equality, meaning that all `$ref` pointers that point to the same object will be replaced with references to the same object. Again, this is great for programmatic usage, but it does introduce the risk of circular references, so be careful if you intend to serialize the schema using `JSON.stringify()`. Consider using the bundle method instead, which does not create circular references.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#dereferenceschema-options-callback
   *
   * @param schema A JSON Schema object, or the file path or URL of a JSON Schema file. See the `parse` method for more info.
   * @param options (optional)
   * @param callback (optional) A callback that will receive the dereferenced schema object
   */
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

  /**
   * Dereferences all `$ref` pointers in the JSON Schema, replacing each reference with its resolved value. This results in a schema object that does not contain any `$ref` pointers. Instead, it's a normal JavaScript object tree that can easily be crawled and used just like any other JavaScript object. This is great for programmatic usage, especially when using tools that don't understand JSON references.
   *
   * The dereference method maintains object reference equality, meaning that all `$ref` pointers that point to the same object will be replaced with references to the same object. Again, this is great for programmatic usage, but it does introduce the risk of circular references, so be careful if you intend to serialize the schema using `JSON.stringify()`. Consider using the bundle method instead, which does not create circular references.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#dereferenceschema-options-callback
   *
   * @param path
   * @param schema A JSON Schema object, or the file path or URL of a JSON Schema file. See the `parse` method for more info.
   * @param options (optional)
   * @param callback (optional) A callback that will receive the dereferenced schema object
   */
  public dereference(...args: InputArguments<O, boolean>): Promise<boolean>;
  public dereference(...args: CallbackArguments<O, ResolvedSchemaCallback<S>>): Promise<void>;
  public dereference<Result extends ResolvedSchema<S> = S>(...args: InputArguments<O>): Promise<NoInfer<Result>>;
  public dereference(...args: OperationArguments<O, ResolvedSchemaCallback<S>>): Promise<ResolvedSchema<S> | void>;
  async dereference(...input: OperationArguments<O, ResolvedSchemaCallback<S>>): Promise<ResolvedSchema<S> | void> {
    let args: NormalizedArguments<S, ResolvedSchema<S>>;
    try {
      args = normalizeArgs<S, O, ResolvedSchema<S>, unknown>(input, false);
    } catch (err) {
      return rejectNormalizationError<ResolvedSchema<S>, O>(input, err);
    }

    try {
      await loadSchema<S>(this, "resolve", args);
      _dereference<S>(this, args.options, this.$refs._limits);
      finalize(this);
      return maybe(args.callback, Promise.resolve(this.schema));
    } catch (err) {
      return maybe(args.callback, Promise.reject(err));
    }
  }
}
export default $RefParser;

// Delegate with normalized defaults. Only caller-supplied options have the
// more specific type O, which may require additional plugin settings.
function loadSchema<S extends object>(
  parser: $RefParser<S>,
  operation: "parse" | "resolve",
  { path, schema, options }: Pick<NormalizedArguments<S>, "path" | "schema" | "options">,
) {
  return parser[operation](path, schema, options);
}

function isBuffer(value: unknown): value is Buffer {
  return typeof Buffer !== "undefined" && Buffer.isBuffer(value);
}

function rejectNormalizationError<T, O>(args: OperationArguments<O, Callback<T>>, err: unknown): Promise<T> | void {
  return maybe(getCallback<T, O>(args), Promise.reject(err));
}

function finalize<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  parser: $RefParser<S, O>,
) {
  parser.$refs._limits.check();
  const errors = JSONParserErrorGroup.getParserErrors(parser);
  if (errors.length > 0) {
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
