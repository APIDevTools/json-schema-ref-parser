import $Ref, { PropertyBudget, ResolutionContext, type ReferenceObject } from "./ref.js";
import { isScalar, schemaObject } from "./util/object.js";
import Pointer from "./pointer.js";
import * as url from "./util/url.js";
import { getSchemaBasePath, type LegacyIdScope } from "./util/schema-resources.js";
import type $Refs from "./refs.js";
import {
  defaultDereferenceExcludedPathMatcher,
  type DeepPartial,
  type DereferenceOptions,
  type ParserOptions,
} from "./options.js";
import { type $RefParser, type JSONSchema } from "./index.js";
import { TimeoutError } from "./util/errors.js";
import {
  getReferenceLocation,
  isObject,
  locateChild,
  locateMergedValue,
  rememberScalarSource,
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

interface Traversal {
  processedObjects: Map<object, boolean>;
  cache: Map<string, Dereferenced & { relocated: boolean }>;
  extended?: WeakMap<ReferenceObject, { path: string; scopeBase: string; target: string; result: Dereferenced }>;
  resolution: ResolutionContext;
  clones: PropertyBudget;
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
) {
  const start = Date.now();
  const root = parser.$refs._getRoot();
  const rootScopeBase = root.dynamicIdScope ? getSchemaBasePath(root.path, parser.schema) : root.path;
  const derefOptions = options.dereference ?? {};
  // A clone's exclusions depend on its location. Keep the original graph intact
  // for pointer lookups until every occurrence has been evaluated.
  const traversal: Traversal = {
    processedObjects: new Map(),
    cache: new Map(),
    resolution: new ResolutionContext(derefOptions.maxMergedProperties),
    clones: new PropertyBudget("maxClonedProperties", derefOptions.maxClonedProperties),
  };
  if (!derefOptions.excludedPathMatcher || derefOptions.excludedPathMatcher === defaultDereferenceExcludedPathMatcher) {
    traversal.extended = new WeakMap();
  } else if (derefOptions.cloneReferences) {
    traversal.pending = [];
  }
  const dereferenced = crawl<S, O>(
    parser.schema,
    root.path,
    rootScopeBase,
    root.dynamicIdScope,
    root.legacyIdScope,
    "#",
    new Set(),
    traversal,
    parser.$refs,
    options,
    start,
    0,
  );
  if (traversal.pending) {
    for (const change of traversal.pending) {
      replaceReference(change.parent, change.key, change.value, derefOptions);
    }
  }
  parser.$refs.circular = dereferenced.circular;
  parser.schema = isScalar(dereferenced.value) ? dereferenced.value : schemaObject<S>(dereferenced.value);
}

/**
 * Recursively crawls the given value, and dereferences any JSON references.
 *
 * @param obj - The value to crawl. If it's not an object or array, it will be ignored.
 * @param path - The full path of `obj`, possibly with a JSON Pointer in the hash
 * @param pathFromRoot - The path of `obj` from the schema root
 * @param parents - The objects on the current traversal path
 * @param traversal - Visited objects and either shared results or pending path-specific replacements
 * @param $refs
 * @param options
 * @param startTime - The time when the dereferencing started
 * @param depth - The current recursion depth
 * @returns
 */
function crawl<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  obj: unknown,
  path: string,
  scopeBase: string,
  dynamicIdScope: boolean,
  legacyIdScope: LegacyIdScope,
  pathFromRoot: string,
  parents: Set<object>,
  traversal: Traversal,
  $refs: $Refs<S, O>,
  options: O,
  startTime: number,
  depth: number,
  location?: ReferenceLocation,
): Dereferenced {
  const { processedObjects, pending } = traversal;
  const result: Dereferenced = {
    value: obj,
    circular: false,
  };

  checkDereferenceTimeout<S, O>(startTime, options);

  const derefOptions = options.dereference ?? {};
  const maxDepth = derefOptions.maxDepth ?? 500;
  if (depth > maxDepth) {
    throw new RangeError(
      `Maximum dereference depth (${maxDepth}) exceeded at ${pathFromRoot}. ` +
        `This likely indicates an extremely deep or recursive schema. ` +
        `You can increase this limit with the dereference.maxDepth option.`,
    );
  }
  if (!isObject(obj)) {
    return result;
  }
  const isExcludedPath = derefOptions.excludedPathMatcher || (() => false);

  // Ignored cycles may depend on the current ancestry. Completed acyclic
  // subgraphs can be shared even in this mode.
  if (!processedObjects.has(obj) || (derefOptions.circular === "ignore" && processedObjects.get(obj))) {
    if (!ArrayBuffer.isView(obj) && !isExcludedPath(pathFromRoot, obj)) {
      parents.add(obj);
      processedObjects.set(obj, false);
      const currentLocation = location ||
        getReferenceLocation($refs, obj) || {
          value: obj,
          path,
          scopeBase,
          dynamicIdScope,
          legacyIdScope,
        };

      if ($Ref.isAllowed$Ref(obj, options)) {
        const dereferenced = dereference$Ref(
          obj,
          currentLocation.path,
          currentLocation.scopeBase,
          currentLocation.dynamicIdScope,
          pathFromRoot,
          parents,
          traversal,
          $refs,
          options,
          startTime,
          depth,
          currentLocation,
        );
        result.circular = dereferenced.circular;
        result.value = dereferenced.value;
      } else {
        for (const key of Object.keys(obj)) {
          checkDereferenceTimeout<S, O>(startTime, options);

          const keyPathFromRoot = Pointer.join(pathFromRoot, key);
          const descriptor = Object.getOwnPropertyDescriptor(obj, key);
          if (descriptor?.get && isExcludedPath(keyPathFromRoot, undefined)) {
            continue;
          }

          const value = obj[key];

          if (isExcludedPath(keyPathFromRoot, value)) {
            continue;
          }

          const childLocation = locateChild($refs, currentLocation, key, value);
          let circular: boolean;

          if ($Ref.isAllowed$Ref(value, options)) {
            const dereferenced = dereference$Ref(
              value,
              childLocation.path,
              childLocation.scopeBase,
              childLocation.dynamicIdScope,
              keyPathFromRoot,
              parents,
              traversal,
              $refs,
              options,
              startTime,
              depth,
              childLocation,
            );
            circular = dereferenced.circular;
            // Avoid pointless mutations; breaks frozen objects to no profit
            if (obj[key] !== dereferenced.value) {
              let assignedValue = dereferenced.value;
              if (pending) {
                pending.push({ parent: obj, key, value: assignedValue });
              } else {
                if (!isObject(assignedValue) && $Ref.isExtended$Ref(value)) {
                  rememberScalarSource(options, obj, key, value);
                }
                if (derefOptions.cloneReferences && !circular && isObject(assignedValue)) {
                  assignedValue = cloneWithReplacements(assignedValue, [], derefOptions, traversal.clones);
                }
                replaceReference(obj, key, assignedValue, derefOptions);
              }
            }
          } else {
            if (!isObject(value) || !parents.has(value)) {
              const dereferenced = crawl(
                value,
                childLocation.path,
                childLocation.scopeBase,
                childLocation.dynamicIdScope,
                childLocation.legacyIdScope,
                keyPathFromRoot,
                parents,
                traversal,
                $refs,
                options,
                startTime,
                depth + 1,
                childLocation,
              );
              circular = dereferenced.circular;
              // Avoid pointless mutations; breaks frozen objects to no profit
              if (obj[key] !== dereferenced.value) {
                obj[key] = dereferenced.value;
              }
            } else {
              circular = foundCircularReference(Pointer.join(path, key), $refs, options);
            }
          }

          // Set the "isCircular" flag if this or any other property is circular
          result.circular = result.circular || circular;
        }
      }

      parents.delete(obj);
      processedObjects.set(obj, result.circular);
    }
  } else {
    result.circular = processedObjects.get(obj) || false;
  }

  return result;
}

