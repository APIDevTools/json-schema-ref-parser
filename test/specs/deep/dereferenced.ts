import { levels, name, requiredString } from "./parsed.js";

export const dereferencedName = {
  ...name,
  properties: {
    middle: { minLength: 1, type: "string" },
    prefix: { ...requiredString, minLength: 3 },
    last: requiredString,
    suffix: { ...requiredString, minLength: 3, maxLength: 3 },
    first: requiredString,
  },
};

export default levels(() => ({ type: dereferencedName }), " ").root;
