import { describe, expect, it } from "vitest";
import { parseIPv4Address, parseIPv6Address } from "../../../lib/util/ip-address.js";

describe("IP address syntax", () => {
  it("parses four decimal octets including the endpoints", () => {
    expect(parseIPv4Address("0.12.34.255")).toEqual([0, 12, 34, 255]);
  });

  it.each(["192.0.2", "192.0.2.1.1", "192..2.1", "192.0.2.256", "192.0.2.-1", "192.0.2.1x"])(
    "rejects invalid IPv4 octets in %s",
    (address) => expect(parseIPv4Address(address)).toBeUndefined(),
  );

  it.each([
    ["::", [0, 0, 0, 0, 0, 0, 0, 0]],
    ["2001:DB8::", [0x2001, 0xdb8, 0, 0, 0, 0, 0, 0]],
    ["2001:db8:1:2:3:4::6", [0x2001, 0xdb8, 1, 2, 3, 4, 0, 6]],
    ["2001:0db8:0000:0:1:2:3:ffff", [0x2001, 0xdb8, 0, 0, 1, 2, 3, 65535]],
    ["::ffff:192.0.2.1", [0, 0, 0, 0, 0, 0xffff, 0xc000, 0x0201]],
    ["2001:db8:1:2:3:4:192.0.2.255", [0x2001, 0xdb8, 1, 2, 3, 4, 0xc000, 0x02ff]],
  ] as const)("expands %s to eight groups", (address, expected) => {
    expect(parseIPv6Address(address)).toEqual(expected);
  });

  it.each([
    "192.0.2.1",
    "::ffff:192.0.2.256",
    "2001::db8::1",
    "2001:db8:::1",
    "1:2:3:4:5:6:7",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3:4:5:6:7:8::",
    "10000::",
    "::12xy",
  ])("rejects malformed or incomplete IPv6 address %s", (address) => {
    expect(parseIPv6Address(address)).toBeUndefined();
  });
});
