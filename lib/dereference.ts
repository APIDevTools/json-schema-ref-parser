import $Ref, { type ReferenceObject } from "./ref.js";
import { assertDepth, assertPathsFit, Budget, countData, OperationLimits, ResolutionContext } from "./util/limits.js";
import { isScalar, schemaObject } from "./util/object.js";
import Pointer from "./pointer.js";
import * as url from "./util/url.js";
import { getDocumentBase } from "./util/schema-resources.js";
import type $Refs from "./refs.js";
import {
  defaultDereferenceExcludedPathMatcher,
  type DeepPartial,
  type DereferenceOptions,
  type ParserOptions,
} from "./options.js";
import { type $RefParser, type JSONSchema } from "./index.js";
import {
  getReferenceLocation,
  isObject,
  locateChild,
  locateMergedValue,
  referenceBase,
  type ReferenceLocation,
} from "./util/reference-location.js";

export default dereference;

interface Replacement {
  parent: Record<string, unknown>;
  key: string;
  value: unknown;
}

interface Dereferenced {
  circular: boolean;
  value: unknown;
}

// A reference with siblings may be merged before its containing object is
// crawled. Track the cost of that visit independently of its circular state.
const enum Visit {
  Counted = 1,
  Processed = 2,
  Circular = 4,
}

interface Traversal {
  mayMerge: boolean;
  isExcludedPath?: NonNullable<DereferenceOptions["excludedPathMatcher"]>;
  processedObjects: WeakMap<object, number>;
  sharedVisits?: WeakSet<object>;
  conflictingIds?: Set<object>;
  cache: Map<string, Dereferenced & { relocated: boolean }>;
  extended?: WeakMap<ReferenceObject, { path: string; scopeBase: string; target: string; result: Dereferenced }>;
  resolution: ResolutionContext;
  clones: { properties: Budget; bytes: Budget };
  pending?: Replacement[];
}

/**
 * Crawls the JSON schema, finds all JSON references, and dereferences them.
 * This method mutates the JSON schema object, replacing JSON references with their resolved value.
 *
 * @param parser
 * @param options
 */
function dereference<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  parser: $RefParser<S, O>,
  options: O,
  limits = new OperationLimits(options),
) {
  const root = parser.$refs._getRoot();
  const rootScopeBase = getDocumentBase(root);
  const derefOptions = options.dereference ?? {};
  // A clone's exclusions depend on its location. Keep the original graph intact
  // for pointer lookups until every occurrence has been evaluated.
  const traversal: Traversal = {
    // Resolution normally walks every document. A custom matcher or disabled
    // external resolution can skip that walk, so unknown documents stay eligible.
    mayMerge:
      derefOptions.mergeKeys !== false &&
      Object.values(parser.$refs._$refs).some((document) => document.hasMergeableRefs !== false),
    processedObjects: new WeakMap(),
    cache: new Map(),
    resolution: new ResolutionContext(limits),
    clones: {
      properties: new Budget("maxClonedProperties", derefOptions.maxClonedProperties),
      bytes: new Budget("maxClonedBytes", derefOptions.maxClonedBytes ?? 64 * 1024 * 1024),
    },
  };
  if (!derefOptions.excludedPathMatcher || derefOptions.excludedPathMatcher === defaultDereferenceExcludedPathMatcher) {
    traversal.extended = new WeakMap();
  } else {
    traversal.isExcludedPath = derefOptions.excludedPathMatcher;
    if (derefOptions.cloneReferences) {
      traversal.pending = [];
      // Path-specific clones have distinct processed maps but one work limit.
      traversal.sharedVisits = new WeakSet();
    }
  }
  const dereferenced = crawl<S, O>(
    getReferenceLocation(parser.$refs, parser.schema) ?? {
      value: parser.schema,
      path: root.path,
      scopeBase: rootScopeBase,
      dynamicIdScope: root.dynamicIdScope,
      legacyIdScope: root.legacyIdScope,
    },
    "#",
    new Set(),
    traversal,
    parser.$refs,
    options,
    0,
  );
  if (traversal.pending) {
    for (const change of traversal.pending) {
      limits.check();
      replaceReference(change.parent, change.key, change.value, derefOptions);
    }
  }
  // A root reference has no parent property to clone. The path-matcher
  // traversal already clones its resolved occurrences in dereference$Ref.
  let value = dereferenced.value;
  if (
    derefOptions.cloneReferences &&
    !traversal.pending &&
    !dereferenced.circular &&
    value !== parser.schema &&
    isObject(value)
  ) {
    value = cloneWithReplacements(value, [], derefOptions, traversal.clones);
  }
  parser.$refs.circular = dereferenced.circular;
  parser.schema = isScalar(value) ? value : schemaObject<S>(value);
}

