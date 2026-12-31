import { describe, it, expect } from "vitest";
import $RefParser from "../../../lib/index.js";
import { checkReferences } from "../../utils/bundle.js";
import type { DereferencedFixture } from "../../utils/dereferenced-fixture.js";

describe("Recursive data structure schemas", () => {
  describe("linked list schema", () => {
    const schema = {
      $ref: "#/definitions/LinkedListNode",
      definitions: {
        LinkedListNode: {
          type: "object",
          properties: {
            value: { type: "integer" },
            next: {
              oneOf: [{ $ref: "#/definitions/LinkedListNode" }, { type: "null" }],
            },
          },
          required: ["value"],
        },
      },
    } as const;

    it("should detect circular reference", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));
      expect(parser.$refs.circular).toBe(true);
      const node = result.definitions.LinkedListNode;
      expect(result.properties.next.oneOf[0]).toBe(node);
      expect(node.properties.next.oneOf[0]).toBe(node);
      expect(node.properties.next.oneOf[1]).toEqual({ type: "null" });
    });

    it("should handle circular: ignore", async () => {
      const parser = new $RefParser();
      const result = await parser.dereference(structuredClone(schema), {
        dereference: { circular: "ignore" },
      });
      expect(parser.$refs.circular).to.equal(true);
      expect(JSON.parse(JSON.stringify(result))).toEqual(schema);
    });

    it("should throw with circular: false", async () => {
      const parser = new $RefParser();
      const result = parser.dereference(structuredClone(schema), {
        dereference: { circular: false },
      });
      await expect(result).rejects.toBeInstanceOf(ReferenceError);
      await expect(result).rejects.toThrow("Circular");
    });
  });

  describe("tree structure schema (file system)", () => {
    const schema = {
      $ref: "#/definitions/FSNode",
      definitions: {
        FSNode: {
          type: "object",
          required: ["name", "type"],
          properties: {
            name: { type: "string" },
            type: {
              type: "string",
              enum: ["file", "directory"],
            },
            size: { type: "integer" },
            children: {
              type: "array",
              items: { $ref: "#/definitions/FSNode" },
            },
            metadata: { $ref: "#/definitions/Metadata" },
          },
        },
        Metadata: {
          type: "object",
          properties: {
            createdAt: { type: "string", format: "date-time" },
            modifiedAt: { type: "string", format: "date-time" },
            permissions: { type: "string" },
          },
        },
      },
    } as const;

    it("should dereference tree with circular refs and non-circular leaf refs", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));
      expect(parser.$refs.circular).to.equal(true);

      // Non-circular Metadata ref should still be fully resolved
      const metadata = result.definitions.FSNode.properties.metadata;
      expect(result.properties.children.items).toBe(result.definitions.FSNode);
      expect(result.definitions.FSNode.properties.children.items).toBe(result.definitions.FSNode);
      expect(metadata).toBe(result.definitions.Metadata);
      expect(metadata.type).to.equal("object");
      expect(metadata.properties.createdAt).to.deep.equal({ type: "string", format: "date-time" });
    });
  });

  describe("graph schema (social network)", () => {
    const schema = {
      type: "object",
      properties: {
        user: { $ref: "#/definitions/User" },
      },
      definitions: {
        User: {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            friends: {
              type: "array",
              items: { $ref: "#/definitions/User" },
            },
            bestFriend: { $ref: "#/definitions/User" },
            posts: {
              type: "array",
              items: { $ref: "#/definitions/Post" },
            },
          },
        },
        Post: {
          type: "object",
          properties: {
            id: { type: "string" },
            content: { type: "string" },
            author: { $ref: "#/definitions/User" },
            likes: {
              type: "array",
              items: { $ref: "#/definitions/User" },
            },
          },
        },
      },
    } as const;

    it("should handle mutual circular references (User <-> Post)", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));
      expect(parser.$refs.circular).to.equal(true);

      // User should be dereferenced
      const user = result.definitions.User;
      expect(user.type).to.equal("object");
      expect(user.properties.id).to.deep.equal({ type: "string" });

      // Post should be dereferenced
      const post = result.definitions.Post;
      expect(post.type).to.equal("object");
      expect(post.properties.content).to.deep.equal({ type: "string" });
      expect(result.properties.user).toBe(user);
      expect(user.properties.friends.items).toBe(user);
      expect(user.properties.bestFriend).toBe(user);
      expect(user.properties.posts.items).toBe(post);
      expect(post.properties.author).toBe(user);
      expect(post.properties.likes.items).toBe(user);
    });

    it("should fire onCircular for each circular occurrence", async () => {
      const circularPaths: string[] = [];
      const parser = new $RefParser();
      await parser.dereference(structuredClone(schema), {
        dereference: {
          circular: true,
          onCircular: (path: string) => {
            circularPaths.push(path);
          },
        },
      });
      expect(circularPaths.map((path) => path.slice(path.indexOf("#"))).sort()).toEqual([
        "#/definitions/Post/properties/author",
        "#/definitions/Post/properties/likes/items",
        "#/definitions/User/properties/bestFriend",
        "#/definitions/User/properties/friends/items",
      ]);
    });
  });

  describe("recursive schema with multiple nesting paths", () => {
    const schema = {
      $ref: "#/definitions/Expression",
      definitions: {
        Expression: {
          oneOf: [
            { $ref: "#/definitions/Literal" },
            { $ref: "#/definitions/BinaryOp" },
            { $ref: "#/definitions/UnaryOp" },
          ],
        },
        Literal: {
          type: "object",
          properties: {
            type: { const: "literal" },
            value: { type: "number" },
          },
        },
        BinaryOp: {
          type: "object",
          properties: {
            type: { const: "binary" },
            operator: { type: "string", enum: ["+", "-", "*", "/"] },
            left: { $ref: "#/definitions/Expression" },
            right: { $ref: "#/definitions/Expression" },
          },
        },
        UnaryOp: {
          type: "object",
          properties: {
            type: { const: "unary" },
            operator: { type: "string", enum: ["-", "!"] },
            operand: { $ref: "#/definitions/Expression" },
          },
        },
      },
    } as const;

    it("should handle AST-like recursive oneOf patterns", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));
      expect(parser.$refs.circular).to.equal(true);

      // Literal should be fully dereferenced (no circular refs)
      const literal = result.definitions.Literal;
      expect(literal.properties.value).to.deep.equal({ type: "number" });

      // BinaryOp left/right should reference Expression (circular)
      const binaryOp = result.definitions.BinaryOp;
      expect(binaryOp.properties.operator.enum).to.deep.equal(["+", "-", "*", "/"]);
      const { Expression, UnaryOp } = result.definitions;
      expect(result.oneOf[0]).toBe(literal);
      expect(result.oneOf[1]).toBe(binaryOp);
      expect(result.oneOf[2]).toBe(UnaryOp);
      expect(binaryOp.properties.left).toBe(Expression);
      expect(binaryOp.properties.right).toBe(Expression);
      expect(UnaryOp.properties.operand).toBe(Expression);
    });

    it("should bundle recursive oneOf schema", async () => {
      const parser = new $RefParser();
      const result = await parser.bundle(structuredClone(schema));
      checkReferences(result);
      expect(result).toEqual(schema);
    });
  });

  describe("deeply nested recursive schema (comment thread)", () => {
    const schema = {
      type: "object",
      properties: {
        thread: { $ref: "#/definitions/Comment" },
      },
      definitions: {
        Comment: {
          type: "object",
          properties: {
            id: { type: "string" },
            text: { type: "string" },
            author: { $ref: "#/definitions/Author" },
            replies: {
              type: "array",
              items: { $ref: "#/definitions/Comment" },
            },
            parentComment: {
              oneOf: [{ $ref: "#/definitions/Comment" }, { type: "null" }],
            },
          },
        },
        Author: {
          type: "object",
          properties: {
            name: { type: "string" },
            recentComments: {
              type: "array",
              items: { $ref: "#/definitions/Comment" },
            },
          },
        },
      },
    } as const;

    it("should handle bidirectional circular refs (Comment <-> Author)", async () => {
      const parser = new $RefParser<DereferencedFixture<typeof schema>>();
      const result = await parser.dereference(structuredClone(schema));
      expect(parser.$refs.circular).to.equal(true);

      const comment = result.definitions.Comment;
      expect(comment.properties.id).to.deep.equal({ type: "string" });

      const author = result.definitions.Author;
      expect(author.properties.name).to.deep.equal({ type: "string" });
      expect(result.properties.thread).toBe(comment);
      expect(comment.properties.author).toBe(author);
      expect(comment.properties.replies.items).toBe(comment);
      expect(comment.properties.parentComment.oneOf[0]).toBe(comment);
      expect(comment.properties.parentComment.oneOf[1]).toEqual({ type: "null" });
      expect(author.properties.recentComments.items).toBe(comment);
    });
  });
});
