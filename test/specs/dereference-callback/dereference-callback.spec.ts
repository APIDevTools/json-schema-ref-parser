import { describe, it } from "vitest";
import $RefParser, { type ParserOptions } from "../../../lib/index.js";
import pathUtils from "../../utils/path.js";

import { expect } from "vitest";

describe("Schema with a $ref", () => {
  it("should call onDereference", async () => {
    const parser = new $RefParser();
    const calls: { path: string; value: unknown; parent: object | undefined; parentPropName: string | undefined }[] =
      [];
    const schema = pathUtils.rel("test/specs/dereference-callback/dereference-callback.yaml");
    const options: ParserOptions = {
      dereference: {
        onDereference(path, value, parent, parentPropName) {
          calls.push({ path, value, parent, parentPropName });
        },
      },
    };
    await parser.dereference(schema, options);

    expect(calls).to.deep.equal([
      {
        path: "#/definitions/b",
        value: { $ref: "#/definitions/a" },
        parent: {
          a: {
            $ref: "#/definitions/a",
          },
          b: {
            $ref: "#/definitions/a",
          },
        },
        parentPropName: "a",
      },
      {
        path: "#/definitions/a",
        value: { $ref: "#/definitions/a" },
        parent: {
          c: {
            type: "string",
          },
          d: {
            $ref: "#/definitions/a",
          },
        },
        parentPropName: "d",
      },
    ]);
  });
});
