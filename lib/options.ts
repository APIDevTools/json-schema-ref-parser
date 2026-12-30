import jsonParser from "./parsers/json.js";
import yamlParser from "./parsers/yaml.js";
import textParser from "./parsers/text.js";
import binaryParser from "./parsers/binary.js";
import fileResolver from "./resolvers/file.js";
import httpResolver from "./resolvers/http.js";

import type { HTTPResolverOptions, JSONSchema, Plugin, ResolverOptions } from "./types/index.js";

export type DeepPartial<T> = T extends ((...args: never[]) => unknown) | RegExp | readonly unknown[] | ArrayBufferView
  ? T
  : T extends object
    ? {
        [P in keyof T]?: DeepPartial<T[P]>;
      }
    : T;

/** Stops an operation from processing a root-relative schema occurrence and its descendants. */
export type ExcludedPathMatcher = (path: string, value?: unknown) => boolean;

/** Stable identities let traversals recognize when exclusions are path-independent. */
export const defaultBundleExcludedPathMatcher: ExcludedPathMatcher = () => false;
export const defaultDereferenceExcludedPathMatcher: ExcludedPathMatcher = () => false;

export interface BundleOptions {
  /** Skip a matching root-relative path and its descendants. The value is supplied when available. */
  excludedPathMatcher?: ExcludedPathMatcher;

  /** Called with the original reference string and object, parent and property name before remapping. */
  onBundle?(path: string, value: unknown, parent: Record<string, unknown>, parentPropName: string): void;

  /** Follow internal reference chains to their final targets by default. Set to false to retain intermediate pointers. */
  optimizeInternalRefs?: boolean;
}

export interface DereferenceOptions {
  /** Allow cycles (default), throw a ReferenceError (false), or keep circular pointers intact ("ignore"). */
  circular?: boolean | "ignore";

  /** Skip a matching root-relative path and its descendants. The value is supplied when available. */
  excludedPathMatcher?: ExcludedPathMatcher;

  /** Called when dereferencing detects a circular reference. */
  onCircular?(path: string): void;

  /** Called with the reference string, resolved value, parent object and property name. */
  onDereference?(path: string, value: unknown, parent: Record<string, unknown>, parentPropName: string): void;

  /** Names of sibling properties to keep when replacing a reference, such as `description` or `summary`. */
  preservedProperties?: string[];

  /** Resolve relative to the referring document by default, or use the working directory or page URL ("root"). */
  externalReferenceResolution?: "relative" | "root";

  /** Merge nested object properties on extended references. Defaults to true. */
  mergeKeys?: boolean;

  /** Maximum nesting depth and reference chain length. Defaults to 500. Exceeding it throws a RangeError. */
  maxDepth?: number;

  /**
   * Maximum number of properties copied when merging references with sibling
   * keys or preserving recursive bundle targets across one operation.
   * Exceeding it throws a RangeError.
   *
   * Default: 1,000,000
   */
  maxMergedProperties?: number;

  /**
   * Maximum work repeated across paths or URI scopes in one parser operation
   * or one standalone lookup in `$refs`. Includes revisited properties and
   * sibling merges. Each full 256 characters of a reference base costs one
   * step, even for cached targets. Each lookup has 50 free hops or tokens, shared
   * with nested lookups. Each additional hop or token costs ten steps.
   * Exceeding the limit throws a RangeError.
   *
   * Default: 1,000,000
   */
  maxReferenceSteps?: number;

  /**
   * Maximum number of properties copied across all reference clones in one
   * dereference operation. Applies only when cloneReferences is enabled.
   * Exceeding it throws a RangeError.
   *
   * Default: 1,000,000
   */
  maxClonedProperties?: number;

  /**
   * Total string and binary data copied by cloneReferences. Count UTF-16 keys
   * and string values, and each binary backing store once per clone.
   * Default: 64 MiB.
   */
  maxClonedBytes?: number;

  /** Create independent copies of non-circular reference targets. Defaults to false, so repeated references share identity. */
  cloneReferences?: boolean;
}

/** Options shared by all parser operations. */
export interface $RefParserOptions<S extends object = JSONSchema> {
  /** Configure or disable built-in parsers, or register additional ones by name. */
  parse: {
    json?: Plugin<S> | boolean;
    yaml?: Plugin<S> | boolean;
    binary?: Plugin<S> | boolean;
    text?: Plugin<S> | boolean;
    [key: string]: Plugin<S> | boolean | undefined;
  };

