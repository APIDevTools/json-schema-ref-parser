# Custom Resolvers

Resolvers read the contents of a file or URL. The [built-in resolvers](../../lib/resolvers) handle HTTP(S)
and, in Node.js, local files. Register additional sources under [`resolve`](../options.md#resolve-options).

#### Simple Example

This resolver reads JSON from an in-memory catalog. The built-in JSON parser handles the returned string.

```javascript
import $RefParser from "@apidevtools/json-schema-ref-parser";

const catalog = new Map([["mem://schemas/name.json", '{"type":"string"}']]);
const memory = {
  order: 1,
  canRead: /^mem:/,
  read(file) {
    const data = catalog.get(file.url);
    if (data === undefined) {
      throw new Error(`Unknown schema ${file.url}`);
    }
    return data;
  },
};

const schema = await $RefParser.dereference({ name: { $ref: "mem://schemas/name.json" } }, { resolve: { memory } });
console.log(schema.name.type); // "string"
```

#### The `order` property

Matching resolvers run in ascending order until one succeeds. The file resolver uses `100` and HTTP uses `200`.
A resolver without an order runs last among matching resolvers.

#### The `canRead` property

Use a regular expression for the full URL, a lowercase extension such as `".json"`, an array of extensions,
a boolean, or a synchronous predicate such as `(file) => catalog.has(file.url)`.
The predicate receives a [file info object](file-info-object.md). Only matching resolvers run.

#### The `read` method

`read(file, callback, $refs)` receives the same metadata and the current [document registry](../refs.md).
Return a string, buffer or object directly, return a promise, or call `callback(null, data)`.
To report a failure, throw, reject the promise or call `callback(error)`.
Keep format-specific processing in a [parser](parsers.md).
