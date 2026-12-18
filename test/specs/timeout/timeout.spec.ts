import { describe, expect, it, vi } from "vitest";
import $RefParser from "../../../lib/index.js";
import path from "../../utils/path";
import { TimeoutError } from "../../../lib/util/errors";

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
