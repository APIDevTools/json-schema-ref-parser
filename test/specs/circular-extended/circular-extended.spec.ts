import { testCircular } from "../circular/cases.js";
import parsed from "./parsed.js";
import dereferenced from "./dereferenced.js";
import bundled from "./bundled.js";

const pets = { pet: parsed.pet, animals: parsed.animals };
for (const { name, file, external, circularPath } of [
  {
    name: "self",
    file: "self",
    external: { thing: parsed.thing },
    circularPath: "#/definitions/thing",
  },
  {
    name: "ancestor",
    file: "ancestor",
    external: { "person-with-spouse": parsed.personWithSpouse, ...pets },
    circularPath: "definitions/person-with-spouse.yaml#/properties/spouse",
  },
  {
    name: "indirect",
    file: "indirect",
    external: {
      "parent-with-children": parsed.parentWithChildren,
      "child-with-parents": parsed.childWithParents,
      ...pets,
    },
    circularPath: "definitions/child-with-parents.yaml#/properties/parents/items",
  },
  {
    name: "indirectAncestor",
    file: "indirect-ancestor",
    external: { "parent-with-child": parsed.parentWithChild, "child-with-children": parsed.childWithChildren, ...pets },
    circularPath: "definitions/child-with-children.yaml#/properties",
  },
] as const) {
  testCircular({
    file: `test/specs/circular-extended/circular-extended-${file}.yaml`,
    parsed: parsed[name],
    bundled: bundled[name],
    dereferenced: dereferenced[name],
    external,
    circularPath,
  });
}
