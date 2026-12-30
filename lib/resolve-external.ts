import $Ref from "./ref.js";
import parse, { type ParseTarget } from "./parse.js";
import { resolveReferencePath } from "./resolve-external/reference-path.js";
import resolveExternalWithMatcher from "./resolve-external/with-matcher.js";
import * as url from "./util/url.js";
import { UnmatchedResolverError } from "./util/errors.js";
import { walkSchema } from "./util/schema-resources.js";
import type $Refs from "./refs.js";
import type { ParserOptions } from "./options.js";
import type { JSONSchema } from "./types/index.js";
import type $RefParser from "./index.js";

/** Load referenced documents without replacing any pointers in the schema. */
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
    error.source = url.safeDecodeURI(url.stripHash(sourcePath));
    error.path = url.safePointerToPath(url.getHash(sourcePath));
    parser.$refs._add(path).value = error;
  }
}

/** Start all external loads in one document and wait for their descendants. */
async function crawl<S extends object, O extends ParserOptions<S>>(
  value: unknown,
  path: string,
  dynamicIdScope: boolean,
  $refs: $Refs<S, O>,
  options: O,
  unmatched: Map<string, string>,
): Promise<void> {
  const loads: Promise<void>[] = [];
  try {
    walkSchema(value, path, dynamicIdScope, $refs, (node, sourcePath, scopeBase) => {
      if (!$Ref.isExternal$Ref(node)) {
        return;
      }
      try {
        const reference = node.$ref;
        const fromRoot = options.dereference?.externalReferenceResolution === "root";
        const base = fromRoot ? url.cwd() : scopeBase;
        // Check access at every occurrence, including cache hits. parse() registers
        // each new document before its first await, so only that load needs a promise.
        const target = resolveReferencePath(base, reference, sourcePath, $refs, options);
        if (!target) {
          return;
        }
        const documentPath = url.stripHash(target);
        if (!$refs._get$Ref(documentPath) && !unmatched.has(documentPath)) {
          // Preserve the occurrence fragment in resolver metadata, even though
          // only the document URI participates in URL resolution.
          const baseUrl = fromRoot || dynamicIdScope ? base : sourcePath;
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
  if (loads.length) {
    await Promise.all(loads);
  }
}

async function loadDocument<S extends object, O extends ParserOptions<S>>(
  target: ParseTarget,
  $refs: $Refs<S, O>,
  options: O,
) {
  const value = await parse(target, $refs, options);
  const ref = value !== undefined && $refs._get$Ref(target.url);
  if (ref) {
    await crawl(value, ref.path, ref.dynamicIdScope, $refs, options, target.unmatched);
  }
}

export default resolveExternal;
