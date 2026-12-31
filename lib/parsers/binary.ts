import { isBuffer } from "../util/object.js";
import type { ResolvedFileInfo, Plugin } from "../types/index.js";

const BINARY_REGEXP = /\.(jpeg|jpg|gif|png|bmp|ico)$/i;

function isNumericArrayLike(value: unknown): value is ArrayLike<number> {
  if (!value || typeof value !== "object" || !("length" in value)) {
    return false;
  }
  const { length } = value;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) {
    return false;
  }
  for (let i = 0; i < length; i++) {
    if (typeof Reflect.get(value, i) !== "number") {
      return false;
    }
  }
  return true;
}

export default {
  order: 400,
  allowEmpty: true,
  canParse(file: ResolvedFileInfo) {
    return isBuffer(file.data) && BINARY_REGEXP.test(file.extension);
  },

  parse({ data }: ResolvedFileInfo) {
    if (isBuffer(data)) {
      return data;
    }
    if (
      data instanceof ArrayBuffer ||
      (typeof SharedArrayBuffer !== "undefined" && data instanceof SharedArrayBuffer)
    ) {
      return Buffer.from(data);
    }
    if (typeof data === "string" || data instanceof Uint8Array || isNumericArrayLike(data)) {
      return Buffer.from(data);
    }
    // Resolvers may return a serialized Node Buffer.
    if ("type" in data && data.type === "Buffer" && "data" in data && isNumericArrayLike(data.data)) {
      return Buffer.from(data.data);
    }
    throw new TypeError("Expected a string, ArrayBuffer or array of numbers");
  },
} satisfies Plugin;
