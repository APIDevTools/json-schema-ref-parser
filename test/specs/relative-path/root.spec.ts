import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import helper from "../../utils/helper.js";
import $RefParser, { ResolverError } from "../../../lib/index.js";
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
    const error = await helper.rejection($RefParser.dereference(path.rel("schemas/accountList.json")), ResolverError);
    expect(error.ioErrorCode).toBe("ENOENT");
    expect(path.unixify(error.source ?? "")).toBe(path.unixify(path.abs("schemas/schemas/account.json")));
  });

  it("rejects file-relative imports when anchored to the working directory", async () => {
    const error = await helper.rejection(
      $RefParser.dereference(path.rel("schemas-relative/accountList.json"), {
        dereference: { externalReferenceResolution: "root" },
      }),
      ResolverError,
    );
    expect(error.ioErrorCode).toBe("ENOENT");
    expect(path.unixify(error.source ?? "")).toBe(path.unixify(path.abs("account.json")));
  });
});
