import $Ref, { type ReferenceObject } from "../ref.js";
import { type Budget, LookupSteps } from "../util/limits.js";
import { isObject } from "../util/object.js";
import Pointer, { hasOwnToken, slashKeys } from "../pointer.js";
import parse from "../parse.js";
import { resolveReferencePath } from "./reference-path.js";
import * as url from "../util/url.js";
import { isHandledError, isRecoverableError } from "../util/errors.js";
import { countSharedScope, getSchemaBasePath, getSchemaIdMode, type LegacyIdScope } from "../util/schema-resources.js";
import type $Refs from "../refs.js";
import type { ExcludedPathMatcher, ParserOptions } from "../options.js";
import type $RefParser from "../index.js";

interface LocatedValue<T = unknown> {
  value: T;
  path: string;
  /** Unmerged occurrences already have their sole origin in path. */
  originPaths?: readonly string[] | undefined;
  scopeBase: string;
  dynamicIdScope: boolean;
  legacyIdScope: LegacyIdScope;
  children?: Map<string, LocatedValue | DeferredChild>;
  referenceLocation?: LocatedValue;
  owner?: LocatedValue;
  metadataSource?: LocatedValue | undefined;
}

type LocatedObject = LocatedValue<Record<string, unknown>>;

function hasObjectValue(occurrence: LocatedValue): occurrence is LocatedObject {
  return isObject(occurrence.value);
}

interface DeferredChild {
  resolve: () => LocatedValue;
  requiresPrecheck: boolean;
}

interface ObjectChain {
  value: object;
  parent: ObjectChain | undefined;
}

interface ReferenceChain {
  path: string;
  depth: number;
  parent: ReferenceChain | undefined;
}

interface MergeChain {
  target: object;
  source: object;
  value: LocatedValue;
  parent: MergeChain | undefined;
}

interface ResolveContext<S extends object, O extends ParserOptions<S>> {
  $refs: $Refs<S, O>;
  options: O;
  excludedPathMatcher: ExcludedPathMatcher;
  documentLoads: Map<string, Promise<boolean>>;
  externalDocuments: Set<string>;
  excludedPaths: Set<string>;
  unmatched: Map<string, string>;
  deferred: Map<string, DeferredOccurrence[]>;
  visited: WeakSet<object>;
  sharedScopeChars: number;
}

interface DeferredOccurrence {
  resume: () => Promise<void>;
  crawlSiblings?: () => Promise<void>;
}

class PendingAlias {
  constructor(readonly path: string) {}
}

export default async function resolveExternalWithMatcher<S extends object, O extends ParserOptions<S>>(
  parser: $RefParser<S, O>,
  options: O,
  excludedPathMatcher: ExcludedPathMatcher,
  unmatched: Map<string, string>,
) {
  const root = parser.$refs._getRoot();
  const rootPath = root.path;
  const rootScopeBase = root.dynamicIdScope ? getSchemaBasePath(rootPath, parser.schema) : rootPath;
  const context: ResolveContext<S, O> = {
    $refs: parser.$refs,
    options,
    excludedPathMatcher,
    documentLoads: new Map(),
    externalDocuments: new Set(),
    excludedPaths: new Set(),
    unmatched,
    deferred: new Map(),
    visited: new WeakSet(),
    sharedScopeChars: 0,
  };

  await crawlOccurrence(
    {
      value: parser.schema,
      path: rootPath + "#",
      scopeBase: rootScopeBase,
      dynamicIdScope: root.dynamicIdScope,
      legacyIdScope: root.legacyIdScope,
    },
    "#",
    undefined,
    undefined,
    context,
  );
  await completeExternalDocumentInventory(context);
}

// Path-sensitive matchers must see each occurrence. Bound repeated visits
// without suppressing a decision at a different logical path.
function visitOccurrence<S extends object, O extends ParserOptions<S>>(
  context: ResolveContext<S, O>,
  value: object,
  scopeBase: string,
  path: string,
) {
  const limits = context.$refs._limits;
  limits.check();
  if (context.visited.has(value)) {
    // Each child is matched at the new logical path before any further loads.
    limits.steps.add(1 + Object.keys(value).length);
    context.sharedScopeChars = countSharedScope(context.sharedScopeChars, scopeBase, path);
  } else {
    context.visited.add(value);
  }
}

