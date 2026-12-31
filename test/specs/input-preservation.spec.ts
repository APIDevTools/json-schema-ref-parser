import { assert, describe, expect, it, vi } from "vitest";
import $RefParser, { jsonSchemaParserNormalizeArgs } from "../../lib/index.js";

const operations = ["parse", "resolve", "bundle", "dereference"] as const;

describe("mutateInputSchema: false", () => {
  it.each(operations)("%s preserves shared objects and cycles in the input copy", async (operation) => {
    const shared = { type: "string" };
    const original: {
      properties: { first: typeof shared; second: typeof shared };
      self?: object;
    } = { properties: { first: shared, second: shared } };
    original.self = original;

    const parser = new $RefParser<typeof original>();
    await parser[operation](original, { mutateInputSchema: false });
    const result = parser.schema;
    assert.ok(result !== null && typeof result === "object");

    expect(result).not.toBe(original);
    expect(result.self).toBe(result);
    expect(result.properties.first).toBe(result.properties.second);
    expect(result.properties.first).not.toBe(shared);
    result.properties.first.type = "number";
    expect(shared.type).toBe("string");
    expect(original.self).toBe(original);
  });

  it.each(operations)("%s copies the input only once", async (operation) => {
    const original = { type: "object", properties: { name: { type: "string" } } };
    const clone = vi.spyOn(globalThis, "structuredClone");
    try {
      const parser = new $RefParser<typeof original>();
      await parser[operation](original, { mutateInputSchema: false });

      expect(clone).toHaveBeenCalledExactlyOnceWith(original);
      expect(parser.schema).toEqual(original);
      expect(parser.schema).not.toBe(original);
    } finally {
      clone.mockRestore();
    }
  });

  it("dereferences references within the copy without modifying the input", async () => {
    const original = {
      definitions: { Name: { type: "string" } },
      properties: { name: { $ref: "#/definitions/Name" } },
    };
    const result = await $RefParser.dereference<{
      definitions: typeof original.definitions;
      properties: { name: typeof original.definitions.Name };
    }>(original, { mutateInputSchema: false });

    expect(result.properties.name).toBe(result.definitions.Name);
    expect(result.definitions.Name).not.toBe(original.definitions.Name);
    expect(original.properties.name).toEqual({ $ref: "#/definitions/Name" });
  });

  it("bundles external references within the copy without modifying the input", async () => {
    const original = { properties: { name: { $ref: "name.json" } } };
    const result = await $RefParser.bundle<{ properties: { name: { type: string } } }>(
      "https://example.com/root.json",
      original,
      {
        mutateInputSchema: false,
        resolve: {
          http: {
            read: () => JSON.stringify({ type: "string" }),
          },
        },
      },
    );

    expect(result.properties.name).toEqual({ type: "string" });
    expect(original.properties.name).toEqual({ $ref: "name.json" });
  });

  it("still copies input when the exported argument normalizer is called directly", () => {
    const original = { properties: { name: { type: "string" } } };
    const args = jsonSchemaParserNormalizeArgs<typeof original>([original, { mutateInputSchema: false }]);

    expect(args.schema).toEqual(original);
    expect(args.schema).not.toBe(original);
    assert.ok(typeof args.schema === "object");
    expect(args.schema.properties).not.toBe(original.properties);
  });
});

it.each(["bundle", "dereference"] as const)("%s honors overridden loaders without cloning twice", async (method) => {
  const parser = new $RefParser();
  const resolve = vi.spyOn(parser, "resolve");
  const parse = vi.spyOn(parser, "parse");
  const clone = vi.spyOn(globalThis, "structuredClone");
  try {
    const source = { title: "Input" };
    await parser[method](source, { mutateInputSchema: false });
    expect(resolve).toHaveBeenCalledOnce();
    expect(parse).toHaveBeenCalledOnce();
    expect(clone).toHaveBeenCalledExactlyOnceWith(source);
    expect(parser.schema).not.toBe(source);
  } finally {
    clone.mockRestore();
    resolve.mockRestore();
    parse.mockRestore();
  }
});

describe("option normalization errors", () => {
  it("reports non-Error exceptions as callback errors, retaining the original cause", async () => {
    const options = {
      get bundle(): never {
        throw "could not read options";
      },
    };
    const error = await new Promise<Error | null>((resolve) => {
      void $RefParser.parse({}, options, resolve);
    });
    assert.instanceOf(error, Error);
    expect(error.message).toBe("could not read options");
    expect(error.cause).toBe("could not read options");
  });

  it.each(operations)("%s delivers schema initialization errors to its callback exactly once", async (operation) => {
    const error = new Error("Cannot read schema identifier");
    const schema = {
      get $id(): never {
        throw error;
      },
    };
    const callback = vi.fn<(error: unknown) => void>();
    const received = new Promise<unknown>((resolve) => callback.mockImplementation(resolve));

    await expect(new $RefParser()[operation](schema, callback)).resolves.toBeUndefined();

    expect(await received).toBe(error);
    expect(callback).toHaveBeenCalledExactlyOnceWith(error);
  });

  it.each(operations)("%s rejects with the original option error", async (operation) => {
    const error = new Error("Cannot read bundle options");
    const options = {
      get bundle(): never {
        throw error;
      },
    };

    await expect(new $RefParser()[operation]({}, options)).rejects.toBe(error);
  });

  it.each(operations)("%s delivers option errors to its callback exactly once", async (operation) => {
    const error = new Error("Cannot read bundle options");
    const options = {
      get bundle(): never {
        throw error;
      },
    };
    const callback = vi.fn<(error: unknown) => void>();
    const received = new Promise<unknown>((resolve) => callback.mockImplementation(resolve));

    await new $RefParser()[operation]({}, options, callback);

    expect(await received).toBe(error);
    expect(callback).toHaveBeenCalledExactlyOnceWith(error);
  });

  it.each(operations)("%s delivers the original clone error to its callback exactly once", async (operation) => {
    const original = { unsupported: () => true };
    const clone = vi.spyOn(globalThis, "structuredClone");
    const callback = vi.fn<(error: unknown) => void>();
    const received = new Promise<unknown>((resolve) => callback.mockImplementation(resolve));
    try {
      await new $RefParser()[operation](original, { mutateInputSchema: false }, callback);

      const error = await received;
      expect(error).toHaveProperty("name", "DataCloneError");
      expect(clone).toHaveBeenCalledExactlyOnceWith(original);
      expect(clone.mock.results[0].type).toBe("throw");
      expect(clone.mock.results[0].value).toBe(error);
      expect(callback).toHaveBeenCalledExactlyOnceWith(error);
    } finally {
      clone.mockRestore();
    }
  });

  it("propagates the original error without logging or using partially normalized options", () => {
    const error = new Error("Cannot read bundle options");
    const options = {
      get bundle(): never {
        throw error;
      },
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => jsonSchemaParserNormalizeArgs([{}, options])).toThrow(error);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
