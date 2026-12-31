# JSON Schema $Ref Parser API

## Things to Know

- [Class methods vs. Instance methods](#class-methods-vs-instance-methods)
- [Callbacks vs. Promises](#callbacks-vs-promises)
- [Circular references](#circular-refs)

## Classes & Methods

#### [The `$RefParser` class](ref-parser.md)

- [`schema` property](ref-parser.md#schema)
- [`$refs` property](ref-parser.md#refs)
- [`dereference()` method](ref-parser.md#dereferenceschema-options-callback)
- [`bundle()` method](ref-parser.md#bundleschema-options-callback)
- [`parse()` method](ref-parser.md#parseschema-options-callback)
- [`resolve()` method](ref-parser.md#resolveschema-options-callback)

#### [The `$Refs` class](refs.md)

- [`circular` property](refs.md#circular)
- [`paths()` method](refs.md#pathstypes)
- [`values()` method](refs.md#valuestypes)
- [`exists()` method](refs.md#existsref)
- [`get()` method](refs.md#getref)
- [`set()` method](refs.md#setref-value)

#### [The `Options` object](options.md)

### Class methods vs. Instance methods

Static methods create a parser for each call. Use an instance to inspect both the result and the documents it loaded.

```javascript
import $RefParser from "@apidevtools/json-schema-ref-parser";

const schema = await $RefParser.bundle("my-schema.json");

const parser = new $RefParser();
const bundled = await parser.bundle("my-schema.json");
console.log(bundled === parser.schema); // true
console.log(parser.$refs.paths());
```

### Callbacks vs. Promises

Each operation returns its result through a promise or a Node.js error-first callback.
Use one of these forms for a given call.

```javascript
const schema = await $RefParser.dereference(mySchema);

$RefParser.dereference(mySchema, (error, value) => {
  if (error) {
    console.error(error);
    return;
  }
  console.log(value);
});
```

### Circular $Refs

A recursive schema can produce a circular JavaScript object after dereferencing.

```javascript
const person = { type: "object", properties: { spouse: { $ref: "#" } } };
const parser = new $RefParser();
const schema = await parser.dereference(person);
console.log(schema.properties.spouse === schema); // true
console.log(parser.$refs.circular); // true
```

`JSON.stringify()` throws on circular objects. To serialize a recursive schema, use
[`bundle()`](ref-parser.md#bundleschema-options-callback) to retain pointers.
Alternatively, set [`dereference.circular`](options.md#dereference-options) to `"ignore"` to leave circular
pointers in place or `false` to throw a `ReferenceError` when the parser encounters one.
