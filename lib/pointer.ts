import type { ParserOptions } from "./options.js";

import $Ref from "./ref.js";
import * as url from "./util/url.js";
import { JSONParserError, InvalidPointerError, MissingPointerError, isHandledError } from "./util/errors.js";
import { getSchemaBasePath, getSchemaIdMode, type LegacyIdScope } from "./util/schema-resources.js";
import {
  getReferenceLocation,
  getScalarSource,
  locateChild,
  locateMergedValue,
  type ReferenceLocation,
} from "./util/reference-location.js";
import type { JSONSchema } from "./index.js";
import type { JSONSchema4Type, JSONSchema6Type, JSONSchema7Type } from "json-schema";

export const nullSymbol = Symbol("null");

const escapedSlash = /~1/g;
const escapedTilde = /~0/g;
const unsafeSetTokens = new Set(["__proto__", "constructor", "prototype"]);

/**
 * This class represents a single JSON pointer and its resolved value.
 *
 * @param $ref
 * @param path
 * @param [friendlyPath] - The original user-specified path (used for error messages)
 * @class
 */
class Pointer<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  /**
   * The {@link $Ref} object that contains this {@link Pointer} object.
   */
  $ref: $Ref<S, O>;

  /**
   * The file path or URL, containing the JSON pointer in the hash.
   * This path is relative to the path of the main JSON schema file.
   */
  path: string;

  /**
   * The original path or URL, used for error messages.
   */
  originalPath: string;

  /**
   * The current base URI used to resolve nested $ref pointers while walking this pointer.
   */
  scopeBase: string;

  /** The current schema scope's inherited legacy identifier rules, if any. */
  legacyIdScope: LegacyIdScope;

  /** URI provenance of a value, including children assembled by extended references. */
  location?: ReferenceLocation;

  /**
   * The value of the JSON pointer.
   * Can be any JSON type, not just objects. Unknown file types are represented as Buffers (byte arrays).
   */

  value: any;
  /**
   * Indicates whether the pointer references itself.
   */
  circular: boolean;
  /**
   * Indicates whether the pointer encountered a cycle elsewhere in its reference chain.
   */
  chainCircular: boolean;
  /**
   * The number of indirect references that were traversed to resolve the value.
   * Resolving a single pointer may require resolving multiple $Refs.
   */
  indirections: number;

  constructor($ref: $Ref<S, O>, path: string, friendlyPath?: string) {
    this.$ref = $ref;

    this.path = path;

    this.originalPath = friendlyPath || path;

    this.scopeBase = $ref.path || url.stripHash(path);

    this.legacyIdScope = $ref.legacyIdScope;

    this.value = undefined;

    this.circular = false;

    this.chainCircular = false;

    this.indirections = 0;
  }

  /**
   * Resolves the value of a nested property within the given object.
   *
   * @param obj - The object that will be crawled
   * @param options
   * @param pathFromRoot - the path of place that initiated resolving
   *
   * @returns
   * Returns a JSON pointer whose {@link Pointer#value} is the resolved value.
   * If resolving this value required resolving other JSON references, then
   * the {@link Pointer#$ref} and {@link Pointer#path} will reflect the resolution path
   * of the resolved value.
   */
  resolve(
    obj: S,
    options?: O,
    pathFromRoot?: string,
    visitedRefPaths = new Set<string>(),
    resolveFinalReference = true,
  ) {
    const tokens = Pointer.parse(this.path, this.originalPath);
    const found: string[] = [];

    // Crawl the object, one token at a time
    this.value = unwrapOrThrow(obj);
    if (this.$ref.dynamicIdScope && !isAliasedResource(this.$ref)) {
      this.legacyIdScope = getSchemaIdMode(this.value, this.legacyIdScope);
      this.scopeBase = getSchemaBasePath(this.scopeBase, this.value);
    }
    this.setLocation(
      getReferenceLocation(this.$ref.$refs, this.value) || {
        value: this.value,
        path: this.$ref.path!,
        scopeBase: this.scopeBase,
        dynamicIdScope: this.$ref.dynamicIdScope,
        legacyIdScope: this.legacyIdScope,
      },
    );

    for (let i = 0; i < tokens.length; i++) {
      // During token walking, if the current value is an extended $ref (has sibling keys
      // alongside $ref, as allowed by JSON Schema 2019-09+), and resolveIf$Ref marks it
      // as circular because the $ref resolves to the same path we're walking, we should
      // reset the circular flag and continue walking the object's own properties.
      // This prevents false circular detection when e.g. a root schema has both
      // $ref: "#/$defs/Foo" and $defs: { Foo: {...} } as siblings.
      const wasCircular = this.circular;
      const wasChainCircular = this.chainCircular;
      const isExtendedRef = $Ref.isExtended$Ref(this.value);
      if (resolveIf$Ref(this, options, tokens[i], pathFromRoot, visitedRefPaths)) {
        // The $ref path has changed, so append the remaining tokens to the path
        this.path = Pointer.join(this.path, tokens.slice(i));
      } else if (isExtendedRef) {
        // resolveIf$Ref set circular=true on an extended $ref during token walking.
        // Since we still have tokens to process, the object should be walked by its
        // properties, not treated as a circular self-reference.
        this.circular = wasCircular;
        this.chainCircular = wasChainCircular;
      }

      const token = tokens[i];

      if (this.value === null || (typeof this.value !== "object" && typeof this.value !== "function")) {
        this.value = null;

        const path = this.$ref.path || "";
        const targetRef = this.path.replace(path, "");
        const targetFound = Pointer.join("", found);
        const parentPath = pathFromRoot?.replace(path, "");

        throw new MissingPointerError(token, safelyDecodeURI(this.originalPath), targetRef, targetFound, parentPath);
      }

      if (
        !hasOwnToken(this.value, token) ||
        this.value[token] === undefined ||
        (this.value[token] === null && i === tokens.length - 1)
      ) {
        // one final case is if the entry itself includes slashes, and was parsed out as a token - we can join the remaining tokens and try again
        let didFindSubstringSlashMatch = false;
        for (let j = tokens.length - 1; j > i; j--) {
          const joinedToken = tokens.slice(i, j + 1).join("/");
          if (hasOwnToken(this.value, joinedToken) && this.value[joinedToken] !== undefined) {
            this.value = this.value[joinedToken];
            this.setLocation(locateChild(this.$ref.$refs, this.location!, joinedToken, this.value));
            i = j;
            didFindSubstringSlashMatch = true;
            break;
          }
        }
        if (didFindSubstringSlashMatch) {
          this.chainCircular = wasChainCircular;
          continue;
        }

        // If the token we're looking for ended up not containing any slashes but is
        // actually instead pointing to an existing `null` value then we should use that
        // `null` value.
        if (hasOwnToken(this.value, token) && this.value[token] === null) {
          // We use a `null` symbol for internal tracking to differentiate between a general `null`
          // value and our expected `null` value.
          this.value = nullSymbol;
          this.setLocation(locateChild(this.$ref.$refs, this.location!, token, null));
          this.chainCircular = wasChainCircular;
          continue;
        }

        this.value = null;

        const path = this.$ref.path || "";

        const targetRef = this.path.replace(path, "");
        const targetFound = Pointer.join("", found);
        const parentPath = pathFromRoot?.replace(path, "");

        throw new MissingPointerError(token, safelyDecodeURI(this.originalPath), targetRef, targetFound, parentPath);
      } else {
        const child = this.value[token];
        const source =
          options && i < tokens.length - 1 && (child === null || typeof child !== "object")
            ? getScalarSource(options, this.value, token)
            : undefined;
        this.value = source ?? child;
      }

      this.chainCircular = wasChainCircular;
      found.push(token);
      this.setLocation(locateChild(this.$ref.$refs, this.location!, token, this.value));
    }

    if (resolveFinalReference && $Ref.is$Ref(this.value)) {
      // Validate the target URL even when following external refs is disabled.
      // Reuse it for the first hop, including the circular reference checks.
      const target = resolvePointerTarget(this);
      resolveIf$Ref(this, options, undefined, pathFromRoot, visitedRefPaths, target);
    }

    return this;
  }

  /**
   * Sets the value of a nested property within the given object.
   *
   * @param obj - The object that will be crawled
   * @param value - the value to assign
   * @param options
   *
   * @returns
   * Returns the modified object, or an entirely new object if the entire object is overwritten.
   */
  set(obj: S, value: JSONSchema4Type | JSONSchema6Type | JSONSchema7Type, options?: O) {
    const tokens = Pointer.parse(this.path);
    let token;

    if (tokens.length === 0) {
      // There are no tokens, replace the entire object with the new value
      this.value = value;
      return value;
    }

    assertSafeSetTokens(this.path, tokens);

    // Crawl the object, one token at a time
    this.value = unwrapOrThrow(obj);
    if (this.$ref.dynamicIdScope && !isAliasedResource(this.$ref)) {
      this.legacyIdScope = getSchemaIdMode(this.value, this.legacyIdScope);
      this.scopeBase = getSchemaBasePath(this.scopeBase, this.value);
    }
    this.setLocation(
      getReferenceLocation(this.$ref.$refs, this.value) || {
        value: this.value,
        path: this.$ref.path!,
        scopeBase: this.scopeBase,
        dynamicIdScope: this.$ref.dynamicIdScope,
        legacyIdScope: this.legacyIdScope,
      },
    );

    for (let i = 0; i < tokens.length - 1; i++) {
      token = tokens[i];
      resolveIf$Ref(this, options, token);
      if (this.value && hasOwnToken(this.value, token) && this.value[token] !== undefined) {
        // The token exists
        this.value = this.value[token];
      } else {
        // The token doesn't exist, so create it
        this.value = setValue(this, token, {});
      }

      this.setLocation(locateChild(this.$ref.$refs, this.location!, token, this.value));
    }

    // Set the value of the final token
    token = tokens[tokens.length - 1];
    resolveIf$Ref<S, O>(this, options, token);
    setValue(this, token, value);

    // Return the updated object
    return obj;
  }

  setLocation(location: ReferenceLocation) {
    this.location = location;
    this.scopeBase = location.scopeBase;
    this.legacyIdScope = location.legacyIdScope;
  }

  /**
   * Parses a JSON pointer (or a path containing a JSON pointer in the hash)
   * and returns an array of the pointer's tokens.
   * (e.g. "schema.json#/definitions/person/name" => ["definitions", "person", "name"])
   *
   * The pointer is parsed according to RFC 6901
   * {@link https://tools.ietf.org/html/rfc6901#section-3}
   *
   * @param path
   * @param [originalPath]
   * @returns
   */
  static parse(path: string, originalPath?: string): string[] {
    // Get the JSON pointer from the path's hash
    // URI fragment escaping is separate from JSON Pointer escaping. Decode it
    // exactly once here, after URL resolution and before splitting the tokens.
    const pointer = url.safeDecodeURIComponent(url.getHash(path).substring(1));

    // If there's no pointer, then there are no tokens,
    // so return an empty array
    if (!pointer) {
      return [];
    }

    if (pointer[0] !== "/") {
      throw new InvalidPointerError(pointer, originalPath === undefined ? path : originalPath);
    }

    const tokens = pointer.slice(1).split("/");
    if (pointer.includes("~")) {
      for (let i = 0; i < tokens.length; i++) {
        tokens[i] = tokens[i].replace(escapedSlash, "/").replace(escapedTilde, "~");
      }
    }
    return tokens;
  }

  /**
   * Creates a JSON pointer path, by joining one or more tokens to a base path.
   *
   * @param base - The base path (e.g. "schema.json#/definitions/person")
   * @param tokens - The token(s) to append (e.g. ["name", "first"])
   * @returns
   */
  static join(base: string, tokens: string | string[]) {
    // Ensure that the base path contains a hash
    if (base.indexOf("#") === -1) {
      base += "#";
    }

    if (typeof tokens === "string") {
      return base + "/" + url.encodePointerToken(tokens);
    }
    for (const token of tokens) {
      base += "/" + url.encodePointerToken(token);
    }

    return base;
  }
}

