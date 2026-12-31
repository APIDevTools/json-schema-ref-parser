import { describe, expect, it } from "vitest";
import defaultExport, {
  $RefParser,
  parse,
  resolve,
  dereference,
  bundle,
  JSONParserErrorGroup,
  TimeoutError,
  JSONParserError,
  InvalidPointerError,
  MissingPointerError,
  ResolverError,
  ParserError,
  UnmatchedParserError,
  UnmatchedResolverError,
} from "../../lib/index.js";

describe("json-schema-ref-parser package exports", () => {
  it("exports the parser class by name and by default", () => {
    expect(defaultExport).toBe($RefParser);
    expect(defaultExport).to.be.a("function").with.property("name", "$RefParser");
  });

  const operations = { parse, resolve, dereference, bundle };
  it.each(["parse", "resolve", "dereference", "bundle"] as const)(
    "exports %s as a static and instance method",
    (method) => {
      expect(operations[method]).toBe($RefParser[method]);
      expect($RefParser[method]).to.be.a("function").with.property("name", method);
      expect($RefParser.prototype[method]).to.be.a("function").with.property("name", method);
    },
  );

  it.each(
    Object.entries({
      JSONParserError,
      JSONParserErrorGroup,
      InvalidPointerError,
      MissingPointerError,
      ResolverError,
      ParserError,
      UnmatchedParserError,
      UnmatchedResolverError,
      TimeoutError,
    }),
  )("exports the %s error class", (name, error) => {
    expect(error).toBeTypeOf("function");
    expect(error.name).toBe(name);
    expect(error.prototype).toBeInstanceOf(Error);
  });

  it("serializes inherited and non-enumerable error fields without copying methods or symbols", () => {
    const error = new JSONParserError("Invalid input", "schema.json", { cause: "Bad syntax" });
    const extra = Symbol("extra");
    Object.defineProperty(error, extra, { value: "private" });

    const serialized = error.toJSON();
    expect(serialized).toMatchObject({
      name: error.name,
      message: error.message,
      cause: error.cause,
      footprint: error.footprint,
    });
    expect(serialized).not.toHaveProperty("toJSON");
    expect(Object.getOwnPropertySymbols(serialized)).toEqual([]);
  });
});
