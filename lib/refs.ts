import $Ref from "./ref.js";
import { OperationLimits, type ResolutionContext } from "./util/limits.js";
import * as url from "./util/url.js";
import type { JSONValue } from "./types/index.js";
import type { ParserOptions } from "./options.js";
import convertPathToPosix from "./util/convert-path-to-posix.js";
import type { JSONSchema } from "./index.js";
import { registeredId, type LegacyIdScope } from "./util/schema-resources.js";

interface $RefsMap<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  [url: string]: $Ref<S, O>;
}

export interface LocalAlias {
  path: string;
  value: object;
}

/** Registry of documents and reference targets from one parser operation. */
export default class $Refs<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  /** True when dereferencing encounters a circular reference. */
  public circular = false;

  readonly _limits: OperationLimits;

  // Resolving an authored reference and looking up the result against the
  // root alternate during traversal. Only URL text is reusable across calls.
  readonly #targets = new url.ReferenceUrlResolver();
  readonly #lookups = new url.ReferenceUrlResolver();

  constructor(options?: ParserOptions<S>, start?: number) {
    this._limits = new OperationLimits(options, start);
  }

  /** List document paths and URLs, optionally filtered by resolver name. */
  paths(...types: (string | string[])[]): string[] {
    const paths: string[] = [];
    forEachDocument(this._$refs, types.flat(), (path) => paths.push(path));
    return paths;
  }

  /** Map the same decoded paths returned by paths() to their document values. */
  values(...types: (string | string[])[]): Record<string, unknown> {
    const values: Record<string, unknown> = {};
    forEachDocument(this._$refs, types.flat(), (path, ref) => {
      values[path] = ref.value;
    });
    return values;
  }

  /** A resolved null value exists. A collected pointer error does not. */
  exists(path: string, options?: O) {
    try {
      return this._resolve(this._publicPath(path), "", options) !== null;
    } catch {
      return false;
    }
  }

  /** Resolve a pointer. Custom parsers can return arbitrary values, so narrow the result before use. */
  get(path: string, options?: O): unknown {
    return this._resolve(this._publicPath(path), "", options)?.value;
  }

  /** Assign a value at a pointer, creating missing parent objects. */
  set(path: string, value: JSONValue) {
    const absolute = this._lookupPath(this._publicPath(path));
    const ref = this._requireRef(absolute, path);
    if (ref.sourcePath && url.getHash(absolute) === "#") {
      // Write the owning slot. Pointer.set also updates its canonical alias.
      return this._requireRef(ref.sourcePath, path).set(ref.sourcePath, value);
    }
    ref.set(absolute, value);
  }

  #aliasesByPath?: Map<string, $Ref<S, O>>;

  /** Replacing a resource breaks the shared object identity with its registered URI. */
  _updateAlias(path: string, value: JSONValue) {
    if (!this.#aliasesByPath) {
      return;
    }
    const source = this._aliases[url.stripHash(path)]?.sourcePath;
    const alias = this.#aliasesByPath.get(source ? source + url.getHash(path).slice(1) : path);
    if (alias) {
      alias.value = value;
    }
  }

  _get$Ref(path: string) {
    // The loader normally passes an already resolved, fragment-free document URL.
    if (Object.hasOwn(this._$refs, path)) {
      return this._$refs[path];
    }
    return this._getRef(this._lookupPath(path));
  }

  // A working-directory reference may have been loaded at a filesystem path
  // even when the root document uses a custom scheme.
  private _lookupPath(path: string) {
    if (path[0] === "/" && this._$refs[url.stripHash(path)]) {
      return path;
    }
    return this.#lookups.resolve(this._getRoot().path, path);
  }

  private _requireRef(absolute: string, original: string) {
    const ref = this._getRef(absolute);
    if (!ref) {
      throw new Error(`Error resolving $ref pointer "${original}". \n"${url.stripHash(absolute)}" not found.`);
    }
    return ref;
  }

  /** Register a physical document before starting its load. */
  _add(path: string) {
    const withoutHash = url.stripHash(path);

    const $ref = new $Ref<S, O>(this, withoutHash);

    this._$refs[withoutHash] = $ref;
    this._root$Ref ??= $ref;

    return $ref;
  }

  // An HTTP document can use another origin's URI for an embedded resource,
  // but it cannot register that URI on behalf of other documents.
  readonly #localAliases = new Map<string, Map<string, LocalAlias>>();

  /** With only the root document, bundling never needs to relocate a target. */
  _isSingleResource() {
    return !this.#localAliases.size && Object.keys(this._$refs).length === 1 && !Object.keys(this._aliases).length;
  }

  _addLocalAlias(document: string, id: string, path: string, value: object) {
    this._limits.addIdentifier(id);
    let aliases = this.#localAliases.get(document);
    if (!aliases) {
      aliases = new Map();
      this.#localAliases.set(document, aliases);
    }
    if (!aliases.has(id)) {
      aliases.set(id, { path, value });
    }
  }

  /** Document-local names that would collide after several documents become one. */
  _aliasConflicts() {
    const resources = new Set<object>();
    const documents = new Set<string>();
    const seen = new Map<string, LocalAlias>();
    const mark = (alias: LocalAlias) => {
      resources.add(alias.value);
      documents.add(url.stripHash(alias.path));
    };
    for (const aliases of this.#localAliases.values()) {
      for (const [id, alias] of aliases) {
        this._limits.check();
        const previous = seen.get(id);
        if (previous) {
          mark(previous);
        }
        if (previous || this._getRef(id)) {
          mark(alias);
        }
        seen.set(id, alias);
      }
    }
    return { resources, documents };
  }

  // Index names by the physical resource, so canonical and retrieval URIs
  // share an index while document-local aliases of the same URI stay separate.
  #anchors?: Map<string, Map<string, string>>;

  private _resourcePath(uri: string, local?: LocalAlias) {
    if (local) {
      return local.path;
    }
    const ref = this._getRef(uri);
    return ref && (ref.sourcePath ?? ref.path + "#");
  }

  _addAnchor(scope: string, path: string, name: string) {
    const resource = this._resourcePath(scope, this._localAlias(scope, path));
    if (!resource || (path !== resource && !path.startsWith(resource + "/"))) {
      return;
    }
    const anchors = (this.#anchors ??= new Map());
    let names = anchors.get(resource);
    if (!names) {
      names = new Map();
      anchors.set(resource, names);
    }
    if (!names.has(name)) {
      this._limits.addIdentifier(name);
      this._limits.addIdentifier(path);
      names.set(name, "#" + path.slice(resource.length));
    }
  }

  private _anchorPointer(uri: string, hash: string, local?: LocalAlias) {
    if (!this.#anchors || hash.length < 2 || hash[1] === "/") {
      return;
    }
    const resource = this._resourcePath(uri, local);
    return resource && this.#anchors.get(resource)?.get(url.safeDecodeURIComponent(hash.slice(1)));
  }

  _hasAnchor(scope: string, path: string, hash: string) {
    return this._anchorPointer(scope, hash, this._localAlias(scope, path)) !== undefined;
  }

  /** A newly loaded document may have registered the requested anchor during the read. */
  _anchorPath(uri: string, local?: LocalAlias) {
    const pointer = this.#anchors && this._anchorPointer(uri, url.getHash(uri), local);
    return pointer ? url.stripHash(uri) + pointer : uri;
  }

  /** Direct lookups start in the root document. An independently loaded URL takes precedence. */
  private _publicPath(path: string) {
    if (!this.#localAliases.size && !this.#anchors) {
      return path;
    }
    const root = this._getRoot().path;
    const target = this._lookupPath(path);
    const localized = this._localize(target, this._getRef(target) ? undefined : this._localAlias(target, root));
    return localized === target ? path : localized;
  }

  /** Preserve the authored URI for output but use a document-specific path for cache lookups. */
  _resolveTarget(base: string, reference: string, sourcePath: string, limits = this._limits) {
    // URL construction scans the base even on a dereference cache hit.
    if (base.length >= 256) {
      base = url.stripHash(base);
      limits.steps.add(Math.floor(base.length / 256));
    }
    const known = reference[0] === "#" ? undefined : registeredId(this, base, reference);
    const uri = known ?? this.#targets.resolve(base, reference);
    const local = this._localAlias(uri, sourcePath);
    return { uri, local, path: this._localize(uri, local) };
  }

  _localAlias(target: string, sourcePath: string) {
    if (!this.#localAliases.size) {
      return;
    }

    const source = url.stripHash(sourcePath);
    const document = url.stripHash(this._aliases[source]?.sourcePath ?? source);
    return this.#localAliases.get(document)?.get(url.stripHash(target));
  }

  private _localize(uri: string, local: LocalAlias | undefined) {
    const target = this._anchorPath(uri, local);
    if (!local) {
      return target;
    }

    const hash = url.getHash(target);
    if (hash.length > 1 && hash[1] !== "/" && !url.safeDecodeURIComponent(hash.slice(1)).startsWith("/")) {
      // Let Pointer.parse report an invalid fragment instead of appending it to a property name.
      return url.stripHash(local.path) + hash;
    }
    // Use the physical JSON Pointer as the cache key so an independently
    // retrieved document at the same URI has a distinct identity.
    return local.path + hash.slice(1);
  }

  _addAlias(
    path: string,
    value: object,
    pathType?: string,
    dynamicIdScope = false,
    legacyIdScope: LegacyIdScope = false,
    sourcePath?: string,
  ) {
    const withoutHash = url.stripHash(path);

    this._limits.addIdentifier(withoutHash);
    if (!withoutHash || this._$refs[withoutHash] || this._aliases[withoutHash]) {
      return this._$refs[withoutHash] || this._aliases[withoutHash];
    }

    const $ref = new $Ref<S, O>(this, withoutHash);
    $ref.pathType = pathType;
    $ref.value = value;
    $ref.dynamicIdScope = dynamicIdScope;
    $ref.legacyIdScope = legacyIdScope;
    $ref.sourcePath = sourcePath;
    if (sourcePath) {
      (this.#aliasesByPath ??= new Map()).set(sourcePath, $ref);
    }

    this._aliases[withoutHash] = $ref;
    return $ref;
  }

  /** Follow a pointer using the active chain, caches and limits of the current lookup. */
  _resolve(
    path: string,
    pathFromRoot: string,
    options?: O,
    visitedRefPaths?: Set<string>,
    resolveFinalReference = true,
    context?: ResolutionContext,
  ) {
    const absPath = this._lookupPath(path);
    const $ref = this._requireRef(absPath, path);
    return $ref.resolve(absPath, options, path, pathFromRoot, visitedRefPaths, resolveFinalReference, context);
  }

  /**
   * A map of paths/urls to {@link $Ref} objects
   *
   * @type {object}
   * @protected
   */
  _$refs: $RefsMap<S, O> = {};

  _aliases: $RefsMap<S, O> = {};

  /** The first document in the registry. */
  _root$Ref: $Ref<S, O> | null = null;

  /** Operations that resolve paths require a registered root document. */
  _getRoot(): $Ref<S, O> {
    if (!this._root$Ref) {
      throw new Error("No root document has been registered.");
    }
    return this._root$Ref;
  }

  /** Serialize unfiltered document values. */
  toJSON = () => this.values();

  private _getRef(path: string): $Ref<S, O> | undefined {
    const withoutHash = url.stripHash(path);
    return this._$refs[withoutHash] || this._aliases[withoutHash];
  }
}

function forEachDocument<S extends object, O extends ParserOptions<S>>(
  refs: $RefsMap<S, O>,
  types: string[],
  visit: (path: string, ref: $Ref<S, O>) => void,
) {
  for (const path of Object.keys(refs)) {
    const ref = refs[path];
    if (types[0] && (ref.pathType === undefined || !types.includes(ref.pathType))) {
      continue;
    }
    const decoded = ref.pathType === "file" ? url.toFileSystemPath(path, true) : path;
    visit(convertPathToPosix(decoded), ref);
  }
}
