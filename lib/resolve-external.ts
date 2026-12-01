import $Ref from "./ref.js";
import Pointer from "./pointer.js";
import parse, { getFileInfo } from "./parse.js";
import { resolveReferencePath } from "./resolve-external/reference-path.js";
import resolveExternalWithMatcher from "./resolve-external/with-matcher.js";
import * as url from "./util/url.js";
import { isHandledError } from "./util/errors.js";
import { getSchemaBasePath, getSchemaIdMode } from "./util/schema-resources.js";
import { all, filter } from "./util/plugins.js";
import type $Refs from "./refs.js";
import type { ParserOptions } from "./options.js";
import type { JSONSchema } from "./types/index.js";
import type $RefParser from "./index.js";

interface DeferredRef<S extends object = JSONSchema> {
  $ref: S;
  path: string;
  scopeBase: string;
  dynamicIdScope: boolean;
}

/**
 * Crawls the JSON schema, finds all external JSON references, and resolves their values.
 * This method does not mutate the JSON schema. The resolved values are added to {@link $RefParser#$refs}.
 *
 * NOTE: We only care about EXTERNAL references here. INTERNAL references are only relevant when dereferencing.
 *
 * @returns
 * The promise resolves once all JSON references in the schema have been resolved,
 * including nested references that are contained in externally-referenced files.
 */
function resolveExternal<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  parser: $RefParser<S, O>,
  options: O,
) {
  const nestedMatcher = (options.resolve as Record<string, unknown> | undefined)?.excludedPathMatcher;
  if (typeof nestedMatcher === "function") {
    return Promise.reject(
      new TypeError("Use the top-level resolveExcludedPathMatcher option; resolve keys are resolver plugins."),
    );
  }

  if (!options.resolve?.external) {
    // Nothing to resolve, so exit early
    return Promise.resolve();
  }

  if (options.resolveExcludedPathMatcher) {
    return resolveExternalWithMatcher(parser, options, options.resolveExcludedPathMatcher);
  }

  try {
    const rootScopeBase = parser.$refs._root$Ref.dynamicIdScope
      ? getSchemaBasePath(parser.$refs._root$Ref.path!, parser.schema, parser.$refs._root$Ref.legacyIdScope)
      : parser.$refs._root$Ref.path!;
    // console.log('Resolving $ref pointers in %s', parser.$refs._root$Ref.path);
    const deferred: DeferredRef<S>[] = [];
    const promises = crawl(
      parser.schema,
      parser.$refs._root$Ref.path + "#",
      rootScopeBase,
      parser.$refs._root$Ref.dynamicIdScope,
      parser.$refs._root$Ref.legacyIdScope,
      parser.$refs,
      options,
      deferred,
    );
    return Promise.all(promises).then(async () => {
      if (deferred.length === 0) {
        return;
      }
      // A canonical $id only becomes known once its containing document is
      // parsed. Retry refs that had no resolver after every document that
      // could have registered that identifier has finished loading.
      const retry = deferred.splice(0);
      await Promise.all(
        retry.map((entry) =>
          resolve$Ref<S, O>(
            entry.$ref,
            entry.path,
            entry.scopeBase,
            entry.dynamicIdScope,
            parser.$refs,
            options,
            [],
            false,
          ),
        ),
      );
    });
  } catch (e) {
    return Promise.reject(e);
  }
}

/**
 * Recursively crawls the given value, and resolves any external JSON references.
 *
 * @param obj - The value to crawl. If it's not an object or array, it will be ignored.
 * @param path - The full path of `obj`, possibly with a JSON Pointer in the hash
 * @param {boolean} external - Whether `obj` was found in an external document.
 * @param $refs
 * @param options
 * @param seen - Internal.
 *
 * @returns
 * Returns an array of promises. There will be one promise for each JSON reference in `obj`.
 * If `obj` does not contain any JSON references, then the array will be empty.
 * If any of the JSON references point to files that contain additional JSON references,
 * then the corresponding promise will internally reference an array of promises.
 */
