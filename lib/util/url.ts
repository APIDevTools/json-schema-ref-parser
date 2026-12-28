import type * as Dns from "node:dns/promises";
import convertPathToPosix from "./convert-path-to-posix.js";

const forwardSlashPattern = /\//g;
// Opaque identifiers such as urn:example:entry have no "//". Leave single
// letters to the filesystem resolver for Windows drive paths.
const protocolPattern = /^([a-z][a-z0-9+.-]+):/i;
const jsonPointerSlash = /~1/g;
const jsonPointerTilde = /~0/g;
const escapedToken = /[%~/]/;
const needsFragmentEncoding = /[^\w$./%~-]/;

import { isWindows } from "./is-windows.js";

const isAbsoluteWin32Path = /^[a-zA-Z]:[\\/]/;
const relativeOrigin = "https://relative.invalid";
const absoluteAuthority = /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9]/i;

// RegExp patterns to URL-encode special characters in local filesystem paths
const urlEncodePatterns: [RegExp, string][] = [
  [/\?/g, "%3F"],
  [/#/g, "%23"],
];

// RegExp patterns to URL-decode special characters for local filesystem paths
const urlDecodePatterns: [RegExp, string][] = [
  [/%23/gi, "#"],
  [/%24/gi, "$"],
  [/%26/gi, "&"],
  [/%2B/gi, "+"],
  [/%2C/gi, ","],
  [/%3B/gi, ";"],
  [/%3D/gi, "="],
  [/%3F/gi, "?"],
  [/%40/gi, "@"],
];

const unsafeDomainSuffixes = [".localhost", ".local", ".internal", ".intranet", ".corp", ".home", ".lan"];

export const parse = (u: string | URL) => new URL(u);

/**
 * Returns resolved target URL relative to a base URL in a manner similar to that of a Web browser resolving an anchor tag HREF.
 *
 * @returns
 */
export function resolve(from: string, to: string) {
  // A fragment of the base is never inherited, and can be long.
  const base = normalizePathSeparators(stripHash(from));
  const reference = normalizePathSeparators(to);
  // An absolute URL with an authority is already a usable base. Local paths,
  // protocol-relative URLs and opaque identifiers still take the general path.
  const resolvedUrl = new URL(reference, absoluteAuthority.test(base) ? base : new URL(base, relativeOrigin));
  const endSpaces = to.slice(to.trimEnd().length);
  // Strip only an inherited origin. An explicit URL can name any host,
  // including the one used to resolve local paths.
  if (resolvedUrl.origin === relativeOrigin && !hasSchemeOrAuthority(base) && !hasSchemeOrAuthority(reference)) {
    const { pathname, search, hash } = resolvedUrl;
    return pathname + search + hash + endSpaces;
  }
  return resolvedUrl.toString() + endSpaces;
}

/**
 * References in one document commonly differ only in their fragment. Reuse
 * the URL parser's document prefix for plain pointer characters, which the
 * parser leaves unchanged. Keep only the last pair, never a graph of URLs.
 */
export class ReferenceUrlResolver {
  private base?: string;
  private reference = "";
  private resolved = "";
  private document: string | undefined;
  private prefix = "";

  resolve(base: string, reference: string) {
    base = stripHash(base);
    if (base === this.base) {
      if (reference === this.reference) {
        return this.resolved;
      }
      if (this.document !== undefined && reference.slice(0, this.document.length) === this.document) {
        const fragment = reference.slice(this.document.length);
        if (fragment && !needsFragmentEncoding.test(fragment)) {
          return this.prefix === this.document ? reference : this.prefix + fragment;
        }
      }
    }

    const resolved = resolve(base, reference);
    if (base.length + reference.length <= 4096) {
      this.base = base;
      this.reference = reference;
      this.resolved = resolved;
      const hash = reference.indexOf("#");
      this.document = hash < 0 ? undefined : reference.slice(0, hash + 1);
      this.prefix = hash < 0 ? "" : stripHash(resolved) + "#";
    }
    return resolved;
  }
}

function hasSchemeOrAuthority(value: string) {
  // Match URL's preprocessing of leading controls and embedded tabs/newlines.
  let start = 0;
  while (value.charCodeAt(start) <= 0x20) {
    start++;
  }
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value.slice(start).replace(/[\t\n\r]/g, ""));
}

