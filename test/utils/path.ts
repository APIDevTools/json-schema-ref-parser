/// <reference lib="dom" />

import nodePath from "path";
import { isWindows } from "../../lib/util/is-windows";
import convertPathToPosix from "../../lib/util/convert-path-to-posix";

const isDom = typeof window !== "undefined" && typeof window.document !== "undefined";

/**
 * Helper functions for getting local filesystem paths in various formats
 */
function filesystemPathHelpers() {
  // Run all tests from the "test" directory
  const path = {
    /**
     * Returns the relative path of a file in the "test" directory
     */
    rel(file: string) {
      const relativePath = nodePath.normalize(file);
      const filePath = isWindows() ? nodePath.resolve(relativePath) : relativePath;
      return convertPathToPosix(filePath);
    },

    /**
     * Returns the absolute path of a file in the "test" directory
     */
    abs(file: string) {
      const absolutePath = nodePath.resolve(nodePath.join(file || nodePath.sep));
      return convertPathToPosix(absolutePath);
    },

    /**
     * Returns the path with normalized, UNIX-like, slashes. Disk letter is lower-cased, if present.
     */
    unixify(file: string) {
      return convertPathToPosix(file).replace(/^[A-Z](?=:\/)/, (letter) => letter.toLowerCase());
    },

    /**
     * Returns the path of a file in the "test" directory as a URL.
     * (e.g. "file://path/to/json-schema-ref-parser/test/files...")
     */
    url(file: string) {
      return new URL(`file://${path.abs(file)}`).toString();
    },

    /**
     * Returns the absolute path of the current working directory.
     */
    cwd() {
      return convertPathToPosix(nodePath.join(process.cwd(), nodePath.sep));
    },
  };

  return path;
}

/**
 * Helper functions for getting URLs in various formats
 */
function urlPathHelpers() {
  // Get the URL of the "test" directory
  const testsDir = window.location.href;

  /**
   * URI-encodes the given file name
   */
  function encodePath(file: string) {
    return encodeURIComponent(file).split("%2F").join("/");
  }

  const path = {
    /**
     * Returns the relative path of a file in the "test" directory
     */
    rel: encodePath,

    /**
     * Returns the absolute path of a file in the "test" directory
     */
    abs(file: string) {
      return testsDir + encodePath(file);
    },

    /**
     * Does nothing. Needed to comply with Filesystem path helpers.
     */
    unixify(file: string) {
      return file;
    },
    /**
     * Returns the path of a file in the "test" directory as an absolute URL.
     * (e.g. "http://localhost/test/files/...")
     */
    url(file: string) {
      return path.abs(file);
    },

    /**
     * Returns the path of the current page.
     */
    cwd() {
      return location.href;
    },
  };

  return path;
}

export default isDom ? urlPathHelpers() : filesystemPathHelpers();