function crawl<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  obj: string | boolean | Buffer | S | undefined | null,
  path: string,
  scopeBase: string,
  dynamicIdScope: boolean,
  legacyIdScope: boolean,
  $refs: $Refs<S, O>,
  options: O,
  deferred: DeferredRef<S>[],
  seen?: Map<object, Set<string>>,
  external?: boolean,
  parents = new Set<object>(),
) {
  seen ||= new Map();
  let promises: any = [];

  if (obj && typeof obj === "object" && !ArrayBuffer.isView(obj) && !parents.has(obj)) {
    // Shared values can resolve differently in another resource; only active ancestors form object cycles.
    const scopeKey = `${legacyIdScope}:${scopeBase}`;
    const scopes = seen.get(obj);
    if (scopes?.has(scopeKey)) {
      return promises;
    }
    if (scopes) {
      scopes.add(scopeKey);
    } else {
      seen.set(obj, new Set([scopeKey]));
    }
    parents.add(obj);
    const currentScopeBase = scopeBase;
    if ($Ref.isExternal$Ref(obj)) {
      promises.push(resolve$Ref<S, O>(obj, path, currentScopeBase, dynamicIdScope, $refs, options, deferred));
    }

    const keys = Object.keys(obj) as string[];
    for (const key of keys) {
      const keyPath = Pointer.join(path, key);
      const value = obj[key as keyof typeof obj] as string | S | Buffer | undefined;
      const childLegacyIdScope = getSchemaIdMode(value, legacyIdScope);
      const childScopeBase =
        dynamicIdScope && value && typeof value === "object" && !ArrayBuffer.isView(value)
          ? getSchemaBasePath(currentScopeBase, value, childLegacyIdScope)
          : currentScopeBase;
      promises = promises.concat(
        crawl(
          value,
          keyPath,
          childScopeBase,
          dynamicIdScope,
          childLegacyIdScope,
          $refs,
          options,
          deferred,
          seen,
          external,
          parents,
        ),
      );
    }
    parents.delete(obj);
  }

  return promises;
}

/**
 * Resolves the given JSON Reference, and then crawls the resulting value.
 *
 * @param $ref - The JSON Reference to resolve
 * @param path - The full path of `$ref`, possibly with a JSON Pointer in the hash
 * @param $refs
 * @param options
 *
 * @returns
 * The promise resolves once all JSON references in the object have been resolved,
 * including nested references that are contained in externally-referenced files.
 */
async function resolve$Ref<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  $ref: S,
  path: string,
  scopeBase: string,
  dynamicIdScope: boolean,
  $refs: $Refs<S, O>,
  options: O,
  deferred: DeferredRef<S>[],
  allowDefer = true,
) {
  const shouldResolveOnCwd = options.dereference?.externalReferenceResolution === "root";
  const resolutionBase = shouldResolveOnCwd ? url.cwd() : dynamicIdScope ? scopeBase : path;
  const resolvedPath = resolveReferencePath(resolutionBase, ($ref as JSONSchema).$ref!, path, $refs, options);
  if (!resolvedPath) {
    return;
  }
  const withoutHash = url.stripHash(resolvedPath);

  // $ref.$ref = url.relative($refs._root$Ref.path, resolvedPath);

  // Do we already have this $ref?
  const ref = $refs._get$Ref(withoutHash);
  if (ref) {
    // We've already parsed this $ref, so use the existing value
    return Promise.resolve(ref.value);
  }

  // Parse the $referenced file/url
  try {
    const reference = ($ref as JSONSchema).$ref;
    const parseTarget: { url: string; baseUrl: string; reference?: string } = {
      url: resolvedPath,
      baseUrl: resolutionBase,
    };
    if (typeof reference === "string") {
      parseTarget.reference = reference;
    }

    // A canonical $id is registered by the document that declares it. If no
    // resolver can read this URI, defer it until all other documents have had
    // a chance to register their aliases.
    if (allowDefer && filter(all(options.resolve), "canRead", getFileInfo(parseTarget), undefined, $refs).length === 0) {
      deferred.push({ $ref, path, scopeBase, dynamicIdScope });
      return;
    }

    const result = await parse(parseTarget, $refs, options);

    // Crawl the parsed value
    // console.log('Resolving $ref pointers in %s', withoutHash);
    const parsedRef = $refs._get$Ref(withoutHash);
    const parsedDynamicIdScope = parsedRef?.dynamicIdScope ?? false;
    const parsedLegacyIdScope = parsedRef?.legacyIdScope ?? false;
    const parsedScopeBase = parsedDynamicIdScope
      ? getSchemaBasePath(withoutHash, result, parsedLegacyIdScope)
      : withoutHash;
    const promises = crawl(
      result,
      withoutHash + "#",
      parsedScopeBase,
      parsedDynamicIdScope,
      parsedLegacyIdScope,
      $refs,
      options,
      deferred,
      new Map(),
      true,
    );

    return Promise.all(promises);
  } catch (err) {
    if (!options?.continueOnError || !isHandledError(err)) {
      throw err;
    }

    if ($refs._$refs[withoutHash]) {
      err.source = decodeURI(url.stripHash(path));
      err.path = url.safePointerToPath(url.getHash(path));
    }

    return [];
  }
}
export default resolveExternal;
