import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as $url from "../../../lib/util/url.js";
import * as isWin from "../../../lib/util/is-windows.js";
import convertPathToPosix from "../../../lib/util/convert-path-to-posix.js";

describe("URL extensions", () => {
  it.each([
    ["/file", ""],
    ["/file.YML", ".yml"],
    ["/file.yml?foo=bar", ".yml"],
    ["/file.yml#section.json", ".yml"],
    ["/file?format=.json", ""],
    ["/file#section.json", ""],
    ["https://example.com/schema", ""],
    ["https://example.com/dir.css/item?style=.css", ""],
    ["dir.with.dots\\file", ""],
  ])("returns the extension of %s", (file, extension) => {
    expect($url.getExtension(file)).toBe(extension);
  });
});

describe("Resolve URL fragments", () => {
  it.each(["aaa.nonexistanturl.com", "relative.invalid"])("preserves explicit URL origins for %s", (host) => {
    const root = `https://${host}/schemas/root.json`;
    expect($url.resolve("/local/", root)).toBe(root);
    expect($url.resolve(root, "../other.json")).toBe(`https://${host}/other.json`);
    expect($url.resolve("/local/", `//${host}/schemas/root.json`)).toBe(root);
    expect($url.resolve("/local/", `  /\t/${host}/schemas/root.json`)).toBe(root);
    expect($url.resolve("/local/", "child.json#/path")).toBe("/local/child.json#/path");
  });

  it("should preserve backslashes in query strings and fragments", () => {
    expect($url.resolve("https://example.com/schema.json", "?value=a\\b#/definitions/a\\b")).to.equal(
      "https://example.com/schema.json?value=a\\b#/definitions/a\\b",
    );
  });

  it("should preserve hash characters inside the fragment", () => {
    expect($url.resolve("https://example.com/schema.json", "#/definitions/a#b#c")).to.equal(
      "https://example.com/schema.json#/definitions/a#b#c",
    );
  });

  it("should preserve literal percent signs without throwing", () => {
    expect($url.resolve("https://example.com/schema.json", "#/properties/rate%")).to.equal(
      "https://example.com/schema.json#/properties/rate%",
    );
  });

  it("should preserve valid escapes alongside literal percent signs", () => {
    expect($url.resolve("https://example.com/schema.json", "#/properties/a%2Fb%")).to.equal(
      "https://example.com/schema.json#/properties/a%2Fb%",
    );
  });

  it("should preserve malformed UTF-8 escapes", () => {
    expect($url.resolve("https://example.com/schema.json", "#/properties/bad%E0%A4%A")).to.equal(
      "https://example.com/schema.json#/properties/bad%E0%A4%A",
    );
  });

  it("should not repeatedly decode escaped fragments", () => {
    const resolved = $url.resolve("https://example.com/schema.json", "#/properties/%2541");
    expect($url.resolve("https://example.com/schema.json", resolved)).to.equal(
      "https://example.com/schema.json#/properties/%2541",
    );
  });
});

describe("Convert pointer fragments to error paths", () => {
  it("should decode URI escapes exactly once before parsing pointer tokens", () => {
    expect($url.safePointerToPath("#%2Fproperties%2F%2541")).toEqual(["properties", "%41"]);
  });

  it("should decode valid escapes alongside literal percent signs", () => {
    expect($url.safePointerToPath("#/properties/a%20b%")).toEqual(["properties", "a b%"]);
  });

  it("should preserve malformed UTF-8 escapes", () => {
    expect($url.safePointerToPath("#/properties/bad%E0%A4%A")).toEqual(["properties", "bad%E0%A4%A"]);
  });
});

