# The $Refs class

[`resolve()`](ref-parser.md#resolveschema-options-callback) returns a registry of loaded documents.
The same registry is available as [`parser.$refs`](ref-parser.md#refs).
Lookups use the documents already loaded by the parser.

### `circular`

This flag starts as `false`. Dereferencing sets it to `true` when it detects a
[circular reference](README.md#circular-refs), including when `dereference.circular` is `"ignore"`.

### `paths([types])`

Return the paths and URLs of the root and all loaded documents. Pass one or more resolver names
as strings or an array to filter the results.

```javascript
const refs = await $RefParser.resolve("my-schema.json");
refs.paths(); // All loaded documents
refs.paths("file"); // Files loaded by the file resolver
refs.paths(["http", "catalog"]); // HTTP and a custom catalog resolver
```

### `values([types])`

Return an object keyed by the paths from [`paths()`](#pathstypes), with the same optional filters.
`refs.toJSON()` returns the unfiltered values.

```javascript
const refs = await $RefParser.resolve("my-schema.json");
const values = refs.values();
for (const path of refs.paths()) {
  console.log(path, values[path]);
}
```

### `exists($ref)`

Return `true` when a path or pointer resolves, even if its value is `null`. A missing path returns `false`.

### `get($ref)`

Return the value at a path or JSON Pointer. A missing path throws by default.
Both `exists` and `get` accept [lookup options](options.md#reference-expansion-limits) as their second argument.

Array elements use zero-based decimal indices such as `0` and `12`. Tokens such as `01`, `-1`, and `length` are valid object keys but invalid array indices. For these tokens on arrays, `exists()` returns `false` and `get()` throws.

```javascript
const refs = await $RefParser.resolve({ values: [null, 42], "a/b": "example" });
refs.exists("#/values/0"); // true
refs.exists("#/values/2"); // false
refs.get("#/values/1"); // 42
refs.get("#/a~1b"); // "example"
```

### `set($ref, value)`

Set a property, creating missing parent objects as needed. Use `-` to append to an existing array.
Other array tokens follow the same index rules as `get()`. Invalid indices throw before modifying the array.

```javascript
const refs = await $RefParser.resolve({ required: [] });
refs.set("#/properties/color/default", "black");
refs.set("#/required/-", "color");
console.log(refs.get("#/required")); // ["color"]
```
