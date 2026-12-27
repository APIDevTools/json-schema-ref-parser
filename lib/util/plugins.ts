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
      value.lastIndex = 0;
      const matches = value.test(file.url);
      value.lastIndex = 0;
      return matches;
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
  return plugins.sort((a, b) => {
    return (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER);
  });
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

/**
 * Runs the specified method of the given plugins, in order, until one of them returns a successful result.
 * Each method can return a synchronous value, a Promise, or call an error-first callback.
 * If the promise resolves successfully, or the callback is called without an error, then the result
 * is immediately returned and no further plugins are called.
 * If the promise rejects, or the callback is called with an error, then the next plugin is called.
 * If ALL plugins fail, then the last error is thrown.
 */
export async function run<
  K extends keyof PluginFiles,
  S extends object,
  O extends ParserOptions<S>,
  P extends Partial<Record<K, PluginMethod<S, PluginFiles[K], PluginResults[K]>>>,
>(plugins: P[], method: K, file: PluginFiles[K], $refs: $Refs<S, O>) {
  type Result = PluginResults[K];
  let lastError: { plugin: P; error: unknown } | undefined;
  let index = 0;

  return new Promise<PluginResult<P, Result>>((resolve, reject) => {
    runNextPlugin();

    function runNextPlugin() {
      // Rejection from a plugin can arrive after the caller has timed out.
      // Don't start another read or parse on behalf of an expired operation.
      try {
        $refs._limits.check();
      } catch (error) {
        return reject(error);
      }
      const plugin = plugins[index++];
      if (!plugin) {
        // There are no more functions, so re-throw the last error
        return reject(lastError);
      }

      let settled = false;
      function fail(error: unknown) {
        if (!settled) {
          settled = true;
          lastError = { plugin, error };
          runNextPlugin();
        }
      }
      function succeed(result: Result) {
        if (!settled) {
          settled = true;
          resolve({ plugin, result });
        }
      }
      const callback: PluginCallback<Result> = (...[error, result]) => {
        if (error) {
          fail(error);
        } else {
          succeed(result);
        }
      };

      try {
        const action = plugin[method];
        const result = typeof action === "function" ? action.call(plugin, file, callback, $refs) : action;
        if (isThenable<Result>(result)) {
          result.then(succeed, fail);
        } else if (result !== undefined) {
          succeed(result);
        } else if (!settled && !acceptsCallback(action)) {
          fail(new Error("No promise has been returned or callback has been called."));
        }
      } catch (e) {
        fail(e);
      }
    }
  });
}

function acceptsCallback(value: unknown) {
  return typeof value === "function" && value.length >= 2;
}
