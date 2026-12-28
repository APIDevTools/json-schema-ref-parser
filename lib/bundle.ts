import $Ref, { type ReferenceObject } from "./ref.js";
import { assertPathsFit, LookupSteps, type OperationLimits, ResolutionContext } from "./util/limits.js";
import Pointer from "./pointer.js";
import * as url from "./util/url.js";
import {
  countSharedScope,
  getSchemaBasePath,
  getSchemaId,
  getSchemaIdMode,
  type LegacyIdScope,
  ScopeVisits,
  usesDynamicIdScope,
} from "./util/schema-resources.js";
import { isObject, locateChild, type ReferenceLocation } from "./util/reference-location.js";
import type { default as $Refs, LocalAlias } from "./refs.js";
import type $RefParser from "./index.js";
import type { ParserOptions } from "./index.js";
import type { JSONSchema } from "./index.js";
import type { BundleOptions } from "./options.js";
import { defaultBundleExcludedPathMatcher } from "./options.js";

interface InventoryEntry {
  $ref: ReferenceObject;
  /** Initially the reference itself. Inlining can replace it with a scalar or a merged object. */
  currentValue: unknown;
  parent: Record<string, unknown>;
  key: string | null;
  pathFromRoot: string;
  depth: number;
  file: string;
  hash: string;
  value: unknown;
  circular: boolean;
  extended: boolean;
  external: boolean;
  nestedResource: boolean;
  indirections: number;
  scopeBase: string;
  dynamicIdScope: boolean;
  nestedIdScope: boolean;
  targetResourceBase: string;
  targetResourceId: string | undefined;
  rootReference: string | undefined;
  embeddedTargetPath?: string;
  targetOrigin: TargetOrigin | undefined;
  preserveReference?: boolean;
}

// Only descendants reached through a resolved target move with that target.
// Literal siblings at the same logical path stay at the authored reference.
interface TargetOrigin {
  entry: InventoryEntry;
  path: string;
  parent: TargetOrigin | undefined;
}

interface ImportedResource {
  base: string;
  keyword: "$id" | "id";
}

interface CrawlContext<S extends object, O extends ParserOptions<S>> {
  $refs: $Refs<S, O>;
  options: O;
  isExcludedPath: BundleOptions["excludedPathMatcher"];
  inventory: InventoryEntry[];
  resolution: ResolutionContext;
  multipleScopes: boolean;
  direct: Map<ReferenceObject, string> | undefined;
  conflicts: { resources: Set<object>; documents: Set<string> };
  seen: Set<object>;
  isInRoot: (value: unknown) => boolean;
  mergedTargets: Map<string, ReferenceLocation>;
  resources: Map<object, ImportedResource>;
  preservedRefs: WeakSet<object>;
}
/**
 * Bundles all external JSON references into the main JSON schema, thus resulting in a schema that
 * only has *internal* references, not any *external* references.
 * This method mutates the JSON schema object, adding new references and re-mapping existing ones.
 *
 * @param parser
 * @param options
 */
function bundle<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  parser: $RefParser<S, O>,
  options: O,
) {
  const root = parser.$refs._getRoot();
  let rootScopeBase = root.dynamicIdScope ? getSchemaBasePath(root.path, parser.schema) : root.path;

  // Build an inventory of all $ref pointers in the JSON Schema
  const inventory: InventoryEntry[] = [];
  const embeddedResources = new Set<$Ref<S, O> | LocalAlias>();
  const matcher = options.bundle?.excludedPathMatcher;
  const isExcludedPath = matcher && matcher !== defaultBundleExcludedPathMatcher ? matcher : undefined;
  const direct =
    !isExcludedPath && !options.bundle?.onBundle && parser.$refs._isSingleResource()
      ? new Map<ReferenceObject, string>()
      : undefined;
  const context: CrawlContext<S, O> = {
    $refs: parser.$refs,
    options,
    isExcludedPath,
    inventory,
    multipleScopes: false,
    direct,
    resolution: new ResolutionContext(parser.$refs._limits),
    conflicts: parser.$refs._aliasConflicts(),
    seen: new Set(),
    isInRoot: createObjectLookup(parser.schema),
    mergedTargets: new Map(),
    resources: new Map(),
    preservedRefs: new WeakSet(),
  };
  crawl<S, O>(
    parser,
    "schema",
    {
      value: parser.schema,
      path: root.path + "#",
      scopeBase: rootScopeBase,
      dynamicIdScope: root.dynamicIdScope,
      legacyIdScope: root.legacyIdScope,
    },
    false,
    "#",
    0,
    0,
    embeddedResources,
    context,
  );

  // A direct pointer in a single document cannot compete for an inlining
  // site. Defer writes until all lookups have read the original document.
  if (direct) {
    direct.forEach((hash, ref) => {
      parser.$refs._limits.check();
      ref.$ref = hash;
    });
    if (!inventory.length && !context.multipleScopes && isObject(parser.schema)) {
      if (options.bundle?.optimizeInternalRefs !== false) {
        optimizeDirectReferences(parser.schema, direct, context.seen, parser.$refs._limits);
      }
      return;
    }
  }

  // The inventory has already resolved these references into physical paths.
  // Keep the authoritative ID when the documents share a namespace in the bundle.
  for (const value of context.conflicts.resources) {
    parser.$refs._limits.check();
    const resource = context.resources.get(value);
    if (resource && isObject(value)) {
      if (value === parser.schema) {
        // Keep the root's identifier rules active on the next read.
        rootScopeBase = root.path;
        value[resource.keyword] = rootScopeBase;
      } else {
        delete value[resource.keyword];
      }
      context.resources.delete(value);
    }
  }

  // Get the root schema's $id (if any) for qualifying refs inside sub-schemas with their own $id
  const rootId = getSchemaId(parser.schema);

  // Remap all $ref pointers
  const generatedRefs = new Map<object, string>();
  embedSharedTargets(parser.schema, inventory, root.legacyIdScope, context.preservedRefs, parser.$refs._limits);
  remap<S, O>(inventory, options, generatedRefs, context.resources, parser.$refs._limits, rootId, rootScopeBase);

  finalizeReferences(
    parser.schema,
    inventory,
    direct,
    generatedRefs,
    context.resources,
    rootScopeBase,
    root.dynamicIdScope,
    root.legacyIdScope,
    options.bundle ?? {},
    parser.$refs,
  );
}

/**
 * Recursively crawls the given value, and inventories all JSON references.
 *
 * @param parent - The object containing the value to crawl. If the value is not an object or array, it will be ignored.
 * @param key - The property key of `parent` to be crawled
 * @param location - The source document and URI scope of the property being crawled
 * @param pathFromRoot - The path of the property being crawled, from the schema root
 * @param depth - Number of pointer tokens in that path
 * @param indirections
 */
