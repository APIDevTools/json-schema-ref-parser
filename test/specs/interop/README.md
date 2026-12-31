# Reference interoperability tests

Run `pnpm exec vitest run test/specs/interop` for the local examples or
`pnpm test:browser --no-coverage test/specs/interop` for the same examples in jsdom.
The specs link to the source revisions. They use small inputs and in-memory resolvers so an
unexpected file or network dependency fails the test.

| Examples                                                       | What the tests check                                              |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| [JSON Schema Test Suite and VS Code](anchors.spec.ts)          | Draft-specific names, resource boundaries and encoded fragments   |
| [VS Code JSON language service](vscode.spec.ts)                | Shared reads, nested errors and relative identifiers              |
| [Redocly CLI](redocly.spec.ts)                                 | AsyncAPI operation references, OpenAPI examples and query strings |
| [jsonschema-rs](rust.spec.ts)                                  | Recursive imports, sibling annotations and nested resources       |
| [JsonSchema.Net and JsonPointer.Net](csharp.spec.ts)           | Shared fragments, empty keys and array boundaries                 |
| [nlohmann/json](cpp.spec.ts)                                   | Overlapping escapes and generated pointer tokens                  |
| [go-openapi, kin-openapi and libopenapi](go.spec.ts)           | Array indices, append operations and external aliases             |
| [Swagger Parser and Networknt](java.spec.ts)                   | Document caching, query strings and nested resource scopes        |
| [json-refs and the JSON Schema Test Suite](javascript.spec.ts) | Remote fragments and references to primitive values               |
| [jsonref, referencing and python-json-pointer](python.spec.ts) | Non-string reference data, merges and Unicode keys                |
| [Parser forks](forks.spec.ts)                                  | Relative identifiers and identically named resources              |

## Run the upstream documents

`pnpm test:upstream` builds the package and downloads JSON fixtures from two pinned GitHub revisions
and a dated OpenAPI schema. This separate command needs internet access. It runs the built package
against the following inputs.

- The [JSON Schema Test Suite](https://github.com/json-schema-org/JSON-Schema-Test-Suite/tree/b66285956f2f5aa6115e2a320061a6151672c0c6/validation/tests) supplies 146 reference, identifier and anchor scenarios. Applying their draft ranges gives 296 cases across draft-04, draft-06, draft-07, 2019-09 and 2020-12.
- Three [VS Code OpenAPI fixtures](https://github.com/microsoft/vscode-json-languageservice/tree/51f7edb5a9a74b9679e89559c5d046914e1c493e/src/test/fixtures/openapi) and the [OpenAPI 3.2 schema from issue #395](https://spec.openapis.org/oas/3.2/schema/2025-09-17) exercise larger recursive documents.

The [runner](../../fixtures/check-upstream.mjs) supplies the suite's external schemas from memory.
It checks the selected values and shared objects, then compares direct dereferencing with the result
of serializing each bundle, moving it to a new URL and reopening it without external data.
It runs both settings of `bundle.optimizeInternalRefs` and checks that the original input stays intact.
For the four OpenAPI schemas, it also follows all 509 original pointers independently.
In the suite's literal `enum` examples an exclusion matcher keeps the sample objects intact.
Instance validation and dynamic references are outside the scope of these checks.