/** Match newly registered resources at their logical paths before scanning unmounted siblings. */
async function resumeAliases<S extends object, O extends ParserOptions<S>>(context: ResolveContext<S, O>) {
  while (context.deferred.size) {
    const ready: Promise<void>[] = [];
    for (const [path, occurrences] of context.deferred) {
      if (context.$refs._aliases[path]) {
        context.deferred.delete(path);
        for (const occurrence of occurrences) {
          ready.push(occurrence.resume());
        }
      }
    }
    if (!ready.length && !context.externalDocuments.size) {
      // A sibling of an extended reference can itself load the missing
      // resource. Try it once, retaining the logical occurrence for later.
      for (const occurrences of context.deferred.values()) {
        for (const occurrence of occurrences) {
          if (occurrence.crawlSiblings) {
            ready.push(occurrence.crawlSiblings());
            delete occurrence.crawlSiblings;
          }
        }
      }
    }
    if (!ready.length) {
      break;
    }
    await Promise.all(ready);
  }
}

/** Crawls one logical occurrence, keeping its URI provenance separate from its root-relative path. */
async function crawlOccurrence<S extends object, O extends ParserOptions<S>>(
  occurrence: LocatedValue,
  pathFromRoot: string,
  activeObjects: ObjectChain | undefined,
  activeReferences: ReferenceChain | undefined,
  context: ResolveContext<S, O>,
  matcherAlreadyChecked = false,
): Promise<void> {
  if (!matcherAlreadyChecked && context.excludedPathMatcher(pathFromRoot, occurrence.value)) {
    markExcludedOrigins(occurrence, context);
    return;
  }

  if (
    !hasObjectValue(occurrence) ||
    ArrayBuffer.isView(occurrence.value) ||
    hasObject(activeObjects, occurrence.value)
  ) {
    return;
  }
  const value = occurrence.value;
  ensureLocationMetadata(occurrence);
  visitOccurrence(context, value, occurrence.scopeBase, pathFromRoot);

  const nextActiveObjects: ObjectChain = { value, parent: activeObjects };
  if ($Ref.isAllowed$Ref(value, context.options)) {
    const traversed = await crawlReferenceOccurrence(occurrence, value, pathFromRoot, activeReferences, context);
    if (traversed instanceof PendingAlias) {
      // A pointer may cross a missing alias partway through its tokens.
      // Resume this occurrence without repeating its matcher callback.
      const occurrences = context.deferred.get(traversed.path) ?? [];
      const deferred: DeferredOccurrence = {
        resume: () => crawlOccurrence(occurrence, pathFromRoot, activeObjects, activeReferences, context, true),
      };
      if ($Ref.isExtended$Ref(value)) {
        deferred.crawlSiblings = () =>
          crawlChildren(occurrence, pathFromRoot, nextActiveObjects, activeReferences, context);
      }
      occurrences.push(deferred);
      context.deferred.set(traversed.path, occurrences);
      return;
    }
    if (!traversed && $Ref.isExtended$Ref(value)) {
      await crawlChildren(occurrence, pathFromRoot, nextActiveObjects, activeReferences, context);
    }
    return;
  }

  await crawlChildren(occurrence, pathFromRoot, nextActiveObjects, activeReferences, context);
}

async function crawlChildren<S extends object, O extends ParserOptions<S>>(
  occurrence: LocatedObject,
  pathFromRoot: string,
  activeObjects: ObjectChain,
  activeReferences: ReferenceChain | undefined,
  context: ResolveContext<S, O>,
) {
  const value = occurrence.value;
  await visitChildren(value, context, (key) => {
    if (key === "$ref" && $Ref.is$Ref(value)) {
      return;
    }
    const path = Pointer.join(pathFromRoot, key);
    const precheck = occurrence.children
      ? requiresChildPrecheck(occurrence, key)
      : Object.getOwnPropertyDescriptor(value, key)?.get;
    if (precheck && context.excludedPathMatcher(path, undefined)) {
      markExcludedChildOrigins(occurrence, key, context);
      return;
    }

    const located = occurrence.children ? locateChild(occurrence, key) : undefined;
    if (occurrence.children && !located) {
      return;
    }
    const child = located ? located.value : value[key];
    if (context.excludedPathMatcher(path, child)) {
      markExcludedChildOrigins(occurrence, key, context);
      return;
    }
    if (!isObject(child) || ArrayBuffer.isView(child)) {
      return;
    }
    return crawlOccurrence(
      located ?? locateChildValue(occurrence, key, child),
      path,
      activeObjects,
      activeReferences,
      context,
      true,
    );
  });
}

