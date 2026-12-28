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

/**
 * When you call the resolve method, the value that gets passed to the callback function (or Promise) is a $Refs object. This same object is accessible via the parser.$refs property of $RefParser objects.
 *
 * This object is a map of JSON References and their resolved values. It also has several convenient helper methods that make it easy for you to navigate and manipulate the JSON References.
 *
 * See https://apidevtools.com/json-schema-ref-parser/docs/refs.html
 */
export default class $Refs<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>> {
  /**
   * This property is true if the schema contains any circular references. You may want to check this property before serializing the dereferenced schema as JSON, since JSON.stringify() does not support circular references by default.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/refs.html#circular
   */
  public circular = false;

  readonly _limits: OperationLimits;

  // Resolving an authored reference and looking up the result against the
  // root alternate during traversal. Only URL text is reusable across calls.
  readonly #targets = new url.ReferenceUrlResolver();
  readonly #lookups = new url.ReferenceUrlResolver();

  constructor(options?: ParserOptions<S>, start?: number) {
    this._limits = new OperationLimits(options, start);
  }

  /**
   * Returns the paths/URLs of all the files in your schema (including the main schema file).
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/refs.html#pathstypes
   *
   * @param types (optional) Optionally only return certain types of paths ("file", "http", etc.)
   */
  paths(...types: (string | string[])[]): string[] {
    const paths = getPaths(this._$refs, types.flat());
    return paths.map((path) => {
      return convertPathToPosix(path.decoded);
    });
  }

  /**
   * Returns a map of paths/URLs to their resolved values. Each document can have a different parser and shape.
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/refs.html#valuestypes
   *
   * @param types (optional) Optionally only return values from certain locations ("file", "http", etc.)
   */
  values(...types: (string | string[])[]): Record<string, unknown> {
    const $refs = this._$refs;
    const paths = getPaths($refs, types.flat());
    return paths.reduce<Record<string, unknown>>((obj, path) => {
      obj[convertPathToPosix(path.decoded)] = $refs[path.encoded].value;
      return obj;
    }, {});
  }

  /**
   * Returns `true` if the given path exists in the schema; otherwise, returns `false`
   *
   * See https://apidevtools.com/json-schema-ref-parser/docs/refs.html#existsref
   *
   * @param $ref The JSON Reference path, optionally with a JSON Pointer in the hash
   */
  /**
   * Determines whether the given JSON reference exists.
   *
   * @param path - The path being resolved, optionally with a JSON pointer in the hash
   * @param [options]
   * @returns
   */
  exists(path: string, options?: O) {
    try {
      return this._resolve(this._publicPath(path), "", options) !== null;
    } catch {
      return false;
    }
  }

  /**
   * Resolves the given JSON reference and returns the resolved value.
   *
   * @param path - The path being resolved, with a JSON pointer in the hash
   * @param [options]
   * @returns The value at this pointer. Narrow it before use, since custom parsers can return arbitrary values.
   */
  get(path: string, options?: O): unknown {
    return this._resolve(this._publicPath(path), "", options)?.value;
  }

  /**
   * Sets the value at the given path in the schema. If the property, or any of its parents, don't exist, they will be created.
   *
   * @param path The JSON Reference path, optionally with a JSON Pointer in the hash
   * @param value The value to assign. Can be anything (object, string, number, etc.)
   */
  set(path: string, value: JSONValue) {
    const absPath = url.resolve(this._getRoot().path, this._publicPath(path));
    const $ref = this._getRef(absPath);

    if (!$ref) {
      throw new Error(`Error resolving $ref pointer "${path}". \n"${url.stripHash(absPath)}" not found.`);
    }

    $ref.set(absPath, value);
  }
  /**
   * Returns the specified {@link $Ref} object, or undefined.
   *
   * @param path - The path being resolved, optionally with a JSON pointer in the hash
   * @returns
   * @protected
   */
  _get$Ref(path: string) {
    path = this.#lookups.resolve(this._getRoot().path, path);
    return this._getRef(path);
  }

  /**
   * Creates a new {@link $Ref} object and adds it to this {@link $Refs} object.
   *
   * @param path  - The file path or URL of the referenced file
   */
  _add(path: string) {
    const withoutHash = url.stripHash(path);

    const $ref = new $Ref<S, O>(this, withoutHash);

    this._$refs[withoutHash] = $ref;
    this._root$Ref = this._root$Ref || $ref;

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

  /** Direct lookups start in the root document. An independently loaded URL takes precedence. */
  private _publicPath(path: string) {
    if (!this.#localAliases.size) {
      return path;
    }
    const root = this._getRoot().path;
    const target = url.resolve(root, path);
    return this._getRef(target) ? path : this._localize(target, this._localAlias(target, root));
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

  private _localize(target: string, local: LocalAlias | undefined) {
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

    this._aliases[withoutHash] = $ref;
    return $ref;
  }

  /**
   * Resolves the given JSON reference.
   *
   * @param path - The path being resolved, optionally with a JSON pointer in the hash
   * @param pathFromRoot - The path of `obj` from the schema root
   * @param [options]
   * @param visitedRefPaths - the active paths in the current reference chain
   * @param resolveFinalReference - whether to follow a `$ref` at the resolved value
   * @param context - chain shortcuts and limits shared by nested lookups in this operation
   * @returns
   * @protected
   */
  _resolve(
    path: string,
    pathFromRoot: string,
    options?: O,
    visitedRefPaths?: Set<string>,
    resolveFinalReference = true,
    context?: ResolutionContext,
  ) {
    const absPath = this.#lookups.resolve(this._getRoot().path, path);
    const $ref = this._getRef(absPath);

    if (!$ref) {
      throw new Error(`Error resolving $ref pointer "${path}". \n"${url.stripHash(absPath)}" not found.`);
    }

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

  /**
   * The {@link $Ref} object that is the root of the JSON schema.
   *
   * @type {$Ref}
   * @protected
   */
  _root$Ref: $Ref<S, O> | null = null;

  /** Operations that resolve paths require a registered root document. */
  _getRoot(): $Ref<S, O> {
    if (!this._root$Ref) {
      throw new Error("No root document has been registered.");
    }
    return this._root$Ref;
  }

  /**
   * Returns a POJO (plain old JavaScript object) for serialization as JSON.
   *
   * @returns {object}
   */
  toJSON = () => this.values();

  private _getRef(path: string): $Ref<S, O> | undefined {
    const withoutHash = url.stripHash(path);
    return this._$refs[withoutHash] || this._aliases[withoutHash];
  }
}

/**
 * Returns the encoded and decoded paths keys of the given object.
 *
 * @param $refs - The object whose keys are URL-encoded paths
 * @param [types] - Only return paths of the given types ("file", "http", etc.)
 * @returns
 */
function getPaths<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  $refs: $RefsMap<S, O>,
  types: string[],
) {
  let paths = Object.keys($refs);

  // Filter the paths by type
  if (types.length > 0 && types[0]) {
    paths = paths.filter((key) => {
      const type = $refs[key].pathType;
      return type !== undefined && types.includes(type);
    });
  }

  // Decode local filesystem paths
  return paths.map((path) => {
    return {
      encoded: path,
      decoded: $refs[path].pathType === "file" ? url.toFileSystemPath(path, true) : path,
    };
  });
}
