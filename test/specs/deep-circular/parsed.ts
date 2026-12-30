import { levels, name, requiredString } from "../deep/parsed.js";

export function circularSchema<D, T>(definition: D, nameAt: (depth: number) => T, dereferenced = false) {
  const { root, last } = levels(nameAt, "");
  const schema = Object.assign(root, { definitions: { name: definition } });
  Object.assign(last.properties, { level30: dereferenced ? schema : { $ref: "#" } });
  return schema;
}

const internal = new Set([0, 3, 6, 12, 13, 26]);
export default {
  schema: circularSchema({ $ref: "definitions/name.yaml" }, (depth) => ({
    $ref: internal.has(depth) ? "#/definitions/name" : "definitions/name.yaml",
  })),
  name,
  requiredString,
};
