import $Ref, { type ReferenceObject } from "./ref.js";
import { assertPathsFit, LookupSteps, type OperationLimits, ResolutionContext } from "./util/limits.js";
import Pointer, { hasOwnToken } from "./pointer.js";
import * as url from "./util/url.js";
import {
  countSharedScope,
  getDocumentBase,
  getSchemaBasePath,
  getSchemaId,
  getSchemaIdMode,
  type LegacyIdScope,
  ScopeVisits,
  usesDynamicIdScope,
} from "./util/schema-resources.js";
import { defineDataProperty, isObject, isScalar } from "./util/object.js";
import { locateChild, referenceBase, type ReferenceLocation } from "./util/reference-location.js";
import type { default as $Refs, LocalAlias } from "./refs.js";
import type $RefParser from "./index.js";
import type { JSONSchema } from "./types/index.js";
import { defaultBundleExcludedPathMatcher, type BundleOptions, type ParserOptions } from "./options.js";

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
  multipleDocuments: boolean;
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
  let rootScopeBase = getDocumentBase(root);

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
    multipleDocuments: Object.keys(parser.$refs._$refs).length > 1,
    direct,
    resolution: new ResolutionContext(parser.$refs._limits),
    conflicts: parser.$refs._aliasConflicts(),
    seen: new Set(),
    isInRoot: createObjectLookup(parser.schema),
    mergedTargets: new Map(),
    resources: new Map(),
    preservedRefs: new WeakSet(),
  };
  // The parser holds the root in a writable slot just like any other parent.
  const rootParent: { schema: unknown } = parser;
  crawl<S, O>(
    rootParent,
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
    const complete = !inventory.length && !context.multipleScopes;
    const normalize = complete && options.bundle?.optimizeInternalRefs !== false;
    const { limits, lookup } = context.resolution;
    direct.forEach((hash, ref) => {
      limits.check();
      // Direct targets have already been validated. A short, unescaped
      // pointer fits the allowance even if every slash starts an empty token.
      const escaped = normalize && /[%~]/.test(hash);
      if (normalize && (escaped || hash.length > LookupSteps.allowance) && isInternalPointer(hash)) {
        const tokens = Pointer.parse(hash);
        lookup.reset();
        lookup.pointer(hash, tokens);
        if (escaped) {
          hash = Pointer.join("#", tokens);
        }
      }
      if (ref.$ref !== hash) {
        ref.$ref = hash;
      }
    });
    if (complete) {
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

  // An external reference can replace a generic root with a schema that
  // declares its own base and activates nested resource scopes.
  const scoped = root.dynamicIdScope || (parser.schema !== root.value && usesDynamicIdScope(parser.schema));
  if (scoped && !root.dynamicIdScope) {
    rootScopeBase = getSchemaBasePath(root.path, parser.schema);
  }
  finalizeReferences(parser.schema, context, generatedRefs, rootScopeBase, scoped, root.legacyIdScope);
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
  parent: Record<string, unknown>,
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
  overrides?: object,
) {
  const { $refs, options, isExcludedPath } = context;
  $refs._limits.check();
  const obj = location.value;
  const bundleOptions = options.bundle;

  if (isObject(obj) && !ArrayBuffer.isView(obj) && (matcherAlreadyChecked || !isExcludedPath?.(pathFromRoot, obj))) {
    // Visit each parent's keys once, even in shared or circular graphs. A shared
    // $ref still needs one inventory entry per distinct slot that holds it.
    const visited = context.seen.has(obj);
    const isRef = $Ref.isAllowed$Ref(obj, options, $refs, location);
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
    // Prefer named definitions, then shorter paths. Array indices already
    // enumerate in numeric order, hence also by ascending length.
    const keys = Object.keys(obj);
    if (keys.length > 1 && !Array.isArray(obj)) {
      keys.sort((a, b) => keyPriority(a) - keyPriority(b));
    }

    for (const key of keys) {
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

      // Follow the sibling keys alongside their target without reading getters.
      // Arrays and scalars replace a subtree, as does any key with mergeKeys off.
      const sibling = overrides && Object.getOwnPropertyDescriptor(overrides, key);
      const replacement: unknown = sibling?.value;
      const nestedOverrides =
        isObject(replacement) &&
        options.dereference?.mergeKeys !== false &&
        !Array.isArray(replacement) &&
        !Array.isArray(value)
          ? replacement
          : undefined;
      const before = context.inventory.length;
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
        nestedOverrides,
      );

      // Other pointers can be redirected to a reference first encountered
      // below this key. Keep its source when a sibling will replace the key.
      if (sibling && !nestedOverrides && targetOrigin && context.inventory.length > before) {
        context.preservedRefs.add(targetOrigin.entry.$ref);
      }

      if (bundleOptions?.onBundle && $Ref.is$Ref(value)) {
        bundleOptions.onBundle(value.$ref, value, obj, key);
      }
    }
  }
}