function countVisit(traversal: Traversal, value: object, properties: number, state: number) {
  const { sharedVisits } = traversal;
  if (sharedVisits ? sharedVisits.has(value) : state & Visit.Counted) {
    traversal.resolution.limits.steps.add(properties);
  }
  sharedVisits?.add(value);
  traversal.processedObjects.set(value, state | Visit.Counted);
}

/** Walk a value in its original URI scope, applying exclusions at its logical path. */
function crawl<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  currentLocation: ReferenceLocation,
  pathFromRoot: string,
  parents: Set<object>,
  traversal: Traversal,
  $refs: $Refs<S, O>,
  options: O,
  depth: number,
  matched = false,
): Dereferenced {
  const { value: obj, path } = currentLocation;
  const { processedObjects, pending, isExcludedPath, resolution } = traversal;
  const derefOptions = options.dereference ?? {};
  const maxDepth = derefOptions.maxDepth ?? 500;
  resolution.limits.check();
  assertDepth(depth, maxDepth, pathFromRoot);
  assertPathsFit(depth, pathFromRoot);
  if (!isObject(obj) || ArrayBuffer.isView(obj)) {
    return { value: obj, circular: false };
  }

  // Ignored cycles depend on the current ancestry. Acyclic results are reusable.
  const prior = processedObjects.get(obj) ?? 0;
  if (prior & Visit.Processed && !(derefOptions.circular === "ignore" && prior & Visit.Circular)) {
    return { value: obj, circular: Boolean(prior & Visit.Circular) };
  }
  if (!matched && isExcludedPath?.(pathFromRoot, obj)) {
    return { value: obj, circular: false };
  }

  parents.add(obj);
  const state = (prior & Visit.Counted) | Visit.Processed;
  let result: Dereferenced;
  if ($Ref.isAllowed$Ref(obj, options, $refs, currentLocation)) {
    processedObjects.set(obj, state);
    result = dereference$Ref(obj, currentLocation, pathFromRoot, parents, traversal, $refs, options, depth);
  } else {
    result = { value: obj, circular: false };
    const keys = Object.keys(obj);
    countVisit(traversal, obj, keys.length, state);
    for (const key of keys) {
      resolution.limits.check();
      if (
        isExcludedPath &&
        Object.getOwnPropertyDescriptor(obj, key)?.get &&
        isExcludedPath(Pointer.join(pathFromRoot, key), undefined)
      ) {
        continue;
      }

      const value = obj[key];
      // A scalar cannot contain a reference. Merged values still need their
      // source lookup, and a matcher must see every property.
      if (!isExcludedPath && !currentLocation.child && !isObject(value) && depth + 1 <= maxDepth) {
        assertPathsFit(depth + 1, pathFromRoot, key);
        continue;
      }
      const childPath = Pointer.join(pathFromRoot, key);
      if (isExcludedPath?.(childPath, value)) {
        continue;
      }

      const child = locateChild($refs, currentLocation, key, value, resolution.lookup);
      if ($Ref.isAllowed$Ref(value, options, $refs, child)) {
        // Cached targets can still occur below the configured depth.
        assertDepth(depth + 1, maxDepth, childPath);
        const resolved = dereference$Ref(value, child, childPath, parents, traversal, $refs, options, depth);
        result.circular ||= resolved.circular;
        let replacement = resolved.value;
        if (value === replacement) {
          continue;
        }
        if (pending) {
          pending.push({ parent: obj, key, value: replacement });
          continue;
        }
        if (traversal.mayMerge || (!isObject(replacement) && $Ref.isExtended$Ref(value))) {
          resolution.rememberSource(obj, key, value);
        }
        if (derefOptions.cloneReferences && !resolved.circular && isObject(replacement)) {
          replacement = cloneWithReplacements(replacement, [], derefOptions, traversal.clones);
        }
        replaceReference(obj, key, replacement, derefOptions, value);
      } else if (isObject(value) && parents.has(value)) {
        result.circular = foundCircularReference(Pointer.join(path, key), $refs, options);
      } else {
        // Ordinary objects are updated in place. Don't read or assign a getter again.
        const nested = crawl(child, childPath, parents, traversal, $refs, options, depth + 1, true);
        result.circular ||= nested.circular;
      }
    }
  }

  parents.delete(obj);
  if (result.circular) {
    processedObjects.set(obj, (processedObjects.get(obj) ?? state) | Visit.Circular);
  }
  return result;
}

