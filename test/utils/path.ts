import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { isWindows } from "../../lib/util/is-windows.js";
import convertPathToPosix from "../../lib/util/convert-path-to-posix.js";

const encodePath = (file: string) => encodeURIComponent(file).replaceAll("%2F", "/");
const browserUrl = (file: string) => window.location.href + encodePath(file);
const absolute = (file: string) => convertPathToPosix(nodePath.resolve(file || nodePath.sep));

export default typeof window !== "undefined" && window.document
  ? {
      rel: encodePath,
      abs: browserUrl,
      unixify: (file: string) => file,
      url: browserUrl,
      cwd: () => window.location.href,
    }
  : {
      rel: (file: string) => (isWindows() ? absolute(file) : convertPathToPosix(nodePath.normalize(file))),
      abs: absolute,
      unixify: (file: string) => convertPathToPosix(file).replace(/^[A-Z](?=:\/)/, (letter) => letter.toLowerCase()),
      url: (file: string) => pathToFileURL(file).href,
      cwd: () => convertPathToPosix(nodePath.join(process.cwd(), nodePath.sep)),
    };
