import { describe, expect, it, vi } from "vitest";
import $RefParser, { TimeoutError } from "../../../lib/index.js";
import path from "../../utils/path.js";

describe("Timeouts", () => {
  it("should throw error when timeout is reached", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const result = $RefParser.dereference(path.rel("test/specs/timeout/timeout.yaml"), {
        timeoutMs: 10,
        dereference: {
          onDereference() {
            vi.advanceTimersByTime(11);
          },
        },
      });
      await expect(result).rejects.toBeInstanceOf(TimeoutError);
      await expect(result).rejects.toThrow("Dereferencing timeout reached: 10ms");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("operation deadlines", () => {
  it("does not start a fallback resolver after the operation has expired", async () => {
    vi.useFakeTimers();
    try {
      const late = Promise.withResolvers<string>();
      const fallback = vi.fn(() => "{}");
      const run = $RefParser.parse("mem://example/schema.json", {
        timeoutMs: 20,
        resolve: {
          first: { canRead: /^mem:/, order: 1, read: () => late.promise },
          fallback: { canRead: /^mem:/, order: 2, read: fallback },
        },
      });
      const failure = expect(run).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(21);
      await failure;
      late.reject(new Error("Unavailable"));
      await vi.advanceTimersByTimeAsync(1);
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["parse", "resolve", "bundle", "dereference"] as const)(
    "%s stops waiting for a plugin, including with continueOnError enabled",
    async (operation) => {
      vi.useFakeTimers();
      const scheduled = vi.spyOn(globalThis, "setTimeout");
      const cleared = vi.spyOn(globalThis, "clearTimeout");
      try {
        const parser = new $RefParser();
        const pending = Promise.withResolvers<string>();
        const read = vi.fn(() => pending.promise);
        const timeoutMs = 20;
        const result = parser[operation]("mem://example/schema.json", {
          continueOnError: true,
          timeoutMs,
          resolve: { memory: { canRead: /^mem:/, read } },
        });
        const failure = expect(result).rejects.toMatchObject({ name: "TimeoutError", code: "ETIMEOUT" });
        await vi.advanceTimersByTimeAsync(timeoutMs + 1);
        await failure;
        expect(read).toHaveBeenCalledOnce();
        pending.resolve('{"type":"integer"}');
        await vi.advanceTimersByTimeAsync(1);
        expect(parser.schema).toBeNull();
        // A shared browser worker can also have HTTP keep-alive timers.
        // Check the actual deadline handle, even if the timer already fired.
        const deadline = scheduled.mock.calls.findIndex(([, delay]) => delay === timeoutMs);
        expect(deadline).toBeGreaterThanOrEqual(0);
        expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[deadline].value);
      } finally {
        // Remove the spies from Vitest's registry before restoring the real clock.
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    },
  );

  it.each([false, true])("shares the deadline with external reads (matcher %s)", async (matcher) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const read = vi.fn(({ url }: { url: string }) => {
        vi.advanceTimersByTime(6);
        return url.endsWith("root.json") ? '{"child":{"$ref":"item.json"}}' : '{"type":"number"}';
      });
      const options = {
        timeoutMs: 10,
        continueOnError: true,
        resolve: { memory: { canRead: /^mem:/, read } },
        ...(matcher && { resolveExcludedPathMatcher: () => false }),
      };
      await expect($RefParser.resolve("mem://example/root.json", options)).rejects.toBeInstanceOf(TimeoutError);
      expect(read).toHaveBeenCalledTimes(2);
      const refs = await $RefParser.resolve("mem://example/item.json", options);
      vi.advanceTimersByTime(20);
      expect(refs.get("#/type")).toBe("number");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["parse", "resolve", "bundle", "dereference"] as const)(
    "%s includes option setup in the operation deadline",
    async (operation) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const options = {
          get timeoutMs() {
            vi.advanceTimersByTime(11);
            return 10;
          },
        };
        const result = new $RefParser()[operation]({}, options);
        await expect(result).rejects.toBeInstanceOf(TimeoutError);
        await expect(result).rejects.toMatchObject({ code: "ETIMEOUT", message: expect.stringContaining("10ms") });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("counts time spent inside the last bundle callback", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const onBundle = vi.fn(() => {
        vi.advanceTimersByTime(11);
      });
      const run = $RefParser.bundle({ target: {}, ref: { $ref: "#/target" } }, { timeoutMs: 10, bundle: { onBundle } });
      await expect(run).rejects.toBeInstanceOf(TimeoutError);
      expect(onBundle).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks the deadline while registering in-memory resources", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const schema = {
        $id: "https://example.org/root",
        get child() {
          vi.advanceTimersByTime(11);
          return { $id: "nested" };
        },
      };
      await expect($RefParser.parse(schema, { timeoutMs: 10, continueOnError: true })).rejects.toBeInstanceOf(
        TimeoutError,
      );
      await expect($RefParser.parse(schema, { timeoutMs: 0 })).resolves.toBe(schema);
    } finally {
      vi.useRealTimers();
    }
  });
});
