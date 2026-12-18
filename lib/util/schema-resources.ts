import * as url from "./url.js";
import type { ParserOptions } from "../options.js";
import type { JSONSchema } from "../index.js";
import type $Refs from "../refs.js";

/** Legacy drafts ignore identifiers alongside $ref. Only draft-04 uses the unprefixed id keyword. */
export type LegacyIdScope = false | "draft-04" | "draft-06" | "draft-07";

export function getSchemaBasePath(basePath: string, value: unknown, legacyId?: LegacyIdScope) {
  const schemaId = getSchemaId(value, legacyId);
  return schemaId ? url.resolve(basePath, schemaId) : basePath;
}

export function usesDynamicIdScope(value: unknown) {
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) {
    return false;
  }

  // A schema can omit `$schema`, but an explicit identifier still establishes
  // a base URI for references inside that resource.
  if (getSchemaId(value)) {
    return true;
  }

  const schema = (value as { $schema?: unknown }).$schema;
  if (
    typeof schema === "string" &&
    (schema.includes("draft-04/") ||
      schema.includes("draft-06/") ||
      schema.includes("draft-07/") ||
      schema.includes("draft/2019-09/") ||
      schema.includes("draft/2020-12/") ||
      schema.includes("oas/3.1/"))
  ) {
    return true;
  }

  const openapi = (value as { openapi?: unknown }).openapi;
  return typeof openapi === "string" && /^3\.1(?:\.|$)/.test(openapi);
}

export function registerSchemaResources<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  $refs: $Refs<S, O>,
  basePath: string,
  value: unknown,
  pathType?: string | unknown,
  dynamicIdScope = false,
) {
  if (!dynamicIdScope) {
    return;
  }

  walkSchema(value, basePath, dynamicIdScope, (node, sourcePath, scopeBase, legacyId, parentBase) => {
    if (scopeBase !== parentBase) {
      $refs._addAlias(scopeBase, node as S, pathType, dynamicIdScope, legacyId, sourcePath);
    }
  });
}

/** Visit each object once per URI scope, keeping its physical path for resolvers and errors. */
export function walkSchema(
  value: unknown,
  basePath: string,
  dynamicIdScope: boolean,
  onObject: (node: object, path: string, scopeBase: string, legacyId: LegacyIdScope, parentBase: string) => void,
) {
  const seenByScope = new Map<string, Set<object>>();
  // A relative $id can change the scope on every turn around an object cycle.
  const parents = dynamicIdScope ? new Set<object>() : undefined;

  function visit(node: object, path: string, parentBase: string, inheritedLegacyId?: LegacyIdScope) {
    if (parents?.has(node)) {
      return;
    }
    const legacyId = dynamicIdScope && getSchemaIdMode(node, inheritedLegacyId);
    const scopeBase = dynamicIdScope ? getSchemaBasePath(parentBase, node, inheritedLegacyId) : parentBase;
    const scopeKey = dynamicIdScope ? `${legacyId}:${scopeBase}` : scopeBase;
    let seen = seenByScope.get(scopeKey);
    if (!seen) {
      seen = new Set();
      seenByScope.set(scopeKey, seen);
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);
    parents?.add(node);
    onObject(node, path, scopeBase, legacyId, parentBase);

    for (const key of Object.keys(node)) {
      const child = (node as Record<string, unknown>)[key];
      if (child && typeof child === "object" && !ArrayBuffer.isView(child)) {
        visit(child, path + "/" + url.encodePointerToken(key), scopeBase, legacyId);
      }
    }
    parents?.delete(node);
  }

  if (value && typeof value === "object" && !ArrayBuffer.isView(value)) {
    visit(value, basePath + "#", basePath);
  }
}

export function getSchemaId(value: unknown, inheritedLegacyId?: LegacyIdScope): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const legacyId = getSchemaIdMode(value, inheritedLegacyId);
  const node = value as { id?: unknown; $id?: unknown; $ref?: unknown };
  const schemaId = legacyId === "draft-04" ? node.id : node.$id;
  if (typeof schemaId === "string" && schemaId.length > 0) {
    // A document has no inherited scope. Keep its declared retrieval base
    // for compatibility, even when the document itself is a reference.
    if (inheritedLegacyId !== undefined && legacyId && typeof node.$ref === "string" && node.$ref.length > 0) {
      return undefined;
    }
    return schemaId;
  }

  return undefined;
}

export function getSchemaIdMode(value: unknown, inheritedLegacyId: LegacyIdScope = false): LegacyIdScope {
  if (!value || typeof value !== "object") {
    return inheritedLegacyId;
  }

  const schema = (value as { $schema?: unknown }).$schema;
  if (typeof schema === "string") {
    if (schema.includes("draft-04/")) {
      return "draft-04";
    }
    if (schema.includes("draft-06/")) {
      return "draft-06";
    }
    if (schema.includes("draft-07/")) {
      return "draft-07";
    }
    if (schema.includes("draft/2019-09/") || schema.includes("draft/2020-12/") || schema.includes("oas/3.1/")) {
      return false;
    }
  }

  const openapi = (value as { openapi?: unknown }).openapi;
  if (typeof openapi === "string" && /^3\.1(?:\.|$)/.test(openapi)) {
    return false;
  }

  return inheritedLegacyId;
}
