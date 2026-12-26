console.log(`

Setting up vitest in browser env...

`);
import http from "http";
import fs from "fs";
import path from "path";

const root = path.join(import.meta.dirname, "..", "..");
const serverPort = Number(process.env.TEST_HTTP_PORT) || 3000;
const setup = async () => {
  const server = http
    .createServer(function (request, response) {
      const filePath = "." + request.url;

      const extname = path.extname(filePath);
      let contentType = "text/html";
      switch (extname) {
        case ".js":
          contentType = "text/javascript";
          break;
        case ".css":
          contentType = "text/css";
          break;
        case ".json":
          contentType = "application/json";
          break;
        case ".png":
          contentType = "image/png";
          break;
        case ".jpg":
          contentType = "image/jpg";
          break;
        case ".wav":
          contentType = "audio/wav";
          break;
      }

      fs.readFile(path.join(root, filePath), function (error, content) {
        if (error) {
          response.writeHead(error.code === "ENOENT" ? 404 : 500);
          response.end("Sorry, check with the site admin for error: " + error.code + " ..\n");
        } else {
          response.writeHead(200, { "Content-Type": contentType });
          response.end(content, "utf-8");
        }
      });
    })
    .listen(serverPort);

  return () => {
    server.close();
  };
};

export default setup;
