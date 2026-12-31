import * as url from "../util/url.js";
import { ResolverError } from "../util/errors.js";
import type { FileInfo, ResolverOptions } from "../types/index.js";

export default {
  order: 100,
  canRead(file: FileInfo) {
    return url.isFileSystemPath(file.url);
  },
  async read(file: FileInfo): Promise<Buffer> {
    let path: string | undefined;
    try {
      path = url.toFileSystemPath(file.url).replace(/[/\\]$/, "");
      const { promises } = await import("fs");
      return await promises.readFile(path);
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      const message = path === undefined ? `Malformed URI: ${file.url}` : `Error opening file ${path}`;
      cause.message = `${message}: ${cause.message}`;
      throw new ResolverError(cause, path ?? file.url);
    }
  },
} satisfies ResolverOptions;