/**
 * Dereferences the given JSON Reference, and then crawls the resulting value.
 *
 * @param $ref - The JSON Reference to resolve
 * @param path - The full path of `$ref`, possibly with a JSON Pointer in the hash
 * @param pathFromRoot - The path of `$ref` from the schema root
 * @param parents - The objects on the current traversal path
 * @param traversal - Visited objects and either shared results or pending path-specific replacements
 * @param $refs
 * @param options
 * @returns
 */
function dereference$Ref<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  $ref: ReferenceObject,
  path: string,
  scopeBase: string,
  dynamicIdScope: boolean,
  pathFromRoot: string,
  parents: Set<object>,
  traversal: Traversal,
  $refs: $Refs<S, O>,
  options: O,
  startTime: number,
  depth: number,
  location: ReferenceLocation,
): Dereferenced {
  const isExternalRef = $Ref.isExternal$Ref($ref);
  const shouldResolveOnCwd = isExternalRef && options?.dereference?.externalReferenceResolution === "root";
  const resolutionBase = shouldResolveOnCwd ? url.cwd() : dynamicIdScope ? scopeBase : path;
  const $refPath = url.resolve(resolutionBase, $ref.$ref);

  const cache = traversal.cache.get($refPath);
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
    if (cache.relocated || !$Ref.is$Ref(cache.value) || cache.value.$ref === $ref.$ref) {
      foundCircularReference(path, $refs, options);
      return cache;
    }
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
  let dereferencedValue = $Ref.dereference($ref, pointer.value, options, traversal.resolution.merges);
  const targetLocation = pointer.location;
  const dereferencedLocation = extended
    ? locateMergedValue($refs, dereferencedValue, targetLocation, location, options.dereference?.mergeKeys ?? true)
    : targetLocation;

  // Crawl the dereferenced value (unless it's circular)
  if (!circular) {
    // Pointer resolution has already applied every $id scope along the resolved path. Re-applying
    // the resolved value's $id here would duplicate relative folder-changing identifiers.
    const occurrence: Traversal = traversal.pending
      ? { ...traversal, processedObjects: new Map(), pending: [] }
      : traversal;
    const dereferenced = crawl(
      dereferencedValue,
      dereferencedLocation.path,
      dereferencedLocation.scopeBase,
      dereferencedLocation.dynamicIdScope,
      dereferencedLocation.legacyIdScope,
      pathFromRoot,
      parents,
      occurrence,
      $refs,
      options,
      startTime,
      depth + 1,
      dereferencedLocation,
    );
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
    if (
      targetDocument !== $refs._getRoot().path ||
      url.stripHash(scopeBase) !== url.stripHash(targetLocation.scopeBase)
    ) {
      // Only an unscoped direct self-reference can use the insertion path.
      const useInsertionPath = directCircular && !dynamicIdScope && !targetLocation.dynamicIdScope;
      dereferencedValue = { ...dereferencedValue, $ref: useInsertionPath ? pathFromRoot : $refPath };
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
    traversal.cache.set($refPath, dereferencedObject);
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
  budget: PropertyBudget,
) {
  // Charge the graph before allocating it. structuredClone copies a shared
  // object only once per call. Inspect data properties without invoking getters.
  const parents = changes.map((change) => change.parent);
  const objects = new Set(parents);
  if (isObject(value)) {
    objects.add(value);
  }
  for (const node of objects) {
    if (ArrayBuffer.isView(node)) {
      continue;
    }
    const keys = Object.keys(node);
    budget.add(keys.length);
    for (const key of keys) {
      const child: unknown = Object.getOwnPropertyDescriptor(node, key)?.value;
      if (isObject(child)) {
        objects.add(child);
      }
    }
  }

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
) {
  // Shared paths can schedule the same field more than once, including in a clone.
  const reference = parent[key];
  if (!$Ref.is$Ref(reference)) {
    return;
  }
  parent[key] = value;
  if (options.preservedProperties && !Array.isArray(reference) && isObject(value) && !Array.isArray(value)) {
    for (const prop of options.preservedProperties) {
      if (prop !== undefined && prop in reference) {
        value[prop] = reference[prop];
      }
    }
  }
  options.onDereference?.(reference.$ref, value, parent, key);
}

/**
 * Check if we've run past our allowed timeout and throw an error if we have.
 *
 * @param startTime - The time when the dereferencing started.
 * @param options
 */
function checkDereferenceTimeout<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  startTime: number,
  options: O,
): void {
  if (options && options.timeoutMs) {
    if (Date.now() - startTime > options.timeoutMs) {
      throw new TimeoutError(options.timeoutMs);
    }
  }
}

/**
 * Called when a circular reference is found.
 * It sets the {@link $Refs#circular} flag, executes the options.dereference.onCircular callback,
 * and throws an error if options.dereference.circular is false.
 *
 * @param keyPath - The JSON Reference path of the circular reference
 * @param $refs
 * @param options
 * @returns - always returns true, to indicate that a circular reference was found
 */
function foundCircularReference<S extends object, O extends ParserOptions<S>>(
  keyPath: string,
  $refs: $Refs<S, O>,
  options: O,
): true {
  $refs.circular = true;
  options.dereference?.onCircular?.(keyPath);

  if (!options.dereference?.circular) {
    const error = new ReferenceError(`Circular $ref pointer found at ${keyPath}`);
    throw error;
  }
  return true;
}
