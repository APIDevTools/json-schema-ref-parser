import { levels, name, requiredString } from "./parsed.js";

export function bundledName(path: string) {
  const last = `${path}/properties/last`;
  return {
    ...name,
    properties: {
      middle: { minLength: { $ref: `${last}/minLength` }, type: { $ref: `${last}/type` } },
      prefix: { minLength: 3, $ref: last },
      last: requiredString,
      suffix: { $ref: `${path}/properties/prefix`, type: "string", maxLength: 3 },
      first: { $ref: last },
    },
  };
}

const path = "#/properties/name/type";
export default levels((depth) => ({ type: depth === 0 ? bundledName(path) : { $ref: path } }), " ").root;
