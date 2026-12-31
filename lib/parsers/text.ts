import { decodeBuffer, isBuffer } from "../util/object.js";
import { ParserError } from "../util/errors.js";
import type { FileInfo, Plugin } from "../types/index.js";

const TEXT_REGEXP = /\.(txt|htm|html|md|xml|js|min|map|css|scss|less|svg)$/i;

export default {
  order: 300,
  allowEmpty: true,
  encoding: "utf8",
  canParse({ data, extension }: FileInfo) {
    return (typeof data === "string" || isBuffer(data)) && TEXT_REGEXP.test(extension);
  },

  parse(file: FileInfo) {
    const data = decodeBuffer(file.data, this.encoding);
    if (typeof data !== "string") {
      throw new ParserError("data is not text", file.url);
    }
    return data;
  },
} satisfies Plugin;
