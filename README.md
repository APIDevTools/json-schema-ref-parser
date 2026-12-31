# JSON Schema $Ref Parser

[![npm version](https://img.shields.io/npm/v/@apidevtools/json-schema-ref-parser.svg)](https://www.npmjs.com/package/@apidevtools/json-schema-ref-parser)
[![Build status](https://github.com/APIDevTools/json-schema-ref-parser/actions/workflows/CI-CD.yaml/badge.svg?branch=main)](https://github.com/APIDevTools/json-schema-ref-parser/actions/workflows/CI-CD.yaml)
[![Test coverage](https://coveralls.io/repos/github/APIDevTools/json-schema-ref-parser/badge.svg?branch=main)](https://coveralls.io/github/APIDevTools/json-schema-ref-parser?branch=main)
[![License](https://img.shields.io/npm/l/@apidevtools/json-schema-ref-parser.svg)](LICENSE)

Resolve `$ref` pointers across JSON and YAML schemas in Node.js and the [browser](#browser-support).
Use `dereference()` to access referenced values directly or `bundle()` to combine files into one schema.

## Installation

Use Node.js 22.19.0 or later.

```sh
npm install @apidevtools/json-schema-ref-parser
```

Alternatively, run `pnpm add @apidevtools/json-schema-ref-parser` or `bun add @apidevtools/json-schema-ref-parser`.

## Quick start

Save this as `example.mjs` and run `node example.mjs`.

```js
import $RefParser from "@apidevtools/json-schema-ref-parser";

const person = {
  type: "object",
  $defs: { name: { type: "string", minLength: 1 } },
  properties: {
    firstName: { $ref: "#/$defs/name" },
    lastName: { $ref: "#/$defs/name" },
  },
};

const schema = await $RefParser.dereference(person, { mutateInputSchema: false });
const { firstName, lastName } = schema.properties;

console.log(firstName.minLength); // 1
console.log(firstName === lastName); // true
console.log(person.properties.firstName.$ref); // "#/$defs/name"
```

`dereference()` and `bundle()` can modify the input object by default. Here, `mutateInputSchema: false` keeps
`person` intact. In the result, `firstName` and `lastName` share the same object. To give each non-circular
reference its own copy, set [`dereference.cloneReferences`][dereference-options] to `true`.

## Choose a method

Each method accepts a schema object, a boolean schema, an HTTP(S) URL, or a local file path in Node.js.

| Method                         | What it does                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| [`parse()`][parse]             | Reads one document without following references.                                   |
| [`resolve()`][resolve]         | Returns a [`$Refs` registry][refs] of loaded documents without replacing pointers. |
| [`bundle()`][bundle]           | Combines documents into one schema with internal references.                       |
| [`dereference()`][dereference] | Replaces `$ref` pointers with their target values.                                 |

The [API guide][api] covers promises, callbacks, and parser instances. Use [options][options] to register
[custom parsers][parsers] for other formats or [custom resolvers][resolvers] for other data sources.

## Bundle JSON and YAML files

Save this schema as `person.yaml`. A manager is also a person, so `manager` points back to the root schema (`#`).

```yaml
type: object
properties:
  name:
    $ref: ./name.json
  manager:
    $ref: "#"
```

Put the name definition in `name.json` alongside `person.yaml`.

```json
{ "type": "string", "minLength": 1 }
```

In the same directory, save this as `bundle.mjs` and run `node bundle.mjs > person.json`.

```js
import $RefParser from "@apidevtools/json-schema-ref-parser";

const bundled = await $RefParser.bundle("person.yaml");
console.log(JSON.stringify(bundled, null, 2));
```

The bundle embeds the name definition and keeps `manager` as `{ "$ref": "#" }`. Dereferencing the same schema
would create a [circular reference][circular] that `JSON.stringify()` cannot serialize.

## Untrusted schemas

In Node.js, references in a schema object can trigger file reads and HTTP requests by default.
For [untrusted input][untrusted], pass the parsed object and restrict external access.

- Pass `{ resolve: { external: false } }` to follow only internal pointers and leave external `$ref` values intact.
- Pass `{ resolve: { file: false } }` to disable the built-in file resolver while allowing HTTP(S) requests.

If you pass a path or URL, the parser still reads the root document even when `resolve.external` is `false`.
See [operation limits][limits] for timeouts and caps on the number and combined size of external documents.

## Browser support

Use a bundler that honors the package's `browser` field. Schema objects with only internal references work without
a `Buffer` polyfill. The built-in HTTP resolver needs `Buffer` to load a root schema or a reference from a URL.

### Webpack 5

For HTTP support, run `npm install buffer` and add the following plugin to `webpack.config.cjs`.

```js
const webpack = require("webpack");

module.exports = {
  plugins: [new webpack.ProvidePlugin({ Buffer: ["buffer", "Buffer"] })],
};
```

## Contributing

[Open an issue](https://github.com/APIDevTools/json-schema-ref-parser/issues) or
[submit a pull request](https://github.com/APIDevTools/json-schema-ref-parser/pulls).
Please [report suspected security vulnerabilities privately](SECURITY.md).

### Building and testing

```sh
git clone https://github.com/APIDevTools/json-schema-ref-parser.git
cd json-schema-ref-parser
pnpm install
pnpm build
pnpm lint
pnpm typecheck
pnpm test:node
pnpm test:browser
```

## License

[MIT](LICENSE) · Maintained by [JonLuca De Caro](https://jonlu.ca)

[api]: https://apidevtools.com/json-schema-ref-parser/docs/
[parse]: https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#parseschema-options-callback
[resolve]: https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#resolveschema-options-callback
[refs]: https://apidevtools.com/json-schema-ref-parser/docs/refs.html
[bundle]: https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#bundleschema-options-callback
[dereference]: https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#dereferenceschema-options-callback
[options]: https://apidevtools.com/json-schema-ref-parser/docs/options.html
[dereference-options]: https://apidevtools.com/json-schema-ref-parser/docs/options.html#dereference-options
[parsers]: https://apidevtools.com/json-schema-ref-parser/docs/plugins/parsers.html
[resolvers]: https://apidevtools.com/json-schema-ref-parser/docs/plugins/resolvers.html
[circular]: https://apidevtools.com/json-schema-ref-parser/docs/#circular-refs
[untrusted]: https://apidevtools.com/json-schema-ref-parser/docs/options.html#untrusted-input
[limits]: https://apidevtools.com/json-schema-ref-parser/docs/options.html#operation-limits
