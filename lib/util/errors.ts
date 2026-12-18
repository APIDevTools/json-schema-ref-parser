import { getHash, isFileSystemPath, stripHash, toFileSystemPath } from "./url.js";
import type $RefParser from "../index.js";
import type { ParserOptions } from "../index.js";
import type { JSONSchema } from "../index.js";
import type $Ref from "../ref.js";

export type JSONParserErrorType =
  | "EUNKNOWN"
  | "EPARSER"
  | "EUNMATCHEDPARSER"
  | "ETIMEOUT"
  | "ERESOLVER"
  | "EUNMATCHEDRESOLVER"
  | "EMISSINGPOINTER"
  | "EINVALIDPOINTER";
const nonJsonTypes = ["function", "symbol", "undefined"];
const protectedProps = ["constructor", "prototype", "__proto__"];
const objectPrototype = Object.prototype;

type SerializedError = Pick<Error, "name" | "message" | "stack" | "cause"> & Record<string, unknown>;

/**
 * Custom JSON serializer for Error objects.
 * Returns all built-in error properties, as well as extended properties.
 */
export function toJSON(this: Error): SerializedError {
  const pojo: SerializedError = { name: this.name, message: this.message };

  for (const key of getDeepKeys(this, ["name", "message"])) {
    if (typeof key === "string") {
      const value: unknown = Reflect.get(this, key);
      const type = typeof value;

      if (!nonJsonTypes.includes(type)) {
        pojo[key] = value;
      }
    }
  }

  return pojo;
}

/**
 * Returns own, inherited, enumerable, non-enumerable, string, and symbol keys of `obj`.
 * Does NOT return members of the base Object prototype, or the specified omitted keys.
 */
export function getDeepKeys(obj: object, omit: Array<string | symbol> = []): Set<string | symbol> {
  let keys: Array<string | symbol> = [];

  // Crawl the prototype chain, finding all the string and symbol keys
  let current: object | null = obj;
  while (current && current !== objectPrototype) {
    keys = keys.concat(Reflect.ownKeys(current));
    current = Reflect.getPrototypeOf(current);
  }

  // De-duplicate the list of keys
  const uniqueKeys = new Set(keys);

  // Remove any omitted keys
  for (const key of omit.concat(protectedProps)) {
    uniqueKeys.delete(key);
  }

  return uniqueKeys;
}
export class JSONParserError extends Error {
  public readonly name: string;
  public readonly message: string;
  public source: string | undefined;
  public path: Array<string | number> | null;
  public readonly code: JSONParserErrorType;
  public constructor(message: string, source?: string, options?: ErrorOptions) {
    super(undefined, options);

    this.code = "EUNKNOWN";
    this.name = "JSONParserError";
    this.message = message;
    this.source = source;
    this.path = null;
  }

  toJSON = toJSON.bind(this);

  get footprint() {
    return `${this.path}+${this.source}+${this.code}+${this.message}`;
  }
}

function formatSource(path: string) {
  if (isFileSystemPath(path)) {
    return toFileSystemPath(path);
  }

  // Keep URLs readable without changing separators or decoding reserved
  // characters such as %23 into fragment delimiters.
  try {
    return decodeURI(path);
  } catch {
    // A malformed escape must not mask the original parser errors.
    return path;
  }
}

export class JSONParserErrorGroup<
  S extends object = JSONSchema,
  O extends ParserOptions<S> = ParserOptions<S>,
> extends Error {
  files: $RefParser<S, O>;
  // External reference resolution may attach the location of the referring document.
  declare source?: string;
  declare path?: JSONParserError["path"];

  constructor(parser: $RefParser<S, O>) {
    super();

    this.files = parser;
    this.name = "JSONParserErrorGroup";
    const source = formatSource(parser.$refs._getRoot().path);
    this.message = `${this.errors.length} error${this.errors.length > 1 ? "s" : ""} occurred while reading '${source}'`;
  }
  toJSON = toJSON.bind(this);

  static getParserErrors<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    parser: $RefParser<S, O>,
  ) {
    const errors: $Ref<S, O>["errors"] = [];
    const footprints = new Set<string>();

    const refs = [...Object.values(parser.$refs._$refs), ...Object.values(parser.$refs._aliases)];
    for (const $ref of refs) {
      if ($ref.errors) {
        for (const error of $ref.errors) {
          if (!footprints.has(error.footprint)) {
            footprints.add(error.footprint);
            errors.push(error);
          }
        }
      }
    }

    return errors;
  }

  get errors(): Array<
    | JSONParserError
    | InvalidPointerError
    | ResolverError
    | ParserError
    | MissingPointerError
    | UnmatchedParserError
    | UnmatchedResolverError
  > {
    return JSONParserErrorGroup.getParserErrors<S, O>(this.files);
  }
}

export class ParserError extends JSONParserError {
  code: JSONParserErrorType = "EPARSER";
  name = "ParserError";
  constructor(message: string, source: string, options?: ErrorOptions) {
    super(`Error parsing ${source}: ${message}`, source, options);
  }
}

export class UnmatchedParserError extends JSONParserError {
  code: JSONParserErrorType = "EUNMATCHEDPARSER";
  name = "UnmatchedParserError";

  constructor(source: string) {
    super(`Could not find parser for "${source}"`, source);
  }
}

export class ResolverError extends JSONParserError {
  code: JSONParserErrorType = "ERESOLVER";
  name = "ResolverError";
  ioErrorCode?: string;
  constructor(ex: { message?: string; code?: unknown }, source?: string, options?: ErrorOptions) {
    super(ex.message || `Error reading file "${source}"`, source, options);
    if ("code" in ex) {
      this.ioErrorCode = String(ex.code);
    }
  }
}

export class UnmatchedResolverError extends JSONParserError {
  code: JSONParserErrorType = "EUNMATCHEDRESOLVER";
  name = "UnmatchedResolverError";
  constructor(source: string) {
    super(`Could not find resolver for "${source}"`, source);
  }
}

export class MissingPointerError extends JSONParserError {
  code: JSONParserErrorType = "EMISSINGPOINTER";
  name = "MissingPointerError";
  public targetToken: string;
  public targetRef: string;
  public targetFound: string;
  public parentPath: string | undefined;
  constructor(token: string, path: string, targetRef: string, targetFound: string, parentPath: string | undefined) {
    super(`Missing $ref pointer "${getHash(path)}". Token "${token}" does not exist.`, stripHash(path));

    this.targetToken = token;
    this.targetRef = targetRef;
    this.targetFound = targetFound;
    this.parentPath = parentPath;
  }
}

export class TimeoutError extends JSONParserError {
  code: JSONParserErrorType = "ETIMEOUT";
  name = "TimeoutError";
  constructor(timeout: number) {
    super(`Dereferencing timeout reached: ${timeout}ms`);
  }
}

export class InvalidPointerError extends JSONParserError {
  code: JSONParserErrorType = "EINVALIDPOINTER";
  name = "InvalidPointerError";
  constructor(pointer: string, path: string) {
    super(`Invalid $ref pointer "${pointer}". Pointers must begin with "#/"`, stripHash(path));
  }
}

export function getErrorMessage(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "message" in err && typeof err.message === "string"
    ? err.message
    : undefined;
}

export function isHandledError(err: unknown): err is JSONParserError | JSONParserErrorGroup {
  return err instanceof JSONParserError || err instanceof JSONParserErrorGroup;
}

export function normalizeError<T extends JSONParserError>(err: T): T {
  if (err.path === null) {
    err.path = [];
  }

  return err;
}
