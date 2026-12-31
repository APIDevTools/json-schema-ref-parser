export type IPv4Address = [number, number, number, number];
export type IPv6Address = [number, number, number, number, number, number, number, number];

/** Parse the decimal octets returned by DNS or a normalized URL. */
export function parseIPv4Address(ip: string): IPv4Address | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) {
    return undefined;
  }
  const octets = parts.map(Number);
  return octets.some((value) => value > 255) ? undefined : (octets as IPv4Address);
}

/** Expand a compressed IPv6 address, including a possible dotted IPv4 tail. */
export function parseIPv6Address(ip: string): IPv6Address | undefined {
  const lastSeparator = ip.lastIndexOf(":");
  if (lastSeparator < 0) {
    return undefined;
  }

  const last = ip.slice(lastSeparator + 1);
  if (last.includes(".")) {
    const ipv4 = parseIPv4Address(last);
    if (!ipv4) {
      return undefined;
    }
    const [a, b, c, d] = ipv4;
    ip = ip.slice(0, lastSeparator + 1) + (a * 256 + b).toString(16) + ":" + (c * 256 + d).toString(16);
  }

  const gap = ip.indexOf("::");
  const head = parseGroups(gap < 0 ? ip : ip.slice(0, gap));
  const tail = gap < 0 ? [] : parseGroups(ip.slice(gap + 2));
  if (!head || !tail) {
    return undefined;
  }
  // An uncompressed address needs exactly eight groups. A "::" must
  // represent at least one group, and any second gap fails parseGroups.
  const missing = 8 - head.length - tail.length;
  if (gap < 0) {
    return missing === 0 ? (head as IPv6Address) : undefined;
  }
  if (missing < 1) {
    return undefined;
  }
  return [...head, ...Array<number>(missing).fill(0), ...tail] as IPv6Address;
}

function parseGroups(text: string): number[] | undefined {
  if (!text) {
    return [];
  }
  const groups = text.split(":");
  if (groups.some((group) => !/^[\da-f]{1,4}$/i.test(group))) {
    return undefined;
  }
  return groups.map((group) => Number.parseInt(group, 16));
}
