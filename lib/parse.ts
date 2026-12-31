import fileResolver from "./resolvers/file.js";
import * as url from "./util/url.js";
import { getSchemaIdMode, registerSchemaResources, usesDynamicIdScope } from "./util/schema-resources.js";
import { filter, all, sort, run, type FileMetadata } from "./util/plugins.js";
import {
  ResolverError,
  ParserError,
  UnmatchedParserError,
  UnmatchedResolverError,
  getErrorMessage,
  isHandledError,
  isRecoverableError,
} from "./util/errors.js";
import type $Refs from "./refs.js";
import type $Ref from "./ref.js";
import type { ParserOptions } from "./options.js";
import type { JSONSchema, ResolvedFileInfo } from "./types/index.js";

type Resolver<S extends object> = Extract<NonNullable<ParserOptions<S>["resolve"]>[string], object>;

export interface ParseTarget {
  url: string;
  reference: string;
  baseUrl: string;
  sourcePath: string;
  unmatched: Map<string, string>;
}

/** Register in-memory and loaded documents with the same identifier and origin rules. */
export function registerDocument<S extends object>(
  ref: $Ref<S>,
  value: unknown,
  options: ParserOptions<S>,
  hasRetrievalPath = true,
) {
  ref.value = value;
  // Each URL is loaded once. Use a single default dialect for undeclared
  // documents, independent of which referencing branch reaches them first.
  const root = ref.$refs._getRoot();
  ref.dynamicIdScope = root.dynamicIdScope || usesDynamicIdScope(value);
  ref.legacyIdScope = getSchemaIdMode(value, root.legacyIdScope);
  registerSchemaResources(ref, options.trustedSchemaIds, hasRetrievalPath);
}

/**
 * Reads and parses the specified file path or URL.
 */
async function parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  target: string | ParseTarget,
  $refs: $Refs<S, O>,
  options: O,
) {
  const external = typeof target !== "string";
  const uri = external ? target.url : target;
  const path = url.stripHash(uri);
  // Register before the first await so concurrent references share one load.
  const $ref = $refs._add(path);
  const file: FileMetadata = {
    url: path,
    hash: uri.slice(path.length),
    extension: url.getExtension(path),
    ...(external && { reference: url.stripHash(target.reference), baseUrl: target.baseUrl }),
  };

  // Read the file and then parse the data
  try {
    const resolvers = filter(all(options.resolve), "canRead", file, $refs);
    if (!resolvers.length && external) {
      // Another document may declare this URI as its $id. A pending physical
      // document would prevent _addAlias from registering that resource.
      delete $refs._$refs[path];
      target.unmatched.set(path, target.sourcePath);
      return;
    }
    // The file resolver accepts a trailing slash on a filename. Resolve
    // children beside the actual file, and share both spellings in the cache.
    if (
      path.endsWith("/") &&
      path.length > 1 &&
      path.at(-2) !== "/" &&
      resolvers.length === 1 &&
      resolvers[0].read === fileResolver.read
    ) {
      const filePath = path.slice(0, -1);
      const existing = $refs._$refs[filePath];
      delete $refs._$refs[path];
      $refs._aliases[path] = existing ?? $ref;
      if (existing) {
        return;
      }
      $refs._$refs[filePath] = $ref;
      $ref.path = file.url = filePath;
      file.extension = url.getExtension(filePath);
    }
    const limits = $refs._limits;
    const load = async () => {
      const resolver = await limits.waitFor(() => readFile<S, O>(file, options, $refs, resolvers));
      if (external) {
        limits.addData(resolver.result);
      }
      $ref.pathType = resolver.plugin.name;
      const resolvedFile = Object.assign(file, { data: resolver.result });

      const parser = await limits.waitFor(() => parseFile<S, O>(resolvedFile, options, $refs));
      registerDocument<S>($ref, parser.result, options);
      return parser.result;
    };
    return await (external ? limits.loadExternal(load) : load());
  } catch (err) {
    if (isHandledError(err)) {
      $ref.value = err;
    }
    if (external && options.continueOnError && isRecoverableError(err)) {
      // A later pointer lookup collects the error at the referring location.
      err.source = url.safeDecodeURI(url.stripHash(target.sourcePath));
      err.path = url.safePointerToPath(url.getHash(target.sourcePath));
      return;
    }
    throw err;
  }
}

async function readFile<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  file: FileMetadata,
  options: O,
  $refs: $Refs<S, O>,
  resolvers: Resolver<S>[],
) {
  // Run the resolvers, in order, until one of them succeeds
  sort(resolvers);
  try {
    return await run(resolvers, "read", file, $refs);
  } catch (err) {
    if (!err && options.continueOnError) {
      // No resolver could be matched
      throw new UnmatchedResolverError(file.url);
    } else if (!err || typeof err !== "object" || !("error" in err)) {
      // Throw a generic, friendly error.
      throw new SyntaxError(`Unable to resolve $ref pointer "${file.url}"`, { cause: err });
    }
    // Throw the original error, if it's one of our own (user-friendly) errors.
    else if (err.error instanceof ResolverError) {
      throw err.error;
    } else {
      const cause = err.error instanceof Error ? err.error : new Error(String(err.error));
      throw new ResolverError(cause, file.url, { cause: err.error });
    }
  }
}

async function parseFile<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  file: ResolvedFileInfo,
  options: O,
  $refs: $Refs<S, O>,
) {
  // Find the parsers that can read this file type.
  // If none of the parsers are an exact match for this file, then we'll try ALL of them.
  // This handles situations where the file IS a supported type, just with an unknown extension.
  const allParsers = all(options.parse);
  const filteredParsers = filter(allParsers, "canParse", file);
  const parsers = filteredParsers.length > 0 ? filteredParsers : allParsers;

  // Run the parsers, in order, until one of them succeeds
  sort(parsers);
  const parser = await run(parsers, "parse", file, $refs).catch((err: unknown) => {
    if (!err && options.continueOnError) {
      throw new UnmatchedParserError(file.url);
    }
    if (!err || typeof err !== "object" || !("error" in err)) {
      throw new SyntaxError(`Unable to parse ${file.url}`, { cause: err });
    }
    if (err.error instanceof ParserError) {
      throw err.error;
    }
    throw new ParserError(getErrorMessage(err.error) ?? String(err.error), file.url, { cause: err.error });
  });
  if (!parser.plugin.allowEmpty && isEmpty(parser.result)) {
    throw new SyntaxError(`Error parsing "${file.url}" as ${parser.plugin.name}. \nParsed value is empty`);
  }
  return parser;
}

function isEmpty(value: unknown) {
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return value.byteLength === 0;
  }
  return (
    value === undefined ||
    value === null ||
    (typeof value === "object" && Object.keys(value).length === 0) ||
    (typeof value === "string" && value.trim().length === 0)
  );
}

export default parse;
