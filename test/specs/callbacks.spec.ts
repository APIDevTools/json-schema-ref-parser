import { describe, expect, it, vi } from "vitest";
import $RefParser, { ParserError } from "../../lib/index.js";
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