function keyPriority(key: string) {
  return key === "definitions" || key === "$defs" ? -1 : key.length;
}

/** Record the target and its origin before walking its children. */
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
  const reference = $ref.$ref;
  const resolutionBase = referenceBase(reference, location, options.dereference?.externalReferenceResolution);
  const {
    uri,
    local,
    path: $refPath,
  } = $refs._resolveTarget(resolutionBase, reference, path, context.resolution.limits);
  const refFile = url.stripHash($refPath);
  const root = $refs._getRoot();
  // Inlining other documents can bring a second declaration of a plain
  // name into the root scope. Keep its original pointer in that case.
  const rootReference =
    refFile === root.path || $refs._aliases[refFile]?.value === root.value
      ? url.getHash(local || context.multipleDocuments ? $refPath : uri)
      : undefined;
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
    context.direct.set($ref, reference === ref ? reference : ref);
  } else {
    const file = url.stripHash(pointer.path);
    const alias = $refs._aliases[file];
    // Generic JSON won't activate an imported resource's $id on the next
    // read. Use physical pointers even for references inside that resource.
    const flattenScopes = !root.dynamicIdScope;
    const embedded = embeddedResources.has(local ?? pointer.$ref) || (alias && context.isInRoot(pointer.$ref.value));
    const external = pointer.$ref !== root && (flattenScopes || context.conflicts.documents.has(file) || !embedded);
    // Local IDs have physical cache keys. If the ID survives in the bundle,
    // preserve its URI scope just as we do for a shared canonical alias.
    const keepLocalId =
      local && local.value !== root.value && !external && !context.conflicts.resources.has(local.value);
    const nestedResource = keepLocalId || (Boolean(alias) && pointer.$ref.value !== root.value);
    const targetResourceId = getSchemaId(pointer.$ref.value, pointer.$ref.legacyIdScope, Boolean(alias));
    const targetResourceBase = keepLocalId
      ? url.stripHash(uri)
      : alias
        ? pointer.$ref.path
        : getDocumentBase(pointer.$ref);
    const extended = $Ref.isExtended$Ref($ref);
    indirections += pointer.indirections;

    if (extended && options.dereference?.mergeKeys !== false) {
      preserveOverlappingRefs($ref, target.value, context.preservedRefs);
    }
    // Group external aliases with their physical targets so serializing a
    // bundle cannot duplicate the same $id. Keep the URI scope for rewriting.
    const sourcePath = external && alias?.sourcePath;
    // Equivalent URI spellings must share an inlining site. Normalize only
    // external targets so authored internal refs can still be preserved.
    const pointerHash = external && hash.includes("%") ? Pointer.join("#", Pointer.parse(hash)) : hash;
    entry = {
      $ref,
      currentValue: $ref,
      parent: $refParent,
      key: $refKey,
      pathFromRoot,
      depth,
      file: sourcePath ? url.stripHash(sourcePath) : file,
      hash: sourcePath ? url.getHash(sourcePath) + pointerHash.slice(1) : pointerHash,
      value: target.value,
      circular: pointer.circular,
      extended,
      external,
      nestedResource,
      indirections,
      scopeBase,
      dynamicIdScope,
      nestedIdScope: !flattenScopes && nestedIdScope,
      targetResourceBase,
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
    false,
    entry?.external && entry.extended ? $ref : undefined,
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
      if (!isObject(a) || !isObject(b) || Array.isArray(a) || Array.isArray(b)) {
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
  if (isObject(target)) {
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
    if (preservedRefs.has(entry.$ref) || (entry.extended && !isObject(entry.value))) {
      entry.preserveReference = true;
    }
    if (entry.preserveReference || isObject(entry.value)) {
      if (entry.external && entry.extended) {
        const index = extendedByFile.get(entry.file) ?? new PointerIndex<InventoryEntry>();
        index.set(entry.hash, entry);
        extendedByFile.set(entry.file, index);
      }
      const target = isObject(entry.value) ? entry.value : entry.file + entry.hash;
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

  const relocated = new Map<InventoryEntry, InventoryEntry>();
  const definitionsToAdd: InventoryEntry[] = [];
  for (const entries of byTarget.values()) {
    limits.check();
    const first = entries.find((entry) => entry.external);
    if (!first) {
      continue;
    }
    const preserve = entries.some((entry) => entry.external && entry.preserveReference);
    if (
      !preserve &&
      ((entries.length < 2 && !overriddenTargets.has(first.value)) ||
        !entries.some((entry) => entry.external && entry.extended))
    ) {
      continue;
    }
    const paths = new PointerIndex<boolean>();
    for (const entry of entries) {
      paths.set(entry.pathFromRoot, true);
    }
    let recursive = false;
    let plain: InventoryEntry | undefined;
    for (const entry of entries) {
      if (paths.ancestor(entry.pathFromRoot)) {
        // Inlining a target inside itself would leave a dangling pointer.
        // Keep this edge as a reference even if it takes fewer hops to reach.
        entry.preserveReference = true;
        recursive = true;
      } else if (entry.external && !entry.extended && !entry.preserveReference) {
        if (!plain || compareEntries(entry, plain) < 0) {
          plain = entry;
        }
      }
    }
    if (plain) {
      // The first occurrence traversed can be an overriding reference. The
      // plain occurrence wins during remapping, so its children move too.
      for (const entry of entries) {
        if (entry.extended) {
          relocated.set(entry, plain);
        }
      }
      continue;
    }
    if (!preserve && !recursive && !containsSchemaResource(first.value, legacyIdScope)) {
      continue;
    }
    const definition = createSharedDefinition(schema, first, legacyIdScope);
    definitionsToAdd.push(definition);
    for (const entry of entries) {
      relocated.set(entry, definition);
    }
  }

  if (relocated.size) {
    relocateChildren(inventory, relocated, limits);
    for (const definition of definitionsToAdd) {
      inventory.push(definition);
    }
  }
}

/**
 * A selected destination may itself be under another relocated reference.
 * Resolve outer moves first. Consume each origin once so shared destinations
 * reuse the finished path and a cycle cannot restart the walk.
 */
function relocateChildren(
  inventory: InventoryEntry[],
  relocated: ReadonlyMap<InventoryEntry, InventoryEntry>,
  limits: OperationLimits,
) {
  const moves: { entry: InventoryEntry; prefix: number }[] = [];
  for (const entry of inventory) {
    limits.check();
    let current = entry;
    while (current.targetOrigin) {
      limits.check();
      let origin: TargetOrigin | undefined = current.targetOrigin;
      current.targetOrigin = undefined;
      for (; origin; origin = origin.parent) {
        const destination = relocated.get(origin.entry);
        if (destination) {
          moves.push({ entry: current, prefix: origin.path.length });
          current = destination;
          break;
        }
      }
    }
    for (let move = moves.pop(); move; move = moves.pop()) {
      const path = current.pathFromRoot + move.entry.pathFromRoot.slice(move.prefix);
      current = move.entry;
      current.pathFromRoot = path;
      current.depth = Pointer.parse(path).length;
      assertPathsFit(current.depth, path);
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
  const fileName = first.file.slice(first.file.lastIndexOf("/") + 1) || "resource";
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
  defineDataProperty(definitions, key, ref);
  return {
    ...first,
    $ref: ref,
    currentValue: ref,
    parent: definitions,
    key,
    targetOrigin: undefined,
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
    return match;
  }
}

function containsSchemaResource(value: unknown, legacyIdScope: LegacyIdScope) {
  const seen = new Set<object>();
  function visit(node: unknown, legacy: LegacyIdScope): boolean {
    if (!isObject(node) || ArrayBuffer.isView(node) || seen.has(node)) {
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

// A suffix begins at a token boundary. Only escaped tokens need to be normalized.
function appendPointer(base: string, suffix: string) {
  return /[%~]/.test(suffix) ? Pointer.join(base, Pointer.parse("#" + suffix)) : base + suffix;
}

// Keep each pointer immediately before all of its descendants. Ordinary
// string order would put "#/a-b" between "#/a" and "#/a/child".
function comparePointers(a: string, b: string) {
  const end = Math.min(a.length, b.length);
  for (let i = 0; i < end; i++) {
    const difference = a.charCodeAt(i) - b.charCodeAt(i);
    if (difference) {
      return a[i] === "/" ? -1 : b[i] === "/" ? 1 : difference;
    }
  }
  return a.length - b.length;
}

function definitionIndex(path: string) {
  return Math.max(path.lastIndexOf("/definitions"), path.lastIndexOf("/$defs"));
}

/** Group targets, placing the preferred embedding site first within each group. */
function compareEntries(a: InventoryEntry, b: InventoryEntry) {
  if (a.file !== b.file) {
    return a.file < b.file ? -1 : 1;
  }
  if (a.hash !== b.hash) {
    return comparePointers(a.hash, b.hash);
  }
  // Prefer self-references and unmodified targets over extended references.
  return (
    Number(b.circular) - Number(a.circular) ||
    Number(a.extended) - Number(b.extended) ||
    Number(!!a.preserveReference) - Number(!!b.preserveReference) ||
    a.indirections - b.indirections ||
    a.depth - b.depth ||
    definitionIndex(b.pathFromRoot) - definitionIndex(a.pathFromRoot) ||
    a.pathFromRoot.length - b.pathFromRoot.length
  );
}

// A second extended reference may use an inlined copy only if it has
// identical scalar overrides. Retain its own siblings so dereferencing creates
// a distinct wrapper while sharing the untouched nested targets.
function repeatsOverrides(first: InventoryEntry, next: InventoryEntry, keys: Set<string>) {
  if (
    !next.extended ||
    first.circular ||
    next.circular ||
    first.value !== next.value ||
    !isObject(first.value) ||
    Object.keys(next.$ref).length !== keys.size + 1
  ) {
    return false;
  }
  for (const key of keys) {
    // Don't read excluded accessors or merge an object override twice.
    const a = Object.getOwnPropertyDescriptor(first.$ref, key);
    const b = Object.getOwnPropertyDescriptor(next.$ref, key);
    if (
      !a ||
      !b?.enumerable ||
      !("value" in a) ||
      !("value" in b) ||
      !isScalar(a.value) ||
      !Object.is(a.value, b.value)
    ) {
      return false;
    }
  }
  return true;
}

/** Inline each external target once and redirect references to its descendants. */
function remap<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  inventory: InventoryEntry[],
  options: O,
  generatedRefs: Map<object, string>,
  resources: Map<object, ImportedResource>,
  limits: OperationLimits,
  rootId: string | undefined,
  rootScopeBase: string,
) {
  limits.check();
  inventory.sort(compareEntries);
  const optimize = options.bundle?.optimizeInternalRefs !== false;

  let previous: InventoryEntry | undefined;
  // Sibling keys of the inlined $ref that other $refs are remapped to. An extended $ref is
  // inlined merged with its siblings, so those keys no longer hold the target's own values.
  let siblingKeys: Set<string> | undefined;
  const pending: { entry: InventoryEntry; merge: boolean; recursive: boolean }[] = [];
  function inline(entry: InventoryEntry, recursive = false) {
    const merge = entry.extended && !entry.circular;
    if (!merge) {
      replaceReference(entry, $Ref.dereference(entry.$ref, entry.value, options, limits.merges));
    }
    if (merge || recursive) {
      pending.push({ entry, merge, recursive });
    }
  }
  for (const entry of inventory) {
    limits.check();
    if (!entry.external) {
      // This $ref already resolves to the main JSON Schema file.
      // When optimizeInternalRefs is false, preserve the original internal ref path
      // instead of rewriting it to the fully resolved hash. References to nested
      // resources must also retain their resource URI so that "#" does not point
      // at the document root instead.
      if (entry.rootReference !== undefined && !entry.nestedIdScope && (!optimize || !entry.nestedResource)) {
        // An inlined file without its own $id now shares the root's scope.
        // Internalizing a reference back to that root is required even when
        // optimization is disabled; only collapsing its ref chain is optional.
        entry.$ref.$ref = optimize ? entry.hash : entry.rootReference;
      } else if (optimize) {
        const targetResourceBase = url.stripHash(entry.targetResourceBase);
        const locationResourceBase = url.stripHash(entry.scopeBase);
        if (targetResourceBase !== locationResourceBase) {
          entry.$ref.$ref = referenceToResource(entry);
        } else if (!entry.nestedResource) {
          entry.$ref.$ref = entry.hash;
        }
      }
    } else if (
      previous &&
      entry.file === previous.file &&
      entry.hash === previous.hash &&
      (!siblingKeys || repeatsOverrides(previous, entry, siblingKeys))
    ) {
      // This $ref points to the same value as the previous $ref, so remap it to the same path
      entry.$ref.$ref = qualifyPathFromRoot(entry, previous.pathFromRoot, rootId, rootScopeBase);
      generatedRefs.set(entry.$ref, previous.pathFromRoot);
    } else if (previous && entry.file === previous.file && entry.hash.startsWith(previous.hash + "/")) {
      // This $ref points to a sub-value of the previous $ref, so remap it beneath that path
      const suffix = entry.hash.slice(previous.hash.length);
      if (previous.pathFromRoot.startsWith(entry.pathFromRoot + "/")) {
        // The ancestor was embedded beneath this sub-value. Redirecting this
        // location into that ancestor would remove the very path it points to.
        inline(entry, true);
      } else if (siblingKeys?.has(Pointer.parse("#" + suffix)[0])) {
        // The previous $ref overrides this key with its own sibling, so the path beneath
        // it no longer holds the target's value. Inline the value here instead.
        inline(entry, createObjectLookup(entry.value)(entry.parent));
      } else {
        const subPath = appendPointer(previous.pathFromRoot, suffix);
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

  // Deep merging copies property containers. Rewrite a recursive child before
  // an enclosing merge copies it, or a self-reference becomes a two-node cycle.
  let targets: Set<object> | undefined;
  for (const { entry, merge, recursive } of pending.sort((a, b) => b.entry.depth - a.entry.depth)) {
    limits.check();
    if (merge) {
      const merged = $Ref.dereference(entry.$ref, entry.value, options, limits.merges);
      const resource = isObject(entry.value) && resources.get(entry.value);
      if (resource && isObject(merged) && !Object.hasOwn(entry.$ref, resource.keyword)) {
        resources.set(merged, resource);
      }
      replaceReference(entry, merged);
    }
    if (recursive) {
      if (!targets) {
        targets = new Set();
        for (const { value } of inventory) {
          if (isObject(value)) {
            targets.add(value);
          }
        }
      }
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
  rootId: string | undefined,
  rootScopeBase: string,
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
      defineDataProperty(result, key, copy(value[key], Pointer.join(path, key), scope, legacyIdScope));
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
      scopeBase: entry.nestedIdScope ? entry.scopeBase : rootScopeBase,
    }),
  );

  // compareEntries keeps each subtree contiguous. Retain only its ancestors
  // so an extended ref can relocate the unmodified source to a deeper path.
  const ancestors: { file: string; hash: string; path: string }[] = [];
  for (let i = 0; i < inventory.length;) {
    const { file, hash } = inventory[i];
    const start = i;
    let path: string | undefined;
    // The first copied target wins when several references share a pointer.
    do {
      limits.check();
      const { value } = inventory[i++];
      if (isObject(value)) {
        path ??= paths.get(value);
      }
    } while (i < inventory.length && inventory[i].file === file && inventory[i].hash === hash);

    let ancestor = ancestors.at(-1);
    while (ancestor && (ancestor.file !== file || !hash.startsWith(ancestor.hash + "/"))) {
      ancestors.pop();
      ancestor = ancestors.at(-1);
    }
    if (path !== undefined) {
      ancestors.push({ file, hash, path });
    } else if (ancestor) {
      path = appendPointer(ancestor.path, hash.slice(ancestor.hash.length));
    } else {
      continue;
    }
    for (let j = start; j < i; j++) {
      limits.check();
      const candidate = inventory[j];
      if (!candidate.external || candidate.circular || !$Ref.is$Ref(candidate.currentValue)) {
        continue;
      }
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
function finalizeReferences<S extends object, O extends ParserOptions<S>>(
  schema: unknown,
  context: CrawlContext<S, O>,
  generatedRefs: Map<object, string>,
  rootScopeBase: string,
  dynamicIdScope: boolean,
  legacyIdScope: LegacyIdScope,
) {
  const { inventory, resources, isExcludedPath, resolution } = context;
  const direct: ReadonlyMap<object, string> | undefined = context.direct;
  const { limits } = resolution;
  const optimize = context.options.bundle?.optimizeInternalRefs !== false;
  if (
    (!inventory.length && !direct?.size) ||
    (!optimize && (!dynamicIdScope || (!generatedRefs.size && !resources.size)))
  ) {
    return;
  }
  interface Resource {
    value: object;
    path: string;
  }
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
    legacyId = dynamicIdScope && getSchemaIdMode(value, legacyId);
    if (dynamicIdScope && path !== "#") {
      let nextBase = getSchemaBasePath(scopeBase, value, legacyId, context.$refs);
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

  if (optimize) {
    const resolvePath = createPathResolver(resourceRoots, context.preservedRefs, resolution);
    for (const { value, resource } of references) {
      limits.check();
      propose(value, resolvePath(resource.value, value.$ref));
    }
    applyRewrites();
  }
}

/** Resolve intermediate references against the finished bundle, before applying any rewrites. */
function createPathResolver(
  resourceRoots: ReadonlyMap<object, object | undefined>,
  preservedRefs: WeakSet<object>,
  { limits, lookup }: ResolutionContext,
) {
  interface Destination {
    value: unknown;
    path: string;
    inSibling: boolean;
  }

  // Each intermediate ref must have a unique resource. Cache its literal
  // destination, independent of the suffix that a caller still needs to walk.
  const targets = new Map<object, Destination | undefined>();

  function resolve(root: object, ref: string): Destination | undefined {
    if (ref !== "#" && !isInternalPointer(ref)) {
      return undefined;
    }

    const tokens = Pointer.parse(ref);
    lookup.pointer(ref, tokens);
    let value: unknown = root;
    let path: string | undefined;
    let inSibling = false;
    for (const token of tokens) {
      // Reusing an alias after consuming a token is valid (e.g. #/self/self/x).
      // Following it twice while trying to consume the same token is a cycle.
      let followed: Set<object> | undefined;
      for (;;) {
        if (value === null || typeof value !== "object" || resourceRoots.get(value) !== root) {
          return undefined;
        }
        if (hasOwnToken(value, token)) {
          inSibling ||= "$ref" in value;
          value = value[token];
          if (path !== undefined) {
            path = Pointer.join(path, token);
          }
          break;
        }
        // A ref inside a deep-merged sibling can inherit overrides. Following
        // just the literal ref would silently drop the other side of the merge.
        if (!$Ref.is$Ref(value) || (inSibling && preservedRefs.has(value)) || followed?.has(value)) {
          return undefined;
        }
        limits.check();
        followed ??= new Set();
        followed.add(value);

        if (!targets.has(value)) {
          // A target path may itself pass through this ref. Mark it pending
          // so an expanding cycle stops without recursing indefinitely.
          targets.set(value, undefined);
          targets.set(value, resolve(root, value.$ref));
        } else {
          lookup.add(1);
        }
        const target = targets.get(value);
        if (!target) {
          return undefined;
        }
        ({ value, path, inSibling } = target);
      }
    }
    path ??= /[%~]/.test(ref) ? Pointer.join("#", tokens) : ref;
    return { value, path, inSibling };
  }

  return (root: object, ref: string) => {
    lookup.reset();
    return resolve(root, ref)?.path ?? ref;
  };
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
  rootId: string | undefined,
  rootScopeBase: string,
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

function hasSchemaIdentifier(value: unknown, legacyIdScope: LegacyIdScope): boolean {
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
    if (!isObject(target)) {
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
