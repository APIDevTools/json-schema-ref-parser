import { decodeBuffer } from "../util/object.js";
import { ParserError, getErrorMessage } from "../util/errors.js";
import type { FileInfo, Plugin } from "../types/index.js";

export default {
  order: 100,
  allowEmpty: true,
  canParse: ".json",
  allowBOM: true,

  async parse(file: FileInfo): Promise<unknown> {
    const data = decodeBuffer(file.data);
    if (typeof data !== "string") {
      return data;
    }
    if (!data.trim()) {
      return; // Match YAML's empty stream behavior.
    }

    try {
      return JSON.parse(this.allowBOM && data.charCodeAt(0) === 0xfeff ? data.slice(1) : data);
    } catch (error) {
      throw new ParserError(getErrorMessage(error) ?? String(error), file.url);
    }
  },
} satisfies Plugin;
