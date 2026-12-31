import { defineDataProperty, findActiveMerge, isObject, type MergeChain } from "./util/object.js";
import Pointer, { type LocatedPointer } from "./pointer.js";
import {
  ErrorFootprints,
  InvalidPointerError,
  isRecoverableError,
  normalizeError,
  type JSONParserError,
  type JSONParserErrorGroup,
  type MissingPointerError,
  type ParserError,
  type ResolverError,
} from "./util/errors.js";
import { safeDecodeURI, safePointerToPath, stripHash, getHash } from "./util/url.js";
import type $Refs from "./refs.js";
import type { ParserOptions } from "./options.js";
import { Budget, type LookupSteps, type ReferenceSources, OperationLimits, ResolutionContext } from "./util/limits.js";
import type { LegacyIdScope } from "./util/schema-resources.js";
import type { JSONSchema, JSONValue } from "./types/index.js";

/** A JSON reference keyword, optionally accompanied by sibling properties. */
export interface ReferenceObject extends Record<string, unknown> {
  $ref: string;
}

export type $RefError = JSONParserError | ResolverError | ParserError | MissingPointerError;

function referenceString(value: unknown) {
  const ref = isObject(value) && "$ref" in value && value.$ref;
  return typeof ref === "string" && ref.length ? ref : undefined;
}

/** A loaded document or a schema resource registered by identifier. */
class $Ref<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  /** Document URI without its fragment. */
  path: string;

  /** The physical document occurrence represented by a canonical resource alias. */
  sourcePath: undefined | string;

  /** Document contents, a parsed value or a collected load error. */
  value: unknown;

  /** Registry that owns this resource. */
  $refs: $Refs<S, O>;

  /** Name of the resolver that loaded this document. */
  pathType: string | undefined;

  /** Whether identifiers can change the base URI within this document. */
  dynamicIdScope = false;

  /** Unknown until a full walk checks for references with object-valued siblings. */
  hasMergeableRefs?: boolean;

  /** The resource's inherited legacy identifier rules, if any. */
  legacyIdScope: LegacyIdScope = false;

  /** Recoverable errors collected for this document. */
  errors: Array<$RefError> = [];
  #errorFootprints?: ErrorFootprints;

  constructor($refs: $Refs<S, O>, path: string) {
    this.path = path;
    this.$refs = $refs;
  }

  /** Record each distinct failure once in encounter order. */
  addError(err: $RefError | JSONParserErrorGroup) {
    // Keep insertion order without rebuilding every previous error's path
    // each time continueOnError collects another failure.
    const seen = (this.#errorFootprints ??= new ErrorFootprints());
    for (const error of "errors" in err ? err.errors : [err]) {
      if (seen.add(normalizeError(error).footprint)) {
        this.errors.push(error);
      }
    }
  }

  /** Resolve a pointer within this document, sharing limits and cycle detection across nested lookups. */
  resolve(
    path: string,
    options?: O,
    friendlyPath?: string,
    pathFromRoot?: string,
    visitedRefPaths?: Set<string>,
    resolveFinalReference = true,
    context = new ResolutionContext(new OperationLimits(options)),
  ): LocatedPointer<S, O> | null {
    const pointer = new Pointer<S, O>(this, path, friendlyPath, context);
    try {
      const result = pointer.resolve(this.value, options, pathFromRoot, visitedRefPaths, resolveFinalReference);
      context.limits.check();
      return result;
    } catch (err) {
      if (!options || !options.continueOnError || !isRecoverableError(err)) {
        throw err;
      }

      if (err.path === null) {
        err.path = safePointerToPath(getHash(pathFromRoot));
      }

      if (err instanceof InvalidPointerError) {
        err.source = safeDecodeURI(stripHash(pathFromRoot || friendlyPath || path));
      }

      this.addError(err);
      return null;
    }
  }

  /** Assign a value at a pointer, creating missing parent objects. */
  set(path: string, value: JSONValue) {
    // This method takes no options, so the default limits apply
    const context = new ResolutionContext();
    const pointer = new Pointer(this, path, undefined, context);
    this.value = pointer.set(this.value, value);
  }

  static is$Ref(value: unknown): value is ReferenceObject {
    return referenceString(value) !== undefined;
  }

  static isExternal$Ref(value: unknown): value is ReferenceObject {
    const ref = referenceString(value);
    return ref !== undefined && ref[0] !== "#";
  }

  /** Only registered plain names act as internal references alongside JSON Pointers. */
  static isAllowed$Ref<S extends object = JSONSchema>(
    value: unknown,
    options?: ParserOptions<S>,
    refs?: Pick<$Refs<S>, "_hasAnchor">,
    location?: { scopeBase: string; path: string },
  ): value is ReferenceObject {
    const ref = referenceString(value);
    if (!ref) {
      return false;
    }
    return ref[0] === "#"
      ? ref.length === 1 ||
          ref[1] === "/" ||
          /^#%2f/i.test(ref) ||
          Boolean(location && refs?._hasAnchor(location.scopeBase, location.path, ref))
      : options?.resolve?.external !== false;
  }

  /** A reference with siblings produces a separate merged value. */
  static isExtended$Ref(value: unknown, steps?: LookupSteps) {
    if (!$Ref.is$Ref(value)) {
      return false;
    }
    const count = Object.keys(value).length;
    steps?.add(Math.floor(count / 64));
    return count > 1;
  }

  /** Merge siblings into a copy of an object target. Scalar targets replace the reference completely. */
  static dereference<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
    $ref: ReferenceObject,
    resolvedValue: unknown,
    options?: O,
    budget?: Budget,
    sources?: ReferenceSources,
  ): unknown {
    if (!isObject(resolvedValue) || !$Ref.isExtended$Ref($ref)) {
      return resolvedValue;
    }
    budget ??= new Budget("maxMergedProperties", options?.dereference?.maxMergedProperties);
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
      } else if (mergeKeys) {
        const source = sources?.get($ref)?.get(key) ?? merged[key];
        if (!isObject(source)) {
          continue;
        }
        const target = sources?.get(resolvedValue)?.get(key) ?? resolvedValue[key];
        if (isObject(target)) {
          defineDataProperty(merged, key, deepMerge(target, source, budget, sources), budget);
        }
      }
    }
    return merged;
  }
}

