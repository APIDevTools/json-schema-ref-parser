# JSON Schema $Ref Parser

#### Parse, Resolve, and Dereference JSON Schema $ref pointers

[![Build Status](https://github.com/APIDevTools/json-schema-ref-parser/actions/workflows/CI-CD.yaml/badge.svg?branch=main)](https://github.com/APIDevTools/json-schema-ref-parser/actions/workflows/CI-CD.yaml)
[![Coverage Status](https://coveralls.io/repos/github/APIDevTools/json-schema-ref-parser/badge.svg?branch=main)](https://coveralls.io/github/APIDevTools/json-schema-ref-parser?branch=main)

[![npm](https://img.shields.io/npm/v/@apidevtools/json-schema-ref-parser.svg)](https://www.npmjs.com/package/@apidevtools/json-schema-ref-parser)
[![License](https://img.shields.io/npm/l/@apidevtools/json-schema-ref-parser.svg)](LICENSE)

## Installation

Use Node.js 22.19.0 or later. Install the package with your preferred package manager.

```bash
npm install @apidevtools/json-schema-ref-parser
pnpm add @apidevtools/json-schema-ref-parser
bun add @apidevtools/json-schema-ref-parser
```

## Using references

A schema can mix internal JSON Pointers with references to JSON and YAML files or URLs.

```json
{
  "definitions": {
    "person": {
      "$ref": "schemas/people/Bruce-Wayne.json"
    },
    "place": {
      "$ref": "schemas/places.yaml#/definitions/Gotham-City"
    },
    "thing": {
      "$ref": "http://wayne-enterprises.com/things/batmobile"
    },
    "color": {
      "$ref": "#/definitions/thing/properties/colors/black-as-the-night"
    }
  }
}
```

## Features

- Supports `$ref` pointers to external files and URLs, as well
  as [custom sources](https://apidevtools.com/json-schema-ref-parser/docs/plugins/resolvers.html) such as databases
- Can [bundle](https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#bundleschema-options-callback) multiple
  files into a single schema that only has _internal_ `$ref` pointers
- Can [dereference](https://apidevtools.com/json-schema-ref-parser/docs/ref-parser.html#dereferenceschema-options-callback)
  your schema, producing a plain-old JavaScript object that's easy to work with
- Supports [circular references](https://apidevtools.com/json-schema-ref-parser/docs/#circular-refs), nested references,
  back-references, and cross-references between files
- Shares object identity for repeated references by default. Set `dereference.cloneReferences` to request independent copies.

## Example

`dereference()` can modify its input. Pass `mutateInputSchema: false` to keep the original pointers.

```javascript
import $RefParser from "@apidevtools/json-schema-ref-parser";

const mySchema = {
  $defs: { name: { type: "string" } },
  properties: { firstName: { $ref: "#/$defs/name" } },
};
const schema = await $RefParser.dereference(mySchema, { mutateInputSchema: false });
console.log(schema.properties.firstName.type); // "string"
console.log(mySchema.properties.firstName.$ref); // "#/$defs/name"
```

For more detailed examples, please see the [API Documentation](https://apidevtools.com/json-schema-ref-parser/docs/)

## Untrusted schemas

In Node.js, a schema passed as an object can reference local files by default. If you only need internal pointers,
pass the parsed object and disable external resolution. This leaves external `$ref` values intact and prevents file
and network reads for those references.

```javascript
await $RefParser.dereference(mySchema, { resolve: { external: false } });
```

If you need HTTP references, set `resolve.file` to `false` to disable the built-in file resolver.
See the [resolver options](https://apidevtools.com/json-schema-ref-parser/docs/options.html#resolve-options).

## Browser support

Use a browser bundler with the package's `browser` field enabled. Schemas supplied as objects with only
internal references work without a `Buffer` polyfill. The built-in HTTP resolver needs `Buffer` to load a
root schema or an external reference from a URL.

#### Webpack 5

For HTTP support, install `buffer` and add this plugin to your Webpack configuration.

```js
const webpack = require("webpack");

module.exports = {
  plugins: [new webpack.ProvidePlugin({ Buffer: ["buffer", "Buffer"] })],
};
```

## API Documentation

See the [API guide](https://apidevtools.com/json-schema-ref-parser/docs/) for methods, options and custom plugins.

## Contributing

Please [report suspected security vulnerabilities privately](SECURITY.md).

[Open an issue](https://github.com/APIDevTools/json-schema-ref-parser/issues) or
[submit a pull request](https://github.com/APIDevTools/json-schema-ref-parser/pulls).

#### Building and testing

```bash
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

JSON Schema $Ref Parser is 100% free and open-source, under the [MIT license](LICENSE). Use it however you want.

## Maintainer

[JonLuca De Caro](https://jonlu.ca)
