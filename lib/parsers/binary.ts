import type { ResolvedFileInfo, Plugin } from "../types/index.js";

const BINARY_REGEXP = /\.(jpeg|jpg|gif|png|bmp|ico)(?:[?#].*)?$/i;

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
  /**
   * The order that this parser will run, in relation to other parsers.
   */
  order: 400,

  /**
   * Whether to allow "empty" files (zero bytes).
   */
  allowEmpty: true,

  /**
   * Determines whether this parser can parse a given file reference.
   * Parsers that return true will be tried, in order, until one successfully parses the file.
   * Parsers that return false will be skipped, UNLESS all parsers returned false, in which case
   * every parser will be tried.
   */
  canParse(file: ResolvedFileInfo) {
    // Use this parser if the file is a Buffer, and has a known binary extension
    return Buffer.isBuffer(file.data) && BINARY_REGEXP.test(file.url);
  },

  /**
   * Parses the given data as a Buffer (byte array).
   */
  parse({ data }: ResolvedFileInfo) {
    if (Buffer.isBuffer(data)) {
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