function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  budget: Budget,
  sources?: ReferenceSources,
  parent?: MergeChain<object>,
): object {
  // Arrays are replacement values, including when an object replaces a target array.
  if (Array.isArray(source) || Array.isArray(target)) {
    return cloneEnumerableProperties(source, budget);
  }
  const active = findActiveMerge(parent, target, source);
  if (active) {
    return active;
  }

  const output = cloneEnumerableProperties(target, budget);
  const chain = { target, source, value: output, parent };
  for (const key of Object.keys(source)) {
    let value = sources?.get(source)?.get(key) ?? source[key];
    if (isObject(value) && Array.isArray(value)) {
      value = cloneEnumerableProperties(value, budget);
    } else if (isObject(value) && Object.hasOwn(output, key)) {
      // The shallow copy already holds the getter's value.
      const previous: unknown = sources?.get(target)?.get(key) ?? Reflect.get(output, key);
      if (isObject(previous)) {
        value = deepMerge(previous, value, budget, sources, chain);
      }
    }
    defineDataProperty(output, key, value, budget);
  }
  return output;
}

function cloneEnumerableProperties(
  value: Record<string, unknown>,
  budget: Budget,
): Record<string, unknown> | unknown[] {
  const clone: Record<string, unknown> | unknown[] = Array.isArray(value) ? new Array<unknown>(value.length) : {};

  for (const key of Object.keys(value)) {
    defineDataProperty(clone, key, value[key], budget);
  }

  return clone;
}

export default $Ref;
