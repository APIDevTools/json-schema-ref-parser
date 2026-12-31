import { describe, expect, it } from "vitest";
import $RefParser, { type FileInfo } from "../../../lib/index.js";
import { checkReferences, reopenBundle } from "../../utils/bundle.js";
import { inMemory, root } from "../stoplight/documents.js";

// https://github.com/Redocly/redocly-cli/blob/c4de2de794b9bcc27144209d69e5858d763fd877/packages/core/src/__tests__/bundle.test.ts#L1081-L1157
describe("Redocly AsyncAPI 3 operation references", () => {
  it.each([false, true])("preserves channel and message identity (optimize %s)", async (optimizeInternalRefs) => {
    const channel = { address: "/alerts", messages: { alert: { $ref: "#/components/messages/alert" } } };
    const schema = {
      asyncapi: "3.0.0",
      channels: { alerts: { $ref: "#/components/channels/alerts" } },
      operations: {
        sendAlert: {
          action: "send",
          channel: { $ref: "#/channels/alerts" },
          messages: [{ $ref: "#/channels/alerts/messages/alert" }],
        },
      },
      components: { channels: { alerts: channel }, messages: { alert: { payload: { type: "string" } } } },
    };
    const bundle = await $RefParser.bundle<typeof schema>(schema, { bundle: { optimizeInternalRefs } });
    const operation = bundle.operations.sendAlert;
    expect(operation.channel.$ref).toBe(optimizeInternalRefs ? "#/components/channels/alerts" : "#/channels/alerts");
    expect(operation.messages[0].$ref).toBe(
      optimizeInternalRefs ? "#/components/messages/alert" : "#/channels/alerts/messages/alert",
    );
    if (optimizeInternalRefs) {
      checkReferences(bundle);
    }
    const result = await reopenBundle<typeof schema>(bundle);
    const { sendAlert } = result.operations;
    expect(sendAlert.channel).toBe(result.components.channels.alerts);
    expect(sendAlert.messages[0]).toBe(result.components.messages.alert);
    expect(sendAlert.messages[0]).toBe(result.components.channels.alerts.messages.alert);
    expect(sendAlert.messages[0]).toEqual({ payload: { type: "string" } });
  });
});

describe("Redocly OpenAPI examples", () => {
  // https://github.com/Redocly/redocly-cli/blob/c4de2de794b9bcc27144209d69e5858d763fd877/packages/core/src/__tests__/resolve.test.ts#L618-L698
  it("uses the YAML extension before the query and selects an escaped route after it", async () => {
    const reads: FileInfo[] = [];
    const result = await $RefParser.dereference(
      root,
      {
        openapi: "3.1.0",
        paths: { "/test": { $ref: "routes.yaml?ref=release.json#/paths/~1api~1invoices" } },
      },
      {
        resolve: {
          file: false,
          http: false,
          routes: {
            canRead: ".yaml",
            read(file: FileInfo) {
              reads.push({ ...file });
              return "paths:\n  /api/invoices:\n    get: { operationId: listInvoices }";
            },
          },
        },
      },
    );
    expect(reads).toMatchObject([
      {
        url: "https://spec.example/routes.yaml?ref=release.json",
        extension: ".yaml",
        hash: "#/paths/~1api~1invoices",
        reference: "routes.yaml?ref=release.json",
      },
    ]);
    expect(result).toEqual({ openapi: "3.1.0", paths: { "/test": { get: { operationId: "listInvoices" } } } });
  });

  it.each(["bundle", "dereference"] as const)("treats a nested example's $ref as data during %s", async (operation) => {
    const example = { next: { $ref: "https://spec.example/items?page=2" } };
    const { reads, resolve } = inMemory({ "https://spec.example/example.json": example });
    const input = {
      openapi: "3.1.0",
      content: { "application/json": { example: { $ref: "example.json" } } },
    };
    const exclude = (path: string) => path === "#/content/application~1json/example/next";
    const result = await $RefParser[operation](root, input, {
      resolve,
      resolveExcludedPathMatcher: exclude,
      bundle: { excludedPathMatcher: exclude },
      dereference: { excludedPathMatcher: exclude },
    });
    expect(reads).toEqual(["https://spec.example/example.json"]);
    expect(result).toEqual({ openapi: "3.1.0", content: { "application/json": { example } } });
  });

  // https://github.com/Redocly/redocly-cli/blob/c4de2de794b9bcc27144209d69e5858d763fd877/packages/core/src/__tests__/bundle.test.ts#L1231-L1286
  it("keeps a sibling reference under a properties key already present in the target", async () => {
    const { resolve } = inMemory({ "https://spec.example/problem.json": { type: "string" } });
    const schema = {
      openapi: "3.1.0",
      components: { schemas: { Base: { properties: { first: { type: "number" } } } } },
      schema: { $ref: "#/components/schemas/Base", properties: { second: { $ref: "problem.json" } } },
    };
    const bundle = await $RefParser.bundle(root, schema, { resolve });
    checkReferences(bundle);
    const result = await reopenBundle<typeof schema>(bundle);
    expect(result.schema).toEqual({ properties: { first: { type: "number" }, second: { type: "string" } } });
    expect(result.components.schemas.Base.properties).toEqual({ first: { type: "number" } });
  });

  it("keeps a reference to null with its annotation until dereference", async () => {
    const alias = { $ref: "#/components/schemas/Target", description: "Unused for null" };
    const schema = { openapi: "3.0.0", components: { schemas: { Alias: { ...alias }, Target: null } } };
    const bundle = await $RefParser.bundle<typeof schema>(schema);
    expect(bundle.components.schemas.Alias).toEqual(alias);
    const result = await reopenBundle<typeof schema>(bundle);
    expect(result.components.schemas.Alias).toBeNull();
  });
});