/** Match scalar properties synchronously and keep only a batch of child walks in flight. */
async function visitChildren<S extends object, O extends ParserOptions<S>>(
  value: object,
  context: ResolveContext<S, O>,
  visit: (key: string) => Promise<void> | undefined,
) {
  const tasks: Promise<void>[] = [];
  try {
    for (const key of Object.keys(value)) {
      context.$refs._limits.check();
      const task = visit(key);
      if (task) {
        tasks.push(task);
        if (tasks.length === 32) {
          await Promise.all(tasks);
          tasks.length = 0;
        }
      }
    }
  } catch (error) {
    // A throwing matcher must not leave earlier async reads unobserved.
    void Promise.allSettled(tasks);
    throw error;
  }
  await Promise.all(tasks);
}

/** Resolves one reference and crawls its effective, origin-aware value at the same logical path. */
async function crawlReferenceOccurrence<S extends object, O extends ParserOptions<S>>(
  source: LocatedValue,
  reference: ReferenceObject,
  pathFromRoot: string,
  activeReferences: ReferenceChain | undefined,
  context: ResolveContext<S, O>,
) {
  const referenceLocation = source.referenceLocation || source;
  ensureLocationMetadata(referenceLocation);
  const external = $Ref.isExternal$Ref(reference);
  const resolutionBase =
    external && context.options.dereference?.externalReferenceResolution === "root"
      ? url.cwd()
      : referenceLocation.dynamicIdScope
        ? referenceLocation.scopeBase
        : referenceLocation.path;
  const resolvedPath = resolveReferencePath(
    resolutionBase,
    reference.$ref,
    referenceLocation.path,
    context.$refs,
    context.options,
  );
  if (!resolvedPath || hasReference(activeReferences, resolvedPath)) {
    return false;
  }
  assertReferenceDepth(activeReferences, referenceLocation.path, context.options);

  if (
    external &&
    !(await loadExternalDocument(reference, resolvedPath, resolutionBase, referenceLocation.path, context))
  ) {
    return false;
  }

  const nextActiveReferences: ReferenceChain = {
    path: resolvedPath,
    depth: (activeReferences?.depth ?? 0) + 1,
    parent: activeReferences,
  };
  // Lookups run at the same time here, so each has its own free steps
  const steps = new LookupSteps(context.$refs._limits.steps);
  const target = await selectTarget(resolvedPath, context, nextActiveReferences, steps);
  if (!target || target instanceof PendingAlias) {
    return target ?? false;
  }

  const effective = mergeReferenceOccurrence(
    source,
    target,
    context.options.dereference?.mergeKeys ?? true,
    context.$refs._limits.merges,
  );
  await crawlOccurrence(effective, pathFromRoot, undefined, nextActiveReferences, context);
  return true;
}

/** Reads and parses an external document once, even when multiple occurrences race to use it. */
async function loadExternalDocument<S extends object, O extends ParserOptions<S>>(
  reference: { $ref: string },
  resolvedPath: string,
  resolutionBase: string,
  path: string,
  context: ResolveContext<S, O>,
) {
  const withoutHash = url.stripHash(resolvedPath);
  const inFlight = context.documentLoads.get(withoutHash);
  if (inFlight) {
    return inFlight;
  }

  const existing = context.$refs._get$Ref(withoutHash);
  if (existing) {
    markPhysicalExternalDocument(withoutHash, context);
    return !isHandledError(existing.value);
  }

  const load = parse(
    {
      url: resolvedPath,
      baseUrl: resolutionBase,
      reference: reference.$ref,
      sourcePath: path,
      unmatched: context.unmatched,
    },
    context.$refs,
    context.options,
  )
    .then(() => {
      markPhysicalExternalDocument(withoutHash, context);
      return true;
    })
    .catch((error: unknown) => {
      if (!context.options.continueOnError || !isRecoverableError(error)) {
        throw error;
      }

      if (context.$refs._$refs[withoutHash]) {
        markPhysicalExternalDocument(withoutHash, context);
        error.source = decodeURI(url.stripHash(path));
        error.path = url.safePointerToPath(url.getHash(path));
      }
      return false;
    });
  context.documentLoads.set(withoutHash, load);
  return load;
}

