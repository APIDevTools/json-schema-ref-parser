import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import $RefParser, { JSONParserError } from "../../../lib/index.js";
import path from "../../utils/path.js";

describe.skipIf(typeof window !== "undefined")("Relative file references", () => {
  beforeEach(() => {
    vi.spyOn(process, "cwd").mockReturnValue(import.meta.dirname);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["schemas", "root"],
    ["schemas-relative", "relative"],
  ] as const)("resolves %s imports from %s", async (directory, mode) => {
    const parser = new $RefParser();
    const schema = await parser.dereference(path.rel(`${directory}/accountList.json`), {
      dereference: { externalReferenceResolution: mode },
    });
    expect(schema).toBe(parser.schema);
    expect(schema).toHaveProperty("properties.data.items.properties.accountOwner.title", "User");
  });

  it("uses the referring file's directory by default", async () => {
    await expect($RefParser.dereference(path.rel("schemas/accountList.json"))).rejects.toBeInstanceOf(JSONParserError);
  });

  it("rejects file-relative imports when anchored to the working directory", async () => {
    await expect(
      $RefParser.dereference(path.rel("schemas-relative/accountList.json"), {
        dereference: { externalReferenceResolution: "root" },
      }),
    ).rejects.toBeInstanceOf(JSONParserError);
  });
});
