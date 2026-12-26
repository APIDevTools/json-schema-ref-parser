import { isObject } from "./util/reference-location.js";
import Pointer, { nullSymbol } from "./pointer.js";
import type {
  JSONParserError,
  JSONParserErrorGroup,
  MissingPointerError,
  ParserError,
  ResolverError,
} from "./util/errors.js";
import { InvalidPointerError, isHandledError, normalizeError } from "./util/errors.js";
import { safePointerToPath, stripHash, getHash } from "./util/url.js";
import type $Refs from "./refs.js";
import type { ParserOptions } from "./options.js";
import type { JSONSchema } from "./index.js";
import type { LegacyIdScope } from "./util/schema-resources.js";
import type { JSONValue } from "./types/index.js";

/** A JSON reference keyword, optionally accompanied by sibling properties. */
export interface ReferenceObject extends Record<string, unknown> {
  $ref: string;
}

export type $RefError = JSONParserError | ResolverError | ParserError | MissingPointerError;

/** Limit the total work of expanding references in one operation. */
export class PropertyBudget {
  private copied = 0;

  constructor(
    private readonly option: "maxMergedProperties" | "maxClonedProperties",
    private readonly limit = 1_000_000,
  ) {}

  add(count = 1) {
    this.copied += count;
    if (this.copied > this.limit) {
      throw new RangeError(`Exceeded dereference.${this.option} (${this.limit}) while copying reference properties.`);
    }
  }
}

/** Shared only by the pointer lookups of one bundle or dereference pass. */
export class ResolutionContext {
  private readonly chains = new Map<string, { next: string; path: string; indirections: number }>();
  readonly merges: PropertyBudget;

  constructor(maxMergedProperties?: number) {
    this.merges = new PropertyBudget("maxMergedProperties", maxMergedProperties);
  }

  /** Walk overlong chains normally to report the exact link that exceeds maxDepth. */
  getShortcut(path: string, next: string, remainingDepth: number) {
    const cached = this.chains.get(path);
    return cached?.next === next && cached.indirections <= remainingDepth ? cached : undefined;
  }

  /** The final hop already points directly to the target or used an existing shortcut. */
  rememberChain(start: string, hops: string[], target: string, indirections: number) {
    for (let i = 0; i + 1 < hops.length; i++) {
      this.chains.set(start, { next: hops[i], path: target, indirections: indirections - i });
      start = hops[i];
    }
  }
}

/**
 * This class represents a single JSON reference and its resolved value.
 *
 * @class
 */