/** Records only documents that were physically parsed, never canonical `$id` aliases. */
function markPhysicalExternalDocument<S extends object, O extends ParserOptions<S>>(
  documentPath: string,
  context: ResolveContext<S, O>,
) {
  if (context.$refs._$refs[documentPath]) {
    context.externalDocuments.add(documentPath);
  }
}

/**
 * Preserve resolve()'s historical full-document inventory. Physical occurrences excluded by the
 * logical crawl remain literal; remaining branches are matched relative to their document root.
 */
async function completeExternalDocumentInventory<S extends object, O extends ParserOptions<S>>(
  context: ResolveContext<S, O>,
) {
  const rootPath = url.stripHash(context.$refs._getRoot().path);
  // The inventory is a separate traversal of the physical documents.
  context.visited = new WeakSet();
  const documents = context.externalDocuments.values();
  while (true) {
    if (context.deferred.size) {
      await resumeAliases(context);
    }
    const { value: documentPath, done } = documents.next();
    if (done) {
      return;
    }
    context.externalDocuments.delete(documentPath);
    if (documentPath === rootPath) {
      continue;
    }

    const ref = context.$refs._get$Ref(documentPath);
    if (!ref || isHandledError(ref.value) || isPhysicalPathExcluded(ref.path + "#", ref.value, context)) {
      continue;
    }

    const scopeBase = ref.dynamicIdScope ? getSchemaBasePath(ref.path, ref.value) : ref.path;
    await crawlPhysicalOccurrence(
      ref.value,
      ref.path + "#",
      scopeBase,
      ref.dynamicIdScope,
      ref.legacyIdScope,
      undefined,
      context,
    );
  }
}

/**
 * Crawls every physical occurrence because the matcher can exclude different paths through a
 * shared object. Only active ancestors are skipped to prevent object cycles.
 */
async function crawlPhysicalOccurrence<S extends object, O extends ParserOptions<S>>(
  value: unknown,
  path: string,
  scopeBase: string,
  dynamicIdScope: boolean,
  legacyIdScope: LegacyIdScope,
  activeObjects: ObjectChain | undefined,
  context: ResolveContext<S, O>,
) {
  if (
    context.excludedPaths.has(path) ||
    !isObject(value) ||
    ArrayBuffer.isView(value) ||
    hasObject(activeObjects, value)
  ) {
    return;
  }

  visitOccurrence(context, value, scopeBase, path);
  const nextActiveObjects: ObjectChain = { value, parent: activeObjects };
  const tasks: Promise<unknown>[] = [];
  if ($Ref.isExternal$Ref(value)) {
    const reference = value;
    const resolutionBase =
      context.options.dereference?.externalReferenceResolution === "root"
        ? url.cwd()
        : dynamicIdScope
          ? scopeBase
          : path;
    const resolvedPath = resolveReferencePath(resolutionBase, reference.$ref, path, context.$refs, context.options);
    if (resolvedPath) {
      tasks.push(loadExternalDocument(reference, resolvedPath, resolutionBase, path, context));
    }
  }

  tasks.push(
    visitChildren(value, context, (key) => {
      const childPath = Pointer.join(path, key);
      if (context.excludedPaths.has(childPath)) {
        return;
      }

      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor?.get && isPhysicalPathExcluded(childPath, undefined, context)) {
        return;
      }

      const child = value[key];
      if (isPhysicalPathExcluded(childPath, child, context) || !isObject(child) || ArrayBuffer.isView(child)) {
        return;
      }

      const childLegacyIdScope = getSchemaIdMode(child, legacyIdScope);
      const childScopeBase = dynamicIdScope ? getSchemaBasePath(scopeBase, child, childLegacyIdScope) : scopeBase;
      return crawlPhysicalOccurrence(
        child,
        childPath,
        childScopeBase,
        dynamicIdScope,
        childLegacyIdScope,
        nextActiveObjects,
        context,
      );
    }),
  );
  await Promise.all(tasks);
}

