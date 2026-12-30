import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, sep } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const fixtures = resolve(root, "test/specs") + sep;

// Serve the exact fixture bytes. The parser chooses a format from the URL.
export async function serveFixtures(port = 0) {
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? "/", "http://localhost");
      const file = resolve(root, "." + decodeURIComponent(pathname));
      if (file.startsWith(fixtures)) {
        response.end(await readFile(file));
        return;
      }
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code !== "ENOENT") {
        response.writeHead(500).end();
        return;
      }
    }
    response.writeHead(404).end();
  });

  server.listen(port, "localhost");
  await once(server, "listening");
  return server;
}

// Standalone BROWSER=true Vitest runs use a fixed port.
export default async function setup() {
  const server = await serveFixtures(Number(process.env.TEST_HTTP_PORT) || 3000);
  return () => {
    server.close();
  };
}
