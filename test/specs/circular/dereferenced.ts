import parsed, { pet } from "./parsed.js";

// The links start out null until both sides of each cycle exist.
interface Person {
  title: string;
  properties: { name: { type: string }; age: { type: string }; pet: typeof pet; spouse: Person | null };
}

interface Parent {
  title: string;
  properties: { name: { type: string }; children: { type: string; items: Child | null } };
}

interface Child {
  title: string;
  properties: { name: { type: string }; pet: typeof pet; parents: { type: string; items: Parent | null } };
}

interface RecursiveChild {
  title: string;
  properties: {
    name: { type: string };
    pet: typeof pet;
    children: { type: string; description: string; items: RecursiveChild | null };
  };
}

const person: Person = {
  title: "person",
  properties: { spouse: null, pet, name: { type: "string" }, age: { type: "number" } },
};
person.properties.spouse = person;

const parent: Parent = {
  title: "parent",
  properties: { name: { type: "string" }, children: { items: null, type: "array" } },
};
const child: Child = {
  title: "child",
  properties: { parents: { items: parent, type: "array" }, pet, name: { type: "string" } },
};
parent.properties.children.items = child;

const recursive: RecursiveChild = {
  title: "child",
  properties: {
    name: { type: "string" },
    pet,
    children: { items: null, type: "array", description: "children" },
  },
};
recursive.properties.children.items = recursive;

// Ignoring a cycle leaves its original pointers intact. Non-circular pet references still resolve.
function withPet<T extends { properties: object }>(value: T) {
  return { ...value, properties: { ...value.properties, pet } };
}

export default {
  self: {
    definitions: {
      pet,
      thing: { $ref: "#/definitions/thing" },
      child: { type: "object", title: "child", properties: { pet, name: { type: "string" } } },
    },
  },
  ancestor: {
    fullyDereferenced: { definitions: { person, pet } },
    ignoreCircular$Refs: { definitions: { person: withPet(parsed.ancestor.definitions.person), pet } },
  },
  indirect: {
    fullyDereferenced: { definitions: { parent, child, pet } },
    ignoreCircular$Refs: {
      definitions: {
        parent: parsed.indirect.definitions.parent,
        child: withPet(parsed.indirect.definitions.child),
        pet,
      },
    },
  },
  indirectAncestor: {
    fullyDereferenced: {
      definitions: {
        parent: { title: "parent", properties: { name: { type: "string" }, child: recursive } },
        child: recursive,
        pet,
      },
    },
    ignoreCircular$Refs: {
      definitions: {
        parent: parsed.indirectAncestor.definitions.parent,
        child: withPet(parsed.indirectAncestor.definitions.child),
        pet,
      },
    },
  },
};