function crawl<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  parent: unknown,
  key: string | null,
  location: ReferenceLocation,
  nestedIdScope: boolean,
  pathFromRoot: string,
  depth: number,
  indirections: number,
  embeddedResources: Set<$Ref<S, O> | LocalAlias>,
  context: CrawlContext<S, O>,
  targetOrigin?: TargetOrigin,
  matcherAlreadyChecked = false,
) {
  const { $refs, options, isExcludedPath } = context;
  $refs._limits.check();
  if (!isObject(parent)) {
    return;
  }
  const obj = key === null ? parent : parent[key];
  const bundleOptions = options.bundle ?? {};

  if (isObject(obj) && !ArrayBuffer.isView(obj) && (matcherAlreadyChecked || !isExcludedPath?.(pathFromRoot, obj))) {
    // Visit each parent's keys once, even in shared or circular graphs. A shared
    // $ref still needs one inventory entry per distinct slot that holds it.
    const visited = context.seen.has(obj);
    const isRef = $Ref.isAllowed$Ref(obj, options);
    if (visited && (!isRef || key === null)) {
      return;
    }
    context.seen.add(obj);
    if (location.dynamicIdScope && (targetOrigin?.entry.external || context.conflicts.resources.has(obj))) {
      const id = getSchemaId(obj, location.legacyIdScope);
      if (id && !id.startsWith("#")) {
        context.resources.set(obj, {
          base: location.scopeBase,
          keyword: location.legacyIdScope === "draft-04" ? "id" : "$id",
        });
      }
    }
    if (isRef) {
      // Inlining removes $ref, which would activate an otherwise ignored legacy identifier.
      const legacy = location.legacyIdScope;
      if (pathFromRoot !== "#" && legacy && Object.hasOwn(obj, legacy === "draft-04" ? "id" : "$id")) {
        context.preservedRefs.add(obj);
      }
      inventory$Ref(
        obj,
        parent,
        key,
        location,
        nestedIdScope,
        pathFromRoot,
        depth,
        indirections,
        embeddedResources,
        context,
        targetOrigin,
      );
      if (visited || !$Ref.isExtended$Ref(obj)) {
        return;
      }
    }
    // Crawl the object in a specific order that's optimized for bundling.
    // This is important because it determines how `pathFromRoot` gets built,
    // which later determines which keys get dereferenced and which ones get remapped
    const keys = Object.keys(obj).sort((a, b) => {
      // Most people will expect references to be bundled into the the "definitions" property,
      // so we always crawl that property first, if it exists.
      if (a === "definitions" || a === "$defs") {
        return -1;
      } else if (b === "definitions" || b === "$defs") {
        return 1;
      } else {
        // Otherwise, crawl the keys based on their length.
        // This produces the shortest possible bundled references
        return a.length - b.length;
      }
    });

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      $refs._limits.check();
      if (isRef && key === "$ref") {
        continue;
      }
      if (
        isExcludedPath &&
        Object.getOwnPropertyDescriptor(obj, key)?.get &&
        isExcludedPath(Pointer.join(pathFromRoot, key), undefined)
      ) {
        continue;
      }

      const value = obj[key];
      if (!isExcludedPath && !location.child && !isObject(value)) {
        continue;
      }
      const keyPathFromRoot = Pointer.join(pathFromRoot, key);
      if (isExcludedPath?.(keyPathFromRoot, value)) {
        continue;
      }

      const child = locateChild($refs, location, key, value, context.resolution.lookup);
      const childHasSchemaIdentifier = child.dynamicIdScope && hasSchemaIdentifier(value, child.legacyIdScope);
      if (child.dynamicIdScope && (childHasSchemaIdentifier || child.legacyIdScope !== location.legacyIdScope)) {
        context.multipleScopes = true;
      }
      let childEmbeddedResources = embeddedResources;
      if (childHasSchemaIdentifier) {
        const resource =
          $refs._localAlias(child.scopeBase, child.path) ?? $refs._aliases[url.stripHash(child.scopeBase)];
        if (resource && resource.value === value) {
          childEmbeddedResources = new Set(embeddedResources);
          childEmbeddedResources.add(resource);
        }
      }

      crawl(
        obj,
        key,
        child,
        nestedIdScope || childHasSchemaIdentifier,
        keyPathFromRoot,
        depth + 1,
        indirections,
        childEmbeddedResources,
        context,
        targetOrigin,
        true,
      );

      if (bundleOptions.onBundle && $Ref.is$Ref(value)) {
        bundleOptions.onBundle(value.$ref, obj[key], obj, key);
      }
    }
  }
}

/**
 * Inventories the given JSON Reference (i.e. records detailed information about it so we can
 * optimize all $refs in the schema), and then crawls the resolved value.
 *
 * @param $ref - The reference found at this location
 * @param $refParent - The object that contains a JSON Reference as one of its keys
 * @param $refKey - The key in `$refParent` that is a JSON Reference
 * @param location - The original path and URI scope of the JSON reference
 * @param indirections - Number of references traversed before this one
 * @param pathFromRoot - The path of the JSON Reference at `$refKey`, from the schema root
 */
