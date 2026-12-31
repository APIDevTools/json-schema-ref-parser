import { describe, expect, it } from "vitest";
import helper from "../../utils/helper.js";
import $RefParser from "../../../lib/index.js";
import { InvalidPointerError, JSONParserErrorGroup } from "../../../lib/util/errors.js";

describe("invalid pointers with literal percent signs", () => {
  it("reports the invalid pointer without masking it with a URIError", async () => {
    const source = "https://example.com/schemas/100%/root.json";
    const parser = new $RefParser();
    const caught = await helper.rejection(
      parser.dereference(
        source,
        {
          $id: source,
          invalid: { $ref: `${source}#not-a-pointer` },
        },
        { continueOnError: true },
      ),
      JSONParserErrorGroup,
    );
    expect(caught.errors).toHaveLength(1);
    expect(caught.errors[0]).toBeInstanceOf(InvalidPointerError);
    expect(caught.errors[0]).toMatchObject({
      code: "EINVALIDPOINTER",
      path: ["invalid"],
      source,
    });
  });
});