function normalizePathSeparators(value: string): string {
  if (typeof value === "string" && !value.includes("\\")) {
    return value;
  }
  // Backslashes in the query or fragment are data, not Windows path separators.
  const pathEnd = value.search(/[?#]/);
  return pathEnd < 0 ? convertPathToPosix(value) : convertPathToPosix(value.slice(0, pathEnd)) + value.slice(pathEnd);
}

export function safeDecodeURIComponent(value: string): string {
  if (!value.includes("%")) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    try {
      // Preserve literal or malformed percent signs while continuing to decode
      // any valid percent-encoded characters in the same fragment.
      return decodeURIComponent(value.replace(/%(?![\dA-F]{2})/gi, "%25"));
    } catch {
      return value;
    }
  }
}

/** Escape a JSON Pointer token, including literal percent signs that would otherwise be URI-decoded. */
export function encodePointerToken(token: string): string {
  return escapedToken.test(token) ? token.replace(/%/g, "%25").replace(/~/g, "~0").replace(/\//g, "~1") : token;
}

/**
 * Returns the current working directory (in Node) or the current page URL (in browsers).
 *
 * @returns
 */
export function cwd() {
  if (typeof window !== "undefined" && window.location && window.location.href) {
    const href = window.location.href;
    if (!href.startsWith("http")) {
      // try parsing as url, and if it fails, return root url /
      try {
        new URL(href);
        return href;
      } catch {
        return "/";
      }
    }
    return href;
  }

  if (typeof process !== "undefined" && process.cwd) {
    const path = process.cwd();

    const lastChar = path.slice(-1);
    if (lastChar === "/" || lastChar === "\\") {
      return path;
    } else {
      return path + "/";
    }
  }
  return "/";
}

/**
 * Returns the protocol of the given URL, or `undefined` if it has no protocol.
 *
 * @param path
 * @returns
 */
export function getProtocol(path: string | undefined) {
  const match = protocolPattern.exec(path || "");
  if (match) {
    return match[1].toLowerCase();
  }
  return undefined;
}

/**
 * Returns the lowercased file extension of the given URL,
 * or an empty string if it has no extension.
 *
 * @param path
 * @returns
 */
export function getExtension(path: string) {
  const pathEnd = path.search(/[?#]/);
  const pathname = pathEnd >= 0 ? path.substring(0, pathEnd) : path;
  const lastSlash = Math.max(pathname.lastIndexOf("/"), pathname.lastIndexOf("\\"));
  const lastDot = pathname.lastIndexOf(".");
  if (lastDot > lastSlash) {
    return pathname.substring(lastDot).toLowerCase();
  }
  return "";
}

/**
 * Removes the query, if any, from the given path.
 *
 * @param path
 * @returns
 */
export function stripQuery(path: string) {
  const queryIndex = path.indexOf("?");
  if (queryIndex >= 0) {
    path = path.substring(0, queryIndex);
  }
  return path;
}

/**
 * Returns the hash (URL fragment), of the given path.
 * If there is no hash, then the root hash ("#") is returned.
 *
 * @param path
 * @returns
 */
export function getHash(path: undefined | string) {
  if (!path) {
    return "#";
  }
  const hashIndex = path.indexOf("#");
  if (hashIndex >= 0) {
    return path.substring(hashIndex);
  }
  return "#";
}

/**
 * Removes the hash (URL fragment), if any, from the given path.
 *
 * @param path
 * @returns
 */
export function stripHash(path: string | undefined) {
  if (!path) {
    return "";
  }
  const hashIndex = path.indexOf("#");
  if (hashIndex >= 0) {
    path = path.substring(0, hashIndex);
  }
  return path;
}

/**
 * Determines whether the given path is an HTTP(S) URL.
 *
 * @param path
 * @returns
 */
export function isHttp(path: string) {
  const protocol = getProtocol(path);
  if (protocol === "http" || protocol === "https") {
    return true;
  } else if (protocol === undefined) {
    // There is no protocol.  If we're running in a browser, then assume it's HTTP.
    return typeof window !== "undefined";
  } else {
    // It's some other protocol, such as "ftp://", "mongodb://", etc.
    return false;
  }
}
/**
 * Determines whether the given url is an unsafe or internal url.
 *
 * @param path - The URL or path to check
 * @returns true if the URL is unsafe/internal, false otherwise
 */
export function isUnsafeUrl(path: unknown): boolean {
  if (!path || typeof path !== "string") {
    return true;
  }

  // Trim whitespace and convert to lowercase for comparison
  const normalizedPath = path.trim().toLowerCase();

  // Empty or just whitespace
  if (!normalizedPath) {
    return true;
  }

  // JavaScript protocols
  if (
    normalizedPath.startsWith("javascript:") ||
    normalizedPath.startsWith("vbscript:") ||
    normalizedPath.startsWith("data:")
  ) {
    return true;
  }

  // File protocol
  if (normalizedPath.startsWith("file:")) {
    return true;
  }

  // if we're in the browser, we assume that it is safe
  if (typeof window !== "undefined" && window.location && window.location.href) {
    return false;
  }

  try {
    // Try to parse as URL
    const url = new URL(normalizedPath.startsWith("//") ? "http:" + normalizedPath : normalizedPath);

    if (isUnsafeHostname(url.hostname)) {
      return true;
    }

    // Check for non-standard ports that might indicate internal services
    const port = url.port;
    if (port && isInternalPort(parseInt(port))) {
      return true;
    }
  } catch {
    // If URL parsing fails, check if it's a relative path or contains suspicious patterns

    // Relative paths starting with / are generally safe for same-origin
    if (normalizedPath.startsWith("/") && !normalizedPath.startsWith("//")) {
      return false;
    }

    if (containsUnsafeHostname(normalizedPath)) {
      return true;
    }
  }

  return false;
}

export interface ResolvedUrlAddress {
  address: string;
  family: number;
}

export interface UrlSafetyResult {
  unsafe: boolean;
  addresses?: ResolvedUrlAddress[];
}

/**
 * Checks a URL and, in Node.js, returns the exact public addresses that were
 * validated. Callers that perform the request must pin their connection to
 * these addresses; resolving the hostname again would reintroduce a DNS
 * rebinding race between validation and connection establishment.
 * DNS lookup failures propagate so callers fail closed. Browsers rely on
 * {@link isUnsafeUrl} and their own network security model.
 */
export async function resolveUrlSafety(path: unknown): Promise<UrlSafetyResult> {
  if (isUnsafeUrl(path)) {
    return { unsafe: true };
  }

  if (
    typeof path !== "string" ||
    typeof process === "undefined" ||
    !process.versions?.node ||
    typeof window !== "undefined"
  ) {
    return { unsafe: false };
  }

  const parsedUrl = new URL(path.startsWith("//") ? `http:${path}` : path);
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return { unsafe: false };
  }

  // Keep the Node-only dependency out of browser module graphs. The import is
  // never evaluated outside Node.js.
  const dnsModuleName = "node:dns/promises";
  const dns: typeof Dns = await import(dnsModuleName);
  const addresses: ResolvedUrlAddress[] = await dns.lookup(normalizeHostname(parsedUrl.hostname), {
    all: true,
    verbatim: true,
  });

  if (addresses.length === 0 || addresses.some(({ address }) => isUnsafeHostname(address))) {
    return { unsafe: true };
  }

  return { unsafe: false, addresses };
}

/**
 * Helper function to check if a hostname is local or resolves to a non-public literal address.
 */
function isUnsafeHostname(hostname: string): boolean {
  const normalizedHostname = normalizeHostname(hostname);

  if (!normalizedHostname) {
    return true;
  }

  if (
    normalizedHostname === "localhost" ||
    unsafeDomainSuffixes.some((suffix) => normalizedHostname.endsWith(suffix))
  ) {
    return true;
  }

  const ipv4 = parseIPv4Address(normalizedHostname);
  if (ipv4) {
    return isUnsafeIPv4Address(ipv4);
  }

  const ipv6 = parseIPv6Address(normalizedHostname);
  if (ipv6) {
    return isUnsafeIPv6Address(ipv6);
  }

  return false;
}

function normalizeHostname(hostname: string): string {
  let normalizedHostname = hostname.trim().toLowerCase();

  if (normalizedHostname.startsWith("[") && normalizedHostname.endsWith("]")) {
    normalizedHostname = normalizedHostname.slice(1, -1);
  }

  while (normalizedHostname.endsWith(".")) {
    normalizedHostname = normalizedHostname.slice(0, -1);
  }

  return normalizedHostname;
}

function parseIPv4Address(ip: string): number[] | undefined {
  const parts = ip.split(".");

  if (parts.length !== 4) {
    return undefined;
  }

  const octets = parts.map((part) => {
    if (!/^\d+$/.test(part)) {
      return Number.NaN;
    }

    return Number(part);
  });

  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return undefined;
  }

  return octets;
}

/**
 * Helper function to check if an IPv4 address is in a non-public range.
 */
function isUnsafeIPv4Address([a, b, c]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function parseIPv6Address(ip: string): number[] | undefined {
  if (!ip.includes(":")) {
    return undefined;
  }

  let normalizedIP = ip;
  const lastSeparator = normalizedIP.lastIndexOf(":");
  const possibleIPv4 = normalizedIP.slice(lastSeparator + 1);

  if (possibleIPv4.includes(".")) {
    const ipv4 = parseIPv4Address(possibleIPv4);

    if (!ipv4) {
      return undefined;
    }

    const firstGroup = ipv4[0] * 256 + ipv4[1];
    const secondGroup = ipv4[2] * 256 + ipv4[3];
    normalizedIP = `${normalizedIP.slice(0, lastSeparator + 1)}${firstGroup.toString(16)}:${secondGroup.toString(16)}`;
  }

  const halves = normalizedIP.split("::");

  if (halves.length > 2) {
    return undefined;
  }

  const head = parseIPv6Groups(halves[0]);
  const tail = halves.length === 2 ? parseIPv6Groups(halves[1]) : [];

  if (!head || !tail) {
    return undefined;
  }

  if (halves.length === 1) {
    return head.length === 8 ? head : undefined;
  }

  const missingGroups = 8 - head.length - tail.length;

  if (missingGroups < 1) {
    return undefined;
  }

  return [...head, ...Array<number>(missingGroups).fill(0), ...tail];
}

function parseIPv6Groups(groups: string): number[] | undefined {
  if (!groups) {
    return [];
  }

  const parsedGroups = groups.split(":").map((group) => {
    if (!/^[\da-f]{1,4}$/i.test(group)) {
      return Number.NaN;
    }

    return Number.parseInt(group, 16);
  });

  if (parsedGroups.some((group) => !Number.isInteger(group) || group < 0 || group > 0xffff)) {
    return undefined;
  }

  return parsedGroups;
}

/**
 * Helper function to check if an IPv6 address is in a non-public range.
 */
function isUnsafeIPv6Address(groups: number[]): boolean {
  if (groups.length !== 8) {
    return false;
  }

  const isUnspecified = groups.every((group) => group === 0);
  const isLoopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
  const isUniqueLocal = (groups[0] & 0xfe00) === 0xfc00;
  const isLinkLocal = (groups[0] & 0xffc0) === 0xfe80;
  const isMulticast = (groups[0] & 0xff00) === 0xff00;

  if (isUnspecified || isLoopback || isUniqueLocal || isLinkLocal || isMulticast) {
    return true;
  }

  const [a, b, c, d, e, f, g, h] = groups;
  // Local-use translation prefixes can use different IPv4 layouts (RFC 8215).
  if ((a === 0x64 && b === 0xff9b && c === 1) || (a === 0x100 && b === 0 && c === 0 && d === 0)) {
    return true;
  }

  if (a === 0x2002) {
    return isUnsafeEmbeddedIPv4(b, c); // 6to4
  }
  if (a === 0x2001 && b === 0) {
    // Teredo encodes the server directly and complements the client address.
    return isUnsafeEmbeddedIPv4(c, d) || isUnsafeEmbeddedIPv4(g ^ 0xffff, h ^ 0xffff);
  }

  const isNat64 = a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0;
  const zeroPrefix = a === 0 && b === 0 && c === 0 && d === 0;
  const isCompatibleOrMapped = zeroPrefix && e === 0 && (f === 0 || f === 0xffff);
  const isTranslated = zeroPrefix && e === 0xffff && f === 0;
  return (isNat64 || isCompatibleOrMapped || isTranslated) && isUnsafeEmbeddedIPv4(g, h);
}

function isUnsafeEmbeddedIPv4(high: number, low: number) {
  return isUnsafeIPv4Address([high >>> 8, high & 0xff, low >>> 8, low & 0xff]);
}

function containsUnsafeHostname(value: string): boolean {
  const candidates = value
    .split(/[\s/?#]+/)
    .map((candidate) => candidate.replace(/:\d+$/, ""))
    .filter(Boolean);

  return candidates.some((candidate) => isUnsafeHostname(candidate));
}

/**
 * Helper function to check if a port is typically used for internal services
 */
function isInternalPort(port: number): boolean {
  const internalPorts = [
    22, // SSH
    23, // Telnet
    25, // SMTP
    53, // DNS
    135, // RPC
    139, // NetBIOS
    445, // SMB
    993, // IMAPS
    995, // POP3S
    1433, // SQL Server
    1521, // Oracle
    3306, // MySQL
    3389, // RDP
    5432, // PostgreSQL
    5900, // VNC
    6379, // Redis
    8080, // Common internal web
    8443, // Common internal HTTPS
    9200, // Elasticsearch
    27017, // MongoDB
  ];

  return internalPorts.includes(port);
}
/**
 * Determines whether the given path is a filesystem path.
 * This includes "file://" URLs.
 *
 * @param path
 * @returns
 */
export function isFileSystemPath(path: string | undefined) {
  if (typeof window !== "undefined" || (typeof process !== "undefined" && "browser" in process && process.browser)) {
    // We're running in a browser, so assume that all paths are URLs.
    // This way, even relative paths will be treated as URLs rather than as filesystem paths
    return false;
  }

  const protocol = getProtocol(path);
  return protocol === undefined || protocol === "file";
}

/**
 * Converts a filesystem path to a properly-encoded URL.
 *
 * This is intended to handle situations where JSON Schema $Ref Parser is called
 * with a filesystem path that contains characters which are not allowed in URLs.
 *
 * @example
 * The following filesystem paths would be converted to the following URLs:
 *
 *    <"!@#$%^&*+=?'>.json              ==>   %3C%22!@%23$%25%5E&*+=%3F\'%3E.json
 *    C:\\My Documents\\File (1).json   ==>   C:/My%20Documents/File%20(1).json
 *    file://Project #42/file.json      ==>   file://Project%20%2342/file.json
 *
 * @param path
 * @returns
 */
export function fromFileSystemPath(path: string) {
  // Step 1: On Windows, replace backslashes with forward slashes,
  // rather than encoding them as "%5C"
  if (isWindows()) {
    const projectDir = cwd();
    const upperPath = path.toUpperCase();
    const projectDirPosixPath = convertPathToPosix(projectDir);
    const posixUpper = projectDirPosixPath.toUpperCase();
    const hasProjectDir = upperPath.includes(posixUpper);
    const isAbsolutePath =
      isAbsoluteWin32Path.test(path) ||
      path.startsWith("http://") ||
      path.startsWith("https://") ||
      path.startsWith("file://");

    if (!hasProjectDir && !isAbsolutePath && !projectDir.startsWith("http")) {
      const join = (a: string, b: string) => {
        if (a.endsWith("/") || a.endsWith("\\")) {
          return a + b;
        } else {
          return a + "/" + b;
        }
      };
      path = join(projectDir, path);
    }
    path = convertPathToPosix(path);
  }

  // Step 2: `encodeURI` will take care of MOST characters
  path = encodeURI(path);

  // Step 3: Manually encode characters that are not encoded by `encodeURI`.
  // This includes characters such as "#" and "?", which have special meaning in URLs,
  // but are just normal characters in a filesystem path.
  for (const [pattern, replacement] of urlEncodePatterns) {
    path = path.replace(pattern, replacement);
  }

  return path;
}

/**
 * Converts a URL to a local filesystem path.
 */
export function toFileSystemPath(path: string, keepFileProtocol?: boolean): string {
  // Bare "%" characters are valid in filesystem paths, but they make `decodeURI` throw.
  // Escape only the non-encoded ones so percent-encoded sequences still decode normally.
  path = path.replace(/%(?![0-9A-Fa-f]{2})/g, "%25");

  // Step 1: Manually decode characters that `decodeURI` intentionally leaves alone
  // (they're URI-reserved) but are just normal characters in a filesystem path,
  // e.g. "#" and "?". This MUST run before `decodeURI`, not after: `fromFileSystemPath`
  // percent-escapes a literal "%" as "%25", so a real filename containing the literal
  // text "%3F" round-trips as "%253F". If `decodeURI` runs first, "%25" -> "%" reveals
  // a literal "%3F" substring that didn't exist in the encoded form, and this pass
  // would then wrongly decode that revealed text a second time (%3F -> "?"), silently
  // reading the wrong file. Running this pass first, the literal "%253F" doesn't
  // contain the substring "%3F" (it's "%25" followed by "3F"), so it's untouched here
  // and correctly decoded once by `decodeURI` below (%25 -> %). Each escape in the
  // original filename is consumed exactly once, either here or by `decodeURI`, never
  // both. Case-insensitive: percent-encoding hex digits are case-insensitive per
  // RFC 3986 §2.1, so "%3f" must decode the same as "%3F".
  for (const [pattern, replacement] of urlDecodePatterns) {
    path = path.replace(pattern, replacement);
  }

  // Step 2: `decodeURI` will decode characters such as Cyrillic characters, spaces, etc.
  path = decodeURI(path);

  // Step 3: If it's a "file://" URL, then format it consistently
  // or convert it to a local filesystem path
  let isFileUrl = path.toLowerCase().startsWith("file://");
  if (isFileUrl) {
    // Strip-off the protocol, and the initial "/", if there is one
    path = path.replace(/^file:\/\//i, "").replace(/^\//, "");

    // insert a colon (":") after the drive letter on Windows
    if (isWindows() && path[1] === "/") {
      path = `${path[0]}:${path.substring(1)}`;
    }

    if (keepFileProtocol) {
      // Return the consistently-formatted "file://" URL
      path = "file:///" + path;
    } else {
      // Convert the "file://" URL to a local filesystem path.
      // On Windows, it will start with something like "C:/".
      // On Posix, it will start with "/"
      isFileUrl = false;
      path = isWindows() ? path : "/" + path;
    }
  }

  // Step 4: Normalize Windows paths (unless it's a "file://" URL)
  if (isWindows() && !isFileUrl) {
    // Replace forward slashes with backslashes
    path = path.replace(forwardSlashPattern, "\\");

    // Capitalize the drive letter
    if (path.match(/^[a-z]:\\/i)) {
      path = path[0].toUpperCase() + path.substring(1);
    }
  }

  return path;
}

/**
 * Converts a $ref pointer to a valid JSON Path.
 *
 * @param pointer
 * @returns
 */
export function safePointerToPath(pointer: string) {
  pointer = safeDecodeURIComponent(pointer);
  if (pointer.length <= 1 || pointer[0] !== "#" || pointer[1] !== "/") {
    return [];
  }

  return pointer
    .slice(2)
    .split("/")
    .map((value: string) => {
      return value.replace(jsonPointerSlash, "/").replace(jsonPointerTilde, "~");
    });
}
