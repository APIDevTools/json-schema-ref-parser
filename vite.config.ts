import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

const isBrowser = process.env.BROWSER === "true";
const browserBaseUrl = process.env.TEST_HTTP_BASE_URL ?? `http://localhost:${process.env.TEST_HTTP_PORT || 3000}/`;

export default defineConfig({
  test: {
    environment: isBrowser ? "jsdom" : "node",
    ...(isBrowser ? { environmentOptions: { jsdom: { url: browserBaseUrl } } } : {}),
    globalSetup: isBrowser && !process.env.TEST_HTTP_BASE_URL ? ["./test/fixtures/server.ts"] : [],
    dir: "test",
    expect: { requireAssertions: true },
    // Reuse the parser modules and jsdom instance within each worker.
    pool: "threads",
    isolate: false,
    maxWorkers: Math.min(8, availableParallelism()),
    watch: false,
    coverage: { include: ["lib/**/*.ts"], reporter: ["lcov", "html", "text"] },
  },
});
