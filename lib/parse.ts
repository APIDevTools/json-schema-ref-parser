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
} from "./util/errors.js";
import type $Refs from "./refs.js";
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

/**
 * Reads and parses the specified file path or URL.
 */
async function parse<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  target: string | ParseTarget,
  $refs: $Refs<S, O>,
  options: O,
) {
  let path = typeof target === "string" ? target : target.url;
  const baseUrl = typeof target === "string" ? undefined : target.baseUrl;
  let reference = typeof target === "string" ? undefined : target.reference;

  // Remove the URL fragment, if any
  const hashIndex = path.indexOf("#");
  let hash = "";
  if (hashIndex >= 0) {
    hash = path.substring(hashIndex);
    // Remove the URL fragment, if any
    path = path.substring(0, hashIndex);
  }
  if (reference) {
    const referenceHashIndex = reference.indexOf("#");
    if (referenceHashIndex >= 0) {
      reference = reference.substring(0, referenceHashIndex);
    }
  }

  // Add a new $Ref for this file, even though we don't have the value yet.
  // This ensures that we don't simultaneously read & parse the same file multiple times
  const $ref = $refs._add(path);

  // This "file object" will be passed to all resolvers and parsers.
  const file = {
    url: path,
    hash,
    extension: url.getExtension(path),
    ...(reference !== undefined ? { reference } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
  } satisfies FileMetadata;

  // Read the file and then parse the data
  try {
    const resolvers = filter(all(options.resolve), "canRead", file, $refs);
    if (!resolvers.length && typeof target !== "string") {
      // Another document may declare this URI as its $id. A pending physical
      // document would prevent _addAlias from registering that resource.
      delete $refs._$refs[path];
      target.unmatched.set(path, target.sourcePath);
      return;
    }
    const limits = $refs._limits;
    const external = typeof target !== "string";
    const load = async () => {
      const resolver = await limits.waitFor(() => readFile<S, O>(file, options, $refs, resolvers));
      if (external) {
        limits.addData(resolver.result);
      }
      $ref.pathType = resolver.plugin.name;
      const resolvedFile = Object.assign(file, { data: resolver.result });

      const parser = await limits.waitFor(() => parseFile<S, O>(resolvedFile, options, $refs));
      $ref.value = parser.result;
      $ref.dynamicIdScope = usesDynamicIdScope($ref.value);
      $ref.legacyIdScope = getSchemaIdMode($ref.value);
      registerSchemaResources(
        $refs,
        $ref.path,
        $ref.value,
        $ref.pathType,
        $ref.dynamicIdScope,
        options.trustedSchemaIds,
      );
      return parser.result;
    };
    return await (external ? limits.loadExternal(load) : load());
  } catch (err) {
    if (isHandledError(err)) {
      $ref.value = err;
    }

    throw err;
  }
}

/**
 * Reads the given file, using the configured resolver plugins
 *
 * @param file           - An object containing information about the referenced file
 * @param file.url       - The full URL of the referenced file
 * @param file.extension - The lowercased file extension (e.g. ".txt", ".html", etc.)
 * @param options
 * @param $refs
 * @param resolvers      - The resolvers that matched the file
 * @returns
 * The promise resolves with the raw file contents and the resolver that was used.
 */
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

/**
 * Parses the given file's contents, using the configured parser plugins.
 *
 * @param file           - An object containing information about the referenced file
 * @param file.url       - The full URL of the referenced file
 * @param file.extension - The lowercased file extension (e.g. ".txt", ".html", etc.)
 * @param file.data      - The file contents. This will be whatever data type was returned by the resolver
 * @param options
 * @param $refs
 *
 * @returns
 * The promise resolves with the parsed file contents and the parser that was used.
 */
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
  try {
    const parser = await run(parsers, "parse", file, $refs);
    if (!parser.plugin.allowEmpty && isEmpty(parser.result)) {
      throw new SyntaxError(`Error parsing "${file.url}" as ${parser.plugin.name}. \nParsed value is empty`);
    } else {
      return parser;
    }
  } catch (err) {
    if (!err && options.continueOnError) {
      // No resolver could be matched
      throw new UnmatchedParserError(file.url);
    } else if (getErrorMessage(err)?.startsWith("Error parsing")) {
      throw err;
    } else if (!err || typeof err !== "object" || !("error" in err)) {
      throw new SyntaxError(`Unable to parse ${file.url}`, { cause: err });
    } else if (err.error instanceof ParserError) {
      throw err.error;
    } else {
      throw new ParserError(getErrorMessage(err.error) ?? String(err.error), file.url, { cause: err.error });
    }
  }
}

/**
 * Determines whether the parsed value is "empty".
 *
 * @param value
 * @returns
 */
function isEmpty(value: unknown) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "object" && Object.keys(value).length === 0) ||
    (typeof value === "string" && value.trim().length === 0) ||
    (Buffer.isBuffer(value) && value.length === 0)
  );
}
export default parse;
