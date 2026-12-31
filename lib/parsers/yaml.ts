import { decodeBuffer } from "../util/object.js";
import { ParserError, getErrorMessage } from "../util/errors.js";
import { binaryTag, CORE_SCHEMA, load, loadAll, mergeTag, omapTag, pairsTag, setTag, timestampTag } from "js-yaml";
import type { FileInfo, Plugin } from "../types/index.js";

// Match js-yaml v4's default schema for the fallback parser. In v4, JSON_SCHEMA
// and CORE_SCHEMA behaved identically; v5's CORE_SCHEMA preserves that behavior,
// including null values for omitted mapping values and strings for date-like data.
const legacyDefaultSchema = CORE_SCHEMA.withTags(timestampTag, mergeTag, binaryTag, omapTag, pairsTag, setTag);

export default {
  order: 200,
  allowEmpty: true,
  canParse: [".yaml", ".yml", ".json"], // JSON is valid YAML

  async parse(file: FileInfo) {
    const data = decodeBuffer(file.data);
    if (typeof data !== "string") {
      return data;
    }
    try {
      // Blank and comment-only streams contain no documents. Keep the v4
      // result (undefined) so allowEmpty controls how those files are handled.
      const documents = loadAll(data, { schema: CORE_SCHEMA });
      if (documents.length <= 1) {
        return documents[0];
      }
    } catch {
      // Retry with the extended tags below.
    }
    try {
      // load enforces a single document and preserves the parser's diagnostics.
      return load(data, { schema: legacyDefaultSchema });
    } catch (error) {
      throw new ParserError(getErrorMessage(error) || "Parser Error", file.url);
    }
  },
} satisfies Plugin;
