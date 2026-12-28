# Options

All [`$RefParser`](ref-parser.md) methods accept an optional `options` parameter, which you can use to customize how the JSON Schema is parsed, resolved, dereferenced, etc.

If you pass an options parameter, you _don't_ need to specify _every_ option. Any options you don't specify will use their default values.

## Example

```javascript
$RefParser.dereference("my-schema.yaml", {
  continueOnError: true, // Don't throw on the first error
  parse: {
    json: false, // Disable the JSON parser
    yaml: {
      allowEmpty: false, // Don't allow empty YAML files
    },
    text: {
      canParse: [".txt", ".html"], // Parse .txt and .html files as plain text (strings)
      encoding: "utf16", // Use UTF-16 encoding
    },
  },
  resolve: {
    file: false, // Don't resolve local file references
    http: {
      timeout: 2000, // 2 second timeout
      withCredentials: true, // Include auth credentials when resolving HTTP references
    },
  },
  resolveExcludedPathMatcher: (
    path,
    value, // Don't fetch literal $ref values under any 'example' key
  ) => path.includes("/example/") && value !== null && typeof value === "object" && "$ref" in value,
  dereference: {
    circular: false, // Don't allow circular $refs
    excludedPathMatcher: (
      path, // Skip dereferencing content under any 'example' key
    ) => path.includes("/example/"),
    onCircular: (
      path, // Callback invoked during circular $ref detection
    ) => console.log(path),
    onDereference: (
      path,
      value, // Callback invoked during dereferencing
    ) => console.log(path, value),
  },
});
```

## Operation limits

Set these options at the top level, alongside `resolve` and `dereference`. Each parser call starts with fresh limits. A call to `bundle()` or `dereference()` shares them with its parsing and resolution phases.

- `maxExternalDocuments` defaults to 256. It limits the number of external documents requested. The root document, cached fragments and known resource aliases do not count. Distinct query strings can return different documents and count separately. Up to eight external documents load concurrently.
- `maxExternalBytes` defaults to 100 MiB. It limits the total text and binary data returned by external resolvers before parsing. Strings count as two bytes per UTF-16 code unit. For resolvers that return objects, the parser counts enumerable own keys, string data properties and binary buffers once per object graph. The HTTP resolver's `maxContentLength` still limits each response individually.
- `timeoutMs` sets a deadline in milliseconds for the whole call. It defaults to disabled. The parser stops waiting for asynchronous plugins at the deadline and checks elapsed time during traversal. A synchronous callback must return before the parser can check the time again. A plugin that has already started may continue its own work after the parser stops waiting.

Exceeding a size or work limit throws a `RangeError`. A timeout throws a `TimeoutError` with code `ETIMEOUT`. These errors stop processing even with `continueOnError: true`.

The parser also limits the combined length of expanded schema identifiers to 5,000,000 characters per call. Relative identifiers count at their full resolved length. Shared objects visited under different base URIs have a separate limit of 5,000,000 characters for their additional paths and bases per traversal.

## `parse` Options

The `parse` options determine how different types of files will be parsed.

JSON Schema $Ref Parser comes with built-in JSON, YAML, plain-text, and binary parsers, any of which you can configure or disable. You can also add [your own custom parsers](plugins/parsers.md) if you want.

