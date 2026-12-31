import type {
  JSONSchema4,
  JSONSchema4Type,
  JSONSchema6,
  JSONSchema6Type,
  JSONSchema7,
  JSONSchema7Type,
} from "json-schema";
import type { Callback } from "../util/maybe.js";
import type $Refs from "../refs.js";
import type { ParserOptions } from "../options.js";

export type JSONSchema = JSONSchema4 | JSONSchema6 | JSONSchema7;
/** The JSON values that can be assigned through a pointer. */
export type JSONValue = JSONSchema4Type | JSONSchema6Type | JSONSchema7Type;
/** A root pointer can target a scalar, including values returned by custom parsers. */
export type Scalar = string | number | bigint | boolean | symbol | null | undefined;
export type ResolvedSchema<S extends object> = S | Scalar;
export type SchemaCallback<S extends object = JSONSchema> = Callback<S | boolean | null>;
export type ResolvedSchemaCallback<S extends object = JSONSchema> = Callback<ResolvedSchema<S>>;
export type $RefsCallback<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> = Callback<
  $Refs<S, O>
>;

/** HTTP(S) download settings for the built-in resolver. */
export interface HTTPResolverOptions<S extends object = JSONSchema> extends Partial<ResolverOptions<S>> {
  /** Additional request headers. */
  headers?: RequestInit["headers"] | null;
  /** Milliseconds per request, including the response body. Defaults to 60,000. Zero disables the timer. */
  timeout?: number;
  /** Maximum redirects per file. Defaults to five. Zero rejects redirects. */
  redirects?: number;
  /** Use `credentials: "include"` when downloading with fetch. */
  withCredentials?: boolean;
  /** Check URLs and block internal destinations by default. */
  safeUrlResolver?: boolean;
  /** Maximum bytes per download, including decompressed data. Defaults to 50 MiB.
   * In Node.js, safeUrlResolver also limits the encoded body and intermediate decoding stages.
   */
  maxContentLength?: number;
}

// Promises are objects too. Keep them out of the synchronous return type so
// an async resolver has to produce valid contents. JSON Schema allows a
// non-callable `then` keyword in conditional schemas.
type ResolverData = string | Record<string, unknown> | (object & { then?: JSONSchema7["then"] });

/** A successful callback supplies the same value as a synchronous or promised result. */
export type PluginCallback<T> = (...args: [error: Error, data?: T | null] | [error: null, data: T]) => void;

export type PluginMethod<S extends object, F extends FileInfo, T> =
  | ((file: F, callback: PluginCallback<T>, $refs: $Refs<S>) => T | PromiseLike<T> | void)
  | (T & (string | number | Buffer | Record<string, unknown> | readonly unknown[]));

/** Read a document synchronously, by promise, or via an error-first callback. */
export interface ResolverOptions<S extends object = JSONSchema, Data extends string | object = ResolverData> {
  name?: string;
  /** Matching resolvers run in ascending order until one succeeds. Unordered resolvers run last. */
  order?: number;
  /** Match all or none, a URL pattern, a lowercase extension, a list of extensions or a predicate. */
  canRead: boolean | RegExp | string | string[] | ((file: FileInfo) => boolean);
  /** Supply a string, buffer or object to the parser. */
  read: PluginMethod<S, FileInfo, Data>;
}

/** Convert the resolver's output to a value. */
export interface Plugin<S extends object = JSONSchema, Result = unknown> {
  name?: string;
  /** Lower numbers run first. If no parser matches, all enabled parsers are tried in order. */
  order?: number;
  /** Allow empty results. All built-in parsers default to true. */
  allowEmpty?: boolean;
  /** Allow a leading byte order mark in JSON. Defaults to true. */
  allowBOM?: boolean;
  /** Text encoding for binary input. Defaults to UTF-8. */
  encoding?: BufferEncoding;
  /** Match all or none, a URL pattern, a lowercase extension, a list of extensions or a predicate. */
  canParse?: boolean | RegExp | string | string[] | ((file: ResolvedFileInfo) => boolean);
  /** Return a value or promise, or invoke the error-first callback. */
  parse: PluginMethod<S, ResolvedFileInfo, Result>;
}

/** Metadata shared by resolver and parser plugins. */
export interface FileInfo {
  /** Resolved file path or URL without the fragment. */
  url: string;
  /** Original external `$ref` without the fragment. Absent for the root document. */
  reference?: string;
  /** Base URI used to resolve `reference`. May include the referring occurrence's JSON Pointer. */
  baseUrl?: string;
  /** URL fragment including the leading #, or an empty string if absent. */
  hash: string;
  /** Lowercase extension with its leading dot, excluding the query and fragment. */
  extension: string;
  /** Raw contents supplied by the resolver. */
  data?: string | object;
}

/** Parser plugins always receive the resolved contents. */
export interface ResolvedFileInfo extends FileInfo {
  data: string | object;
}
