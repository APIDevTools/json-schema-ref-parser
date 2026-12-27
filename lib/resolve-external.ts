import $Ref from "./ref.js";
import parse, { type ParseTarget } from "./parse.js";
import { resolveReferencePath } from "./resolve-external/reference-path.js";
import resolveExternalWithMatcher from "./resolve-external/with-matcher.js";
import * as url from "./util/url.js";
import { isRecoverableError, UnmatchedResolverError } from "./util/errors.js";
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
async function resolveExternal<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  parser: $RefParser<S, O>,
  options: O,
) {
  const nestedMatcher = options.resolve?.excludedPathMatcher;
  if (typeof nestedMatcher === "function") {
    throw new TypeError("Use the top-level resolveExcludedPathMatcher option; resolve keys are resolver plugins.");
  }

  if (!options.resolve?.external) {
    // Nothing to resolve, so exit early
    return;
  }

  // Only URIs with no matching resolver can wait for a canonical ID. Real
  // reads still start concurrently and their errors propagate as usual.
  const unmatched = new Map<string, string>();
  if (options.resolveExcludedPathMatcher) {
    await resolveExternalWithMatcher(parser, options, options.resolveExcludedPathMatcher, unmatched);
  } else {
    const root = parser.$refs._getRoot();
    await crawl(parser.schema, root.path, root.dynamicIdScope, parser.$refs, options, unmatched);
  }

  for (const [path, sourcePath] of unmatched) {
    if (parser.$refs._aliases[path]) {
      continue;
    }
    if (!options.continueOnError) {
      throw new SyntaxError(`Unable to resolve $ref pointer "${path}"`);
    }
    const error = new UnmatchedResolverError(path);
    error.source = decodeURI(url.stripHash(sourcePath));
    error.path = url.safePointerToPath(url.getHash(sourcePath));
    parser.$refs._add(path).value = error;
  }
}

/** Start all external loads in one document and wait for their descendants. */
function crawl<S extends object, O extends ParserOptions<S>>(
  value: unknown,
  path: string,
  dynamicIdScope: boolean,
  $refs: $Refs<S, O>,
  options: O,
  unmatched: Map<string, string>,
): Promise<unknown[]> {
  const loads: Promise<unknown>[] = [];
  try {
    walkSchema(value, path, dynamicIdScope, $refs._limits, (node, sourcePath, scopeBase) => {
      if (!$Ref.isExternal$Ref(node)) {
        return;
      }
      try {
        const reference = node.$ref;
        const fromRoot = options.dereference?.externalReferenceResolution === "root";
        const baseUrl = fromRoot ? url.cwd() : dynamicIdScope ? scopeBase : sourcePath;
        // Check access at every occurrence, including cache hits. parse() registers
        // each new document before its first await, so only that load needs a promise.
        const target = resolveReferencePath(baseUrl, reference, sourcePath, $refs, options);
        if (!target) {
          return;
        }
        const documentPath = url.stripHash(target);
        if (!$refs._get$Ref(documentPath) && !unmatched.has(documentPath)) {
          loads.push(loadDocument({ url: target, baseUrl, reference, sourcePath, unmatched }, $refs, options));
        }
      } catch (err) {
        // Keep errors in traversal order alongside the other pending loads.
        loads.push(Promise.reject(err));
      }
    });
  } catch (error) {
    // Observe previously started reads even if a traversal limit stopped the walk.
    loads.push(Promise.reject(error));
  }
  return Promise.all(loads);
}

async function loadDocument<S extends object, O extends ParserOptions<S>>(
  target: ParseTarget,
  $refs: $Refs<S, O>,
  options: O,
) {
  const withoutHash = url.stripHash(target.url);
  try {
    const result = await parse(target, $refs, options);
    const parsedRef = $refs._$refs[withoutHash];
    return parsedRef ? crawl(result, withoutHash, parsedRef.dynamicIdScope, $refs, options, target.unmatched) : [];
  } catch (err) {
    if (!options.continueOnError || !isRecoverableError(err)) {
      throw err;
    }

    if ($refs._$refs[withoutHash]) {
      err.source = decodeURI(url.stripHash(target.sourcePath));
      err.path = url.safePointerToPath(url.getHash(target.sourcePath));
    }

    return [];
  }
}
export default resolveExternal;
