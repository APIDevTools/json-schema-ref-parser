import { describe, it } from "vitest";
import $RefParser, { type ParserOptions } from "../../../lib/index.js";
import pathUtils from "../../utils/path.js";

import { expect } from "vitest";

describe("Schema with a $ref", () => {
  it("should call onBundle", async () => {
    const parser = new $RefParser();
    const calls: { path: string; value: unknown; parent: object | undefined; parentPropName: string | undefined }[] =
      [];
    const schema = pathUtils.rel("test/specs/bundle-callback/bundle-callback.yaml");
    const options: ParserOptions = {
      bundle: {
        onBundle(path, value, parent, parentPropName) {
          calls.push(structuredClone({ path, value, parent, parentPropName }));
        },
      },
    };
    await parser.bundle(schema, options);

    expect(calls).to.deep.equal([
      {
        path: "#/definitions/b",
        value: { $ref: "#/definitions/b" },
        parent: {
          a: {
            $ref: "#/definitions/b",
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
          a: {
            $ref: "#/definitions/b",
          },
          b: {
            $ref: "#/definitions/a",
          },
        },
        parentPropName: "b",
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
