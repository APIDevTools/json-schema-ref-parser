const pet = {
  title: "pet",
  type: "object",
  properties: {
    age: {
      type: "number",
    },
    name: {
      type: "string",
    },
    species: {
      type: "string",
      enum: ["cat", "dog", "bird", "fish"],
    },
  },
};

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
        description:
          "This JSON Reference has additional properties (other than $ref). Normally, this creates a new type that extends the referenced type, but since this reference points to ITSELF, it doesn't do that.\n",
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
              description:
                'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "person".\n',
              properties: null as PersonProperties | null,
            },
            pet: {
              description:
                'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "pet".\n',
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

    ignoreCircular$Refs: {
      definitions: {
        person: {
          $ref: "definitions/person-with-spouse.yaml",
        },
        pet,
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
              items: {
                title: "child",
                description:
                  'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "child".\n',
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
                description:
                  'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "parent".\n',
                properties: null as ParentProperties | null,
              },
              type: "array",
            },
            pet: {
              description:
                'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "pet".\n',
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

    ignoreCircular$Refs: {
      definitions: {
        parent: {
          $ref: "definitions/parent-with-children.yaml",
        },
        child: {
          $ref: "definitions/child-with-parents.yaml",
        },
        pet,
      },
    },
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
              description:
                'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "child".\n',
              title: "child",
              properties: null as RecursiveChildProperties | null,
            },
          },
        },
        child: {
          title: "child",
          properties: {
            pet: {
              description:
                'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "pet".\n',
              ...pet,
            },
            name: {
              type: "string",
            },
            children: {
              items: {
                description:
                  'This JSON Reference has additional properties (other than $ref). This creates a new type that extends "child".\n',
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

    ignoreCircular$Refs: {
      definitions: {
        pet,
        parent: {
          $ref: "definitions/parent-with-child.yaml",
        },
        child: {
          $ref: "definitions/child-with-children.yaml",
        },
      },
    },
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
