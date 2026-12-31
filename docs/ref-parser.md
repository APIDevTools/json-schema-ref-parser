# The $RefParser class

`$RefParser` is the package's default export. Its [static and instance methods](README.md#class-methods-vs-instance-methods)
accept a schema object, a boolean schema, a file path or a URL. To give an in-memory schema a base URI, pass
`(path, schema, options)`. Use an empty object for `options` if you want the defaults.

| Method                                               | Result                                            |
| ---------------------------------------------------- | ------------------------------------------------- |
| [`parse`](#parseschema-options-callback)             | A single document with its original pointers      |
| [`resolve`](#resolveschema-options-callback)         | A registry of the root and referenced documents   |
| [`bundle`](#bundleschema-options-callback)           | One document with internal references             |
| [`dereference`](#dereferenceschema-options-callback) | A value with references replaced by their targets |

Each method accepts [options](options.md) and returns a promise. With an [error-first callback](README.md#callbacks-vs-promises),
the callback receives `(error, result)`. For `resolve`, the result is the [`$Refs` registry](refs.md).

### `schema`

An instance starts with `schema` set to `null`. After a successful call it holds the parsed, bundled or dereferenced
value. A root reference can resolve to a scalar.

### `$refs`

The [`$Refs` registry](refs.md) tracks documents loaded during the last operation. Each new operation replaces it.

```javascript
const parser = new $RefParser();
const refs = await parser.resolve("my-schema.json");
console.log(refs === parser.$refs); // true
console.log(parser.schema, refs.paths());
```

### `dereference(schema, [options], [callback])`

Replace references with their values. Repeated references to one object share that object by default.
Set `dereference.cloneReferences` for independent copies of non-circular targets. Set `mutateInputSchema: false`
to preserve the original input. See [circular references](README.md#circular-refs) before serializing the result.

```javascript
const schema = await $RefParser.dereference({
  $defs: { address: { type: "object" } },
  billing: { $ref: "#/$defs/address" },
  shipping: { $ref: "#/$defs/address" },
});
console.log(schema.billing === schema.shipping); // true
```

### `bundle(schema, [options], [callback])`

Embed external resources and rewrite references to point inside the resulting document.
Recursive references remain pointers, so bundling a JSON document keeps it serializable.

When bundling schema resources, the parser can rewrite a relative identifier to keep it distinct after the file moves. For example, two files named `left/index.json` and `right/index.json` can each declare `$id: "index.json"`. The bundle keeps the directory in each identifier so references inside those files continue to select the correct resource.

```javascript
const bundled = await $RefParser.bundle("my-schema.yaml");
console.log(JSON.stringify(bundled));
```

#### Reopen a recursive bundle offline

This example uses an in-memory resolver for a linked list. The description belongs to the head alone.
After serialization, the rest of the list still points to a single recursive node.

```javascript
import $RefParser from "@apidevtools/json-schema-ref-parser";

const bundle = await $RefParser.bundle(
  { head: { $ref: "mem://schemas/node.json", description: "First node" } },
  {
    resolve: {
      memory: {
        canRead: /^mem:/,
        read: { properties: { next: { $ref: "#" } } },
      },
    },
  },
);

const { head } = await $RefParser.dereference(
  "https://offline.example/bundle.json",
  JSON.parse(JSON.stringify(bundle)),
  {
    resolve: { file: false, http: false },
  },
);
const next = head.properties.next;
console.log(head.description); // First node
console.log(next.description); // undefined
console.log(next.properties.next === next); // true
```

### `parse(schema, [options], [callback])`

Read one schema without following its references. Relative paths start at `process.cwd()` in Node.js or the
current page URL in a browser. Use a [custom parser](plugins/parsers.md) to support other formats.

```javascript
const schema = await $RefParser.parse("my-schema.yaml");
console.log(schema.definitions.person.$ref);
```

### `resolve(schema, [options], [callback])`

Load referenced documents while leaving the pointers intact. Use the resulting [`$Refs` object](refs.md)
to inspect and update values. You can also supply [custom resolvers](plugins/resolvers.md).

In schemas declaring draft-04, draft-06, or draft-07, an `id` (draft-04) or `$id` (draft-06 and draft-07) next to a nested `$ref` does not change its base URI. In draft 2019-09 and 2020-12, a sibling `$id` sets the base URI. For compatibility, the parser honors the document's root identifier in all these drafts.

```javascript
const refs = await $RefParser.resolve("my-schema.yaml");
console.log(refs.paths());
const name = refs.get("schemas/person.json#/properties/name");
refs.set("schemas/person.json#/properties/favoriteColor/default", "black");
```