if (!process.env.BROWSER) {
  describe("Detect unsafe URLs", () => {
    const unsafeUrls = [
      "http://localhost/schema.json",
      "http://localhost./schema.json",
      "http://127.0.0.1/schema.json",
      "http://0.0.0.0:9099/schema.json",
      "http://0.1.2.3/schema.json",
      "http://10.0.0.1/schema.json",
      "http://100.64.0.0/schema.json",
      "http://100.127.255.255/schema.json",
      "http://172.16.0.1/schema.json",
      "http://192.168.1.1/schema.json",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::]/schema.json",
      "http://[::1]:9099/schema.json",
      "http://[0:0:0:0:0:0:0:1]:9099/schema.json",
      "http://[::ffff:127.0.0.1]:9099/schema.json",
      "http://[::ffff:7f00:1]:9099/schema.json",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://[::ffff:a9fe:a9fe]/latest/meta-data/",
      "https://[64:ff9b::127.0.0.1]/schema.json",
      "https://[64:ff9b::a9fe:a9fe]/schema.json",
      "https://[64:ff9b:1:abcd::1]/schema.json",
      "https://[100::abcd]/schema.json",
      "https://[2002:7f00:1::]/schema.json",
      "https://[2001:0:a00:1::]/schema.json",
      "https://[2001:0:808:808::80ff:fffe]/schema.json",
      "https://[::ffff:0:c0a8:101]/schema.json",
      "http://[fc00::1]/schema.json",
      "http://[fe80::1]/schema.json",
      "http://service.local/schema.json",
    ];

    const safeUrls = [
      "https://example.com/schema.json",
      "https://api.example.com/schema.json",
      "https://8.8.8.8/schema.json",
      "https://100.63.255.255/schema.json",
      "https://100.128.0.0/schema.json",
      "https://[2001:4860:4860::8888]/schema.json",
      "https://[64:ff9b::808:808]/schema.json",
      "https://[2002:808:808::1]/schema.json",
      "https://[::ffff:0:808:808]/schema.json",
    ];

    it.each(unsafeUrls)("should block %s", (unsafeUrl) => {
      expect($url.isUnsafeUrl(unsafeUrl)).to.equal(true);
    });

    it.each(safeUrls)("should allow %s", (safeUrl) => {
      expect($url.isUnsafeUrl(safeUrl)).to.equal(false);
    });
  });
}

describe.skipIf(typeof window !== "undefined")("Windows file paths", () => {
  beforeAll(() => {
    vi.spyOn(isWin, "isWindows").mockReturnValue(true);
  });

  afterAll(() => vi.restoreAllMocks());

  it.each([
    ["Y:\\A\\Random\\Path\\file.json", "Y:/A/Random/Path/file.json"],
    ["C:/A/Random/Path/file.json", "C:/A/Random/Path/file.json"],
  ])("handles absolute path %s", (input, expected) => {
    expect($url.fromFileSystemPath(input)).toBe(expected);
  });

  it("resolves relative paths from the working directory", () => {
    expect($url.fromFileSystemPath("Path\\file.json")).toBe(convertPathToPosix($url.cwd()) + "Path/file.json");
  });

  it("decodes a drive letter and normalizes separators", () => {
    expect($url.toFileSystemPath("file:///c%3A/Folder/a%2Bb.json")).toBe("C:\\Folder\\a+b.json");
  });
});

describe("POSIX file paths", () => {
  beforeAll(() => {
    vi.spyOn(isWin, "isWindows").mockReturnValue(false);
  });

  afterAll(() => vi.restoreAllMocks());

  it.each([
    ["/a/random/Path/file.json", "/a/random/Path/file.json"],
    ["Path/file.json", "Path/file.json"],
    ["defs?1.json", "defs%3F1.json"],
    ["defs#1.json", "defs%231.json"],
    // Literal "%3F" and "?" can identify two different files.
    ["defs%3F1.json", "defs%253F1.json"],
    ["defs%2B1.json", "defs%252B1.json"],
    ["a b%.json", "a%20b%25.json"],
  ])("round-trips %s without double decoding", (name, encoded) => {
    expect($url.fromFileSystemPath(name)).toBe(encoded);
    expect($url.toFileSystemPath(encoded)).toBe(name);
  });

  it.each([
    ["FILE:///a/random/Path/file.json", "/a/random/Path/file.json"],
    ["/defs%3f1.json", "/defs?1.json"],
    ["/defs%3F1.json", "/defs?1.json"],
    ["/a%2Bb%3Bc%3Dd%3Ae.json", "/a+b;c=d:e.json"],
    ["/a%2fb%2Fc.json", "/a%2fb%2Fc.json"],
    ["/a%2B%.json", "/a+%.json"],
  ])("decodes filename characters in %s", (encoded, expected) => {
    expect($url.toFileSystemPath(encoded)).toBe(expected);
  });
});
