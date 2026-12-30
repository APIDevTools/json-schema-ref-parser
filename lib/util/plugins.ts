import type { FileInfo, PluginCallback, PluginMethod, ResolvedFileInfo } from "../types/index.js";
import type { ParserOptions } from "../options.js";
import type $Refs from "../refs.js";

export type FileMetadata = Omit<FileInfo, "data">;
interface MatcherFiles {
  canRead: FileInfo;
  canParse: ResolvedFileInfo;
}
type Matcher<F, S extends object> =
  | boolean
  | RegExp
  | string
  | string[]
  | ((file: F, callback: undefined, $refs?: $Refs<S>) => boolean);

interface PluginFiles {
  read: FileInfo;
  parse: ResolvedFileInfo;
}
interface PluginResults {
  read: ResolvedFileInfo["data"];
  parse: unknown;
}

/**
 * Returns the given plugins as an array, rather than an object map.
 * All other methods in this module expect an array of plugins rather than an object map.
 */
export function all<P extends { name?: string }>(plugins: Record<string, P | boolean | undefined> | undefined) {
  const result: (P & { name: string })[] = [];
  for (const [name, plugin] of Object.entries(plugins ?? {})) {
    if (plugin && typeof plugin === "object") {
      result.push(Object.assign(plugin, { name }));
    }
  }
  return result;
}

/**
 * Filters the given plugins, returning only the ones returning `true` for the given method.
 */
export function filter<
  K extends keyof MatcherFiles,
  S extends object,
  O extends ParserOptions<S>,
  P extends Partial<Record<K, Matcher<MatcherFiles[K], S>>>,
>(plugins: P[], method: K, file: MatcherFiles[K], $refs?: $Refs<S, O>) {
  return plugins.filter((plugin) => {
    const value = plugin[method];
    if (typeof value === "function") {
      return value.call(plugin, file, undefined, $refs);
    }
    // Match URLs by pattern, or extensions by string or list.
    if (value instanceof RegExp) {
      // Stateful patterns must start at zero without changing the caller's lastIndex.
      return (value.global || value.sticky ? new RegExp(value) : value).test(file.url);
    }
    if (typeof value === "string") {
      return value === file.extension;
    }
    if (Array.isArray(value)) {
      return value.includes(file.extension);
    }
    return value;
  });
}

/**
 * Sorts the given plugins, in place, by their `order` property.
 */
export function sort<P extends { order?: number }>(plugins: P[]) {
  return plugins.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
}

export interface PluginResult<P, T> {
  plugin: P;
  result: T;
}

function isThenable<T>(value: T | PromiseLike<T> | void): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof value.then === "function"
  );
}

/** Try plugins in order. Each attempt settles once, even if a plugin uses both APIs. */
export async function run<
  K extends keyof PluginFiles,
  S extends object,
  O extends ParserOptions<S>,
  P extends Partial<Record<K, PluginMethod<S, PluginFiles[K], PluginResults[K]>>>,
>(plugins: P[], method: K, file: PluginFiles[K], $refs: $Refs<S, O>) {
  type Result = PluginResults[K];
  let lastError: { plugin: P; error: unknown } | undefined;
  for (const plugin of plugins) {
    // Don't start another plugin after an earlier attempt exceeded its deadline.
    $refs._limits.check();
    try {
      return await new Promise<PluginResult<P, Result>>((resolve, reject) => {
        const succeed = (result: Result) => resolve({ plugin, result });
        const callback: PluginCallback<Result> = (...[error, result]) => {
          if (error) {
            reject(error);
          } else {
            succeed(result);
          }
        };
        const action = plugin[method];
        const result = typeof action === "function" ? action.call(plugin, file, callback, $refs) : action;
        if (isThenable<Result>(result)) {
          result.then(succeed, reject);
        } else if (result !== undefined) {
          succeed(result);
        } else if (typeof action !== "function" || action.length < 2) {
          reject(new Error("No promise has been returned or callback has been called."));
        }
      });
    } catch (error) {
      lastError = { plugin, error };
    }
  }
  throw lastError;
}
