/// <reference lib="dom" />
import { afterEach, describe, expect, it, vi } from "vitest";
import $RefParser, { HTTPResolver, ResolverError } from "../../lib/index.js";

const isBrowser = typeof window !== "undefined";
describe("HTTP options", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns an empty buffer for a bodyless fetch response with the timeout disabled", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const file = { url: "https://example.com/empty", extension: "", hash: "" };
    const resolver = { ...HTTPResolver, safeUrlResolver: false, timeout: 0 };
    delete resolver.maxContentLength;
    await expect(resolver.read(file)).resolves.toEqual(Buffer.alloc(0));
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeNull();
  });

  it("preserves the HTTP error if discarding an unread body also fails", async () => {
    const cancel = vi.fn().mockRejectedValue(new Error("already disconnected"));
    const response = new Response(new ReadableStream({ cancel }), { status: 503 });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    await expect(
      $RefParser.parse("https://example.com/schema.json", {
        resolve: { http: { safeUrlResolver: false } },
      }),
    ).rejects.toThrow("HTTP ERROR 503");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("reports the URL and reason when fetch rejects with a string", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue("offline");
    const url = "https://example.com/schema.json";
    const parsing = $RefParser.parse(url, { resolve: { http: { safeUrlResolver: false } } });
    await expect(parsing).rejects.toBeInstanceOf(ResolverError);
    await expect(parsing).rejects.toMatchObject({ source: url, message: expect.stringContaining(`${url}: offline`) });
  });

  it.each([
    ["Accept", "application/json"],
    ["My-Custom-Header", "hello, world"],
  ])("passes the %s header to fetch", async (name, value) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ type: "string" }));
    await $RefParser.parse("https://example.com/schema.json", {
      resolve: { http: { safeUrlResolver: false, headers: { [name]: value } } },
    });

    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get(name)).toBe(value);
  });

  describe("http.redirects", () => {
    function mockRedirects(count: number) {
      const fetchMock = vi.spyOn(globalThis, "fetch");
      for (let i = 1; i <= count; i++) {
        fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: `/${i}.json` } }));
      }
      return fetchMock.mockResolvedValue(Response.json({ type: "string" }));
    }

    it.each([
      [5, {}],
      [10, { redirects: 10 }],
    ] as const)("follows %i redirects up to the limit", async (count, options) => {
      const fetchMock = mockRedirects(count);
      const schema = await $RefParser.parse("https://example.com/start.json", {
        resolve: { http: { safeUrlResolver: false, ...options } },
      });

      expect(schema).toEqual({ type: "string" });
      expect(fetchMock).toHaveBeenCalledTimes(count + 1);
      expect(String(fetchMock.mock.calls.at(-1)?.[0])).toBe(`https://example.com/${count}.json`);
    });

    it.each([
      [6, {}],
      [1, { redirects: 0 }],
    ] as const)("stops before following redirect %i over the limit", async (count, options) => {
      const fetchMock = mockRedirects(count);
      await expect(
        $RefParser.parse("https://example.com/start.json", {
          resolve: { http: { safeUrlResolver: false, ...options } },
        }),
      ).rejects.toThrow("Too many redirects");
      expect(fetchMock).toHaveBeenCalledTimes(count);
    });
  });

  describe.skipIf(isBrowser)("http.safeUrlResolver redirects", () => {
    it("should allow unsafe redirect targets when safeUrlResolver is false", async () => {
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(
          new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1/schema.json" },
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ type: "string" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );

      const parser = new $RefParser();
      const schema = await parser.parse("https://example.com/redirect.json", {
        resolve: { http: { safeUrlResolver: false } },
      });

      expect(schema).to.deep.equal({ type: "string" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0]?.[1]?.redirect).to.equal("manual");
      expect(fetchMock.mock.calls[1]?.[1]?.redirect).to.equal("manual");
    });
  });

  describe("http.withCredentials", () => {
    it.each([
      ["by default", {}, "same-origin"],
      ["when disabled", { withCredentials: false }, "same-origin"],
      ["when enabled", { withCredentials: true }, "include"],
    ] as const)("sets fetch credentials %s", async (_case, options, credentials) => {
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(Response.json({ type: "string" }, { headers: { "Access-Control-Allow-Origin": "*" } }));

      const parser = new $RefParser();
      const schema = await parser.parse("https://example.com/schema.json", {
        // Use fetch in Node too, instead of the DNS-pinned HTTP transport.
        resolve: { http: { safeUrlResolver: false, ...options } },
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[1]?.credentials).toBe(credentials);
      expect(schema).toEqual({ type: "string" });
      expect(parser.schema).toBe(schema);
    });
  });
});