function inventory$Ref<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  $ref: ReferenceObject,
  $refParent: Record<string, unknown>,
  $refKey: string | null,
  location: ReferenceLocation,
  nestedIdScope: boolean,
  pathFromRoot: string,
  depth: number,
  indirections: number,
  embeddedResources: Set<$Ref<S, O> | LocalAlias>,
  context: CrawlContext<S, O>,
  targetOrigin?: TargetOrigin,
) {
  const { $refs, options, inventory } = context;
  const { path, scopeBase, dynamicIdScope } = location;
  const shouldResolveOnCwd = $Ref.isExternal$Ref($ref) && options.dereference?.externalReferenceResolution === "root";
  const resolutionBase = shouldResolveOnCwd ? url.cwd() : dynamicIdScope ? scopeBase : path;
  const {
    uri,
    local,
    path: $refPath,
  } = $refs._resolveTarget(resolutionBase, $ref.$ref, path, context.resolution.limits);
  const refFile = url.stripHash($refPath);
  const root = $refs._getRoot();
  const rootReference =
    refFile === root.path || $refs._aliases[refFile]?.value === root.value ? url.getHash($refPath) : undefined;
  const pointer = $refs._resolve($refPath, pathFromRoot, options, undefined, true, context.resolution);
  if (pointer === null) {
    return;
  }
  // Resolving a chain through an extended reference creates a fresh merged
  // object. Every occurrence of the same non-circular target must inventory
  // and update the instance that will actually be embedded in the bundle.
  let target = pointer.location;
  if (target.child && !pointer.circular && !pointer.chainCircular) {
    const shared = context.mergedTargets.get($refPath);
    if (shared) {
      target = shared;
    } else {
      context.mergedTargets.set($refPath, target);
    }
  }
  assertPathsFit(depth, pathFromRoot);
  const hash = url.getHash(pointer.path);
  let entry: InventoryEntry | undefined;
  if (
    context.direct &&
    rootReference !== undefined &&
    !nestedIdScope &&
    !pointer.indirections &&
    !pointer.chainCircular &&
    !pointer.circular
  ) {
    const ref = options.bundle?.optimizeInternalRefs === false ? rootReference : hash;
    // Keep the author's string when possible. A slice of a resolved URI
    // would otherwise retain its entire document path for each reference.
    context.direct.set($ref, $ref.$ref === ref ? $ref.$ref : ref);
  } else {
    const file = url.stripHash(pointer.path);
    const alias = $refs._aliases[file];
    // When IDs collide, a generic JSON root cannot use embedded URI scopes
    // to distinguish them after serialization. Use physical pointers there.
    const flattenScopes = !root.dynamicIdScope && context.conflicts.resources.size > 0;
    const embedded = embeddedResources.has(local ?? pointer.$ref) || (alias && context.isInRoot(pointer.$ref.value));
    const external = pointer.$ref !== root && (flattenScopes || context.conflicts.documents.has(file) || !embedded);
    // Local IDs have physical cache keys. If the ID survives in the bundle,
    // preserve its URI scope just as we do for a shared canonical alias.
    const keepLocalId =
      local && local.value !== root.value && !external && !context.conflicts.resources.has(local.value);
    const nestedResource = keepLocalId || (Boolean(alias) && pointer.$ref.value !== root.value);
    const targetResourceId = getSchemaId(pointer.$ref.value, alias ? pointer.$ref.legacyIdScope : undefined);
    const targetResourceBase = keepLocalId
      ? url.stripHash(uri)
      : alias
        ? pointer.$ref.path
        : pointer.$ref.dynamicIdScope
          ? getSchemaBasePath(pointer.$ref.path, pointer.$ref.value, undefined, $refs)
          : pointer.$ref.path;
    const extended = $Ref.isExtended$Ref($ref);
    indirections += pointer.indirections;

    if (extended && options.dereference?.mergeKeys !== false) {
      preserveOverlappingRefs($ref, target.value, context.preservedRefs);
    }
    // Group external aliases with their physical targets so serializing a
    // bundle cannot duplicate the same $id. Keep the URI scope for rewriting.
    const sourcePath = external && alias?.sourcePath;
    entry = {
      $ref, // The JSON Reference (e.g. {$ref: string})
      currentValue: $ref,
      parent: $refParent, // The object that contains this $ref pointer
      key: $refKey, // The key in `parent` that is the $ref pointer
      pathFromRoot, // The path to the $ref pointer, from the JSON Schema root
      depth, // How far from the JSON Schema root is this $ref pointer?
      file: sourcePath ? url.stripHash(sourcePath) : file,
      hash: sourcePath ? url.getHash(sourcePath) + hash.slice(1) : hash,
      value: target.value, // The resolved value of the $ref pointer
      circular: pointer.circular, // Is this $ref pointer DIRECTLY circular? (i.e. it references itself)
      extended, // Does this $ref extend its resolved value? (i.e. it has extra properties, in addition to "$ref")
      external, // Does this $ref pointer point to a file other than the main JSON Schema file?
      nestedResource, // Does this $ref resolve to an embedded schema resource with its own $id?
      indirections, // The number of indirect references that were traversed to resolve the value
      scopeBase, // The active schema-resource base at the location of this $ref
      dynamicIdScope, // Whether this $ref uses nested JSON Schema $id scopes
      nestedIdScope: !flattenScopes && nestedIdScope, // Whether this $ref will remain inside a non-root $id scope
      targetResourceBase, // The canonical URI of the resource containing the target
      targetResourceId,
      rootReference: keepLocalId ? undefined : rootReference,
      targetOrigin,
    };
    inventory.push(entry);
  }

  // A custom matcher must still see repeated occurrences of a target.
  if (!isObject(target.value) || (!context.isExcludedPath && context.seen.has(target.value))) {
    return;
  }

  // Recursively crawl the resolved value
  const resolvedNestedIdScope =
    nestedIdScope || (pointer.$ref.dynamicIdScope && hasSchemaIdentifier(pointer.value, pointer.legacyIdScope));
  let resolvedEmbeddedResources = embeddedResources;
  if (pointer.value === pointer.$ref.value && hasSchemaIdentifier(pointer.$ref.value, pointer.$ref.legacyIdScope)) {
    resolvedEmbeddedResources = new Set(embeddedResources);
    resolvedEmbeddedResources.add(pointer.$ref);
    if (pointer.$ref.dynamicIdScope) {
      const resource =
        $refs._localAlias(pointer.scopeBase, pointer.location.path) ?? $refs._aliases[url.stripHash(pointer.scopeBase)];
      if (resource && resource.value === pointer.value) {
        resolvedEmbeddedResources.add(resource);
      }
    }
  }
  crawl(
    target.value,
    null,
    target,
    resolvedNestedIdScope,
    pathFromRoot,
    depth,
    indirections + 1,
    resolvedEmbeddedResources,
    context,
    entry ? { entry, path: pathFromRoot, parent: targetOrigin } : targetOrigin,
  );
}

/**
 * Deep merge selects keywords before dereferencing them. Inlining either side
 * of an overlapping $ref ahead of that merge would introduce the referenced
 * schema's keywords on the other side, even when its $ref was overridden.
 */
function preserveOverlappingRefs(source: object, target: unknown, refs: WeakSet<object>) {
  const seen = new WeakMap<object, WeakSet<object>>();
  function visit(left: object, right: object) {
    let partners = seen.get(left);
    if (partners?.has(right)) {
      return;
    }
    if (!partners) {
      partners = new WeakSet();
      seen.set(left, partners);
    }
    partners.add(right);
    for (const key of Object.keys(left)) {
      if (key === "$ref") {
        continue;
      }
      const a: unknown = Object.getOwnPropertyDescriptor(left, key)?.value;
      const b: unknown = Object.getOwnPropertyDescriptor(right, key)?.value;
      if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) || Array.isArray(b)) {
        continue;
      }
      // Looking at data descriptors avoids evaluating getters on excluded paths.
      if (typeof Object.getOwnPropertyDescriptor(a, "$ref")?.value === "string") {
        refs.add(a);
      }
      if (typeof Object.getOwnPropertyDescriptor(b, "$ref")?.value === "string") {
        refs.add(b);
      }
      visit(a, b);
    }
  }
  if (target && typeof target === "object") {
    visit(source, target);
  }
}

/**
 * If every caller extends a target, inlining it several times would duplicate any
 * resource identifiers it contains. Inlining a caller inside its own target would
 * create a JavaScript cycle. Give these targets one unmodified definition.
 */