function safelyDecodeURI(value: string) {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function resolvePointerTarget<S extends object, O extends ParserOptions<S>>(pointer: Pointer<S, O>) {
  const base = pointer.location?.dynamicIdScope ? pointer.scopeBase : pointer.location?.path || pointer.path;
  return url.resolve(base, pointer.value.$ref);
}

/**
 * If the given pointer's {@link Pointer#value} is a JSON reference,
 * then the reference is resolved and {@link Pointer#value} is replaced with the resolved value.
 * In addition, {@link Pointer#path} and {@link Pointer#$ref} are updated to reflect the
 * resolution path of the new value.
 *
 * @param pointer
 * @param options
 * @param nextToken - The next property to traverse, or undefined at the final reference.
 * @param [pathFromRoot] - the path of place that initiated resolving
 * @returns - Returns `true` if the resolution path changed
 */
function resolveIf$Ref<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  pointer: Pointer<S, O>,
  options: O | undefined,
  nextToken: string | undefined,
  pathFromRoot?: string,
  visitedRefPaths = new Set<string>(),
  firstRefPath?: string,
) {
  let pathChanged = false;
  let currentPathFromRoot = pathFromRoot;
  const addedPaths: string[] = [];

  try {
    // Pure reference chains can be followed iteratively. Extended refs still use
    // the existing one-hop behavior because their values must be merged on return.
    while ($Ref.isAllowed$Ref(pointer.value, options)) {
      const extended = $Ref.isExtended$Ref(pointer.value);
      const sourceValue = pointer.value;
      const parentPath = pointer.path;
      const $refPath = firstRefPath ?? resolvePointerTarget(pointer);
      firstRefPath = undefined;

      if ($refPath === pointer.path && !isRootPath(currentPathFromRoot)) {
        // The value is a reference to itself, so there's nothing to do.
        pointer.circular = true;
        pointer.chainCircular = true;
        return pathChanged;
      }

      const canonicalPathFromRoot =
        typeof currentPathFromRoot === "string"
          ? url.resolve(pointer.$ref.$refs._root$Ref.path!, currentPathFromRoot)
          : currentPathFromRoot;
      if ($refPath === canonicalPathFromRoot && $refPath !== pointer.path) {
        pointer.chainCircular = true;
        return pathChanged;
      }

      if (visitedRefPaths.has($refPath)) {
        pointer.chainCircular = true;
        return pathChanged;
      }

      const maxDepth = options?.dereference?.maxDepth ?? 500;
      if (visitedRefPaths.size >= maxDepth) {
        throw new RangeError(
          `Maximum dereference depth (${maxDepth}) exceeded at ${pointer.path}. ` +
            `This likely indicates an extremely deep or recursive schema. ` +
            `You can increase this limit with the dereference.maxDepth option.`,
        );
      }

      visitedRefPaths.add($refPath);
      addedPaths.push($refPath);

      const resolved = pointer.$ref.$refs._resolve($refPath, parentPath, options, visitedRefPaths, extended);
      if (resolved === null) {
        return pathChanged;
      }

      pointer.indirections += resolved.indirections + 1;
      pointer.chainCircular ||= resolved.circular || resolved.chainCircular;

      if (extended) {
        // This JSON reference "extends" the resolved value, rather than simply pointing to it.
        // So the resolved path does NOT change.  Just the value does.
        if (pointer.chainCircular) {
          return pathChanged;
        }
        // Primitives cannot absorb sibling keys. While walking e.g. a root
        // $ref into its own boolean $defs, keep those keys in their original scope.
        if (
          nextToken !== undefined &&
          (resolved.value === null || typeof resolved.value !== "object") &&
          Object.hasOwn(sourceValue, nextToken)
        ) {
          return pathChanged;
        }
        pointer.value = $Ref.dereference(sourceValue, resolved.value, options);
        pointer.setLocation(
          locateMergedValue(
            pointer.$ref.$refs,
            pointer.value,
            resolved.location!,
            pointer.location!,
            options?.dereference?.mergeKeys ?? true,
          ),
        );
        return pathChanged;
      } else {
        // Resolve the reference
        pointer.$ref = resolved.$ref;
        pointer.path = resolved.path;
        pointer.value = resolved.value;
        // `pointer.$ref.path` is already the canonical location of the resolved resource.
        // Re-applying the resource's own `$id` here would duplicate nested path segments
        // such as `nested/nested/foo.json`.
        pointer.scopeBase = resolved.scopeBase;
        pointer.legacyIdScope = resolved.legacyIdScope;
        pointer.location = resolved.location!;
        currentPathFromRoot = parentPath;
        pathChanged = true;
      }
    }

    return pathChanged;
  } finally {
    for (const path of addedPaths) {
      visitedRefPaths.delete(path);
    }
  }
}
export default Pointer;

