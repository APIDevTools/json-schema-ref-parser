import { pet } from "../circular/parsed.js";
import parsed, { description, selfDescription } from "./parsed.js";

interface ExtendedSchema<Properties> {
  title: string;
  description: string;
  properties: Properties | null;
}

interface PersonProperties {
  name: { type: string };
  pet: typeof pet & { description: string };
  spouse: ExtendedSchema<PersonProperties>;
}

interface ParentProperties {
  name: { type: string };
  children: { type: string; items: ExtendedSchema<ChildProperties> };
}

interface ChildProperties {
  name: { type: string };
  pet: typeof pet & { description: string };
  parents: { type: string; items: ExtendedSchema<ParentProperties> };
}

interface RecursiveChildProperties {
  name: { type: string };
  pet: typeof pet & { description: string };
  children: { type: string; description: string; items: ExtendedSchema<RecursiveChildProperties> };
}

const dereferencedSchema = {
  self: {
    definitions: {
      thing: {
        title: "thing",
        $ref: "#/definitions/thing",
        description: selfDescription,
      },
    },
  },

  pet,

  ancestor: {
    fullyDereferenced: {
      definitions: {
        person: {
          title: "person",
          properties: {
            spouse: {
              title: "person",
              description: description("person"),
              properties: null as PersonProperties | null,
            },
            pet: {
              description: description("pet"),
              ...pet,
            },
            name: {
              type: "string",
            },
          },
        },
        pet,
      },
    },

    ignoreCircular$Refs: { definitions: { ...parsed.ancestor.definitions, pet } },
  },

  indirect: {
    fullyDereferenced: {
      definitions: {
        parent: {
          title: "parent",
          properties: {
            name: {
              type: "string",
            },
            children: {
              items: {
                title: "child",
                description: description("child"),
                properties: null as ChildProperties | null,
              },
              type: "array",
            },
          },
        },
        child: {
          title: "child",
          properties: {
            parents: {
              items: {
                title: "parent",
                description: description("parent"),
                properties: null as ParentProperties | null,
              },
              type: "array",
            },
            pet: {
              description: description("pet"),
              ...pet,
            },
            name: {
              type: "string",
            },
          },
        },
        pet,
      },
    },

    ignoreCircular$Refs: { definitions: { ...parsed.indirect.definitions, pet } },
  },

  indirectAncestor: {
    fullyDereferenced: {
      definitions: {
        pet,
        parent: {
          title: "parent",
          properties: {
            name: {
              type: "string",
            },
            child: {
              description: description("child"),
              title: "child",
              properties: null as RecursiveChildProperties | null,
            },
          },
        },
        child: {
          title: "child",
          properties: {
            pet: {
              description: description("pet"),
              ...pet,
            },
            name: {
              type: "string",
            },
            children: {
              items: {
                description: description("child"),
                title: "child",
                properties: null as RecursiveChildProperties | null,
              },
              type: "array",
              description: "children",
            },
          },
        },
      },
    },

    ignoreCircular$Refs: { definitions: { ...parsed.indirectAncestor.definitions, pet } },
  },
};

dereferencedSchema.ancestor.fullyDereferenced.definitions.person.properties.spouse.properties =
  dereferencedSchema.ancestor.fullyDereferenced.definitions.person.properties;

dereferencedSchema.indirect.fullyDereferenced.definitions.parent.properties.children.items.properties =
  dereferencedSchema.indirect.fullyDereferenced.definitions.child.properties;

dereferencedSchema.indirect.fullyDereferenced.definitions.child.properties.parents.items.properties =
  dereferencedSchema.indirect.fullyDereferenced.definitions.parent.properties;

dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.parent.properties.child.properties =
  dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.child.properties;

dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.child.properties.children.items.properties =
  dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.child.properties;

export default dereferencedSchema;