function embedSharedTargets(
  schema: unknown,
  inventory: InventoryEntry[],
  legacyIdScope: LegacyIdScope,
  preservedRefs: WeakSet<object>,
  limits: OperationLimits,
) {
  if (
    !isObject(schema) ||
    !inventory.some((entry) => entry.external && (entry.extended || preservedRefs.has(entry.$ref)))
  ) {
    return;
  }
  const byTarget = new Map<object | string, InventoryEntry[]>();
  const extendedByFile = new Map<string, PointerIndex<InventoryEntry>>();
  for (const entry of inventory) {
    limits.check();
    // A primitive cannot carry sibling properties that other pointers may address.
    if (
      preservedRefs.has(entry.$ref) ||
      (entry.extended && (entry.value === null || typeof entry.value !== "object"))
    ) {
      entry.preserveReference = true;
    }
    if (entry.preserveReference || (entry.value && typeof entry.value === "object")) {
      if (entry.external && entry.extended) {
        const index = extendedByFile.get(entry.file) ?? new PointerIndex<InventoryEntry>();
        index.set(entry.hash, entry);
        extendedByFile.set(entry.file, index);
      }
      const target = entry.value && typeof entry.value === "object" ? entry.value : entry.file + entry.hash;
      const group = byTarget.get(target);
      if (group) {
        group.push(entry);
      } else {
        byTarget.set(target, [entry]);
      }
    }
  }

  // A pointer into an overridden subtree also needs its unmodified source.
  const overriddenTargets = new Set<unknown>();
  for (const entry of inventory) {
    limits.check();
    extendedByFile.get(entry.file)?.ancestor(entry.hash, (ancestor, part) => {
      if (Object.hasOwn(ancestor.$ref, Pointer.parse("#/" + part)[0])) {
        overriddenTargets.add(ancestor.value);
      }
    });
  }

  const relocated = new Map<InventoryEntry, string>();
  const dynamicIdScope = usesDynamicIdScope(schema);
  const localResources = new Map<string, PointerIndex<{ hash: string; path: string }>>();
  const definitionsToAdd: InventoryEntry[] = [];
  for (const entries of byTarget.values()) {
    limits.check();
    const preserve = entries.some((entry) => entry.external && entry.preserveReference);
    if (
      (!preserve && entries.length < 2 && !overriddenTargets.has(entries[0].value)) ||
      entries.some((entry) => entry.external && !entry.extended && !entry.preserveReference)
    ) {
      continue;
    }
    const first = entries.find((entry) => entry.external);
    if (!first) {
      continue;
    }
    const paths = new PointerIndex<boolean>();
    for (const entry of entries) {
      paths.set(entry.pathFromRoot, true);
    }
    const recursive = entries.some((entry) => paths.ancestor(entry.pathFromRoot));
    if (!preserve && !recursive && !containsSchemaResource(first.value, legacyIdScope)) {
      continue;
    }
    const definition = createSharedDefinition(schema, first, legacyIdScope);
    definitionsToAdd.push(definition);
    const path = definition.pathFromRoot;
    for (const entry of entries) {
      relocated.set(entry, path);
      if (!dynamicIdScope) {
        // Generic JSON has no nested resource scopes on the next read. A
        // reference authored against this resource needs a document pointer.
        const hashes = localResources.get(entry.file) ?? new PointerIndex<{ hash: string; path: string }>();
        hashes.set(entry.hash, { hash: entry.hash, path });
        localResources.set(entry.file, hashes);
      }
    }
  }

  if (relocated.size) {
    // Children were inventoried through the original extended references. Their
    // file and scope remain the same, but their physical destination has moved.
    for (const entry of inventory) {
      limits.check();
      const match = !entry.external && localResources.get(entry.file)?.closest(entry.hash);
      if (match) {
        entry.embeddedTargetPath = Pointer.join(match.path, Pointer.parse("#" + entry.hash.slice(match.hash.length)));
      }
      for (let origin = entry.targetOrigin; origin; origin = origin.parent) {
        const destination = relocated.get(origin.entry);
        if (destination !== undefined) {
          entry.pathFromRoot = destination + entry.pathFromRoot.slice(origin.path.length);
          entry.depth = Pointer.parse(entry.pathFromRoot).length;
          break;
        }
      }
    }
    for (const definition of definitionsToAdd) {
      inventory.push(definition);
    }
  }
}

function createSharedDefinition(
  schema: Record<string, unknown>,
  first: InventoryEntry,
  legacyIdScope: LegacyIdScope,
): InventoryEntry {
  // OpenAPI and older JSON Schema dialects already define locations for named schemas.
  let candidate: unknown = schema;
  let ownerPath = "#";
  let keyword = legacyIdScope || ("definitions" in schema && !("$defs" in schema)) ? "definitions" : "$defs";
  if (typeof schema.openapi === "string") {
    candidate = schema.components ??= {};
    ownerPath = "#/components";
    keyword = "schemas";
  } else if (typeof schema.swagger === "string") {
    keyword = "definitions";
  }
  // JSON arrays cannot serialize named properties. An extended reference is
  // itself an object, so it can carry the definition even in a bare array.
  let definitions: Record<string, unknown> | undefined;
  if (isObject(candidate) && !Array.isArray(candidate)) {
    const existing = candidate[keyword];
    if (existing === undefined) {
      definitions = candidate[keyword] = {};
    } else if (isObject(existing) && !Array.isArray(existing)) {
      definitions = existing;
    }
  }
  if (!definitions) {
    ownerPath = first.pathFromRoot;
    keyword = "$defs";
    while (Object.hasOwn(first.$ref, keyword)) {
      keyword = "_" + keyword;
    }
    definitions = first.$ref[keyword] = {};
  }
  const fileName = first.file.split("/").pop() || "resource";
  // OpenAPI restricts component names to ASCII letters, digits, ".", "-" and "_".
  const name =
    keyword === "schemas" || typeof schema.swagger === "string" ? fileName.replace(/[^A-Za-z0-9._-]+/g, "_") : fileName;
  let key = name;
  let suffix = 2;
  while (Object.hasOwn(definitions, key)) {
    key = name + "-" + suffix++;
  }
  const path = Pointer.join(ownerPath, [keyword, key]);
  const ref = { $ref: first.file + first.hash };
  Object.defineProperty(definitions, key, { value: ref, enumerable: true, configurable: true, writable: true });
  return {
    ...first,
    $ref: ref,
    currentValue: ref,
    parent: definitions,
    key,
    pathFromRoot: path,
    depth: Pointer.parse(path).length,
    circular: false,
    extended: false,
    preserveReference: false,
  };
}

interface PointerNode<T> {
  value?: T;
  children?: Map<string, PointerNode<T>>;
}

/**
 * Index raw pointer segments once. Building and hashing each possible ancestor
 * string separately would repeatedly scan the same long path prefixes.
 */
class PointerIndex<T> {
  private readonly root: PointerNode<T> = {};

  set(path: string, value: T) {
    let node = this.root;
    for (const part of path.split("/")) {
      const children = (node.children ??= new Map<string, PointerNode<T>>());
      let child = children.get(part);
      if (!child) {
        child = {};
        children.set(part, child);
      }
      node = child;
    }
    node.value = value;
  }

