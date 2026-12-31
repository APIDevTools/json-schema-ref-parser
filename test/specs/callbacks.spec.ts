import { describe, expect, it, vi } from "vitest";
import $RefParser, { type FileInfo, ParserError } from "../../lib/index.js";
import next from "../../lib/util/next.js";
import helper from "../utils/helper.js";
import path from "../utils/path.js";
import parsed from "./internal/parsed.js";
import bundled from "./internal/bundled.js";
import dereferenced from "./internal/dereferenced.js";

const valid = path.rel("test/specs/internal/internal.yaml");
const invalid = path.rel("test/specs/invalid/invalid.yaml");

function callbackResult() {
  const { promise, resolve } = Promise.withResolvers<[Error | null, unknown?]>();
  const callback = vi.fn((error: Error | null, result?: unknown) => resolve([error, result]));
  return { callback, promise };
}

describe("callback scheduling without Node globals", () => {
  it.each(["setImmediate", "setTimeout"])("defers callbacks via %s", async (scheduler) => {
    const calls: string[] = [];
    const { promise, resolve } = Promise.withResolvers<void>();
    const immediate = vi.fn((callback: () => void) => queueMicrotask(callback));
    try {
      vi.stubGlobal("setImmediate", scheduler === "setImmediate" ? immediate : undefined);
      vi.stubGlobal("process", undefined);
      next(() => {
        calls.push("callback");
        resolve();
      });
    } finally {
      vi.unstubAllGlobals();
    }
    calls.push("returned");
    await promise;
    expect(immediate).toHaveBeenCalledTimes(scheduler === "setImmediate" ? 1 : 0);
    expect(calls).toEqual(["returned", "callback"]);
  });
});

describe.each(["parse", "resolve", "dereference", "bundle"] as const)("%s callbacks and promises", (method) => {
  function checkResult(parser: $RefParser, result: unknown) {
    if (method === "resolve") {
      expect(result).toBe(parser.$refs);
      expect(parser.$refs.get("#")).toEqual(parsed);
    } else {
      expect(result).toBe(parser.schema);
      expect(result).toEqual({ parse: parsed, bundle: bundled, dereference: dereferenced }[method]);
    }
  }

  it("calls the callback once with the instance result", async () => {
    const parser = new $RefParser();
    const { callback, promise } = callbackResult();
    await parser[method](valid, callback);
    const [error, result] = await promise;
    expect(callback).toHaveBeenCalledOnce();
    expect(error).toBeNull();
    checkResult(parser, result);
  });

  it("calls the callback once with the parser error", async () => {
    const { callback, promise } = callbackResult();
    const invoke: (path: string, callback: (error: Error | null, result?: unknown) => void) => Promise<void> =
      $RefParser[method];
    await invoke(invalid, callback);
    const [error, result] = await promise;
    expect(callback).toHaveBeenCalledOnce();
    expect(error).toBeInstanceOf(ParserError);
    expect(error).toMatchObject({ code: "EPARSER", source: expect.stringContaining("invalid/invalid.yaml") });
    expect(result).toBeUndefined();
  });

  it("resolves the promise with the instance result", async () => {
    const parser = new $RefParser();
    const result = await parser[method](valid);
    checkResult(parser, result);
  });

  it("rejects the promise with the parser error", async () => {
    const invoke: (path: string) => Promise<unknown> = $RefParser[method];
    const error = await helper.rejection(invoke(invalid), ParserError);
    expect(error).toMatchObject({ code: "EPARSER", source: expect.stringContaining("invalid/invalid.yaml") });
  });
});

describe("callbacks with an explicit document URL", () => {
  const base = "https://schemas.example/people/person.json";
  const schema = { name: { $ref: "name.json" } };

  it("uses the supplied object and URL without reading the root or mutating the input", async () => {
    const { callback, promise } = callbackResult();
    const read = vi.fn((_file: FileInfo) => '{"type":"string"}');
    await $RefParser.dereference(
      base,
      schema,
      {
        mutateInputSchema: false,
        resolve: { file: false, http: false, memory: { canRead: ".json", read } },
      },
      callback,
    );
    expect(await promise).toEqual([null, { name: { type: "string" } }]);
    expect(callback).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]?.[0]).toMatchObject({ url: "https://schemas.example/people/name.json" });
    expect(schema.name.$ref).toBe("name.json");
  });

  it("preserves the cause when an option getter fails before argument normalization finishes", async () => {
    const { callback, promise } = callbackResult();
    const cause = { reason: "unavailable settings" };
    const options = {
      get mutateInputSchema(): boolean {
        throw cause;
      },
    };
    await $RefParser.parse(base, schema, options, callback);
    const [error, result] = await promise;
    expect(callback).toHaveBeenCalledOnce();
    expect(error).toBeInstanceOf(Error);
    expect(error?.cause).toBe(cause);
    expect(error?.message).toBe("Operation failed");
    expect(result).toBeUndefined();
  });
});
