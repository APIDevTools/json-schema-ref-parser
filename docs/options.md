# Options

Every [`$RefParser` method](ref-parser.md) accepts an options object. Omitted options keep their defaults.
Set `mutateInputSchema: false` to work on a structured clone of an input object. Set `continueOnError: true`
to collect recoverable errors in a `JSONParserErrorGroup` during resolution, bundling or dereferencing.

## Example

```javascript
await $RefParser.dereference(mySchema, {
  continueOnError: true,
  parse: {
    json: false,
    yaml: { allowEmpty: false },
    text: { canParse: [".txt", ".html"], encoding: "utf16le" },
  },
  resolve: { file: false, http: { timeout: 2000, withCredentials: true } },
  resolveExcludedPathMatcher: (path) => path.endsWith("/example"),
  dereference: {
    circular: false,
    excludedPathMatcher: (path) => path.endsWith("/example"),
    onCircular: (path) => console.log(path),
    onDereference: (ref, value) => console.log(ref, value),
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

Set `json`, `yaml`, `text` or `binary` to `false` to disable a built-in parser.
Use an object to override its settings, or register a [custom parser](plugins/parsers.md).

| Option          | Default         | Behavior                                                                                        |
| --------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| `order`         | Parser-specific | Lower numbers run first.                                                                        |
| `canParse`      | Parser-specific | Match an extension, list of extensions, URL pattern, boolean or predicate.                      |
| `allowEmpty`    | `true`          | Set to `false` to reject empty results. Empty JSON and YAML files normally produce `undefined`. |
| `json.allowBOM` | `true`          | Accept a leading byte order mark in JSON.                                                       |
| `text.encoding` | `"utf8"`        | Encoding used to convert a text buffer to a string.                                             |

## `resolve` Options

Set `file` or `http` to `false` to disable that resolver. Use an object to override its settings,
or register a [custom resolver](plugins/resolvers.md).

| Option                         | Default           | Behavior                                                                   |
| ------------------------------ | ----------------- | -------------------------------------------------------------------------- |
| `external`                     | `true`            | Follow references to other documents.                                      |
| `file.order`, `http.order`     | `100`, `200`      | Lower numbers run first.                                                   |
| `file.canRead`, `http.canRead` | Resolver-specific | Match an extension, list of extensions, URL pattern, boolean or predicate. |
| `http.headers`                 | `null`            | Additional request headers.                                                |
| `http.timeout`                 | `60000`           | Milliseconds per request, including the body. Zero disables the timer.     |
| `http.redirects`               | `5`               | Maximum redirects per file. Use zero to reject redirects.                  |
| `http.withCredentials`         | `false`           | Use `include` credentials when loading with `fetch`.                       |
| `http.safeUrlResolver`         | `true`            | Apply the [HTTP download checks](#http-downloads).                         |
| `http.maxContentLength`        | 50 MiB            | Limit the size of each downloaded file, in bytes.                          |

### Untrusted input

When you pass an object without a retrieval URL, Node.js can resolve local paths and `file:` URLs by default. Choose which references the parser may read before processing an untrusted object.

- Use `resolve: { external: false }` to resolve internal pointers and leave external references untouched. Pass the parsed object, since the parser still needs to read a root document supplied as a path or URL.
- Use `resolve: { file: false }` to disable the built-in file resolver while allowing HTTP(S). An unresolved file reference then raises an error. Custom resolvers control their own access to files and the network.

In Node.js, a schema loaded from an HTTP(S) URL cannot reference a local file, even when another schema has already loaded the file. This also applies to a schema object supplied with an HTTP(S) retrieval URL. A canonical `$id` changes the base for resolving references. The retrieval URL determines whether the document is remote. Resources embedded in a remote document can still refer to each other by canonical ID.

### HTTP downloads

The built-in HTTP resolver enables `resolve.http.safeUrlResolver` by default. In Node.js it checks hostnames and IP addresses, including DNS results and redirect destinations, and connects only to addresses that passed those checks.

The HTTP resolver copies incoming chunks into a buffer that grows up to `http.maxContentLength`. The Node.js HTTP resolver supports gzip, deflate, Brotli, and Zstandard responses, with at most five compression layers. It requests `gzip, deflate, br` by default and preserves a custom `Accept-Encoding` header. Download timeouts remain active through decompression.

### Excluding paths from resolution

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

## `bundle` Options

- `optimizeInternalRefs` defaults to `true`. Set it to `false` to retain intermediate internal references.
- `excludedPathMatcher(path, value)` skips a matching occurrence and its descendants.
- `onBundle(ref, value, parent, key)` receives the reference string and object, parent and property name before remapping.

## `dereference` Options

| Option                                   | Behavior                                                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `circular`                               | Allow [cycles](README.md#circular-refs) by default. Use `false` to throw a `ReferenceError` or `"ignore"` to leave circular pointers intact. |
| `excludedPathMatcher(path, value)`       | Skip a matching occurrence and its descendants.                                                                                              |
| `onCircular(path)`                       | Called when the parser detects a cycle.                                                                                                      |
| `onDereference(ref, value, parent, key)` | Called with the reference string, resolved value, parent and property name.                                                                  |
| `preservedProperties`                    | Names of sibling properties to keep, such as `description` and `summary`.                                                                    |
| `externalReferenceResolution`            | Use `"relative"` (default) for the referring document's base or `"root"` for the working directory or browser page.                          |
| `mergeKeys`                              | Merge nested object properties on extended references by default. Set to `false` for shallow overrides.                                      |
| `cloneReferences`                        | Set to `true` for independent copies of non-circular targets. The default shares object identity.                                            |

### Reference expansion limits

Set these options under `dereference`. Exceeding a limit throws a `RangeError`.

- `maxDepth` defaults to 500. It limits nested traversal during dereferencing and reference chains during both dereferencing and bundling. Reusing an already resolved chain still counts its original hops.
- `maxMergedProperties` defaults to 1,000,000. It counts properties copied by sibling merges, including merges made while matching exclusions or bundling recursive targets.
- `maxReferenceSteps` defaults to 1,000,000. It limits repeated work when the result depends on the current path. Resolving a reference costs one step per full 256 characters in the base URI, including cache hits. A pointer lookup gets an allowance of 50 reference hops or pointer tokens before each additional hop or token costs ten steps. Nested lookups share that allowance. Long paths, property name scans, repeated visits to shared objects and repeated merges also count. Standalone `$refs.get()`, `$refs.exists()` and `$refs.set()` calls each get a fresh limit. Pass options directly to `get()` or `exists()` to customize it, as in `$refs.get(path, { dereference: { maxReferenceSteps: 50000 } })`.
- `maxClonedProperties` defaults to 1,000,000. It applies when `cloneReferences: true` requests independent copies of reference targets. A shared object counts once within each copy. The total resets on the next dereference call.
- `maxClonedBytes` defaults to 64 MiB. With `cloneReferences: true`, this limits the total size of the keys, strings and binary data to copy. Each clone counts two bytes per UTF-16 code unit and the full backing buffer of each typed array. Multiple views of the same buffer count once per clone.
