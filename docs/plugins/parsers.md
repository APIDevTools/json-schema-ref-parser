# Custom Parsers

Parsers convert the contents returned by a [resolver](resolvers.md) into JavaScript values.
The [built-in parsers](../../lib/parsers) handle JSON, YAML, text and binary data.
Register another format under [`parse`](../options.md#parse-options).

#### Simple Example

This parser reads a newline-separated list as an array of strings. The example uses an in-memory resolver.

```javascript
import $RefParser from "@apidevtools/json-schema-ref-parser";

const lines = {
  order: 1,
  canParse: ".lines",
  parse(file) {
    return file.data.toString().trim().split(/\r?\n/);
  },
};

const schema = await $RefParser.dereference(
  { enum: { $ref: "mem://schemas/colors.lines" } },
  { resolve: { memory: { canRead: /^mem:/, read: "red\nblue\n" } }, parse: { lines } },
);
console.log(schema.enum); // ["red", "blue"]
```

#### The `order` property

Matching parsers run in ascending order until one succeeds. JSON uses `100`, YAML `200`, text `300`
and binary `400`. Parsers without an order run last. If no parser matches, the library tries all
enabled parsers in order.

#### The `canParse` property

Use a lowercase extension, an array such as `[".txt", ".lines"]`, a regular expression for the full URL,
a boolean, or a synchronous predicate such as `(file) => file.extension === ".lines"`.
The predicate receives a [file info object](file-info-object.md) that includes the resolver's output.

#### The `parse` method

`parse(file, callback, $refs)` can return a value or a promise, or call `callback(null, value)`.
To report a failure, throw, reject the promise or call `callback(error)`.
For an empty result, return a promise resolving to `undefined` or call `callback(null, undefined)`.
A synchronous parser that returns `undefined` without declaring a callback reports a failure.