function isPhysicalPathExcluded<S extends object, O extends ParserOptions<S>>(
  path: string,
  value: unknown,
  context: ResolveContext<S, O>,
) {
  if (context.excludedPaths.has(path)) {
    return true;
  }
  if (context.excludedPathMatcher(url.getHash(path), value)) {
    context.excludedPaths.add(normalizePhysicalPath(path));
    return true;
  }
  return false;
}

function markExcludedOrigins<S extends object, O extends ParserOptions<S>>(
  target: LocatedValue,
  context: ResolveContext<S, O>,
) {
  for (const path of target.originPaths ?? [target.path]) {
    context.excludedPaths.add(normalizePhysicalPath(path));
  }
}

function markExcludedChildOrigins<S extends object, O extends ParserOptions<S>>(
  parent: LocatedValue,
  key: string,
  context: ResolveContext<S, O>,
) {
  for (const path of parent.originPaths ?? [parent.path]) {
    context.excludedPaths.add(Pointer.join(path, key));
  }
}

function normalizePhysicalPath(path: string) {
  return path.includes("#") ? path : path + "#";
}

/** Selects a fragment without following its final reference. */
async function selectTarget<S extends object, O extends ParserOptions<S>>(
  resolvedPath: string,
  context: ResolveContext<S, O>,
  activeReferences: ReferenceChain,
  steps: LookupSteps,
): Promise<LocatedValue | PendingAlias | undefined> {
  const documentPath = url.stripHash(resolvedPath);
  const ref = context.$refs._get$Ref(documentPath);
  if (!ref && context.unmatched.has(documentPath)) {
    return new PendingAlias(documentPath);
  }
  if (!ref || isHandledError(ref.value)) {
    return;
  }

  const physicalPath = ref.sourcePath || ref.path + "#";
  let current: LocatedValue = {
    value: ref.value,
    path: physicalPath,
    scopeBase: ref.path,
    dynamicIdScope: ref.dynamicIdScope,
    legacyIdScope: ref.legacyIdScope,
  };
  const isAlias = context.$refs._aliases[documentPath] === ref;
  if (current.dynamicIdScope && !isAlias) {
    current.legacyIdScope = getSchemaIdMode(current.value, current.legacyIdScope);
    current.scopeBase = getSchemaBasePath(current.scopeBase, current.value, undefined, context.$refs);
  }

  let tokens: string[];
  try {
    tokens = Pointer.parse(resolvedPath);
  } catch {
    return;
  }
  context.$refs._limits.check();
  steps.pointer(resolvedPath, tokens);

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const followed = await followIntermediateReferences(current, token, context, activeReferences, steps);
    if (!followed || followed instanceof PendingAlias) {
      return followed;
    }
    current = followed;

    let child = locateChild(current, token);
    if (child?.value === undefined) {
      child = undefined;
      for (const { key, end } of slashKeys(current.value, tokens, index, steps)) {
        const joinedChild = locateChild(current, key);
        if (joinedChild?.value !== undefined) {
          child = joinedChild;
          index = end;
          break;
        }
      }
      if (!child) {
        return;
      }
    }
    current = child;
    ensureLocationMetadata(current);
  }

  return current;
}

async function followIntermediateReferences<S extends object, O extends ParserOptions<S>>(
  initial: LocatedValue,
  nextToken: string,
  context: ResolveContext<S, O>,
  activeReferences: ReferenceChain,
  steps: LookupSteps,
): Promise<LocatedValue | PendingAlias | undefined> {
  let current = initial;
  let referenceChain = activeReferences;

  while ($Ref.isAllowed$Ref(current.value, context.options)) {
    const reference = current.value;
    steps.add(Math.floor(Object.keys(reference).length / 64));
    const referenceLocation = current.referenceLocation || current;
    ensureLocationMetadata(referenceLocation);
    const external = $Ref.isExternal$Ref(reference);
    const resolutionBase =
      external && context.options.dereference?.externalReferenceResolution === "root"
        ? url.cwd()
        : referenceLocation.dynamicIdScope
          ? referenceLocation.scopeBase
          : referenceLocation.path;
    const resolvedPath = resolveReferencePath(
      resolutionBase,
      reference.$ref,
      referenceLocation.path,
      context.$refs,
      context.options,
    );
    if (!resolvedPath) {
      return;
    }
    if (hasReference(referenceChain, resolvedPath)) {
      return $Ref.isExtended$Ref(reference) ? current : undefined;
    }
    assertReferenceDepth(referenceChain, referenceLocation.path, context.options);

    if (
      external &&
      !(await loadExternalDocument(reference, resolvedPath, resolutionBase, referenceLocation.path, context))
    ) {
      return;
    }

    const nextReferenceChain: ReferenceChain = {
      path: resolvedPath,
      depth: referenceChain.depth + 1,
      parent: referenceChain,
    };
    const target = await selectTarget(resolvedPath, context, nextReferenceChain, steps);
    if (!target || target instanceof PendingAlias) {
      return target;
    }

    // Match Pointer.resolve when the next token selects a sibling of a scalar reference.
    if (!isObject(target.value) && Object.hasOwn(reference, nextToken)) {
      return current;
    }
    current = mergeReferenceOccurrence(
      current,
      target,
      context.options.dereference?.mergeKeys ?? true,
      context.$refs._limits.merges,
    );
    referenceChain = nextReferenceChain;
  }

  return current;
}

