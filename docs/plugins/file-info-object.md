# File Info Object

[Resolvers](resolvers.md) receive this object in `canRead` and `read`. After a successful read,
[parsers](parsers.md) receive it in `canParse` and `parse` with `data` populated.

| Property    | Meaning                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------ |
| `url`       | Resolved file path or URL without the fragment.                                                                    |
| `hash`      | Fragment including the leading `#`, or an empty string when absent.                                                |
| `extension` | Lowercase extension with its leading dot, such as `.json`. Excludes the query and fragment.                        |
| `reference` | Original external `$ref` without its fragment. Omitted on the root document.                                       |
| `baseUrl`   | Base used to resolve `reference`. It may include the referring occurrence's pointer. Omitted on the root document. |
| `data`      | Resolver output, typically a string, `Buffer` or object. Available to parsers only.                                |

For a reference to `../common/Address.JSON?version=2#/properties/city` in `https://example.com/v1/root.json`,
`url` is `https://example.com/common/Address.JSON?version=2`, `extension` is `.json` and `hash` is `#/properties/city`.
