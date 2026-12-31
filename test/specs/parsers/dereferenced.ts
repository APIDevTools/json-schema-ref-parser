import { readFileSync } from "node:fs";
import { join } from "node:path";

const definitions = {
  markdown: "Hello\nWorld:\n",

  html: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <h1>Hello World:</h1>
  </body>
</html>
`,

  css: "html {\n  color: #888;\n  font-family: sans-serif;\n  height: 100%;\n  width: 100%;\n}\n",

  binary: readFileSync(join(import.meta.dirname, "files/binary.png")),
  unknown: "This is an : unknown : file type",
  empty: undefined,
};

const value = "The quick brown fox jumped over the lazy dog";
export default {
  defaultParsers: { definitions },
  staticParser: {
    definitions: { markdown: value, html: value, css: value, binary: value, unknown: value, empty: value },
  },
  customParser: { definitions: { ...definitions, unknown: "epyt elif : nwonknu : na si sihT" } },
  binaryParser: {
    definitions: {
      markdown: Buffer.from(definitions.markdown),
      html: Buffer.from(definitions.html),
      css: Buffer.from(definitions.css),
      binary: definitions.binary,
      unknown: Buffer.from(definitions.unknown),
      empty: Buffer.alloc(0),
    },
  },
};