class $Ref<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  /**
   * The file path or URL of the referenced file.
   * This path is relative to the path of the main JSON schema file.
   *
   * This path does NOT contain document fragments (JSON pointers). It always references an ENTIRE file.
   * Use methods such as {@link $Ref#get}, {@link $Ref#resolve}, and {@link $Ref#exists} to get
   * specific JSON pointers within the file.
   *
   * @type {string}
   */
  path: string;

  /** The physical document occurrence represented by a canonical resource alias. */
  sourcePath: undefined | string;

  /**
   * The resolved value of the JSON reference.
   * Can be any JSON type, not just objects. Unknown file types are represented as Buffers (byte arrays).
   *
   * @type {unknown}
   */
  value: unknown;

  /**
   * The {@link $Refs} object that contains this {@link $Ref} object.
   *
   * @type {$Refs}
   */
  $refs: $Refs<S, O>;

  /**
   * Indicates the type of {@link $Ref#path} (e.g. "file", "http", etc.)
   */
  pathType: string | undefined;

  /**
   * Whether this document/resource should use JSON Schema 2019-09+ nested $id scope semantics.
   */
  dynamicIdScope = false;

  /** The resource's inherited legacy identifier rules, if any. */
  legacyIdScope: LegacyIdScope = false;

  /**
   * Errors collected for this document.
   */
  errors: Array<$RefError> = [];

  constructor($refs: $Refs<S, O>, path: string) {
    this.path = path;
    this.$refs = $refs;
  }

  /**
   * Pushes an error to errors array.
   *
   * @param err - The error to be pushed
   * @returns
   */
  addError(err: $RefError | JSONParserErrorGroup) {
    const existingErrors = this.errors.map(({ footprint }) => footprint);

    // the path has been almost certainly set at this point,
    // but just in case something went wrong, normalizeError injects path if necessary
    // moreover, certain errors might point at the same spot, so filter them out to reduce noise
    if ("errors" in err) {
      this.errors.push(
        ...err.errors.map(normalizeError).filter(({ footprint }) => !existingErrors.includes(footprint)),
      );
    } else if (!existingErrors.includes(err.footprint)) {
      this.errors.push(normalizeError(err));
    }
  }

  /**
   * Determines whether the given JSON reference exists within this {@link $Ref#value}.
   *
   * @param path - The full path being resolved, optionally with a JSON pointer in the hash
   * @param options
   * @returns
   */
  exists(path: string, options?: O) {
    try {
      this.resolve(path, options);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Resolves the given JSON reference within this {@link $Ref#value} and returns the resolved value.
   *
   * @param path - The full path being resolved, optionally with a JSON pointer in the hash
   * @param options
   * @returns - Returns the resolved value
   */
  get(path: string, options?: O) {
    return this.resolve(path, options)?.value;
  }

  /**
   * Resolves the given JSON reference within this {@link $Ref#value}.
   *
   * @param path - The full path being resolved, optionally with a JSON pointer in the hash
   * @param options
   * @param friendlyPath - The original user-specified path (used for error messages)
   * @param pathFromRoot - The path of `obj` from the schema root
   * @param visitedRefPaths - the active paths in the current reference chain
   * @param resolveFinalReference - whether to follow a `$ref` at the resolved value
   * @param context - chain shortcuts and merge budget for the current operation
   * @returns
   */
  resolve(
    path: string,
    options?: O,
    friendlyPath?: string,
    pathFromRoot?: string,
    visitedRefPaths?: Set<string>,
    resolveFinalReference = true,
    context?: ResolutionContext,
  ) {
    const pointer = new Pointer<S, O>(this, path, friendlyPath, context);
    try {
      const resolved = pointer.resolve(this.value, options, pathFromRoot, visitedRefPaths, resolveFinalReference);
      if (resolved.value === nullSymbol) {
        resolved.value = null;
      }

      return resolved;
    } catch (err) {
      if (!options || !options.continueOnError || !isHandledError(err)) {
        throw err;
      }

      if (err.path === null) {
        err.path = safePointerToPath(getHash(pathFromRoot));
      }

      if (err instanceof InvalidPointerError) {
        err.source = safelyDecodeURI(stripHash(pathFromRoot || friendlyPath || path));
      }

      this.addError(err);
      return null;
    }
  }

  /**
   * Sets the value of a nested property within this {@link $Ref#value}.
   * If the property, or any of its parents don't exist, they will be created.
   *
   * @param path - The full path of the property to set, optionally with a JSON pointer in the hash
   * @param value - The value to assign
   */
  set(path: string, value: JSONValue) {
    const pointer = new Pointer(this, path);
    this.value = pointer.set(this.value, value);
    if (this.value === nullSymbol) {
      this.value = null;
    }
  }

  /**
   * Determines whether the given value is a JSON reference.
   *
   * @param value - The value to inspect
   * @returns
   */
  static is$Ref(value: unknown): value is ReferenceObject {
    return isObject(value) && "$ref" in value && typeof value.$ref === "string" && value.$ref.length > 0;
  }

  /**
   * Determines whether the given value is an external JSON reference.
   *
   * @param value - The value to inspect
   * @returns
   */
  static isExternal$Ref(value: unknown): value is ReferenceObject {
    return $Ref.is$Ref(value) && value.$ref[0] !== "#";
  }

  /**
   * Determines whether the given value is a JSON reference, and whether it is allowed by the options.
   * For example, if it references an external file, then options.resolve.external must be true.
   *
   * @param value - The value to inspect
   * @param options
   * @returns
   */
  static isAllowed$Ref<S extends object = JSONSchema>(
    value: unknown,
    options?: ParserOptions<S>,
  ): value is ReferenceObject {
    if (this.is$Ref(value)) {
      if (value.$ref.substring(0, 2) === "#/" || /^#%2f/i.test(value.$ref) || value.$ref === "#") {
        // It's a JSON Pointer reference, which is always allowed
        // The leading separator may be URI-escaped; Pointer.parse decodes it.
        return true;
      } else if (value.$ref[0] !== "#" && (!options || options.resolve?.external)) {
        // It's an external reference, which is allowed by the options
        return true;
      }
    }
    return false;
  }

  /**
   * Determines whether the given value is a JSON reference that "extends" its resolved value.
   * That is, it has extra properties (in addition to "$ref"), so rather than simply pointing to
   * an existing value, this $ref actually creates a NEW value that is a shallow copy of the resolved
   * value, plus the extra properties.
   *
   * @example: {
     person: {
       properties: {
         firstName: { type: string }
         lastName: { type: string }
       }
     }
     employee: {
       properties: {
         $ref: #/person/properties
         salary: { type: number }
       }
     }
   }
   *  In this example, "employee" is an extended $ref, since it extends "person" with an additional
   *  property (salary).  The result is a NEW value that looks like this:
   *
   *  {
   *    properties: {
   *      firstName: { type: string }
   *      lastName: { type: string }
   *      salary: { type: number }
   *    }
   *  }
   *
   * @param value - The value to inspect
   * @returns
   */
  static isExtended$Ref(value: unknown) {
    return $Ref.is$Ref(value) && Object.keys(value).length > 1;
  }

  /**
   * Returns the resolved value of a JSON Reference.
   * If necessary, the resolved value is merged with the JSON Reference to create a new object
   *
   * @example: {
  person: {
    properties: {
      firstName: { type: string }
      lastName: { type: string }
    }
  }
  employee: {
    properties: {
      $ref: #/person/properties
      salary: { type: number }
    }
  }
  } When "person" and "employee" are merged, you end up with the following object:
   *
   *  {
   *    properties: {
   *      firstName: { type: string }
   *      lastName: { type: string }
   *      salary: { type: number }
   *    }
   *  }
   *
   * @param $ref - The JSON reference object (the one with the "$ref" property)
   * @param resolvedValue - The resolved value, which can be any type
   * @param options - The options
   * @returns - Returns the dereferenced value
   */
  static dereference<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    $ref: ReferenceObject,
    resolvedValue: unknown,
    options?: O,
    budget?: PropertyBudget,
  ): unknown {
    if (isObject(resolvedValue) && $Ref.isExtended$Ref($ref)) {
      budget ??= new PropertyBudget("maxMergedProperties", options?.dereference?.maxMergedProperties);
      const merged: Record<string, unknown> = {};
      for (const key of Object.keys($ref)) {
        if (key !== "$ref") {
          defineDataProperty(merged, key, $ref[key], budget);
        }
      }

      const mergeKeys = options?.dereference?.mergeKeys ?? true;

      for (const key of Object.keys(resolvedValue)) {
        if (!Object.hasOwn(merged, key)) {
          defineDataProperty(merged, key, resolvedValue[key], budget);
        } else {
          // Key is already in merged, so we should merge them if both are objects
          if (
            mergeKeys &&
            typeof merged[key] === "object" &&
            merged[key] !== null &&
            typeof resolvedValue[key] === "object" &&
            resolvedValue[key] !== null
          ) {
            defineDataProperty(merged, key, deepMerge(resolvedValue[key], merged[key], budget), budget);
          }
        }
      }

      return merged;
    } else {
      // Completely replace the original reference with the resolved value
      return resolvedValue;
    }
  }
}

function safelyDecodeURI(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function deepMerge(target: unknown, source: unknown, budget: PropertyBudget): unknown {
  // If either isn't an object, just return source (overwrite)
  if (!isObject(target)) {
    return source;
  }
  if (!isObject(source)) {
    return source;
  }
  // Arrays are replacement values, including when an object replaces a target
  // array. Merging object keys into an array would hide them during serialization.
  if (Array.isArray(source) || Array.isArray(target)) {
    return cloneEnumerableProperties(source, budget);
  }

  // Ensure we don't mutate target directly
  const output = cloneEnumerableProperties(target, budget);

  for (const key of Object.keys(source)) {
    const sourceValue = source[key];
    let mergedValue: unknown;

    if (!isObject(sourceValue)) {
      mergedValue = sourceValue;
    } else if (Array.isArray(sourceValue)) {
      // Arrays from the extending value replace the target array entirely.
      mergedValue = cloneEnumerableProperties(sourceValue, budget);
    } else {
      const targetValue = Object.hasOwn(target, key) ? target[key] : undefined;
      mergedValue = deepMerge(targetValue, sourceValue, budget);
    }

    defineDataProperty(output, key, mergedValue, budget);
  }

  return output;
}

/**
 * Creates a shallow copy using only enumerable own properties. Defining each key as a data
 * property is important for JSON keys such as `__proto__`, which must not invoke Object.prototype's
 * legacy prototype setter.
 */
function cloneEnumerableProperties(
  value: Record<string, unknown>,
  budget: PropertyBudget,
): Record<string, unknown> | unknown[] {
  const clone: Record<string, unknown> | unknown[] = Array.isArray(value) ? new Array<unknown>(value.length) : {};

  for (const key of Object.keys(value)) {
    defineDataProperty(clone, key, value[key], budget);
  }

  return clone;
}

function defineDataProperty(target: object, key: string, value: unknown, budget: PropertyBudget): void {
  budget.add();
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true,
  });
}

export default $Ref;
