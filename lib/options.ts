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
  /**
   * A function, called for each path, which can return true to stop this path and all
   * subpaths from being processed further. This is useful in schemas where some
   * subpaths contain literal $ref keys that should not be changed. The current value
   * is supplied as the second argument.
   */
  excludedPathMatcher?: ExcludedPathMatcher;

  /**
   * Callback invoked during bundling.
   *
   * @argument {string} path - The path being processed (ie. the `$ref` string)
   * @argument value - The value at this reference, including scalars and custom parser output
   * @argument parent - The parent of the processed object
   * @argument {string} parentPropName - The prop name of the parent object whose value was processed
   */
  onBundle?(path: string, value: unknown, parent: Record<string, unknown>, parentPropName: string): void;

  /**
   * Whether to optimize internal `$ref` paths by following intermediate `$ref` chains and
   * rewriting them to point directly to the final target. When `false`, intermediate `$ref`
   * indirections are preserved as-is.
   *
   * Default: `true`
   */
  optimizeInternalRefs?: boolean;
}

export interface DereferenceOptions {
  /**
   * Determines whether circular `$ref` pointers are handled.
   *
   * If set to `false`, then a `ReferenceError` will be thrown if the schema contains any circular references.
   *
   * If set to `"ignore"`, then circular references will simply be ignored. No error will be thrown, but the `$Refs.circular` property will still be set to `true`.
   */
  circular?: boolean | "ignore";

  /**
   * A function, called for each path, which can return true to stop this path and all
   * subpaths from being dereferenced further. This is useful in schemas where some
   * subpaths contain literal $ref keys that should not be dereferenced. The current
   * value is supplied as the second argument.
   */
  excludedPathMatcher?: ExcludedPathMatcher;

  /**
   * Callback invoked during circular reference detection.
   *
   * @argument {string} path - The path that is circular (ie. the `$ref` string)
   */
  onCircular?(path: string): void;

  /**
   * Callback invoked during dereferencing.
   *
   * @argument {string} path - The path being dereferenced (ie. the `$ref` string)
   * @argument value - The value at this reference, including scalars and custom parser output
   * @argument parent - The parent of the dereferenced object
   * @argument {string} parentPropName - The prop name of the parent object whose value was dereferenced
   */
  onDereference?(path: string, value: unknown, parent: Record<string, unknown>, parentPropName: string): void;

  /**
   * An array of properties to preserve when dereferencing a `$ref` schema. Useful if you want to
   * enforce non-standard dereferencing behavior like present in the OpenAPI 3.1 specification where
   * `description` and `summary` properties are preserved when alongside a `$ref` pointer.
   *
   * If none supplied then no properties will be preserved and the object will be fully replaced
   * with the dereferenced `$ref`.
   */
  preservedProperties?: string[];

  /**
   * Whether a reference should resolve relative to its directory/path, or from the cwd
   *
   * Default: `relative`
   */
  externalReferenceResolution?: "relative" | "root";

  /**
   * Whether duplicate keys should be merged when dereferencing objects.
   *
   * Default: `true`
   */
  mergeKeys?: boolean;

  /**
   * The maximum recursion depth for dereferencing nested schemas.
   * If the schema nesting exceeds this depth, a RangeError will be thrown
   * with a descriptive message instead of crashing with a stack overflow.
   * This limit also applies to `$ref` resolution chains.
   *
   * Default: 500
   */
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

  /**
   * Whether to create independent clones of each `$ref` target value instead of
   * reusing the same JS object reference. When `false` (the default), multiple
   * `$ref` pointers that resolve to the same value will all share the same object
   * in memory, so modifying one will affect all others. When `true`, each `$ref`
   * replacement gets its own deep copy, preventing unintended side effects from
   * post-dereference mutations.
   *
   * Note: circular references are never cloned — they always maintain reference
   * equality to correctly represent the circular structure.
   *
   * Default: `false`
   */
  cloneReferences?: boolean;
}

/**
 * Options that determine how JSON schemas are parsed, resolved, and dereferenced.
 *
 * @param [options] - Overridden options
 * @class
 */
export interface $RefParserOptions<S extends object = JSONSchema> {
  /**
   * The `parse` options determine how different types of files will be parsed.
   *
   * JSON Schema `$Ref` Parser comes with built-in JSON, YAML, plain-text, and binary parsers, any of which you can configure or disable. You can also add your own custom parsers if you want.
   */
  parse: {
    json?: Plugin<S> | boolean;
    yaml?: Plugin<S> | boolean;
    binary?: Plugin<S> | boolean;
    text?: Plugin<S> | boolean;
    [key: string]: Plugin<S> | boolean | undefined;
  };