| Option(s)                                                                 | Type                                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| :------------------------------------------------------------------------ | :------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json`<br>`yaml`<br>`text`<br>`binary`                                    | `object` `boolean`                                 | These are the built-in parsers. In addition, you can add [your own custom parsers](plugins/parsers.md)<br><br>To disable a parser, just set it to `false`.                                                                                                                                                                                                                                                                                                                                                   |
| `json.order` `yaml.order` `text.order` `binary.order`                     | `number`                                           | Parsers run in a specific order, relative to other parsers. For example, a parser with `order: 5` will run _before_ a parser with `order: 10`. If a parser is unable to successfully parse a file, then the next parser is tried, until one succeeds or they all fail.<br><br>You can change the order in which parsers run, which is useful if you know that most of your referenced files will be a certain type, or if you add [your own custom parser](plugins/parsers.md) that you want to run _first_. |
| `json.allowEmpty` `yaml.allowEmpty` `text.allowEmpty` `binary.allowEmpty` | `boolean`                                          | All of the built-in parsers allow empty files by default. The JSON and YAML parsers will parse empty files as `undefined`. The text parser will parse empty files as an empty string. The binary parser will parse empty files as an empty byte array.<br><br>You can set `allowEmpty: false` on any parser, which will cause an error to be thrown if a file empty.                                                                                                                                         |
| `json.canParse` `yaml.canParse` `text.canParse` `binary.canParse`         | `boolean`, `RegExp`, `string`, `array`, `function` | Determines which parsers will be used for which files.<br><br>A regular expression can be used to match files by their full path. A string (or array of strings) can be used to match files by their file extension. Or a function can be used to perform more complex matching logic. See the [custom parser](plugins/parsers.md) docs for details.                                                                                                                                                         |
| `text.encoding`                                                           | `string`                                           | The encoding to use when parsing text-based files. The default is "utf8".                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## `resolve` Options

The `resolve` options control how JSON Schema $Ref Parser will resolve file paths and URLs, and how those files will be read/downloaded.

JSON Schema $Ref Parser comes with built-in support for HTTP and HTTPS, as well as support for local files (when running in Node.js). You can configure or disable either of these built-in resolvers. You can also add [your own custom resolvers](plugins/resolvers.md) if you want.

| Option(s)                     | Type                                               | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| :---------------------------- | :------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `external`                    | `boolean`                                          | Determines whether external $ref pointers will be resolved. If this option is disabled, then external $ref pointers will simply be ignored.                                                                                                                                                                                                                                                                                                                                                                                     |
| `file`<br>`http`              | `object` `boolean`                                 | These are the built-in resolvers. In addition, you can add [your own custom resolvers](plugins/resolvers.md)<br><br>To disable a resolver, just set it to `false`.                                                                                                                                                                                                                                                                                                                                                              |
| `file.order` `http.order`     | `number`                                           | Resolvers run in a specific order, relative to other resolvers. For example, a resolver with `order: 5` will run _before_ a resolver with `order: 10`. If a resolver is unable to successfully resolve a path, then the next resolver is tried, until one succeeds or they all fail.<br><br>You can change the order in which resolvers run, which is useful if you know that most of your file references will be a certain type, or if you add [your own custom resolver](plugins/resolvers.md) that you want to run _first_. |
| `file.canRead` `http.canRead` | `boolean`, `RegExp`, `string`, `array`, `function` | Determines which resolvers will be used for which files.<br><br>A regular expression can be used to match files by their full path. A string (or array of strings) can be used to match files by their file extension. Or a function can be used to perform more complex matching logic. See the [custom resolver](plugins/resolvers.md) docs for details.                                                                                                                                                                      |
| `http.headers`                | `object`                                           | You can specify any HTTP headers that should be sent when downloading files. For example, some servers may require you to set the `Accept` or `Referrer` header.                                                                                                                                                                                                                                                                                                                                                                |
| `http.timeout`                | `number`                                           | The amount of time (in milliseconds) to wait for a response from the server when downloading files. The default is 60 seconds.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `http.redirects`              | `number`                                           | The maximum number of HTTP redirects to follow per file. The default is 5. To disable automatic following of redirects, set this to zero.                                                                                                                                                                                                                                                                                                                                                                                       |
| `http.withCredentials`        | `boolean`                                          | Set this to `true` if you're downloading files from a CORS-enabled server that requires authentication                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `http.maxContentLength`       | `number`                                           | The maximum size (in bytes) of a downloaded file, including its decompressed contents. With `safeUrlResolver` enabled in Node.js, the encoded body and each intermediate decoding stage are also limited. Larger responses are rejected. The default is 50 MiB.                                                                                                                                                                                                                                                                 |

In Node.js, a schema loaded from an HTTP(S) URL cannot reference a local file, even when another schema has already loaded the file. This also applies to a schema object supplied with an HTTP(S) retrieval URL. A canonical `$id` changes the base for resolving references. The retrieval URL determines whether the document is remote. Resources embedded in a remote document can still refer to each other by canonical ID.

The HTTP resolver copies incoming chunks into a buffer that grows up to `http.maxContentLength`. The Node.js HTTP resolver supports gzip, deflate, Brotli, and Zstandard responses, with at most five compression layers. It requests `gzip, deflate, br` by default and preserves a custom `Accept-Encoding` header. Download timeouts remain active through decompression.

`resolveExcludedPathMatcher(path, value)` is a top-level option that stops resolution and fetching for a root-relative occurrence and all of its descendants. It is separate from the `resolve` map because every key in that map can be a custom resolver plugin. A reference and its resolved effective value can both be evaluated at the same root-relative path; extended-reference values are merged before their descendants are inspected. Internal alias traversal uses `dereference.maxDepth` as its safety limit.

Loaded external documents are also inventoried in full, including data outside a selected fragment. During this additional pass, the matcher receives paths relative to each external document's root, such as `#/example`. Exclusions from the root-relative traversal remain in effect. For example, when `#/use` references `external.json#/schema`, an unselected sibling named `example` is checked at `#/example`; a matcher such as `path => path.endsWith("/example")` excludes examples in both passes. A matcher that always returns `false` preserves full-document reference discovery.

