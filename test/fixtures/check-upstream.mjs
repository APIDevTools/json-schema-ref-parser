// Opt-in compatibility run against published schemas. Normal Vitest runs use only local fixtures.
import assert from "node:assert/strict";
import { test } from "node:test";
import $RefParser from "../../dist/lib/index.js";

const suite =
  "https://raw.githubusercontent.com/json-schema-org/JSON-Schema-Test-Suite/b66285956f2f5aa6115e2a320061a6151672c0c6/validation/tests";
const vscode =
  "https://raw.githubusercontent.com/microsoft/vscode-json-languageservice/51f7edb5a9a74b9679e89559c5d046914e1c493e/src/test/fixtures/openapi";
const offline = { file: false, http: false };
const dialects = new Map([
  [4, "http://json-schema.org/draft-04/schema#"],
  [6, "http://json-schema.org/draft-06/schema#"],
  [7, "http://json-schema.org/draft-07/schema#"],
  [2019, "https://json-schema.org/draft/2019-09/schema"],
  [2020, "https://json-schema.org/draft/2020-12/schema"],
]);

async function fixture(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, `Could not load ${url} (HTTP ${response.status})`);
  return response.json();
}

// Upstream compatibility strings specify a minimum, a bounded range or a single draft.
function applies(range, draft) {
  const match = /^(=?)(\d+)(?:,<=(\d+))?$/.exec(range);
  assert.ok(match, `Unknown draft range ${range}`);
  const [, exact, min, max] = match;
  return exact ? draft === Number(min) : draft >= Number(min) && (!max || draft <= Number(max));
}

function references(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) {
    return [];
  }
  seen.add(value);
  const refs = typeof value.$ref === "string" ? [value.$ref] : [];
  for (const child of Object.values(value)) {
    refs.push(...references(child, seen));
  }
  return refs;
}

// The same resolver powers both paths through roundTrip. Check what each input
// should select independently, so two identical mistakes cannot pass.
// Some legacy fixtures put a reference in allOf or properties.foo to keep
// sibling keywords separate. The input determines which location to check.
function selected(schema, result) {
  if (schema.allOf) {
    return result.allOf[0];
  }
  if (schema.properties?.foo?.$ref) {
    return result.properties.foo;
  }
  return result;
}

function checkIdentifier(schema, result) {
  const defs = schema.$defs ?? schema.definitions;
  const target = selected(schema, result);
  if (schema.items) {
    assert.equal(result.items.items.type, "integer");
  } else if (schema.properties?.list) {
    assert.equal(result.properties.list.type, "array");
    assert.equal(result.properties.list.items.type, "integer");
  } else if (schema.properties?.name) {
    assert.equal(result.properties.name.properties.foo.type, "string");
  } else if (schema.minimum === 30) {
    assert.equal(result.properties.foo, result);
    assert.equal(result.minimum, 30);
  } else if (defs?.bigint) {
    // The other candidate for this URI has a maximum of 2.
    assert.equal(target.maximum, 10);
  } else if (defs?.x || defs?.base_foo || defs?.foo?.type === "number" || defs?.foo?.$ref === "./bar.json") {
    assert.equal(target.type, "number");
  } else if (schema.properties?.foo && !schema.properties.foo.$ref) {
    const inner = schema.allOf ? target.allOf[0] : target;
    assert.equal(inner.properties.bar.type, "string");
  } else {
    // The path, query, URN and cross-document cases all select a string.
    // The legacy remotes place that schema one additional reference away.
    const inner = target.allOf?.[0] ?? target.properties?.bar ?? target;
    assert.equal(inner.type, "string");
  }
}