function isArrayIndex(token: string) {
  // RFC 6901 requires canonical decimal indices. JS treats 2^32 - 1 and above as ordinary properties.
  return /^(?:0|[1-9]\d*)$/.test(token) && Number(token) < 2 ** 32 - 1;
}

export function hasOwnToken(value: object, token: string) {
  return Object.hasOwn(value, token) && (!Array.isArray(value) || isArrayIndex(token));
}

/**
 * Sets the specified token value of the {@link Pointer#value}.
 *
 * The token is evaluated according to RFC 6901.
 * {@link https://tools.ietf.org/html/rfc6901#section-4}
 *
 * @param pointer - The JSON Pointer whose value will be modified
 * @param token - A JSON Pointer token that indicates how to modify `obj`
 * @param value - The value to assign
 * @returns - Returns the assigned value
 */
function setValue(pointer: Pointer, token: string, value: JSONSchema4Type | JSONSchema6Type | JSONSchema7Type) {
  if (!pointer.value || typeof pointer.value !== "object") {
    throw new JSONParserError(
      `Error assigning $ref pointer "${pointer.path}". \nCannot set "${token}" of a non-object.`,
    );
  }
  if (Array.isArray(pointer.value)) {
    if (token === "-") {
      token = String(pointer.value.length);
    }
    if (!isArrayIndex(token)) {
      throw new JSONParserError(`Error assigning $ref pointer "${pointer.path}". \nInvalid array index "${token}".`);
    }
  }
  pointer.value[token] = value;
  return value;
}

function assertSafeSetTokens(pointerPath: string, tokens: string[]) {
  for (const token of tokens) {
    if (unsafeSetTokens.has(token)) {
      throw new JSONParserError(
        `Error assigning $ref pointer "${pointerPath}". \nUnsafe JSON Pointer token "${token}" cannot be used for assignment.`,
      );
    }
  }
}

function unwrapOrThrow(value: unknown) {
  if (isHandledError(value)) {
    throw value;
  }

  return value;
}

function isRootPath(pathFromRoot: string | unknown): boolean {
  return typeof pathFromRoot == "string" && Pointer.parse(pathFromRoot).length == 0;
}

function isAliasedResource($ref: $Ref<any, any>) {
  return Boolean($ref.path && $ref.path in $ref.$refs._aliases);
}
