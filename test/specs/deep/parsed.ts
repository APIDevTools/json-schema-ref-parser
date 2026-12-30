export interface Level<T> {
  type: string;
  title?: string;
  required?: string[];
  properties: { name: T; [key: `level${string}`]: Level<T> };
}

export function levels<T>(nameAt: (depth: number) => T, separator: "" | " ") {
  const root: Level<T> = { type: "object", title: "Deep Schema", properties: { name: nameAt(0) } };
  let last = root;
  for (let depth = 1; depth < 30; depth++) {
    const child = { type: "object", required: ["name"], properties: { name: nameAt(depth) } };
    last.properties[`level${separator}${depth}`] = child;
    last = child;
  }
  return { root, last };
}

export const requiredString = { minLength: 1, type: "string", title: "requiredString" };
export const name = {
  required: ["first", "last"],
  type: "object",
  title: "name",
  properties: {
    middle: { minLength: { $ref: "#/properties/first/minLength" }, type: { $ref: "#/properties/first/type" } },
    prefix: { minLength: 3, $ref: "#/properties/last" },
    last: { $ref: "./required-string.yaml" },
    suffix: { $ref: "#/properties/prefix", type: "string", maxLength: 3 },
    first: { $ref: "../definitions/required-string.yaml" },
  },
};

export default {
  schema: levels(() => ({ type: { $ref: "definitions/name.yaml" } }), " ").root,
  name,
  requiredString,
};
