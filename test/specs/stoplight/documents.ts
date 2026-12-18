import type { FileInfo } from "../../../lib/index.js";

export const root = "https://spec.example/root.json";

export function inMemory(documents: Record<string, object>) {
  const reads: string[] = [];
  const resolve = {
    file: false,
    http: false,
    memory: {
      canRead: /^https:/,
      read({ url }: FileInfo) {
        reads.push(url);
        if (!Object.hasOwn(documents, url)) {
          throw new Error(`Unexpected read of ${url}`);
        }
        return JSON.stringify(documents[url]);
      },
    },
  } as const;
  return { reads, resolve };
}
