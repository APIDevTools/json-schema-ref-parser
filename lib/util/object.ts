import type { Budget } from "./limits.js";
import type { Scalar } from "../types/index.js";

/** Schema traversal indexes both objects and arrays by string keys. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** Browser resolvers can supply strings and objects without a Buffer polyfill. */
export function isBuffer(value: unknown): value is Buffer {
  return typeof Buffer !== "undefined" && Buffer.isBuffer(value);
}

export function decodeBuffer(value: unknown, encoding?: BufferEncoding) {
  return isBuffer(value) ? value.toString(encoding) : value;
}

export function isScalar(value: unknown): value is Scalar {
  return value === null || (typeof value !== "object" && typeof value !== "function");
}

/**
 * Callers supply the document shape. Parsing checks that the root is an
 * object, but never validates its properties against a TypeScript type.
 */
export function schemaObject<S extends object>(value: object): S {
  return value as S;
}

/** Create an ordinary own property, including for JSON keys such as `__proto__`. */
export function defineDataProperty(target: object, key: string, value: unknown, budget?: Budget) {
  budget?.add();
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

/** Only re-use a merge on the current ancestry, and only for the same pair of objects. */
export interface MergeChain<T> {
  target: object;
  source: object;
  value: T;
  parent: MergeChain<T> | undefined;
}

export function findActiveMerge<T>(chain: MergeChain<T> | undefined, target: object, source: object) {
  for (let current = chain; current; current = current.parent) {
    if (current.target === target && current.source === source) {
      return current.value;
    }
  }
  return undefined;
}
