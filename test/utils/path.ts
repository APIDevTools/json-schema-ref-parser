import nodePath from "node:path";
import { pathToFileURL } from "node:url";

const posix = (file: string) => file.split(nodePath.sep).join("/");

const encodePath = (file: string) => encodeURIComponent(file).replaceAll("%2F", "/");
const browserUrl = (file: string) => window.location.href + encodePath(file);
const absolute = (file: string) => posix(nodePath.resolve(file || nodePath.sep));

export default typeof window !== "undefined" && window.document
  ? {
      rel: encodePath,
      abs: browserUrl,
      unixify: (file: string) => file,
      url: browserUrl,
      cwd: () => window.location.href,
    }
  : {
      rel: (file: string) => (nodePath.sep === "\\" ? absolute(file) : posix(nodePath.normalize(file))),
      abs: absolute,
      unixify: (file: string) => posix(file).replace(/^[A-Z](?=:\/)/, (letter) => letter.toLowerCase()),
      url: (file: string) => pathToFileURL(file).href,
      cwd: () => posix(nodePath.join(process.cwd(), nodePath.sep)),
    };
