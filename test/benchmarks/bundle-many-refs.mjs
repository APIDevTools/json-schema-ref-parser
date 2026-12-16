// Run pnpm build, then node test/benchmarks/bundle-many-refs.mjs.
import $RefParser from "../../dist/lib/index.js";

async function measure(label, createSchema, run) {
  await run(createSchema());
  const samples = [];
  for (let i = 0; i < 5; i++) {
    // A fresh input keeps mutations from one run out of the next.
    const schema = createSchema();
    const start = performance.now();
    await run(schema);
    samples.push(performance.now() - start);
  }
  const median = samples.sort((a, b) => a - b)[2];
  console.log(`${label}: ${median.toFixed(1)} ms (median of 5 runs)`);
}

// Keep the cost of network and filesystem I/O out of the measurements.
const options = {
  resolve: {
    file: false,
    http: false,
    memory: { canRead: /^mem:/, read: () => ({ type: "string" }) },
  },
};

for (const count of [8000, 16000, 32000]) {
  const keys = Array.from({ length: count }, (_, i) => "d" + i);
  const internal = () => ({
    definitions: Object.fromEntries(keys.map((key) => [key, { type: "string" }])),
    items: keys.map((key) => ({ $ref: "#/definitions/" + key })),
  });
  await measure(`Bundle ${count} internal references`, internal, (schema) => $RefParser.bundle(schema));
  await measure(`Dereference ${count} internal references`, internal, (schema) => $RefParser.dereference(schema));
  await measure(
    `Resolve ${count} references to one external document`,
    () => ({ items: keys.map(() => ({ $ref: "shared.json" })) }),
    (schema) => $RefParser.resolve("mem://schemas/root.json", schema, options),
  );
}

for (const count of [1000, 2000, 4000]) {
  const keys = Array.from({ length: count }, (_, i) => `d${i}.json`);
  await measure(
    `Bundle ${count} embedded resources`,
    () => ({
      $id: "mem://schemas/root.json",
      $defs: Object.fromEntries(keys.map(($id) => [$id, { $id, type: "string" }])),
      anyOf: keys.map(($ref) => ({ $ref })),
    }),
    (schema) => $RefParser.bundle(schema, { resolve: { file: false, http: false } }),
  );
}
