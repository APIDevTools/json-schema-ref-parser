import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path.js";
import internalRefsParsedSchema from "../internal/parsed.js";
import internalRefsDereferencedSchema from "../internal/dereferenced.js";
import internalRefsBundledSchema from "../internal/bundled.js";
import parsedSchema from "./parsed.js";
import dereferencedSchema from "./dereferenced.js";
import bundledSchema from "./bundled.js";

const isWindows = /^win/.test(globalThis.process?.platform ?? "");

describe("Object sources (instead of file paths)", () => {
  describe.runIf(typeof window !== "undefined")("without a global Buffer", () => {
    beforeEach(() => {
      // jsdom inherits Node's Buffer. Remove the binding entirely, as in a browser.
      vi.stubGlobal("Buffer", undefined);
      Reflect.deleteProperty(globalThis, "Buffer");
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("parses an in-memory schema", async () => {
      const schema = structuredClone(internalRefsParsedSchema);
      expect(await $RefParser.parse(schema)).toBe(schema);
    });

    it.each(["json", "yaml"])("parses %s text returned by a custom resolver", async (extension) => {
      const data = extension === "json" ? '{"type":"string"}' : "type: string";
      const result = await $RefParser.parse(`memory://host/schema.${extension}`, {
        resolve: { memory: { canRead: /^memory:/, read: data } },
        parse: { [extension]: { allowEmpty: false } },
      });
      expect(result).toEqual({ type: "string" });
    });

    it("resolves internal references", async () => {
      const schema = structuredClone(internalRefsParsedSchema);
      const refs = await $RefParser.resolve(schema);
      expect(refs.get("#/properties/name")).toBe(schema.definitions.name);
    });

    it("bundles internal references", async () => {
      const bundled = await $RefParser.bundle(structuredClone(internalRefsParsedSchema));
      expect(bundled).toEqual(internalRefsBundledSchema);
    });

    it("dereferences an in-memory schema", async () => {
      const schema = structuredClone(internalRefsParsedSchema);
      const result = await $RefParser.dereference<typeof internalRefsDereferencedSchema>(schema);
      expect(result.properties.name).toBe(schema.definitions.name);
    });
  });

  it.runIf(typeof Buffer !== "undefined")("rejects a Buffer as the root schema", async () => {
    await expect($RefParser.parse(Buffer.from("{}"))).rejects.toThrow(SyntaxError);
  });

  it("preserves non-Buffer views passed to parse", async () => {
    for (const view of [new Uint8Array([1]), new DataView(new ArrayBuffer(1))]) {
      expect(await $RefParser.parse(view)).toBe(view);
    }
  });

  it("should dereference a single object", async () => {
    const parser = new $RefParser<typeof internalRefsDereferencedSchema>();
    const schema = await parser.dereference(structuredClone(internalRefsParsedSchema));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(internalRefsDereferencedSchema);
    // The schema path should be the current directory
    const expectedPaths = [path.cwd()];
    if (!isWindows) {
      expect(parser.$refs.paths()).to.have.same.members(expectedPaths);
      expect(parser.$refs.values()).to.have.keys(expectedPaths);
    }
    // Reference equality
    expect(schema.properties.name).to.equal(schema.definitions.name);
    expect(schema.definitions.requiredString)
      .to.equal(schema.definitions.name.properties.first)
      .to.equal(schema.definitions.name.properties.last)
      .to.equal(schema.properties.name.properties.first)
      .to.equal(schema.properties.name.properties.last);
  });

  it("should dereference an object that references external files", async () => {
    const parser = new $RefParser<typeof dereferencedSchema>();
    const schema = await parser.dereference(structuredClone(parsedSchema.schema));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(dereferencedSchema);
    // The schema path should be the current directory, and all other paths should be absolute
    const expectedPaths = [
      path.cwd(),
      path.abs("test/specs/object-source/definitions/definitions.json"),
      path.abs("test/specs/object-source/definitions/name.yaml"),
      path.abs("test/specs/object-source/definitions/required-string.yaml"),
    ];
    if (!isWindows) {
      expect(parser.$refs.paths()).to.have.same.members(expectedPaths);
      expect(parser.$refs.values()).to.have.keys(expectedPaths);
    }
    // Reference equality
    expect(schema.properties.name).to.equal(schema.definitions.name);
    expect(schema.definitions.requiredString)
      .to.equal(schema.definitions.name.properties.first)
      .to.equal(schema.definitions.name.properties.last)
      .to.equal(schema.properties.name.properties.first)
      .to.equal(schema.properties.name.properties.last);
    expect(parser.$refs.circular).to.equal(false);
  });

  it("should bundle an object that references external files", async () => {
    const parser = new $RefParser();
    const schema = await parser.bundle(structuredClone(parsedSchema.schema));
    expect(schema).to.equal(parser.schema);
    expect(schema).to.deep.equal(bundledSchema);
    // The schema path should be the current directory, and all other paths should be absolute
    const expectedPaths = [
      path.cwd(),
      path.abs("test/specs/object-source/definitions/definitions.json"),
      path.abs("test/specs/object-source/definitions/name.yaml"),
      path.abs("test/specs/object-source/definitions/required-string.yaml"),
    ];
    if (!isWindows) {
      expect(parser.$refs.paths()).to.have.same.members(expectedPaths);
      expect(parser.$refs.values()).to.have.keys(expectedPaths);
    }
  });
});