  /** Return the nearest strict ancestor and optionally visit each overridden child. */
  ancestor(path: string, visit?: (ancestor: T, child: string) => void) {
    return this.closest(path, false, visit);
  }

  closest(path: string, includeSelf = true, visit?: (ancestor: T, child: string) => void) {
    let node: PointerNode<T> | undefined = this.root;
    let match: T | undefined;
    for (const part of path.split("/")) {
      if (node.value !== undefined) {
        match = node.value;
        visit?.(node.value, part);
      }
      node = node.children?.get(part);
      if (!node) {
        break;
      }
    }
    return includeSelf && node?.value !== undefined ? node.value : match;
  }
}

function containsSchemaResource(value: unknown, legacyIdScope: LegacyIdScope) {
  const seen = new Set<object>();
  function visit(node: unknown, legacy: LegacyIdScope): boolean {
    if (!node || typeof node !== "object" || ArrayBuffer.isView(node) || seen.has(node)) {
      return false;
    }
    seen.add(node);
    legacy = getSchemaIdMode(node, legacy);
    return (
      Boolean(getSchemaId(node, legacy)) ||
      Object.keys(node).some((key) => {
        // Inspect data properties without evaluating getters on excluded paths.
        const descriptor = Object.getOwnPropertyDescriptor(node, key);
        return descriptor && "value" in descriptor && visit(descriptor.value, legacy);
      })
    );
  }
  return visit(value, legacyIdScope);
}

/**
 * Re-maps every $ref pointer, so that they're all relative to the root of the JSON Schema.
 * Each referenced value is dereferenced EXACTLY ONCE.  All subsequent references to the same
 * value are re-mapped to point to the first reference.
 *
 * @example: {
 *    first: { $ref: somefile.json#/some/part },
 *    second: { $ref: somefile.json#/another/part },
 *    third: { $ref: somefile.json },
 *    fourth: { $ref: somefile.json#/some/part/sub/part }
 *  }
 *
 * In this example, there are four references to the same file, but since the third reference points
 * to the ENTIRE file, that's the only one we need to dereference.  The other three can just be
 * remapped to point inside the third one.
 *
 * On the other hand, if the third reference DIDN'T exist, then the first and second would both need
 * to be dereferenced, since they point to different parts of the file. The fourth reference does NOT
 * need to be dereferenced, because it can be remapped to point inside the first one.
 *
 * @param inventory
 */
function remap<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  inventory: InventoryEntry[],
  options: O,
  generatedRefs: Map<object, string>,
  resources: Map<object, ImportedResource>,
  limits: OperationLimits,
  rootId?: string,
  rootScopeBase?: string,
) {
  limits.check();
  // Group & sort all the $ref pointers, so they're in the order that we need to dereference/remap them
  inventory.sort((a: InventoryEntry, b: InventoryEntry) => {
    if (a.file !== b.file) {
      // Group all the $refs that point to the same file
      return a.file < b.file ? -1 : +1;
    } else if (a.hash !== b.hash) {
      // Group all the $refs that point to the same part of the file
      return a.hash < b.hash ? -1 : +1;
    } else if (a.circular !== b.circular) {
      // If the $ref points to itself, then sort it higher than other $refs that point to this $ref
      return a.circular ? -1 : +1;
    } else if (a.extended !== b.extended) {
      // If the $ref extends the resolved value, then sort it lower than other $refs that don't extend the value
      return a.extended ? +1 : -1;
    } else if (Boolean(a.preserveReference) !== Boolean(b.preserveReference)) {
      // Keep the authored $ref keyword for subsequent sibling merges.
      return a.preserveReference ? 1 : -1;
    } else if (a.indirections !== b.indirections) {
      // Sort direct references higher than indirect references
      return a.indirections - b.indirections;
    } else if (a.depth !== b.depth) {
      // Sort $refs by how close they are to the JSON Schema root
      return a.depth - b.depth;
    } else {
      // Determine how far each $ref is from the "definitions" property.
      // Most people will expect references to be bundled into the the "definitions" property if possible.
      const aDefinitionsIndex = Math.max(
        a.pathFromRoot.lastIndexOf("/definitions"),
        a.pathFromRoot.lastIndexOf("/$defs"),
      );
      const bDefinitionsIndex = Math.max(
        b.pathFromRoot.lastIndexOf("/definitions"),
        b.pathFromRoot.lastIndexOf("/$defs"),
      );

      if (aDefinitionsIndex !== bDefinitionsIndex) {
        // Give higher priority to the $ref that's closer to the "definitions" property
        return bDefinitionsIndex - aDefinitionsIndex;
      } else {
        // All else is equal, so use the shorter path, which will produce the shortest possible reference
        return a.pathFromRoot.length - b.pathFromRoot.length;
      }
    }
  });

  let previous: InventoryEntry | undefined;
  // Sibling keys of the inlined $ref that other $refs are remapped to. An extended $ref is
  // inlined merged with its siblings, so those keys no longer hold the target's own values.
  let siblingKeys: Set<string> | undefined;
  const recursiveEntries: InventoryEntry[] = [];
  const extendedEntries: InventoryEntry[] = [];
  function inline(entry: InventoryEntry) {
    if (entry.extended && !entry.circular) {
      extendedEntries.push(entry);
    } else {
      replaceReference(entry, $Ref.dereference(entry.$ref, entry.value, options, limits.merges));
    }
  }
  for (const entry of inventory) {
    limits.check();
    const bundleOpts = options.bundle ?? {};
    if (entry.embeddedTargetPath !== undefined) {
      entry.$ref.$ref = entry.embeddedTargetPath;
      generatedRefs.set(entry.$ref, entry.embeddedTargetPath);
    } else if (!entry.external) {
      // This $ref already resolves to the main JSON Schema file.
      // When optimizeInternalRefs is false, preserve the original internal ref path
      // instead of rewriting it to the fully resolved hash. References to nested
      // resources must also retain their resource URI so that "#" does not point
      // at the document root instead.
      if (
        entry.rootReference !== undefined &&
        !entry.nestedIdScope &&
        (bundleOpts.optimizeInternalRefs === false || !entry.nestedResource)
      ) {
        // An inlined file without its own $id now shares the root's scope.
        // Internalizing a reference back to that root is required even when
        // optimization is disabled; only collapsing its ref chain is optional.
        entry.$ref.$ref = bundleOpts.optimizeInternalRefs === false ? entry.rootReference : entry.hash;
      } else if (bundleOpts.optimizeInternalRefs !== false) {
        const targetResourceBase = url.stripHash(entry.targetResourceBase);
        const locationResourceBase = url.stripHash(entry.scopeBase);
        if (targetResourceBase !== locationResourceBase) {
          entry.$ref.$ref = referenceToResource(entry);
        } else if (!entry.nestedResource) {
          entry.$ref.$ref = entry.hash;
        }
      }
    } else if (previous && entry.file === previous.file && entry.hash === previous.hash && !siblingKeys) {
      // This $ref points to the same value as the previous $ref, so remap it to the same path
      entry.$ref.$ref = qualifyPathFromRoot(entry, previous.pathFromRoot, rootId, rootScopeBase);
      generatedRefs.set(entry.$ref, previous.pathFromRoot);
    } else if (previous && entry.file === previous.file && entry.hash.startsWith(previous.hash + "/")) {
      // This $ref points to a sub-value of the previous $ref, so remap it beneath that path
      const tokens = Pointer.parse("#" + entry.hash.slice(previous.hash.length));
      if (previous.pathFromRoot.startsWith(entry.pathFromRoot + "/")) {
        // The ancestor was embedded beneath this sub-value. Redirecting this
        // location into that ancestor would remove the very path it points to.
        inline(entry);
        recursiveEntries.push(entry);
      } else if (siblingKeys?.has(tokens[0])) {
        // The previous $ref overrides this key with its own sibling, so the path beneath
        // it no longer holds the target's value. Inline the value here instead.
        inline(entry);
        if (createObjectLookup(entry.value)(entry.parent)) {
          recursiveEntries.push(entry);
        }
      } else {
        const subPath = Pointer.join(previous.pathFromRoot, tokens);
        entry.$ref.$ref = qualifyPathFromRoot(entry, subPath, rootId, rootScopeBase);
        generatedRefs.set(entry.$ref, subPath);
      }
    } else {
      // This reference must be embedded at its own location.
      previous = entry;
      siblingKeys = entry.extended ? new Set(Object.keys(entry.$ref).filter((key) => key !== "$ref")) : undefined;

      // This is the first $ref to point to this value, so dereference the value.
      // Any other $refs that point to the same value will point to this $ref instead
      inline(entry);

      if (entry.circular && isObject(entry.currentValue)) {
        // This $ref points to itself
        entry.currentValue.$ref = entry.pathFromRoot;
        generatedRefs.set(entry.currentValue, entry.pathFromRoot);
      }
    }
  }

  // Deep merging copies property containers. Finish all child rewrites before
  // copying their containers, including inside another extended reference.
  for (const entry of extendedEntries.sort((a, b) => b.depth - a.depth)) {
    limits.check();
    const merged = $Ref.dereference(entry.$ref, entry.value, options, limits.merges);
    const resource = isObject(entry.value) && resources.get(entry.value);
    if (resource && isObject(merged) && !Object.hasOwn(entry.$ref, resource.keyword)) {
      resources.set(merged, resource);
    }
    replaceReference(entry, merged);
  }
  if (recursiveEntries.length) {
    // Finish other external inlines before copying these subtrees. All of
    // them share the same set of original reference targets.
    const targets = new Set<object>();
    for (const { value } of inventory) {
      if (isObject(value)) {
        targets.add(value);
      }
    }
    for (const entry of recursiveEntries) {
      limits.check();
      preserveRecursiveTargets(entry, inventory, targets, generatedRefs, limits, rootId, rootScopeBase);
    }
  }
}

