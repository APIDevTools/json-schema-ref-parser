import { pet } from "../circular/parsed.js";
import { description, selfDescription } from "./parsed.js";

const bundledSchema = {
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
    definitions: {
      person: {
        title: "person",
        properties: {
          spouse: {
            $ref: "#/definitions/person",
            description: description("person"),
          },
          pet: {
            $ref: "#/definitions/pet",
            description: description("pet"),
          },
          name: {
            type: "string",
          },
        },
      },
      pet,
    },
  },

  indirect: {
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
              description: description("child"),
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
              description: description("parent"),
            },
            type: "array",
          },
          pet: {
            $ref: "#/definitions/pet",
            description: description("pet"),
          },
          name: {
            type: "string",
          },
        },
      },
      pet,
    },
  },

  indirectAncestor: {
    definitions: {
      pet,
      parent: {
        title: "parent",
        properties: {
          name: {
            type: "string",
          },
          child: {
            $ref: "#/definitions/child",
            description: description("child"),
          },
        },
      },
      child: {
        title: "child",
        properties: {
          pet: {
            $ref: "#/definitions/pet",
            description: description("pet"),
          },
          name: {
            type: "string",
          },
          children: {
            items: {
              $ref: "#/definitions/child",
              description: description("child"),
            },
            type: "array",
            description: "children",
          },
        },
      },
    },
  },
};

export default bundledSchema;
