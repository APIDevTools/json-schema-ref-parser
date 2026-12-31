import parsed from "../object-source/parsed.js";

// Supplying the retrieval path makes the reference relative to that file.
export default {
  ...parsed,
  schema: { ...parsed.schema, definitions: { $ref: "definitions/definitions.json" } },
};