Resolution, bundling, and dereferencing are stage-local. Configure each stage's matcher when the same literal value should remain untouched throughout a compound operation.

### Canonical schema IDs

By default, a document loaded over HTTP(S) can share an HTTP(S) `$id` with other documents when its scheme, host, and effective port match the retrieval URL. An ID from another origin still works inside the declaring document. References to that URL from other documents resolve independently. Passing an object without a retrieval URL keeps its embedded IDs available even in a browser.

If a trusted catalog publishes a schema under an ID on another origin, use the top-level `trustedSchemaIds` option to share that ID once the catalog has loaded. Map each absolute, fragment-free ID to the exact URL of the document that declares it. For example, this lets other documents use an address schema embedded in a catalog hosted on a CDN.

```javascript
await $RefParser.dereference("https://cdn.example/catalog.json", {
  trustedSchemaIds: {
    "https://schemas.example/address": "https://cdn.example/catalog.json",
  },
});
```

Only configure pairs you trust. This option does not load a catalog, change access to local files or replace a document already loaded from its own URL.

When bundling would give two resources the same ID, the parser rewrites references to the document-local resource as pointers and removes its conflicting ID. A conflicting ID on the bundle root is replaced with the root's retrieval URL.

## `dereference` Options

The `dereference` options control how JSON Schema $Ref Parser will dereference `$ref` pointers within the JSON schema.

| Option(s)             | Type                                                                   | Description                                                                                                                                                                                                                                                                                                                                                                                     |
| :-------------------- | :--------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `circular`            | `boolean` or `"ignore"`                                                | Determines whether [circular `$ref` pointers](README.md#circular-refs) are handled.<br><br>If set to `false`, then a `ReferenceError` will be thrown if the schema contains any circular references.<br><br> If set to `"ignore"`, then circular references will simply be ignored. No error will be thrown, but the [`$Refs.circular`](refs.md#circular) property will still be set to `true`. |
| `excludedPathMatcher` | `(string, unknown?) => boolean`                                        | A function, called with each root-relative path and its current value, which can return true to stop this path and all subpaths from being dereferenced further. This is useful in schemas where some subpaths contain literal `$ref` keys that should not be dereferenced.                                                                                                                     |
| `onCircular`          | `(string) => void`                                                     | A function, called immediately after detecting a circular `$ref` with the circular `$ref` in question.                                                                                                                                                                                                                                                                                          |
| `onDereference`       | `(string, JSONSchemaObjectType, JSONSchemaObjectType, string) => void` | A function, called immediately after dereferencing, with: the resolved JSON Schema value, the `$ref` being dereferenced, the object holding the dereferenced prop, the dereferenced prop name.                                                                                                                                                                                                  |
| `preservedProperties` | `string[]`                                                             | An array of properties to preserve when dereferencing a `$ref` schema. Useful if you want to enforce non-standard dereferencing behavior like present in the OpenAPI 3.1 specification where `description` and `summary` properties are preserved when alongside a `$ref` pointer.                                                                                                              |

### Reference expansion limits

Set these options under `dereference`. Exceeding a limit throws a `RangeError`.

- `maxDepth` defaults to 500. It limits nested traversal during dereferencing and reference chains during both dereferencing and bundling. Reusing an already resolved chain still counts its original hops.
- `maxMergedProperties` defaults to 1,000,000. It counts properties copied by sibling merges, including merges made while matching exclusions or bundling recursive targets.
- `maxReferenceSteps` defaults to 1,000,000. It limits repeated work when the result depends on the current path. Resolving a reference costs one step per full 256 characters in the base URI, including cache hits. A pointer lookup gets an allowance of 50 reference hops or pointer tokens before each additional hop or token costs ten steps. Nested lookups share that allowance. Long paths, property name scans, repeated visits to shared objects and repeated merges also count. Standalone `$refs.get()`, `$refs.exists()` and `$refs.set()` calls each get a fresh limit. Pass options directly to `get()` or `exists()` to customize it, as in `$refs.get(path, { dereference: { maxReferenceSteps: 50000 } })`.
- `maxClonedProperties` defaults to 1,000,000. It applies when `cloneReferences: true` requests independent copies of reference targets. A shared object counts once within each copy. The total resets on the next dereference call.
- `maxClonedBytes` defaults to 64 MiB. With `cloneReferences: true`, this limits the total size of the keys, strings and binary data to copy. Each clone counts two bytes per UTF-16 code unit and the full backing buffer of each typed array. Multiple views of the same buffer count once per clone.
