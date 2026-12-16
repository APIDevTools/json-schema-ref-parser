import $Ref from "./ref.js";
import parse from "./parse.js";
import { resolveReferencePath } from "./resolve-external/reference-path.js";
import resolveExternalWithMatcher from "./resolve-external/with-matcher.js";
import * as url from "./util/url.js";
import { isHandledError } from "./util/errors.js";
import { walkSchema } from "./util/schema-resources.js";
import type $Refs from "./refs.js";
import type { ParserOptions } from "./options.js";
import type { JSONSchema } from "./types/index.js";
import type $RefParser from "./index.js";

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
    const root = parser.$refs._root$Ref;
    return crawl(parser.schema, root.path!, root.dynamicIdScope, parser.$refs, options);
  } catch (e) {
    return Promise.reject(e);
  }
}

/** Start all external loads in one document and wait for their descendants. */
function crawl<S extends object, O extends ParserOptions<S>>(
  value: unknown,
  path: string,
  dynamicIdScope: boolean,
  $refs: $Refs<S, O>,
  options: O,
): Promise<unknown[]> {
  const loads: Promise<unknown>[] = [];
  walkSchema(value, path, dynamicIdScope, (node, sourcePath, scopeBase) => {
    if (!$Ref.isExternal$Ref(node)) {
      return;
    }
    try {
      const reference = (node as JSONSchema).$ref!;
      const fromRoot = options.dereference?.externalReferenceResolution === "root";
      const baseUrl = fromRoot ? url.cwd() : dynamicIdScope ? scopeBase : sourcePath;
      // Check access at every occurrence, including cache hits. parse() registers
      // each new document before its first await, so only that load needs a promise.
      const target = resolveReferencePath(baseUrl, reference, sourcePath, $refs, options);
      if (target && !$refs._get$Ref(url.stripHash(target))) {
        loads.push(loadDocument({ url: target, baseUrl, reference }, sourcePath, $refs, options));
      }
    } catch (err) {
      // Keep errors in traversal order alongside the other pending loads.
      loads.push(Promise.reject(err));
    }
  });
  return Promise.all(loads);
}

async function loadDocument<S extends object, O extends ParserOptions<S>>(
  target: { url: string; baseUrl: string; reference: string },
  sourcePath: string,
  $refs: $Refs<S, O>,
  options: O,
) {
  const withoutHash = url.stripHash(target.url);
  try {
    const result = await parse(target, $refs, options);
    const parsedRef = $refs._get$Ref(withoutHash);
    return crawl(result, withoutHash, parsedRef?.dynamicIdScope ?? false, $refs, options);
  } catch (err) {
    if (!options?.continueOnError || !isHandledError(err)) {
      throw err;
    }

    if ($refs._$refs[withoutHash]) {
      err.source = decodeURI(url.stripHash(sourcePath));
      err.path = url.safePointerToPath(url.getHash(sourcePath));
    }

    return [];
  }
}
export default resolveExternal;
