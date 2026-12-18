// @ts-check

import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

const isBrowser = process.env.BROWSER === "true";
const browserBaseUrl = process.env.TEST_HTTP_BASE_URL || "http://localhost:3000/";
export default defineConfig({
  test: {
    environment: isBrowser ? "jsdom" : "node",
    ...(isBrowser ? { environmentOptions: { jsdom: { url: browserBaseUrl } } } : {}),
    dir: "test",
    exclude: ["**/__IGNORED__/**"],
    // Reuse the parser modules and jsdom instance within each worker.
    pool: "threads",
    isolate: false,
    maxWorkers: Math.min(8, availableParallelism()),
    watch: false,
    globalSetup: isBrowser ? ["./test/fixtures/server.ts"] : [],
    testTimeout: 5000,
    globals: true,
    reporters: ["verbose"],
    coverage: { include: ["lib/**/*.ts"], reporter: ["lcov", "html", "text"] },
    snapshotSerializers: ["./test/utils/serializeJson.ts"],
  },
});
