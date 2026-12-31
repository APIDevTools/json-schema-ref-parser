import $RefParser from "../../lib/index.js";
import { assert, expect } from "vitest";

/** A memory-only resolver for schemas and raw JSON/YAML fixture strings. */
export function resolverFor(documents: Record<string, unknown>) {
  return {
    file: false as const,
    http: false as const,
    mem: {
      canRead: /^mem:/,
      read({ url }: { url: string }) {
        const document = documents[url];
        if (document === undefined) {
          throw new Error(`Unexpected memory URL: ${url}`);
        }
        return typeof document === "string" ? document : JSON.stringify(document);
      },
    },
  };
}

const helper = {
  /** Fail on fulfillment and narrow the rejection for detailed assertions. */
  async rejection<E extends Error>(result: Promise<unknown>, type: new (...args: never[]) => E) {
    const error = await result.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    assert(error instanceof type, `Expected ${type.name}, got ${String(error)}`);
    return error;
  },

  /** Verify paths, resolver types and document contents for each path/value pair. */
  testResolve(filePath: string, ...pairs: unknown[]) {
    const expected = new Map<string, unknown>();
    for (let i = 0; i < pairs.length; i += 2) {
      const file = pairs[i];
      if (typeof file !== "string" || i + 1 === pairs.length || expected.has(file)) {
        throw new TypeError("Expected pairs of unique file paths and resolved values.");
      }
      expected.set(file, pairs[i + 1]);
    }

    return async () => {
      const parser = new $RefParser();
      const refs = await parser.resolve(filePath);
      expect(parser.schema).to.deep.equal(pairs[1]);
      expect(parser.$refs).to.equal(refs);

      const files = [...expected.keys()];
      const browser = typeof window !== "undefined";
      expect(refs.paths()).to.have.same.members(files);
      expect(refs.paths([browser ? "http" : "file"])).to.have.same.members(files);
      expect(refs.paths(browser ? "file" : "http")).toEqual([]);
      const values = refs.values();
      expect(values).to.have.keys(files);
      for (const [file, value] of expected) {
        expect(values[file], file).to.deep.equal(value);
      }
    };
  },
};

export default helper;
