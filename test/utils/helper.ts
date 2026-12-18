import $RefParser from "../../lib/index.js";

import { expect } from "vitest";

const helper = {
  /**
   * Throws an error if called.
   */
  shouldNotGetCalled() {
    throw new Error("This function should not have gotten called.");
  },

  /**
   * Tests the {@link $RefParser.resolve} method,
   * and asserts that the given file paths resolve to the given values.
   *
   * @param {string} filePath - The file path that should be resolved
   * @param {...*} [params] - The expected resolved file paths and values
   * @returns {Function}
   */
  testResolve(filePath: string, ...pairs: unknown[]) {
    const parsedSchema = pairs[1];
    const expectedFiles: string[] = [];
    const messages: unknown[] = [];
    let actualFiles: string[] | undefined;

    for (let i = 0; i < pairs.length; i += 2) {
      const file = pairs[i];
      if (typeof file !== "string" || i + 1 === pairs.length) {
        throw new TypeError("Expected pairs of file paths and resolved values.");
      }
      expectedFiles.push(file);
      messages.push(pairs[i + 1]);
    }

    return async () => {
      const parser = new $RefParser();
      const $refs = await parser.resolve(filePath);

      expect(parser.schema).to.deep.equal(parsedSchema);
      expect(parser.$refs).to.equal($refs);

      // Resolved file paths
      try {
        expect((actualFiles = $refs.paths())).to.have.same.members(expectedFiles);
        if (typeof window === "undefined") {
          expect((actualFiles = $refs.paths(["file"]))).to.have.same.members(expectedFiles);
          expect($refs.paths("http")).to.be.an("array").with.lengthOf(0);
        } else {
          expect((actualFiles = $refs.paths(["http"]))).to.have.same.members(expectedFiles);
          expect($refs.paths("file")).to.be.an("array").with.lengthOf(0);
        }
      } catch (e) {
        console.log("Expected Files:", JSON.stringify(expectedFiles, null, 2));
        console.log("Actual Files:", JSON.stringify(actualFiles, null, 2));
        throw e;
      }

      // Resolved values
      const values = $refs.values();
      expect(values).to.have.keys(expectedFiles);
      for (const [i, file] of expectedFiles.entries()) {
        const actual = helper.convertNodeBuffersToPOJOs(values[file]);
        const expected = messages[i];
        expect(actual).to.deep.equal(expected, file);
      }
    };
  },

  /**
   * Converts Buffer objects to POJOs, so they can be compared using Chai
   */
  convertNodeBuffersToPOJOs(value: unknown): unknown {
    if (
      value &&
      typeof value === "object" &&
      (("_isBuffer" in value && value._isBuffer) || value.constructor?.name === "Buffer") &&
      "toJSON" in value &&
      typeof value.toJSON === "function"
    ) {
      return value.toJSON();
    }
    return value;
  },

  cloneDeep<T>(value: T): T {
    return structuredClone(value);
  },
};

export default helper;