function checkReference(description, schema, result) {
  const defs = result.$defs ?? result.definitions;
  const target = selected(schema, result);
  switch (description) {
    case "root pointer ref":
      return assert.equal(result.properties.foo, result);
    case "relative pointer ref to object":
      assert.equal(result.properties.foo.type, "integer");
      return assert.equal(result.properties.bar, result.properties.foo);
    case "relative pointer ref to array": {
      const pair = schema.prefixItems ? result.prefixItems : result.items;
      assert.equal(pair[0].type, "integer");
      return assert.equal(pair[1], pair[0]);
    }
    case "escaped pointer ref":
      assert.deepEqual(
        Object.values(result.properties).map((value) => value.type),
        ["integer", "integer", "integer"],
      );
      assert.equal(result.properties.tilde, defs["tilde~field"]);
      assert.equal(result.properties.slash, defs["slash/field"]);
      return assert.equal(result.properties.percent, defs["percent%field"]);
    case "nested refs":
      assert.equal(defs.b, defs.a);
      assert.equal(defs.c, defs.a);
      return assert.equal(target.type, "integer");
    case "ref applies alongside sibling keywords":
    case "ref overrides any sibling keywords":
      // This library preserves siblings when expanding a reference. Which
      // constraints apply during instance validation depends on the draft.
      return assert.deepEqual(result.properties.foo, { type: "array", maxItems: 2 });
    case "property named $ref that is not a reference":
    case "property named $ref, containing an actual $ref":
      return assert.deepEqual(result.properties.$ref, { type: "string" });
    case "naive replacement of $ref with its destination is not correct":
      return assert.deepEqual(result.enum, schema.enum);
    case "$ref to boolean schema true":
    case "$ref to boolean schema false":
      return assert.equal(target, (schema.$defs ?? schema.definitions).bool);
    case "Recursive references between schemas": {
      const node = result.properties.nodes.items;
      assert.equal(node.properties.value.type, "number");
      return assert.equal(node.properties.subtree.properties.nodes.items, node);
    }
    case "refs with quote":
      assert.equal(result.properties['foo"bar'].type, "number");
      return assert.equal(result.properties['foo"bar'], defs['foo"bar']);
    case "ref creates new scope when adjacent to keywords":
      assert.equal(result.properties.prop1.type, "string");
      return assert.equal(result.unevaluatedProperties, false);
    case "ref to if":
    case "ref to then":
    case "ref to else":
      assert.equal(target.type, "integer");
      return assert.equal(target, result[description.slice("ref to ".length)]);
    case "empty tokens in $ref json-pointer":
      return assert.equal(target.type, "number");
    case "remote ref":
    case "fragment within remote ref":
    case "ref within remote ref":
      return assert.equal(result.type, "integer");
    case "root ref in remote ref":
      return assert.deepEqual(
        result.properties.name.anyOf.map((item) => item.type),
        ["null", "string"],
      );
    case "remote ref with ref to definitions":
      return assert.equal(target.allOf[0].properties.bar.type, "string");
    case "remote ref with ref to defs":
      return assert.equal(result.properties.bar.type, "string");
    default:
      assert.fail(`Missing reference expectation for ${description}`);
  }
}