/** Resolve one reference and walk its target unless that would close a cycle. */
function dereference$Ref<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  $ref: ReferenceObject,
  location: ReferenceLocation,
  pathFromRoot: string,
  parents: Set<object>,
  traversal: Traversal,
  $refs: $Refs<S, O>,
  options: O,
  depth: number,
): Dereferenced {
  const { path, scopeBase, dynamicIdScope } = location;
  const reference = $ref.$ref;
  const resolutionBase = referenceBase(reference, location, options.dereference?.externalReferenceResolution);
  const {
    uri,
    local,
    path: $refPath,
  } = $refs._resolveTarget(resolutionBase, reference, path, traversal.resolution.limits);

  // Use one key for relative and absolute spellings of a root fragment.
  // Retain the original token when possible instead of a separate absolute
  // URL (or a slice retaining that URL) for every property in the schema.
  const root = $refs._getRoot().path;
  const fragment =
    $refPath[root.length] === "#" && url.stripHash($refPath) === root ? $refPath.slice(root.length) : $refPath;
  const cacheKey = fragment === reference ? reference : fragment;
  const cache = traversal.cache.get(cacheKey);
  const extended = $Ref.isExtended$Ref($ref);
  // Different references to one URI can have different siblings. Only reuse
  // the same authored reference at the same physical location and URI scope.
  const prior = extended && traversal.extended?.get($ref);
  if (prior && prior.path === path && prior.scopeBase === scopeBase && prior.target === $refPath) {
    return prior.result;
  }

  // Extended references must merge and crawl their own siblings even when the cached target is
  // circular. Returning the cached target directly would silently discard those properties.
  if (cache && !extended) {
    if (!cache.circular) {
      return cache;
    }
    // A relative $ref left by "ignore" may only be valid at the original
    // occurrence. Rewritten cycles can be shared by their resolved URI.
    if (cache.relocated || !$Ref.is$Ref(cache.value) || cache.value.$ref === reference) {
      foundCircularReference(path, $refs, options);
      return cache;
    }
  }

  if (extended) {
    // A path matcher or an active cycle can prevent reuse of a completed merge.
    // Count the extra lookup and traversal even though the merged object is new.
    countVisit(traversal, $ref, 10 + Object.keys($ref).length, traversal.processedObjects.get($ref) ?? 0);
  }
  const pointer = $refs._resolve($refPath, path, options, undefined, true, traversal.resolution);

  if (pointer === null) {
    return {
      circular: false,
      value: null,
    };
  }

  // Check for circular references
  const directCircular = pointer.circular;
  let circular = directCircular || pointer.chainCircular || (isObject(pointer.value) && parents.has(pointer.value));
  if (circular) {
    foundCircularReference(path, $refs, options);
  }

  // Dereference the JSON reference
  let dereferencedValue = extended
    ? $Ref.dereference($ref, pointer.value, options, traversal.resolution.limits.merges, traversal.resolution.sources)
    : pointer.value;
  const targetLocation = pointer.location;
  const dereferencedLocation = extended
    ? locateMergedValue(
        $refs,
        dereferencedValue,
        targetLocation,
        location,
        options.dereference?.mergeKeys ?? true,
        traversal.resolution.sources,
      )
    : targetLocation;

  // Crawl the dereferenced value (unless it's circular)
  if (!circular) {
    // Pointer resolution has already applied every $id scope along the resolved path. Re-applying
    // the resolved value's $id here would duplicate relative folder-changing identifiers.
    const occurrence: Traversal = traversal.pending
      ? { ...traversal, processedObjects: new WeakMap(), pending: [] }
      : traversal;
    const dereferenced = crawl(dereferencedLocation, pathFromRoot, parents, occurrence, $refs, options, depth + 1);
    circular = dereferenced.circular;
    dereferencedValue = dereferenced.value;
    if (occurrence.pending && traversal.pending) {
      if (!circular) {
        dereferencedValue = cloneWithReplacements(
          dereferencedValue,
          occurrence.pending,
          options.dereference ?? {},
          traversal.clones,
        );
      } else if (options.dereference?.circular !== "ignore") {
        // Back-edges must refer to the original object, not a copy.
        for (const change of occurrence.pending) {
          traversal.pending.push(change);
        }
      }
    }
    if (circular && cache?.circular) {
      foundCircularReference(path, $refs, options);
    }
  }

  let relocated = false;
  if (circular && !directCircular && options.dereference?.circular === "ignore") {
    // The user has chosen to "ignore" circular references, so don't change the value
    dereferencedValue = $ref;
  } else if (pointer.chainCircular && $Ref.is$Ref(dereferencedValue)) {
    // A local cycle already points at its definition. Never move it to the
    // last consumer. A fragment imported from another document or $id would
    // instead select an unrelated value in the receiving resource.
    const targetDocument = url.stripHash(pointer.$ref.sourcePath ?? pointer.$ref.path);
    if (targetDocument !== root || url.stripHash(scopeBase) !== url.stripHash(targetLocation.scopeBase)) {
      // Only an unscoped direct self-reference can use the insertion path.
      const useInsertionPath = directCircular && !dynamicIdScope && !targetLocation.dynamicIdScope;
      // Relocated cycles keep their canonical URI unless another document owns it.
      const keepId = local && !(traversal.conflictingIds ??= $refs._aliasConflicts().resources).has(local.value);
      dereferencedValue = { ...dereferencedValue, $ref: useInsertionPath ? pathFromRoot : keepId ? uri : $refPath };
      relocated = true;
    }
  }

  const dereferencedObject = {
    circular,
    relocated,
    value: dereferencedValue,
  };

  // A relocated circular marker has no traversed children, so its identity
  // can be shared even when other replacements depend on their paths.
  if (extended && !circular) {
    traversal.extended?.set($ref, { path, scopeBase, target: $refPath, result: dereferencedObject });
  } else if (!extended && (!traversal.pending || relocated)) {
    traversal.cache.set(cacheKey, dereferencedObject);
  }

  return dereferencedObject;
}

