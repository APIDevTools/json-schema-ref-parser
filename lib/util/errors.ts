import { getHash, isFileSystemPath, stripHash, toFileSystemPath } from "./url.js";
import type $RefParser from "../index.js";
import type { ParserOptions } from "../index.js";
import type { JSONSchema } from "../index.js";
import type { $RefError } from "../ref.js";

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
const omittedKeys = ["name", "message", "constructor", "prototype", "__proto__"];

type SerializedError = Pick<Error, "name" | "message" | "stack" | "cause"> & Record<string, unknown>;

/**
 * Custom JSON serializer for Error objects.
 * Returns all built-in error properties, as well as extended properties.
 */
function toJSON(this: Error): SerializedError {
  const pojo: SerializedError = { name: this.name, message: this.message };

  // Include non-enumerable and inherited error fields, reading each key once.
  const keys = new Set(Object.getOwnPropertyNames(this));
  for (let obj = Reflect.getPrototypeOf(this); obj && obj !== Object.prototype; obj = Reflect.getPrototypeOf(obj)) {
    for (const key of Object.getOwnPropertyNames(obj)) {
      keys.add(key);
    }
  }

  for (const key of omittedKeys) {
    keys.delete(key);
  }

  for (const key of keys) {
    const value: unknown = Reflect.get(this, key);
    if (!nonJsonTypes.includes(typeof value)) {
      pojo[key] = value;
    }
  }

  return pojo;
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

/**
 * Keep error equality exact even for long, shared path prefixes. Some engines
 * hash very long strings by length alone. Index those strings a piece at a time.
 */
interface FootprintNode {
  endings?: Set<string>;
  prefixes?: Map<string, FootprintNode>;
}

export class ErrorFootprints {
  private readonly root: FootprintNode = {};

  add(footprint: string): boolean {
    let node = this.root;
    const size = 8192;
    let offset = 0;
    while (footprint.length - offset > size) {
      const part = footprint.slice(offset, offset + size);
      const prefixes = (node.prefixes ??= new Map<string, FootprintNode>());
      let next = prefixes.get(part);
      if (!next) {
        next = {};
        prefixes.set(part, next);
      }
      node = next;
      offset += size;
    }
    const endings = (node.endings ??= new Set<string>());
    const count = endings.size;
    endings.add(footprint.slice(offset));
    return endings.size !== count;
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
    const count = this.errors.length;
    this.message = `${count} error${count > 1 ? "s" : ""} occurred while reading '${source}'`;
  }
  toJSON = toJSON.bind(this);

  static getParserErrors<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    parser: $RefParser<S, O>,
  ) {
    const errors: $RefError[] = [];
    const footprints = new ErrorFootprints();

    const refs = [...Object.values(parser.$refs._$refs), ...Object.values(parser.$refs._aliases)];
    for (const $ref of refs) {
      for (const error of $ref.errors) {
        if (footprints.add(error.footprint)) {
          errors.push(error);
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

/** An expired operation cannot continue collecting ordinary parser errors. */
export function isRecoverableError(err: unknown): err is JSONParserError | JSONParserErrorGroup {
  return isHandledError(err) && !(err instanceof TimeoutError);
}

export function normalizeError<T extends JSONParserError>(err: T): T {
  if (err.path === null) {
    err.path = [];
  }

  return err;
}