  /** Configure file and HTTP resolvers, or register other sources by name. */
  resolve: {
    /** Load external documents. Set to false to leave external references intact. */
    external?: boolean;

    file?: Partial<ResolverOptions<S>> | boolean;
    http?: HTTPResolverOptions<S> | boolean;
  } & {
    [key: string]: Partial<ResolverOptions<S>> | HTTPResolverOptions<S> | boolean | undefined;
  };

  /**
   * A function, called for each root-relative path before references at that occurrence are
   * resolved. Returning `true` stops that occurrence and all of its descendants from being
   * crawled or fetched. The current value lets callers distinguish structural references from
   * literal `$ref` data.
   * Loaded external documents are also inventoried in full. During that pass, the matcher uses
   * paths relative to each external document's root (for example, `#/example`), and exclusions
   * from the root-relative traversal remain in effect.
   *
   * This option is top-level because `resolve` is also an open map of custom resolver plugins;
   * placing a callback in that map would make arbitrary function-valued plugins type-check even
   * though the runtime ignores them.
   *
   * This matcher affects resolution only. Configure the bundle or dereference matcher as well
   * when the same occurrence should remain unchanged during those later stages.
   */
  resolveExcludedPathMatcher?: ExcludedPathMatcher;

  /**
   * Canonical HTTP(S) schema IDs that a specific document on another origin
   * may declare for use by other documents. Each key is the absolute ID and
   * its value is the exact retrieval URL of the trusted document. By default
   * cross-origin IDs are local to the document that declares them.
   */
  trustedSchemaIds?: Record<string, string>;

  /** Collect recoverable errors in one JSONParserErrorGroup instead of stopping at the first one. */
  continueOnError: boolean;

  /** Controls for bundling external references. */
  bundle: BundleOptions;

  /** Controls for replacing references with their values. */
  dereference: DereferenceOptions;

  /** Allow in-place changes by default. Set to false for a structured clone that preserves cycles and shared objects. */
  mutateInputSchema?: boolean;

  /**
   * Maximum number of distinct external documents read per operation.
   * The root document and cached references are excluded. Default: 256.
   */
  maxExternalDocuments?: number;

  /**
   * Total bytes of text and binary data returned by external resolvers before
   * parsing, including object keys and values in pre-parsed documents.
   * Strings count as two bytes per UTF-16 code unit. Default: 100 MiB.
   */
  maxExternalBytes?: number;

  /**
   * Time limit in milliseconds for the whole operation, including loading,
   * parsing, resolving and any subsequent bundling or dereferencing.
   * Disabled by default.
   */
  timeoutMs?: number;
}

export const getJsonSchemaRefParserDefaultOptions = <S extends object = JSONSchema>(): $RefParserOptions<S> => ({
  parse: {
    json: { ...jsonParser },
    yaml: { ...yamlParser, canParse: [...yamlParser.canParse] },
    text: { ...textParser },
    binary: { ...binaryParser },
  },
  resolve: {
    file: { ...fileResolver },
    http: { ...httpResolver },
    external: true,
  },
  continueOnError: false,
  bundle: { excludedPathMatcher: defaultBundleExcludedPathMatcher },
  dereference: {
    circular: true,
    excludedPathMatcher: defaultDereferenceExcludedPathMatcher,
    externalReferenceResolution: "relative",
    mergeKeys: true,
  },
  mutateInputSchema: true,
});

export function getNewOptions<S extends object = JSONSchema>(options?: ParserOptions<S>): Options<S> {
  const defaults = getJsonSchemaRefParserDefaultOptions<S>();
  merge(defaults, options);
  return defaults;
}

export type Options<S extends object = JSONSchema> = $RefParserOptions<S>;
export type ParserOptions<S extends object = JSONSchema> = DeepPartial<$RefParserOptions<S>>;

/** Overlay caller settings on fresh defaults. A true plugin flag retains the built-in implementation. */
function merge(target: object, source: unknown) {
  if (!isMergeable(source) || !isMergeable(target)) {
    return target;
  }
  for (const key of Object.keys(source)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    const value = source[key];
    const current = target[key];
    if (isMergeable(value)) {
      target[key] = merge(isMergeable(current) ? current : {}, value);
    } else if (value !== undefined && !(value === true && isMergeable(current))) {
      target[key] = value;
    }
  }
  return target;
}

function isMergeable(val: unknown): val is Record<string, unknown> {
  return (
    val !== null &&
    typeof val === "object" &&
    !Array.isArray(val) &&
    !ArrayBuffer.isView(val) &&
    !(val instanceof RegExp) &&
    !(val instanceof Date) &&
    !(typeof Headers !== "undefined" && val instanceof Headers)
  );
}
