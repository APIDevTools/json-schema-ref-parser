import type { ParserOptions } from "./options.js";
import $Ref from "./ref.js";
import { assertDepth, type LookupSteps, type ResolutionContext } from "./util/limits.js";
import * as url from "./util/url.js";
import { JSONParserError, InvalidPointerError, MissingPointerError, isHandledError } from "./util/errors.js";
import { getDocumentBase, getSchemaIdMode, type LegacyIdScope } from "./util/schema-resources.js";
import {
  getReferenceLocation,
  isObject,
  locateChild,
  locateMergedValue,
  referenceBase,
  type ReferenceLocation,
} from "./util/reference-location.js";
import type { JSONSchema } from "./index.js";
import type { JSONValue } from "./types/index.js";

const unsafeSetTokens = new Set(["__proto__", "constructor", "prototype"]);

export type LocatedPointer<S extends object, O extends ParserOptions<S>> = Pointer<S, O> & {
  location: ReferenceLocation;
};

/** A pointer tracks the referenced document, value and URI scope as it follows each token. */
class Pointer<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  originalPath: string;
  location?: ReferenceLocation;
  value: unknown;
  /** A direct self-reference, as distinct from a cycle elsewhere in the chain. */
  circular = false;
  chainCircular = false;
  indirections = 0;

  constructor(
    public $ref: $Ref<S, O>,
    public path: string,
    friendlyPath?: string,
    readonly context?: ResolutionContext,
  ) {
    this.originalPath = friendlyPath || path;
  }

  get scopeBase(): string {
    return this.location?.scopeBase ?? (this.$ref.path || url.stripHash(this.path));
  }

  get legacyIdScope(): LegacyIdScope {
    return this.location?.legacyIdScope ?? this.$ref.legacyIdScope;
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
    obj: unknown,
    options?: O,
    pathFromRoot?: string,
    visitedRefPaths?: Set<string>,
    resolveFinalReference = true,
  ): LocatedPointer<S, O> {
    this.context?.limits.check();
    const tokens = Pointer.parse(this.path, this.originalPath);
    // The successfully walked path is a prefix of tokens unless a legacy
    // slash-key lookup consumed several tokens as a single property.
    let found: string[] | undefined;
    if (!visitedRefPaths?.size) {
      this.context?.lookup.reset();
    }
    // Paths, lists of names, and siblings of a reference only count when there is much to read.
    this.context?.lookup.pointer(this.path, tokens);

    // Crawl the object, one token at a time
    this.start(obj);

    for (let i = 0; i < tokens.length; i++) {
      this.context?.limits.check();
      // During token walking, if the current value is an extended $ref (has sibling keys
      // alongside $ref, as allowed by JSON Schema 2019-09+), and resolveIf$Ref marks it
      // as circular because the $ref resolves to the same path we're walking, we should
      // reset the circular flag and continue walking the object's own properties.
      // This prevents false circular detection when e.g. a root schema has both
      // $ref: "#/$defs/Foo" and $defs: { Foo: {...} } as siblings.
      const wasCircular = this.circular;
      const wasChainCircular = this.chainCircular;
      if ($Ref.is$Ref(this.value)) {
        const isExtendedRef = $Ref.isExtended$Ref(this.value, this.context?.lookup);
        if (resolveIf$Ref(this, options, tokens[i], pathFromRoot, visitedRefPaths)) {
          // The $ref path has changed, so append the remaining tokens to the path
          this.context?.lookup.add(Math.floor((tokens.length - i) / 32));
          this.path = Pointer.join(this.path, tokens.slice(i));
        } else if (isExtendedRef) {
          // An extended $ref may have its own addressable sibling properties.
          this.circular = wasCircular;
          this.chainCircular = wasChainCircular;
        }
      }

      let token = tokens[i];
      const parent = this.value;
      const container = isObject(parent) || typeof parent === "function";
      let child = container && hasOwnToken(parent, token) ? parent[token] : undefined;
      if (child === undefined && container) {
        for (const { key, end } of slashKeys(parent, tokens, i, this.context?.lookup)) {
          child = hasOwnToken(parent, key) ? parent[key] : undefined;
          if (child !== undefined) {
            found ??= tokens.slice(0, i);
            token = key;
            i = end;
            break;
          }
        }
      }
      if (child === undefined) {
        this.value = null;
        const path = this.$ref.path || "";
        const targetRef = this.path.replace(path, "");
        const targetFound = Pointer.join("", found ?? tokens.slice(0, i));
        const parentPath = pathFromRoot?.replace(path, "");
        throw new MissingPointerError(token, url.safeDecodeURI(this.originalPath), targetRef, targetFound, parentPath);
      }

      const source =
        options && i < tokens.length - 1 && !isObject(child) && container
          ? this.context?.sources?.get(parent)?.get(token)
          : undefined;
      this.value = source ?? child;
      this.chainCircular = wasChainCircular;
      found?.push(token);
      this.location = locateChild(this.$ref.$refs, this.location, token, this.value, this.context?.lookup);
    }

    if (resolveFinalReference && $Ref.is$Ref(this.value)) {
      // Validate the target URL even when following external refs is disabled.
      // Reuse it for the first hop, including the circular reference checks.
      const target = resolvePointerTarget(this, this.value.$ref, options);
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
  set(obj: unknown, value: JSONValue, options?: O) {
    const tokens = Pointer.parse(this.path);
    this.context?.lookup.pointer(this.path, tokens);

    if (tokens.length === 0) {
      // There are no tokens, replace the entire object with the new value
      this.value = value;
      this.$ref.$refs._updateAlias(this.$ref.path + "#", value);
      return value;
    }

    assertSafeSetTokens(this.path, tokens);

    // Crawl the object, one token at a time
    this.start(obj);

    for (let i = 0; i < tokens.length - 1; i++) {
      const token = tokens[i];
      resolveIf$Ref(this, options, token);
      const parent = this.value;
      const child =
        (isObject(parent) || typeof parent === "function") && hasOwnToken(parent, token) ? parent[token] : undefined;
      this.value = child === undefined ? setValue(this, token, {}) : child;
      this.location = locateChild(this.$ref.$refs, this.location, token, this.value, this.context?.lookup);
    }

    // Set the value of the final token
    const token = tokens[tokens.length - 1];
    resolveIf$Ref<S, O>(this, options, token);
    setValue(this, token, value);
    this.$ref.$refs._updateAlias(Pointer.join(this.location.path, token), value);

    // Return the updated object
    return obj;
  }

  /** Establish the value's URI scope before walking any tokens or following references. */
  private start(obj: unknown): asserts this is LocatedPointer<S, O> {
    this.value = unwrapOrThrow(obj);
    const { $refs, path, dynamicIdScope, legacyIdScope } = this.$ref;
    const applyId = dynamicIdScope && !isAliasedResource(this.$ref);
    const base = path || url.stripHash(this.path);
    this.location = getReferenceLocation($refs, this.value) ?? {
      value: this.value,
      path,
      dynamicIdScope,
      legacyIdScope: applyId ? getSchemaIdMode(this.value, legacyIdScope) : legacyIdScope,
      scopeBase: applyId ? getDocumentBase(this.$ref) : base,
    };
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

    return url.pointerTokens(pointer);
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
    if (base[0] !== "#" && !base.includes("#")) {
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

function resolvePointerTarget<S extends object, O extends ParserOptions<S>>(
  pointer: LocatedPointer<S, O>,
  reference: string,
  options: O | undefined,
) {
  const base = referenceBase(reference, pointer.location, options?.dereference?.externalReferenceResolution);
  return pointer.$ref.$refs._resolveTarget(base, reference, pointer.location.path, pointer.context?.limits);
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
  pointer: LocatedPointer<S, O>,
  options: O | undefined,
  nextToken: string | undefined,
  pathFromRoot?: string,
  visitedRefPaths = new Set<string>(),
  firstTarget?: ReturnType<typeof resolvePointerTarget>,
) {
  let pathChanged = false;
  let currentPathFromRoot = pathFromRoot;
  const addedPaths: string[] = [];
  // Only compress whole, top-level reference chains. A lookup inside another
  // pointer must still check every hop against that pointer's active paths.
  const startPath = pointer.path;
  let chain =
    nextToken === undefined && visitedRefPaths.size === 0 && pointer.indirections === 0 ? pointer.context : undefined;

  try {
    // Pure reference chains can be followed iteratively. Extended refs still use
    // the existing one-hop behavior because their values must be merged on return.
    while ($Ref.isAllowed$Ref(pointer.value, options, pointer.$ref.$refs, pointer.location)) {
      const extended = $Ref.isExtended$Ref(pointer.value, pointer.context?.lookup);
      const sourceValue = pointer.value;
      const parentPath = pointer.path;
      const { uri, path: $refPath } = firstTarget ?? resolvePointerTarget(pointer, sourceValue.$ref, options);
      firstTarget = undefined;

      if ($refPath === pointer.path && !isRootPath(currentPathFromRoot)) {
        // The value is a reference to itself, so there's nothing to do.
        pointer.circular = true;
        pointer.chainCircular = true;
        return pathChanged;
      }

      const canonicalPathFromRoot =
        typeof currentPathFromRoot === "string"
          ? url.resolve(pointer.$ref.$refs._getRoot().path, currentPathFromRoot)
          : currentPathFromRoot;
      // The first comparison is against the caller's URI. Later hops use
      // the physical path of the previous pointer, including for local IDs.
      if ($refPath === canonicalPathFromRoot && $refPath !== pointer.path && (pathChanged || uri === $refPath)) {
        pointer.chainCircular = true;
        return pathChanged;
      }

      if (visitedRefPaths.has($refPath)) {
        pointer.chainCircular = true;
        return pathChanged;
      }

      const maxDepth = options?.dereference?.maxDepth ?? 500;
      assertDepth(visitedRefPaths.size + 1, maxDepth, pointer.path);

      // Re-read the destination in its original URI scope. Keeping only paths
      // avoids sharing a merged value or a clone between occurrences.
      const shortcut = extended ? undefined : chain?.getShortcut(parentPath, $refPath, maxDepth - visitedRefPaths.size);
      const target = shortcut?.path ?? $refPath;
      visitedRefPaths.add($refPath);
      addedPaths.push($refPath);

      const resolved = pointer.$ref.$refs._resolve(
        target,
        parentPath,
        options,
        visitedRefPaths,
        extended,
        pointer.context,
      );
      if (resolved === null) {
        return pathChanged;
      }

      if (resolved.indirections || resolved.path !== target) {
        // Traversing a reference partway through a JSON Pointer is path-dependent.
        chain = undefined;
      }
      pointer.indirections += resolved.indirections + (shortcut?.indirections ?? 1);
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
        pointer.value = $Ref.dereference(
          sourceValue,
          resolved.value,
          options,
          pointer.context?.limits.merges,
          pointer.context?.sources,
        );
        pointer.location = locateMergedValue(
          pointer.$ref.$refs,
          pointer.value,
          resolved.location,
          pointer.location,
          options?.dereference?.mergeKeys ?? true,
          pointer.context?.sources,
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
        pointer.location = resolved.location;
        currentPathFromRoot = parentPath;
        pathChanged = true;
      }
    }

    // Every successful pure hop has the same destination. Keep the original
    // distance for both depth checks and bundle ordering.
    if (chain && !pointer.chainCircular && !pointer.circular && !$Ref.is$Ref(pointer.value)) {
      chain.rememberChain(startPath, addedPaths, pointer.path, pointer.indirections);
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

export function hasOwnToken(value: object, token: string): value is Record<string, unknown> {
  return Object.hasOwn(value, token) && (!Array.isArray(value) || isArrayIndex(token));
}

/**
 * Legacy pointers can leave slashes in property names unescaped. Match existing
 * keys against whole tokens instead of building every prefix of a missing path.
 * Test the longest matches first so shorter getters remain untouched.
 */
export function slashKeys(parent: unknown, tokens: string[], start: number, steps?: LookupSteps) {
  const matches: { key: string; end: number }[] = [];
  if (start + 1 >= tokens.length || Array.isArray(parent) || (!isObject(parent) && typeof parent !== "function")) {
    return matches;
  }
  const names = Object.getOwnPropertyNames(parent);
  steps?.addNames(names.length);
  for (const key of names) {
    if (!key.includes("/")) {
      continue;
    }
    let offset = 0;
    for (let end = start; end < tokens.length && key.startsWith(tokens[end], offset); end++) {
      offset += tokens[end].length;
      if (offset === key.length && end > start) {
        matches.push({ key, end });
        break;
      }
      if (key[offset++] !== "/") {
        break;
      }
    }
  }
  return matches.sort((a, b) => b.end - a.end);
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
function setValue<S extends object, O extends ParserOptions<S>>(
  pointer: Pointer<S, O>,
  token: string,
  value: JSONValue,
) {
  if (!isObject(pointer.value)) {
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

function isRootPath(pathFromRoot: string | undefined): boolean {
  return typeof pathFromRoot === "string" && Pointer.parse(pathFromRoot).length === 0;
}

function isAliasedResource<S extends object, O extends ParserOptions<S>>($ref: $Ref<S, O>) {
  return Boolean($ref.path && $ref.path in $ref.$refs._aliases);
}