/** Builds the same effective value as dereference, retaining a URI origin for every child. */
function mergeReferenceOccurrence(
  source: LocatedValue,
  target: LocatedValue,
  mergeKeys: boolean,
  budget: Budget,
): LocatedValue {
  if (!hasObjectValue(source) || !$Ref.isExtended$Ref(source.value) || !hasObjectValue(target)) {
    return target;
  }

  return mergeLocatedObjects(target, source, mergeKeys, true, undefined, budget);
}

function mergeLocatedObjects(
  target: LocatedObject,
  source: LocatedObject,
  mergeKeys: boolean,
  ignoreSourceRef: boolean,
  activeMerges: MergeChain | undefined,
  budget: Budget,
): LocatedValue {
  const targetObject = target.value;
  const sourceObject = source.value;
  const existing = findActiveMerge(activeMerges, targetObject, sourceObject);
  if (existing) {
    return existing;
  }

  const output: Record<string, unknown> | unknown[] =
    !ignoreSourceRef && Array.isArray(target.value) ? new Array<unknown>(target.value.length) : {};
  const children = new Map<string, LocatedValue | DeferredChild>();
  const merged: LocatedValue = {
    value: output,
    path: target.path,
    originPaths: mergeOriginPaths(target, source),
    scopeBase: target.scopeBase,
    dynamicIdScope: target.dynamicIdScope,
    legacyIdScope: target.legacyIdScope,
    children,
    metadataSource: target,
  };
  const nextActiveMerges: MergeChain = {
    target: targetObject,
    source: sourceObject,
    value: merged,
    parent: activeMerges,
  };

  const sourceKeys = new Set(Object.keys(sourceObject));
  if (ignoreSourceRef) {
    sourceKeys.delete("$ref");
  }
  const targetKeys = new Set(Object.keys(targetObject));
  const keys = new Set(sourceKeys);
  for (const key of targetKeys) {
    keys.add(key);
  }
  budget.add(keys.size);
  for (const key of keys) {
    const resolveChild = () => {
      const sourceChild = sourceKeys.has(key) ? locateChild(source, key) : undefined;
      let child: LocatedValue;
      if (!sourceChild) {
        // A getter can delete another key after the keys have been collected.
        child = locateChild(target, key) ?? locateChildValue(target, key, undefined);
      } else if (targetKeys.has(key) && mergeKeys && hasObjectValue(sourceChild) && !Array.isArray(sourceChild.value)) {
        const targetChild = locateChild(target, key);
        child =
          targetChild && hasObjectValue(targetChild)
            ? mergeLocatedObjects(targetChild, sourceChild, true, false, nextActiveMerges, budget)
            : sourceChild;
      } else {
        child = sourceChild;
      }

      children.set(key, child);
      defineDataProperty(output, key, child.value);
      if (key === "$ref" && typeof child.value === "string") {
        merged.referenceLocation = child.owner || target;
      }
      return child;
    };
    children.set(key, {
      resolve: resolveChild,
      requiresPrecheck: childResolutionMayInvokeAccessor(
        sourceObject,
        targetObject,
        key,
        sourceKeys.has(key),
        targetKeys.has(key),
        mergeKeys,
      ),
    });
    defineLazyProperty(output, key, () => locateChild(merged, key)?.value);
  }
  return merged;
}

