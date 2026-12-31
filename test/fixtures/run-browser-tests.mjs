import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { serveFixtures } from "./server.ts";

const vitest = fileURLToPath(new URL("vitest.mjs", import.meta.resolve("vitest/package.json")));
const server = await serveFixtures();
try {
  const child = spawn(process.execPath, [vitest, "--coverage", ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, BROWSER: "true", TEST_HTTP_BASE_URL: `http://localhost:${server.address().port}/` },
  });
  const [code, signal] = await once(child, "exit");
  if (signal) {
    process.kill(process.pid, signal);
  }
  process.exitCode = code ?? 1;
} finally {
  server.close();
}
