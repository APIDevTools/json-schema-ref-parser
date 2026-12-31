import { testCircular } from "./cases.js";
import parsed from "./parsed.js";
import dereferenced from "./dereferenced.js";

for (const [name, file, pointer] of [
  ["self", "self", "thing"],
  ["ancestor", "ancestor", "person/properties/spouse"],
  ["indirect", "indirect", "child/properties/parents/items"],
  ["indirectAncestor", "indirect-ancestor", "child/properties/children/items"],
] as const) {
  testCircular({
    file: `test/specs/circular/circular-${file}.yaml`,
    parsed: parsed[name],
    dereferenced: dereferenced[name],
    circularPath: "#/definitions/" + pointer,
  });
}
