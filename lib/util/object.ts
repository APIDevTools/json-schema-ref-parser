import type { Scalar } from "../types/index.js";

/** Schema traversal indexes both objects and arrays by string keys. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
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
