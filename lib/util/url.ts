import { importNodeModule } from "./node.js";
import convertPathToPosix from "./convert-path-to-posix.js";
import { isWindows } from "./is-windows.js";

// Opaque identifiers such as urn:example:entry have no "//". Leave single
// letters to the filesystem resolver for Windows drive paths.
const protocolPattern = /^([a-z][a-z0-9+.-]+):/i;
const jsonPointerSlash = /~1/g;
const jsonPointerTilde = /~0/g;
const escapedToken = /[%~/]/;
const needsFragmentEncoding = /[^\w$./%~-]/;

const isAbsoluteWin32Path = /^[a-zA-Z]:[\\/]/;
const relativeOrigin = "https://relative.invalid";
const absoluteAuthority = /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9]/i;

const internalPorts = new Set([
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
]);

const unsafeDomainSuffixes = [".localhost", ".local", ".internal", ".intranet", ".corp", ".home", ".lan"];

export const parse = (u: string | URL) => new URL(u);

/** Resolve a reference using browser URL rules while retaining local paths. */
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
      if (this.document !== undefined && reference.startsWith(this.document)) {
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
  if (!value.includes("\\")) {
    return value;
  }
  // Backslashes in the query or fragment are data, not Windows path separators.
  const pathEnd = value.search(/[?#]/);
  return pathEnd < 0 ? convertPathToPosix(value) : convertPathToPosix(value.slice(0, pathEnd)) + value.slice(pathEnd);
}

/** Decode error locations without letting malformed escapes mask the original failure. */
export function safeDecodeURI(value: string) {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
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

/** Base URI for relative references when the caller supplied no retrieval URL. */
export function cwd() {
  const href = typeof window !== "undefined" && window.location?.href;
  if (href) {
    if (!href.startsWith("http")) {
      try {
        new URL(href);
      } catch {
        return "/";
      }
    }
    return href;
  }
  const path = globalThis.process?.cwd?.() ?? "/";
  return path.endsWith("/") || path.endsWith("\\") ? path : path + "/";
}

export function getProtocol(path: string | undefined) {
  return protocolPattern.exec(path ?? "")?.[1].toLowerCase();
}

/** Lowercase extension of the last path segment, ignoring the query and fragment. */
export function getExtension(path: string) {
  const end = path.search(/[?#]/);
  const pathname = end < 0 ? path : path.slice(0, end);
  const dot = pathname.lastIndexOf(".");
  const slash = Math.max(pathname.lastIndexOf("/"), pathname.lastIndexOf("\\"));
  return dot > slash ? pathname.slice(dot).toLowerCase() : "";
}

export function stripQuery(path: string) {
  const index = path.indexOf("?");
  return index < 0 ? path : path.slice(0, index);
}

/** Return the root pointer when the URI has no fragment. */
export function getHash(path = "") {
  const index = path.indexOf("#");
  return index < 0 ? "#" : path.slice(index);
}

export function stripHash(path = "") {
  const index = path.indexOf("#");
  return index < 0 ? path : path.slice(0, index);
}

export function isHttp(path: string) {
  return /^https?:/i.test(path) || (typeof window !== "undefined" && !protocolPattern.test(path));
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
    if (port && internalPorts.has(parseInt(port))) {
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

  const dns = await importNodeModule("node:dns/promises");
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

/** Browsers resolve even relative references as URLs. */
export function isFileSystemPath(path: string | undefined) {
  if (typeof window !== "undefined" || (typeof process !== "undefined" && "browser" in process && process.browser)) {
    return false;
  }

  const protocol = getProtocol(path);
  return protocol === undefined || protocol === "file";
}

/** Escape a raw filesystem path exactly once. A file: URI is already encoded. */
export function fromFileSystemPath(path: string) {
  if (/^file:/i.test(path)) {
    return path;
  }
  if (isWindows()) {
    const base = cwd();
    path = convertPathToPosix(path);
    if (!isAbsoluteWin32Path.test(path) && !isHttp(path) && !base.startsWith("http")) {
      const directory = convertPathToPosix(base);
      if (!path.toLowerCase().startsWith(directory.toLowerCase())) {
        path = directory + path;
      }
    }
  }
  // These delimiters are ordinary characters in a filename.
  return encodeURI(path).replaceAll("?", "%3F").replaceAll("#", "%23");
}

/** Decode the path, optionally retaining a normalized file:/// prefix. */
export function toFileSystemPath(path: string, keepFileProtocol?: boolean): string {
  if (path.includes("%")) {
    // Decode exactly once, including reserved filename characters such as
    // "+" and "?". Preserve bare percent signs and encoded path separators.
    path = decodeURIComponent(path.replace(/%(?![\da-f]{2})|%(?=2f)/gi, "%25"));
  }

  const windows = isWindows();
  if (/^file:\/\//i.test(path)) {
    path = path.replace(/^file:\/\/\/?/i, "");
    if (windows && path[1] === "/") {
      path = path[0] + ":" + path.slice(1);
    }
    if (keepFileProtocol) {
      return "file:///" + path;
    }
    if (!windows) {
      return "/" + path;
    }
  }
  if (windows) {
    path = path.replaceAll("/", "\\");
    if (/^[a-z]:\\/.test(path)) {
      path = path[0].toUpperCase() + path.slice(1);
    }
  }
  return path;
}

/** Split an already URI-decoded pointer, then unescape JSON Pointer tokens. */
export function pointerTokens(pointer: string) {
  const tokens = pointer.slice(1).split("/");
  if (pointer.includes("~")) {
    for (let i = 0; i < tokens.length; i++) {
      tokens[i] = tokens[i].replace(jsonPointerSlash, "/").replace(jsonPointerTilde, "~");
    }
  }
  return tokens;
}

export function safePointerToPath(pointer: string) {
  const decoded = safeDecodeURIComponent(pointer);
  return decoded.startsWith("#/") ? pointerTokens(decoded.slice(1)) : [];
}