function findActiveMerge(chain: MergeChain | undefined, target: object, source: object) {
  for (let current = chain; current; current = current.parent) {
    if (current.target === target && current.source === source) {
      return current.value;
    }
  }
  return undefined;
}

function locateChild(parent: LocatedValue, key: string): LocatedValue | undefined {
  if (parent.children) {
    const child = parent.children.get(key);
    if (!child || !("resolve" in child)) {
      return child;
    }
    return child.resolve();
  }

  const value = parent.value;
  if (value === null || (typeof value !== "object" && typeof value !== "function") || !hasOwnToken(value, key)) {
    return;
  }

  return locateChildValue(parent, key, value[key]);
}

function locateChildValue(parent: LocatedValue, key: string, childValue: unknown): LocatedValue {
  return {
    value: childValue,
    path: Pointer.join(parent.path, key),
    originPaths: parent.originPaths?.map((path) => Pointer.join(path, key)),
    scopeBase: parent.scopeBase,
    dynamicIdScope: parent.dynamicIdScope,
    legacyIdScope: parent.legacyIdScope,
    owner: parent,
    metadataSource: parent,
  };
}

function mergeOriginPaths(target: LocatedValue, source: LocatedValue) {
  const paths = new Set(target.originPaths ?? [target.path]);
  for (const path of source.originPaths ?? [source.path]) {
    paths.add(path);
  }
  return [...paths];
}

/** Resolve identifiers only after the matcher has accepted the occurrence. */
function ensureLocationMetadata(location: LocatedValue) {
  const source = location.metadataSource;
  if (!source) {
    return;
  }
  location.metadataSource = undefined;
  ensureLocationMetadata(source);
  location.dynamicIdScope = source.dynamicIdScope;
  location.scopeBase = source.scopeBase;
  location.legacyIdScope = source.legacyIdScope;
  // A merge inherits the target's scope. An authored child may introduce its own.
  if (location.owner) {
    const child = location.value;
    location.legacyIdScope = getSchemaIdMode(child, source.legacyIdScope);
    if (source.dynamicIdScope && isObject(child) && !ArrayBuffer.isView(child)) {
      location.scopeBase = getSchemaBasePath(source.scopeBase, child, location.legacyIdScope);
    }
  }
}

function requiresChildPrecheck(parent: LocatedValue, key: string) {
  const child = parent.children?.get(key);
  return Boolean(child && "resolve" in child && child.requiresPrecheck);
}

function childResolutionMayInvokeAccessor(
  source: object,
  target: object,
  key: string,
  sourceHasKey: boolean,
  targetHasKey: boolean,
  mergeKeys: boolean,
) {
  const sourceDescriptor = sourceHasKey ? Object.getOwnPropertyDescriptor(source, key) : undefined;
  if (sourceDescriptor?.get) {
    return true;
  }
  if (!sourceHasKey) {
    return Boolean(targetHasKey && Object.getOwnPropertyDescriptor(target, key)?.get);
  }

  const sourceValue: unknown = sourceDescriptor?.value;
  const sourceWins = !targetHasKey || !mergeKeys || !isObject(sourceValue) || Array.isArray(sourceValue);
  return !sourceWins && Boolean(Object.getOwnPropertyDescriptor(target, key)?.get);
}

function hasObject(chain: ObjectChain | undefined, value: object) {
  for (let current = chain; current; current = current.parent) {
    if (current.value === value) {
      return true;
    }
  }
  return false;
}

function hasReference(chain: ReferenceChain | undefined, path: string) {
  for (let current = chain; current; current = current.parent) {
    if (current.path === path) {
      return true;
    }
  }
  return false;
}

function assertReferenceDepth<S extends object>(
  chain: ReferenceChain | undefined,
  path: string,
  options: ParserOptions<S>,
) {
  const maxDepth = options.dereference?.maxDepth ?? 500;
  if ((chain?.depth ?? 0) >= maxDepth) {
    throw new RangeError(
      `Maximum dereference depth (${maxDepth}) exceeded at ${path}. ` +
        "This likely indicates an extremely deep or recursive schema. " +
        "You can increase this limit with the dereference.maxDepth option.",
    );
  }
}

function defineDataProperty(object: object, key: string, value: unknown) {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function defineLazyProperty(object: object, key: string, get: () => unknown) {
  Object.defineProperty(object, key, {
    get,
    enumerable: true,
    configurable: true,
  });
}
