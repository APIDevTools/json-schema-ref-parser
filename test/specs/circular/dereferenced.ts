import type parsedSchema from "./parsed.js";

type Pet = typeof parsedSchema.ancestor.definitions.pet;

// The links start out null until both sides of each cycle exist.
interface Person {
  title: string;
  properties: { name: { type: string }; age: { type: string }; pet: Pet | null; spouse: Person | null };
}

interface Parent {
  title: string;
  properties: { name: { type: string }; children: { type: string; items: Child | null } };
}

interface Child {
  title: string;
  properties: { name: { type: string }; pet: Pet | null; parents: { type: string; items: Parent | null } };
}

interface RecursiveChild {
  title: string;
  properties: {
    name: { type: string };
    pet: Pet | null;
    children: { type: string; description: string; items: RecursiveChild | null };
  };
}

const dereferencedSchema = {
  self: {
    definitions: {
      pet: {
        type: "object",
        properties: {
          age: {
            type: "number",
          },
          name: {
            type: "string",
          },
          species: {
            enum: ["cat", "dog", "bird", "fish"],
            type: "string",
          },
        },
        title: "pet",
      },
      thing: {
        $ref: "#/definitions/thing",
      },
      child: {
        type: "object",
        properties: {
          pet: {
            type: "object",
            properties: {
              age: {
                type: "number",
              },
              name: {
                type: "string",
              },
              species: {
                enum: ["cat", "dog", "bird", "fish"],
                type: "string",
              },
            },
            title: "pet",
          },
          name: {
            type: "string",
          },
        },
        title: "child",
      },
    },
  },

  ancestor: {
    fullyDereferenced: {
      definitions: {
        person: {
          title: "person",
          properties: {
            spouse: null as Person | null,
            pet: null as Pet | null,
            name: {
              type: "string",
            },
            age: {
              type: "number",
            },
          },
        },
        pet: {
          type: "object",
          properties: {
            age: {
              type: "number",
            },
            name: {
              type: "string",
            },
            species: {
              enum: ["cat", "dog", "bird", "fish"],
              type: "string",
            },
          },
          title: "pet",
        },
      },
    },

    ignoreCircular$Refs: {
      definitions: {
        person: {
          title: "person",
          properties: {
            spouse: {
              $ref: "#/definitions/person",
            },
            pet: null as Pet | null,
            name: {
              type: "string",
            },
            age: {
              type: "number",
            },
          },
        },
        pet: {
          type: "object",
          properties: {
            age: {
              type: "number",
            },
            name: {
              type: "string",
            },
            species: {
              enum: ["cat", "dog", "bird", "fish"],
              type: "string",
            },
          },
          title: "pet",
        },
      },
    },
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
              items: null as Child | null,
              type: "array",
            },
          },
        },
        child: {
          title: "child",
          properties: {
            parents: {
              items: null as Parent | null,
              type: "array",
            },
            pet: null as Pet | null,
            name: {
              type: "string",
            },
          },
        },
        pet: {
          type: "object",
          properties: {
            age: {
              type: "number",
            },
            name: {
              type: "string",
            },
            species: {
              enum: ["cat", "dog", "bird", "fish"],
              type: "string",
            },
          },
          title: "pet",
        },
      },
    },

    ignoreCircular$Refs: {
      definitions: {
        parent: {
          title: "parent",
          properties: {
            name: {
              type: "string",
            },
            children: {
              items: {
                $ref: "#/definitions/child",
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
                $ref: "#/definitions/parent",
              },
              type: "array",
            },
            pet: null as Pet | null,
            name: {
              type: "string",
            },
          },
        },
        pet: {
          type: "object",
          properties: {
            age: {
              type: "number",
            },
            name: {
              type: "string",
            },
            species: {
              enum: ["cat", "dog", "bird", "fish"],
              type: "string",
            },
          },
          title: "pet",
        },
      },
    },
  },

  indirectAncestor: {
    fullyDereferenced: {
      definitions: {
        parent: {
          title: "parent",
          properties: {
            name: {
              type: "string",
            },
            child: null as RecursiveChild | null,
          },
        },
        child: {
          title: "child",
          properties: {
            name: {
              type: "string",
            },
            pet: null as Pet | null,
            children: {
              items: null as RecursiveChild | null,
              type: "array",
              description: "children",
            },
          },
        },
        pet: {
          type: "object",
          properties: {
            age: {
              type: "number",
            },
            name: {
              type: "string",
            },
            species: {
              enum: ["cat", "dog", "bird", "fish"],
              type: "string",
            },
          },
          title: "pet",
        },
      },
    },

    ignoreCircular$Refs: {
      definitions: {
        parent: {
          title: "parent",
          properties: {
            name: {
              type: "string",
            },
            child: {
              $ref: "#/definitions/child",
            },
          },
        },
        child: {
          title: "child",
          properties: {
            name: {
              type: "string",
            },
            pet: null as Pet | null,
            children: {
              items: {
                $ref: "#/definitions/child",
              },
              type: "array",
              description: "children",
            },
          },
        },
        pet: {
          type: "object",
          properties: {
            age: {
              type: "number",
            },
            name: {
              type: "string",
            },
            species: {
              enum: ["cat", "dog", "bird", "fish"],
              type: "string",
            },
          },
          title: "pet",
        },
      },
    },
  },
};

dereferencedSchema.ancestor.fullyDereferenced.definitions.person.properties.spouse =
  dereferencedSchema.ancestor.fullyDereferenced.definitions.person;

dereferencedSchema.ancestor.fullyDereferenced.definitions.person.properties.pet =
  dereferencedSchema.ancestor.fullyDereferenced.definitions.pet;

dereferencedSchema.ancestor.ignoreCircular$Refs.definitions.person.properties.pet =
  dereferencedSchema.ancestor.ignoreCircular$Refs.definitions.pet;

dereferencedSchema.indirect.fullyDereferenced.definitions.parent.properties.children.items =
  dereferencedSchema.indirect.fullyDereferenced.definitions.child;

dereferencedSchema.indirect.fullyDereferenced.definitions.child.properties.parents.items =
  dereferencedSchema.indirect.fullyDereferenced.definitions.parent;

dereferencedSchema.indirect.fullyDereferenced.definitions.child.properties.pet =
  dereferencedSchema.indirect.fullyDereferenced.definitions.pet;

dereferencedSchema.indirect.ignoreCircular$Refs.definitions.child.properties.pet =
  dereferencedSchema.indirect.ignoreCircular$Refs.definitions.pet;

dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.parent.properties.child =
  dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.child;

dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.child.properties.children.items =
  dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.child;

dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.child.properties.pet =
  dereferencedSchema.indirectAncestor.fullyDereferenced.definitions.pet;

dereferencedSchema.indirectAncestor.ignoreCircular$Refs.definitions.child.properties.pet =
  dereferencedSchema.indirectAncestor.ignoreCircular$Refs.definitions.pet;

export default dereferencedSchema;