function replaceReference(entry: InventoryEntry, value: unknown) {
  // An imported document root is itself the reference. It has no parent
  // slot to replace, so circular rewrites must update the original object.
  if (entry.key !== null) {
    entry.currentValue = entry.parent[entry.key] = value;
  }
}

/**
 * Replaces cycles introduced by recursive external sub-paths with internal references.
 * Copying keeps source values distinct from extended refs that override their properties.
 */
function preserveRecursiveTargets(
  entry: InventoryEntry,
  inventory: InventoryEntry[],
  targets: Set<object>,
  generatedRefs: Map<object, string>,
  limits: OperationLimits,
  rootId?: string,
  rootScopeBase?: string,
) {
  const paths = new Map<object, string>();
  const activeTargets = new Map<object, string>();
  const parents = new Map<object, { copy: object; targetCount: number }>();
  const refScopes = new Map<object, InventoryEntry>();

  function copy(value: unknown, path: string, scope: InventoryEntry, legacyIdScope: LegacyIdScope = false): unknown {
    if (!isObject(value) || ArrayBuffer.isView(value)) {
      return value;
    }
    const recursivePath = activeTargets.get(value);
    if (recursivePath !== undefined) {
      // Only reference targets can be replaced with $refs. Intermediate maps
      // such as "properties" must remain literal objects in the bundle.
      const ref = { $ref: qualifyPathFromRoot(scope, recursivePath, rootId, rootScopeBase) };
      generatedRefs.set(ref, recursivePath);
      return ref;
    }
    const parent = parents.get(value);
    if (parent && parent.targetCount === activeTargets.size) {
      // Preserve JavaScript object cycles that did not come from a $ref.
      return parent.copy;
    }
    legacyIdScope = getSchemaIdMode(value, legacyIdScope);
    if (hasSchemaIdentifier(value, legacyIdScope)) {
      scope = {
        ...scope,
        scopeBase: getSchemaBasePath(scope.scopeBase, value, legacyIdScope),
        dynamicIdScope: true,
        nestedIdScope: true,
      };
    }
    if (value === entry.currentValue || targets.has(value)) {
      if (!paths.has(value)) {
        paths.set(value, path);
      }
      activeTargets.set(value, path);
    }
    if ($Ref.is$Ref(value)) {
      // Retain inventoried ref identities so subsequent remapping reaches all
      // their copied occurrences, including refs with sibling properties.
      refScopes.set(value, scope);
      activeTargets.delete(value);
      return value;
    }
    const result = Array.isArray(value) ? new Array<unknown>(value.length) : {};
    parents.set(value, { copy: result, targetCount: activeTargets.size });
    for (const key of Object.keys(value)) {
      // Schemas that refer to one another are copied once for every path through them
      limits.check();
      limits.merges.add();
      Object.defineProperty(result, key, {
        value: copy(value[key], Pointer.join(path, key), scope, legacyIdScope),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    activeTargets.delete(value);
    if (parent) {
      parents.set(value, parent);
    } else {
      parents.delete(value);
    }
    return result;
  }

  replaceReference(
    entry,
    copy(entry.currentValue, entry.pathFromRoot, {
      ...entry,
      scopeBase: entry.nestedIdScope ? entry.scopeBase : (rootScopeBase ?? entry.scopeBase),
    }),
  );

  // An extended ref can move the unmodified source deeper into the bundle.
  // Prefer the closest source target so refs never traverse a generated $ref,
  // including when optimizeInternalRefs is disabled.
  // Index by document and pointer segment. Walk backwards so the first
  // inventory entry still wins ties for an identical file and hash.
  const relocated = new Map<string, PointerIndex<{ hash: string; path: string }>>();
  for (let i = inventory.length - 1; i >= 0; i--) {
    limits.check();
    const { value, file, hash } = inventory[i];
    const path = isObject(value) ? paths.get(value) : undefined;
    if (path !== undefined) {
      let index = relocated.get(file);
      if (!index) {
        index = new PointerIndex();
        relocated.set(file, index);
      }
      index.set(hash, { hash, path });
    }
  }
  for (const candidate of inventory) {
    limits.check();
    if (!candidate.external || candidate.circular || !$Ref.is$Ref(candidate.currentValue)) {
      continue;
    }
    const target = relocated.get(candidate.file)?.closest(candidate.hash);
    if (target) {
      const path = Pointer.join(target.path, Pointer.parse("#" + candidate.hash.slice(target.hash.length)));
      candidate.currentValue.$ref = qualifyPathFromRoot(
        refScopes.get(candidate.currentValue) ?? candidate,
        path,
        rootId,
        rootScopeBase,
      );
      generatedRefs.set(candidate.currentValue, path);
    }
  }
}

/**
 * Locate references in the finished bundle, after recursive targets and external
 * schemas have moved. Generated targets inside the same resource can use local
 * pointers; authored references retain their spelling when optimization is off.
 */
function finalizeReferences(
  schema: unknown,
  inventory: InventoryEntry[],
  direct: ReadonlyMap<object, string> | undefined,
  generatedRefs: Map<object, string>,
  resources: Map<object, ImportedResource>,
  rootScopeBase: string,
  dynamicIdScope: boolean,
  legacyIdScope: LegacyIdScope,
  options: BundleOptions,
  owner: { readonly _limits: OperationLimits },
) {
  const limits = owner._limits;
  if (
    (!inventory.length && !direct?.size) ||
    (options.optimizeInternalRefs === false && (!dynamicIdScope || (!generatedRefs.size && !resources.size)))
  ) {
    return;
  }
  interface Resource {
    value: object;
    path: string;
  }
  const isExcludedPath =
    !options.excludedPathMatcher || options.excludedPathMatcher === defaultBundleExcludedPathMatcher
      ? undefined
      : options.excludedPathMatcher;
  const trackPaths = dynamicIdScope || !!isExcludedPath;
  const trackedRefs = new Set<object>(generatedRefs.keys());
  for (const { currentValue } of inventory) {
    limits.check();
    if (isObject(currentValue) && (trackPaths || "$ref" in currentValue)) {
      trackedRefs.add(currentValue);
    }
  }
  // Only reference identities are needed from here on. Release the original
  // paths and target records before indexing the finished bundle.
  inventory.length = 0;
  if (!trackPaths && !trackedRefs.size && !direct?.size) {
    return;
  }

  const references: { value: ReferenceObject; resource: Resource }[] = [];
  const resourceRoots = new Map<object, object | undefined>();
  // With one resource and no path matcher, resourceRoots itself records every
  // visited object. Only nested resources or a matcher need the path to each occurrence.
  const parents = trackPaths ? new Set<object>() : undefined;
  const visited = dynamicIdScope && !isExcludedPath ? new ScopeVisits() : undefined;
  let sharedScopeChars = 0;

  function visit(
    value: unknown,
    path: string,
    scopeBase: string,
    legacyId: LegacyIdScope,
    resource: Resource,
    scopeKey?: string,
  ) {
    if (!isObject(value) || ArrayBuffer.isView(value)) {
      return;
    }
    if (parents ? parents.has(value) : resourceRoots.has(value)) {
      return;
    }
    const inheritedLegacyId = legacyId;
    const inheritedBase = scopeBase;
    legacyId = getSchemaIdMode(value, legacyId);
    if (dynamicIdScope && path !== "#") {
      let nextBase = getSchemaBasePath(scopeBase, value, legacyId, owner);
      // Identical relative IDs from different directories must still name
      // distinct resources once their containing documents have been inlined.
      const imported = resources.get(value);
      if (imported && imported.base !== nextBase && getSchemaId(value, legacyId)) {
        value[imported.keyword] = relocatedId(scopeBase, imported.base);
        nextBase = imported.base;
      }
      // A plain-name fragment identifies a subschema within the current
      // resource. It does not establish a new JSON Pointer root.
      if (url.stripHash(nextBase) !== url.stripHash(scopeBase)) {
        resource = { value, path };
      }
      scopeBase = nextBase;
    }
    if (visited) {
      // The resource path changes only when its base changes. Descendants
      // can reuse this key until they enter another resource or draft.
      if (scopeKey === undefined || legacyId !== inheritedLegacyId || scopeBase !== inheritedBase) {
        scopeKey = JSON.stringify([legacyId, scopeBase, resource.path]);
      }
      if (visited.visit(value, scopeKey) === "seen") {
        return;
      }
    }
    limits.check();
    parents?.add(value);
    const keys = Object.keys(value);
    if (!resourceRoots.has(value)) {
      resourceRoots.set(value, resource.value);
    } else {
      sharedScopeChars = countSharedScope(sharedScopeChars, scopeBase, path);
      limits.steps.add(keys.length);
      if (resourceRoots.get(value) !== resource.value) {
        resourceRoots.set(value, undefined);
      }
    }
    if ((trackedRefs.has(value) || direct?.has(value)) && $Ref.is$Ref(value)) {
      references.push({ value, resource });
    }
    for (const key of keys) {
      limits.check();
      if (
        isExcludedPath &&
        Object.getOwnPropertyDescriptor(value, key)?.get &&
        isExcludedPath(Pointer.join(path, key), undefined)
      ) {
        continue;
      }
      const child = value[key];
      if (!isExcludedPath && !isObject(child)) {
        continue;
      }
      const childPath = trackPaths ? Pointer.join(path, key) : path;
      if (!isExcludedPath?.(childPath, child)) {
        visit(child, childPath, scopeBase, legacyId, resource, scopeKey);
      }
    }
    parents?.delete(value);
  }

  if (!isExcludedPath?.("#", schema) && isObject(schema)) {
    visit(schema, "#", rootScopeBase, legacyIdScope, { value: schema, path: "#" });
  }

  // A caller can share an object across resource scopes. Only mutate its ref
  // when every occurrence agrees on the rewrite.
  const rewrites = new Map<ReferenceObject, string | undefined>();
  function propose(value: ReferenceObject, ref: string) {
    if (!trackPaths && ref === value.$ref) {
      return;
    }
    if (!rewrites.has(value)) {
      rewrites.set(value, ref);
    } else if (rewrites.get(value) !== ref) {
      rewrites.set(value, undefined);
    }
  }
  function applyRewrites() {
    for (const [value, ref] of rewrites) {
      limits.check();
      if (ref !== undefined && ref !== value.$ref) {
        value.$ref = ref;
      }
    }
    rewrites.clear();
  }

  if (dynamicIdScope) {
    for (const { value, resource } of references) {
      limits.check();
      const target = generatedRefs.get(value);
      if (target === undefined) {
        continue;
      }
      const insideResource = target === resource.path || target.startsWith(resource.path + "/");
      propose(
        value,
        insideResource
          ? "#" + target.slice(resource.path.length)
          : value.$ref.startsWith("#")
            ? url.stripHash(rootScopeBase) + target
            : value.$ref,
      );
    }
    applyRewrites();
  }

  if (options.optimizeInternalRefs !== false) {
    for (const { value, resource } of references) {
      limits.check();
      propose(value, resolvePathThroughRefs(resource.value, value.$ref, resourceRoots, limits));
    }
    applyRewrites();
  }
}

type ResourceRoots = Pick<Map<object, object | undefined>, "get">;

/** Reuse the initial traversal's membership index when nothing moved. */
function optimizeDirectReferences(
  schema: object,
  direct: Map<ReferenceObject, string>,
  seen: Set<object>,
  limits: OperationLimits,
) {
  const roots = { get: (value: object) => (seen.has(value) ? schema : undefined) };
  direct.forEach((hash, ref) => {
    limits.check();
    const rewritten = resolvePathThroughRefs(schema, hash, roots, limits);
    if (rewritten !== hash) {
      direct.set(ref, rewritten);
    }
  });
  direct.forEach((hash, ref) => {
    limits.check();
    if (ref.$ref !== hash) {
      ref.$ref = hash;
    }
  });
}

/**
 * Walks a JSON pointer path through the schema. If any intermediate value
 * is a $ref, follows it and adjusts the path accordingly.
 * Returns the corrected path that doesn't traverse through any $ref.
 */
function resolvePathThroughRefs(
  schema: object,
  refPath: string,
  resourceRoots: ResourceRoots,
  limits: OperationLimits,
): string {
  if (!isInternalPointer(refPath)) {
    return refPath;
  }

  const segments = Pointer.parse(refPath);
  const steps = new LookupSteps(limits.steps);
  steps.pointer(refPath, segments);
  let current: unknown = schema;
  let resolvedSegments: string[] | undefined;

  for (const seg of segments) {
    if (!isObject(current) || resourceRoots.get(current) !== schema) {
      // Do not follow a fragment reference after crossing into another resource.
      return refPath;
    }

    // If the next token is an own sibling of an extended $ref, the pointer
    // addresses that sibling directly and must not be rewritten through the
    // $ref target. Only follow the $ref when the literal object has no such key.
    if (
      !Object.prototype.hasOwnProperty.call(current, seg) &&
      "$ref" in current &&
      typeof current.$ref === "string" &&
      isInternalPointer(current.$ref)
    ) {
      // Follow the $ref and restart the path from its target
      limits.check();
      const targetSegments = Pointer.parse(current.$ref);
      steps.pointer(current.$ref, targetSegments);
      resolvedSegments = targetSegments;
      current = walkPath(schema, targetSegments, resourceRoots);
      if (!isObject(current)) {
        return refPath;
      }
    }

    current = current[seg];
    resolvedSegments?.push(seg);
  }

  if (!resolvedSegments && !/[%~]/.test(refPath)) {
    return refPath;
  }
  return Pointer.join("#", resolvedSegments ?? segments);
}

/**
 * Walks a JSON pointer path through a schema object, returning the value at that path.
 */
function walkPath(schema: object, segments: string[], resourceRoots: ResourceRoots): unknown {
  let current: unknown = schema;

  for (const seg of segments) {
    if (!isObject(current) || resourceRoots.get(current) !== schema) {
      return undefined;
    }
    current = current[seg];
  }

  return current;
}

/** Keep an imported identifier relative when it can be expressed from its new parent. */
function relocatedId(parent: string, target: string) {
  const from = url.stripQuery(url.stripHash(parent)).split("/");
  const to = target.split("/");
  from.pop();
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) {
    common++;
  }
  // Moving a document up a directory can collapse ../x and x into the
  // same URL. Preserve the canonical URI in that case, without exposing
  // absolute filesystem paths in bundles made from local files.
  if (common < from.length && url.getProtocol(target) && url.getProtocol(target) !== "file") {
    return target;
  }
  const relative = "../".repeat(from.length - common) + to.slice(common).join("/") || "./";
  return url.resolve(parent, relative) === target ? relative : target;
}

function isInternalPointer(path: string): boolean {
  return path[0] === "#" && (path[1] === "/" || url.safeDecodeURIComponent(path.substring(1)).startsWith("/"));
}

/**
 * Qualifies a root-relative JSON Pointer when it is emitted inside a nested schema resource.
 * A fragment-only reference there would resolve against the nested resource rather than the
 * bundled document root.
 */
function qualifyPathFromRoot(
  entry: InventoryEntry,
  pathFromRoot: string,
  rootId?: string,
  rootScopeBase?: string,
): string {
  if (!entry.dynamicIdScope || !entry.nestedIdScope || !rootScopeBase) {
    return pathFromRoot;
  }

  // A fragment-only reference inside a nested schema resource resolves against
  // that resource's $id. Point back to the root resource explicitly instead.
  // Prefer the root's declared $id when it resolves correctly from this scope;
  // otherwise use the canonical root resource URI.
  let rootResource = rootScopeBase;
  if (rootId && url.stripHash(url.resolve(entry.scopeBase, rootId)) === url.stripHash(rootScopeBase)) {
    rootResource = rootId;
  }

  return url.stripHash(rootResource) + pathFromRoot;
}

function referenceToResource(entry: InventoryEntry): string {
  let resourceReference = url.stripHash(entry.targetResourceBase);
  if (
    typeof entry.$ref.$ref === "string" &&
    url.stripHash(url.resolve(entry.scopeBase, entry.$ref.$ref)) === resourceReference
  ) {
    return entry.$ref.$ref;
  }
  if (
    entry.targetResourceId &&
    url.stripHash(url.resolve(entry.scopeBase, entry.targetResourceId)) === resourceReference
  ) {
    resourceReference = entry.targetResourceId;
  }

  return entry.hash === "#" ? resourceReference : resourceReference + entry.hash;
}

function hasSchemaIdentifier(value: unknown, legacyIdScope: LegacyIdScope = false): boolean {
  return getSchemaId(value, legacyIdScope) !== undefined;
}

/**
 * Index objects on demand, stopping at the requested identity so a lookup
 * doesn't evaluate getters beyond it. Subsequent aliases resume the same walk.
 */
function createObjectLookup(root: unknown) {
  const seen = new Set<object>();
  let sought: object;
  function* visit(value: unknown): Generator<void> {
    if (!isObject(value) || seen.has(value)) {
      return;
    }
    seen.add(value);
    if (value === sought) {
      yield;
    }
    if (!ArrayBuffer.isView(value)) {
      for (const key of Object.keys(value)) {
        yield* visit(value[key]);
      }
    }
  }

  const objects = visit(root);
  return (target: unknown) => {
    if (!target || typeof target !== "object") {
      return false;
    }
    if (seen.has(target)) {
      return true;
    }
    sought = target;
    return !objects.next().done;
  };
}

export default bundle;
