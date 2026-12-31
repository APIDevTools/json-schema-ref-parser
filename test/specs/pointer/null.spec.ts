import { describe, expect, it } from "vitest";
import $RefParser, { MissingPointerError } from "../../../lib/index.js";
import Pointer from "../../../lib/pointer";

describe("Pointers", () => {
  it("preserves a literal percent sign", () => {
    expect(Pointer.parse("#/c%d")).toEqual(["c%d"]);
  });

  it("distinguishes a null target from a missing property", async () => {
    const refs = await $RefParser.resolve({ values: [null], alias: { $ref: "#/values/0" } });
    expect(refs.exists("#/alias")).toBe(true);
    expect(refs.get("#/alias")).toBeNull();
    expect(refs.exists("#/values/1")).toBe(false);
    expect(() => refs.get("#/alias/child")).toThrow(MissingPointerError);

    refs.set("#/values/0", "updated");
    expect(refs.get("#/alias")).toBe("updated");
    refs.set("#/values/0", null);
    expect(refs.get("#/alias")).toBeNull();
  });
});