/**
 * Clone the target and its edited parents together. structuredClone preserves
 * identity within a single call, so each parent points into the new target,
 * even for arrays and shared objects. No source object is modified.
 */
function cloneWithReplacements(
  value: unknown,
  changes: Replacement[],
  options: DeepPartial<DereferenceOptions>,
  budget: Traversal["clones"],
) {
  // Charge the graph before allocating it. structuredClone copies a shared
  // object only once per call. Inspect data properties without invoking getters.
  const parents = changes.map((change) => change.parent);
  const objects = new Set<object>(parents);
  if (isObject(value)) {
    objects.add(value);
  }
  countData(objects, (bytes) => budget.bytes.add(bytes), budget.properties);

  if (!changes.length) {
    return isObject(value) ? structuredClone(value) : value;
  }
  const copy = structuredClone({ value, parents });
  for (const [index, change] of changes.entries()) {
    replaceReference(copy.parents[index], change.key, change.value, options);
  }
  return copy.value;
}

function replaceReference(
  parent: Record<string, unknown>,
  key: string,
  value: unknown,
  options: DeepPartial<DereferenceOptions>,
  reference = parent[key],
) {
  // Shared paths can schedule the same deferred write more than once.
  if (!$Ref.is$Ref(reference)) {
    return;
  }
  parent[key] = value;
  if (options.preservedProperties && !Array.isArray(reference) && isObject(value) && !Array.isArray(value)) {
    for (const prop of options.preservedProperties) {
      if (prop !== undefined && Object.hasOwn(reference, prop)) {
        value[prop] = reference[prop];
      }
    }
  }
  options.onDereference?.(reference.$ref, value, parent, key);
}

function foundCircularReference<S extends object, O extends ParserOptions<S>>(
  keyPath: string,
  $refs: $Refs<S, O>,
  options: O,
): true {
  $refs.circular = true;
  options.dereference?.onCircular?.(keyPath);

  if (!options.dereference?.circular) {
    throw new ReferenceError(`Circular $ref pointer found at ${keyPath}`);
  }
  return true;
}