  /**
   * The `resolve` options control how JSON Schema $Ref Parser will resolve file paths and URLs, and how those files will be read/downloaded.
   *
   * JSON Schema `$Ref` Parser comes with built-in support for HTTP and HTTPS, as well as support for local files (when running in Node.js). You can configure or disable either of these built-in resolvers. You can also add your own custom resolvers if you want.
   */
  resolve: {
    /**
     * Determines whether external $ref pointers will be resolved. If this option is disabled, then external `$ref` pointers will simply be ignored.
     */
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

  /**
   * By default, JSON Schema $Ref Parser throws the first error it encounters. Setting `continueOnError` to `true`
   * causes it to keep processing as much as possible and then throw a single error that contains all errors
   * that were encountered.
   */
  continueOnError: boolean;

  /**
   * The `bundle` options control how JSON Schema `$Ref` Parser will process `$ref` pointers within the JSON schema.
   */
  bundle: BundleOptions;

  /**
   * The `dereference` options control how JSON Schema `$Ref` Parser will dereference `$ref` pointers within the JSON schema.
   */
  dereference: DereferenceOptions;

  /**
   * Whether operations may modify the input schema. Set to `false` to work on a
   * copy instead. The input must then be structured-cloneable; shared objects
   * and circular references are preserved in the copy.
   * Default: `true` due to mutating the input being the default behavior historically
   */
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

export const getJsonSchemaRefParserDefaultOptions = <S extends object = JSONSchema>(): $RefParserOptions<S> => {
  return {
    /**
     * Determines how different types of files will be parsed.
     *
     * You can add additional parsers of your own, replace an existing one with
     * your own implementation, or disable any parser by setting it to false.
     */
    parse: {
      json: { ...jsonParser },
      yaml: { ...yamlParser },
      text: { ...textParser },
      binary: { ...binaryParser },
    },

    /**
     * Determines how JSON References will be resolved.
     *
     * You can add additional resolvers of your own, replace an existing one with
     * your own implementation, or disable any resolver by setting it to false.
     */
    resolve: {
      file: { ...fileResolver },
      http: { ...httpResolver },

      /**
       * Determines whether external $ref pointers will be resolved.
       * If this option is disabled, then none of above resolvers will be called.
       * Instead, external $ref pointers will simply be ignored.
       *
       * @type {boolean}
       */
      external: true,
    },

    /**
     * By default, JSON Schema $Ref Parser throws the first error it encounters. Setting `continueOnError` to `true`
     * causes it to keep processing as much as possible and then throw a single error that contains all errors
     * that were encountered.
     */
    continueOnError: false,

    /**
     * Determines the types of JSON references that are allowed.
     */
    bundle: {
      /**
       * A function, called for each path, which can return true to stop this path and all
       * subpaths from being processed further. This is useful in schemas where some
       * subpaths contain literal $ref keys that should not be changed.
       *
       * @type {function}
       */
      excludedPathMatcher: defaultBundleExcludedPathMatcher,
    },

    /**
     * Determines the types of JSON references that are allowed.
     */
    dereference: {
      /**
       * Dereference circular (recursive) JSON references?
       * If false, then a {@link ReferenceError} will be thrown if a circular reference is found.
       * If "ignore", then circular references will not be dereferenced.
       *
       * @type {boolean|string}
       */
      circular: true,

      /**
       * A function, called for each path, which can return true to stop this path and all
       * subpaths from being dereferenced further. This is useful in schemas where some
       * subpaths contain literal $ref keys that should not be dereferenced.
       *
       * @type {function}
       */
      excludedPathMatcher: defaultDereferenceExcludedPathMatcher,
      externalReferenceResolution: "relative",
      mergeKeys: true,
    },

    mutateInputSchema: true,
  };
};

export function getNewOptions<S extends object = JSONSchema>(options?: ParserOptions<S>): Options<S> {
  const defaults = getJsonSchemaRefParserDefaultOptions<S>();
  merge(defaults, options);
  return defaults;
}

export type Options<S extends object = JSONSchema> = $RefParserOptions<S>;
export type ParserOptions<S extends object = JSONSchema> = DeepPartial<$RefParserOptions<S>>;
/**
 * Merges the properties of the source object into the target object.
 *
 * @param target - The object that we're populating
 * @param source - The options that are being merged
 * @returns
 */
function merge(target: object, source: unknown) {
  if (isMergeable(target) && isMergeable(source)) {
    // prevent prototype pollution
    const keys = Object.keys(source).filter((key) => !["__proto__", "constructor", "prototype"].includes(key));
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const sourceSetting = source[key];
      const targetSetting = target[key];

      if (isMergeable(sourceSetting)) {
        // It's a nested object, so merge it recursively
        target[key] = merge(isMergeable(targetSetting) ? targetSetting : {}, sourceSetting);
      } else if (sourceSetting !== undefined) {
        // It's a scalar value, function, or array. No merging necessary. Just overwrite the target value.
        target[key] = sourceSetting;
      }
    }
  }
  return target;
}
/**
 * Determines whether the given value can be merged,
 * or if it is a scalar value that should just override the target value.
 *
 * @param val
 * @returns
 */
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
