// Run pnpm build, then node test/benchmarks/bundle-many-refs.mjs [--memory].
// Timings exclude fixture creation. Memory runs use a fresh process for each
// sample so an earlier benchmark cannot set another case's peak RSS.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getHeapStatistics } from "node:v8";
import $RefParser from "../../dist/lib/index.js";

const root = "mem://schemas/root.json";
const cases = [];
const keys = (n) => Array.from({ length: n }, (_, i) => "d" + i);
const definitions = (names) => Object.fromEntries(names.map((name) => [name, { type: "string" }]));
const internal = (n) => {
  const names = keys(n);
  return { definitions: definitions(names), items: names.map((name) => ({ $ref: "#/definitions/" + name })) };
};

// Keep network and filesystem I/O out of both measurements.
const memory = (read) => ({ resolve: { file: false, http: false, memory: { canRead: /^mem:/, read } } });
const external = memory(() => ({ type: "string" }));

for (const count of [8000, 16000, 32000]) {
  cases.push(
    {
      label: `Bundle ${count} internal references`,
      count,
      create: internal,
      run: (schema) => $RefParser.bundle(schema),
    },
    {
      label: `Dereference ${count} internal references`,
      count,
      create: internal,
      run: (schema) => $RefParser.dereference(schema),
    },
    {
      label: `Resolve ${count} references to one external document`,
      count,
      create: (n) => ({ items: Array.from({ length: n }, () => ({ $ref: "shared.json" })) }),
      run: (schema) => $RefParser.resolve(root, schema, external),
    },
  );
}

for (const count of [1000, 2000, 4000]) {
  cases.push({
    label: `Bundle ${count} embedded resources`,
    count,
    create(n) {
      const ids = keys(n).map((key) => key + ".json");
      return {
        $id: root,
        $defs: Object.fromEntries(ids.map(($id) => [$id, { $id, type: "string" }])),
        anyOf: ids.map(($ref) => ({ $ref })),
      };
    },
    run: (schema) => $RefParser.bundle(schema, { resolve: { file: false, http: false } }),
  });
}

// Bundling the recursive array embeds its ancestor. All the other references
// into the tree must then point into that relocated copy.
for (const count of [1000, 4000, 8000]) {
  cases.push({
    label: `Bundle ${count} references into a recursive document`,
    count,
    create(n) {
      const names = keys(n);
      const properties = { children: { type: "array", items: { $ref: "#" } }, ...definitions(names) };
      const schema = {
        children: { $ref: "tree.json#/properties/children" },
        fields: names.map((name) => ({ $ref: "tree.json#/properties/" + name })),
      };
      return { schema, options: memory(() => ({ type: "object", properties })) };
    },
    run: ({ schema, options }) => $RefParser.bundle(root, schema, options),
  });
}

function median(samples) {
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

async function time({ label, count, create, run }) {
  await run(create(count));
  const times = [];
  for (let i = 0; i < 5; i++) {
    // A fresh input keeps mutations from one run out of the next.
    const input = create(count);
    const start = performance.now();
    await run(input);
    times.push(performance.now() - start);
  }
  console.log(`${label}: ${median(times).toFixed(1)} ms (median of 5 runs)`);
}

async function memorySample({ count, create, run }) {
  await run(create(500));
  const input = create(count);
  global.gc();
  const rss = process.resourceUsage().maxRSS;
  const before = getHeapStatistics().total_allocated_bytes;
  const result = await run(input);
  const after = getHeapStatistics().total_allocated_bytes;
  const peak = process.resourceUsage().maxRSS;
  if (!result) {
    throw new Error("Missing benchmark result");
  }
  // Node versions without V8's cumulative allocation counter still report RSS.
  return {
    peak: peak / 1024,
    increase: (peak - rss) / 1024,
    allocated: before === undefined ? null : (after - before) / 2 ** 20,
  };
}

if (process.argv[2] !== "--memory") {
  for (const benchmark of cases) {
    await time(benchmark);
  }
} else if (process.argv[3] !== undefined) {
  console.log(JSON.stringify(await memorySample(cases[Number(process.argv[3])])));
} else {
  console.log("Memory in MiB (median of 3 fresh processes). RSS increase is growth in the process high-water mark.");
  for (const [index, { label }] of cases.entries()) {
    const args = ["--expose-gc", fileURLToPath(import.meta.url), "--memory", String(index)];
    const samples = Array.from({ length: 3 }, () =>
      JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8" })),
    );
    const report = (key) => median(samples.map((sample) => sample[key])).toFixed(1);
    const allocated = samples[0].allocated === null ? "" : `, ${report("allocated")} allocated`;
    console.log(`${label}: ${report("peak")} peak RSS (+${report("increase")})${allocated}`);
  }
}
