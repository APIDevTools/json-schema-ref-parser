import { describe, expect, it } from "vitest";
import $RefParser from "../../../lib/index.js";
import { inMemory, root } from "./documents.js";

// Scenarios inspired by Stoplight's custom bundling roots and legacy URL collision tests.
// https://github.com/stoplightio/json-schema-ref-parser/tree/2299bcc3437cbcced50d2b0154838e46d6cc8c72/test/specs/custom-bundling-roots
// https://github.com/stoplightio/json-schema-ref-parser/tree/2299bcc3437cbcced50d2b0154838e46d6cc8c72/test/specs/custom-bundling-roots-legacy-stoplight
// Our bundler chooses its own locations. Check the targets after moving the bundle offline.
async function roundTrip<Restored extends object, Bundled extends object = object>(
  schema: object,
  documents: Record<string, object>,
) {
  const { reads, resolve } = inMemory(documents);
  const bundled = await $RefParser.bundle<Bundled>(root, schema, { resolve });
  expect(reads.sort()).toEqual(Object.keys(documents).sort());
  const restored = await $RefParser.dereference<Restored>(
    "https://offline.example/bundle.json",
    JSON.parse(JSON.stringify(bundled)),
    {
      resolve: { file: false, http: false },
    },
  );
  return { bundled, restored };
}

describe("bundling shared targets across documents", () => {
  it("keeps identically named definitions separate across query variants of a single URL", async () => {
    const endpoint = "https://catalog.example/lookup?path=metrics/reading.json";
    const preview = endpoint + "&revision=2";
    const reading = (type: string) => ({
      definitions: { Unit: { type } },
      properties: { unit: { $ref: "#/definitions/Unit" } },
    });
    interface Unit {
      type: string;
    }
    const { restored } = await roundTrip<{
      definitions: { Unit: Unit };
      current: { properties: { unit: Unit } };
      preview: { properties: { unit: Unit } };
      currentUnit: Unit;
      previewUnit: Unit;
    }>(
      {
        definitions: { Unit: { type: "boolean" } },
        previewUnit: { $ref: preview + "#/definitions/Unit" },
        current: { $ref: endpoint },
        preview: { $ref: preview },
        currentUnit: { $ref: endpoint + "#/definitions/Unit" },
      },
      { [endpoint]: reading("integer"), [preview]: reading("string") },
    );
    expect(restored.definitions.Unit).toEqual({ type: "boolean" });
    expect(restored.currentUnit).toEqual({ type: "integer" });
    expect(restored.previewUnit).toEqual({ type: "string" });
    expect(restored.current.properties.unit).toBe(restored.currentUnit);
    expect(restored.preview.properties.unit).toBe(restored.previewUnit);
  });

  it("remaps duplicate scalar fragments even when no reference imports the whole document", async () => {
    type Limits<T> = Record<"minLength" | "maxLength" | "minItems", T>;
    const { bundled, restored } = await roundTrip<Limits<number>, Limits<number | { $ref: string }>>(
      {
        minLength: { $ref: "limits.json#/start" },
        maxLength: { $ref: "limits.json#/stop" },
        minItems: { $ref: "limits.json#/start" },
      },
      { "https://spec.example/limits.json": { start: 0, stop: 10 } },
    );
    expect([bundled.minLength, bundled.minItems]).toEqual(
      expect.arrayContaining([0, { $ref: expect.stringMatching(/^#\//) }]),
    );
    expect(restored).toEqual({ minLength: 0, maxLength: 10, minItems: 0 });
  });

  it("keeps overrides on a whole document and one of its fragments local to their uses", async () => {
    const url = "https://shapes.example";
    const segment = url + "#/properties/length";
    interface Dimension {
      type: string;
      description: string;
    }
    interface Segment {
      description: string;
      properties: { length: Dimension };
    }
    const { restored } = await roundTrip<{ metric: Segment; original: Segment; width: Dimension; length: Dimension }>(
      {
        metric: { $ref: url, description: "metres" },
        width: { $ref: segment, description: "width" },
        original: { $ref: url },
        length: { $ref: segment },
      },
      {
        [url + "/"]: {
          description: "segment",
          properties: { length: { type: "number", description: "length" } },
        },
      },
    );
    expect(restored.metric.description).toBe("metres");
    expect(restored.original.description).toBe("segment");
    expect(restored.width).toEqual({ type: "number", description: "width" });
    expect(restored.length).toEqual({ type: "number", description: "length" });
    expect(restored.original.properties.length).toBe(restored.length);
  });

  it("keeps OpenAPI parameters, responses and schemas distinct when their filenames collide", async () => {
    interface PartResponse {
      description: string;
      content: Record<"application/json" | "text/plain", { schema: { type: string } }>;
    }
    interface GetPart {
      parameters: { name: string; schema: { type: string } }[];
      responses: Record<200 | 201, PartResponse>;
    }
    const { restored } = await roundTrip<{
      paths: { "/parts/{id}": { get: GetPart } };
      components: { schemas: { part: { type: string } } };
    }>(
      {
        openapi: "3.1.0",
        paths: {
          "/parts/{id}": {
            get: {
              parameters: [{ $ref: "params/part.json" }],
              responses: { 200: { $ref: "responses/part.json" }, 201: { $ref: "responses/part.json" } },
            },
          },
        },
        components: { schemas: { part: { type: "object" } } },
      },
      {
        "https://spec.example/params/part.json": {
          name: "id",
          in: "path",
          required: true,
          schema: { $ref: "../types/part.json" },
        },
        "https://spec.example/responses/part.json": {
          description: "Part identifier",
          content: {
            "application/json": { schema: { $ref: "../types/part.json" } },
            "text/plain": { schema: { $ref: "../types/part.json" } },
          },
        },
        "https://spec.example/types/part.json": { type: "string" },
      },
    );
    const { parameters, responses } = restored.paths["/parts/{id}"].get;
    expect(restored.components.schemas.part).toEqual({ type: "object" });
    expect(parameters[0]).toMatchObject({ name: "id", schema: { type: "string" } });
    expect(responses[200].description).toBe("Part identifier");
    expect(responses[201]).toBe(responses[200]);
    expect(responses[200].content["application/json"].schema).toBe(parameters[0].schema);
    expect(responses[200].content["text/plain"].schema).toBe(parameters[0].schema);
  });
});