// Walk the unmodified OpenAPI schema alongside the result. These four documents
// use simple internal pointers, so we can inspect each target without the library.
function checkOpenApiReferences(schema, result) {
  function visit(source, output) {
    if (typeof source.$ref === "string") {
      assert.match(source.$ref, /^#\/[^%~]+$/);
      const tokens = source.$ref.slice(2).split("/");
      const lookup = (root) => tokens.reduce((parent, key) => parent[key], root);
      const target = lookup(result);
      assert.ok(target, source.$ref);
      if (Object.keys(source).length > 1) {
        // Sibling keywords can override fields inherited from this target.
        for (const [key, value] of Object.entries(target)) {
          if (!Object.hasOwn(source, key)) {
            assert.deepEqual(output[key], value, source.$ref);
          }
        }
      } else if (typeof lookup(schema).$ref === "string") {
        // Expanding a target with its own siblings can create a merged object.
        assert.deepEqual(output, target, source.$ref);
      } else {
        assert.equal(output, target, source.$ref);
      }
    }
    for (const [key, child] of Object.entries(source)) {
      if (child && typeof child === "object") {
        visit(child, output[key]);
      }
    }
  }
  visit(schema, result);
}

// Only the fixture downloads above use the network. Even absolute URLs inside the schemas must
// resolve through the supplied registry, and a moved bundle gets no registry at all.
async function roundTrip(url, schema, options, verify) {
  const original = structuredClone(schema);
  const parser = new $RefParser();
  const direct = await parser.dereference(url, schema, options);
  assert.deepEqual(schema, original, "Direct dereferencing modified its input");
  // An enum can contain a literal object whose property happens to be named $ref.
  const literals = references(schema.enum);
  assert.notEqual(direct, undefined);
  assert.deepEqual(references(direct), literals);
  verify(direct, parser);
  for (const optimizeInternalRefs of [true, false]) {
    const bundle = await $RefParser.bundle(url, schema, {
      ...options,
      bundle: { ...options.bundle, optimizeInternalRefs },
    });
    assert.deepEqual(schema, original, "Bundling modified its input");
    const moved = new $RefParser();
    const result = await moved.dereference("https://offline.example/bundle.json", JSON.parse(JSON.stringify(bundle)), {
      ...options,
      resolve: offline,
    });
    assert.equal(moved.$refs.circular, parser.$refs.circular);
    assert.deepEqual(references(result), literals);
    verify(result, moved);
    // The recursive tree fixture needs a separate unmodified target for its root reference.
    if (schema.$ref === "http://localhost:1234/tree") {
      const key = schema.$schema.includes("draft-0") ? "definitions" : "$defs";
      assert.deepEqual(Object.keys(result[key]), ["tree"]);
      assert.equal(result.properties.nodes.items.properties.subtree, result[key].tree);
      delete result[key];
    }
    assert.deepEqual(result, direct, `Moved bundle differs with optimizeInternalRefs=${optimizeInternalRefs}`);
  }
}

// Test reference handling only. The suite's instance-validation assertions require a validator.
const files = { anchor: 9, "anchor-legacy": 14, ref: 23, "ref-legacy": 14, id: 32, "id-legacy": 54 };
let cases = 0;
for (const [name, count] of Object.entries(files)) {
  const { tests } = await fixture(`${suite}/${name}.json`);
  assert.equal(tests.length, count, `Unexpected number of scenarios in ${name}.json`);
  for (const { description, compatibility, schema, externalSchemas = {}, tests: instances } of tests) {
    const memory = {
      canRead: true,
      read({ url }) {
        assert.ok(Object.hasOwn(externalSchemas, url), `Unexpected schema request ${url}`);
        return JSON.stringify(externalSchemas[url]);
      },
    };
    const applicable = [...dialects].filter(([draft]) => applies(compatibility, draft));
    assert.ok(applicable.length, `No supported dialect for ${description}`);
    cases += applicable.length;
    for (const [draft, $schema] of applicable) {
      test(`${name} (draft ${draft}) ${description}`, async () => {
        for (const matcher of [false, true]) {
          const literal = (path) => path === "#/enum";
          const options = {
            mutateInputSchema: false,
            resolve: { ...offline, memory },
            ...(matcher && { resolveExcludedPathMatcher: literal }),
            ...(schema.enum && {
              bundle: { excludedPathMatcher: literal },
              dereference: { excludedPathMatcher: literal },
            }),
          };
          await roundTrip("http://localhost:1234/schema.json", { $schema, ...schema }, options, (result) => {
            if (name.startsWith("anchor")) {
              const { data } = instances.find(({ valid }) => valid);
              const sample = data.foo ?? data;
              assert.equal(selected(schema, result).type, Number.isInteger(sample) ? "integer" : typeof sample);
            } else if (name.startsWith("id")) {
              checkIdentifier(schema, result);
            } else {
              checkReference(description, schema, result);
            }
          });
        }
      });
    }
  }
}
assert.equal(cases, 296, "Unexpected number of draft combinations");

for (const [url, count] of [
  [`${vscode}/oas-3.0-schema-2024-10-18.json`, 115],
  [`${vscode}/oas-3.1-schema-2025-11-23.json`, 123],
  [`${vscode}/oas-3.2-schema-2025-11-23.json`, 136],
  ["https://spec.openapis.org/oas/3.2/schema/2025-09-17", 135], // Issue #395
]) {
  test(url, async () => {
    const schema = await fixture(url);
    const id = schema.$id ?? schema.id;
    const refs = references(schema);
    assert.equal(refs.length, count);
    const options = { resolve: offline, mutateInputSchema: false };
    const registry = await $RefParser.resolve(id, schema, options);
    for (const ref of refs) {
      assert.ok(registry.exists(ref), ref);
    }
    await roundTrip(id, schema, options, (result, parser) => {
      assert.equal(parser.$refs.circular, true);
      assert.equal(result.type, "object");
      assert.equal(result.properties.openapi.type, "string");
      checkOpenApiReferences(schema, result);
    });
  });
}
