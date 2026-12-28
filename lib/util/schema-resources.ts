import * as url from "./url.js";
import { assertPathsFit, type OperationLimits } from "./limits.js";
import { isObject } from "./object.js";
import type { ParserOptions } from "../options.js";
import type { JSONSchema } from "../index.js";
import type $Refs from "../refs.js";

/** Legacy drafts ignore identifiers alongside $ref. Only draft-04 uses the unprefixed id keyword. */
export type LegacyIdScope = false | "draft-04" | "draft-06" | "draft-07";

// Relative identifiers can give a shared YAML node a different base on
// every path. Bound the URI data retained for those additional visits.
export function countSharedScope(chars: number, base: string, path: string) {
  const total = chars + base.length + path.length;
  if (total > 5_000_000) {
    throw new RangeError("Too many distinct URI scopes for shared schema objects");
  }
  return total;
}

export function getSchemaBasePath(basePath: string, value: unknown, legacyId?: LegacyIdScope) {
  const schemaId = getSchemaId(value, legacyId);
  return schemaId ? url.resolve(basePath, schemaId) : basePath;
}

export function usesDynamicIdScope(value: unknown) {
  if (!isObject(value) || ArrayBuffer.isView(value)) {
    return false;
  }

  // A schema can omit `$schema`, but an explicit identifier still establishes
  // a base URI for references inside that resource.
  if (getSchemaId(value)) {
    return true;
  }

  const schema = value.$schema;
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

  const openapi = value.openapi;
  return typeof openapi === "string" && /^3\.1(?:\.|$)/.test(openapi);
}

export function registerSchemaResources<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  $refs: $Refs<S, O>,
  basePath: string,
  value: unknown,
  pathType?: string,
  dynamicIdScope = false,
  trustedSchemaIds?: ParserOptions<S>["trustedSchemaIds"],
  hasRetrievalPath = true,
) {
  if (!dynamicIdScope) {
    return;
  }

  // The browser's page URL is only a fallback base for an object supplied without a URL.
  const origin = hasRetrievalPath && url.isHttp(basePath) ? url.parse(basePath).origin : undefined;
  walkSchema(value, basePath, dynamicIdScope, $refs._limits, (node, sourcePath, scopeBase, legacyId, parentBase) => {
    if (scopeBase !== parentBase) {
      if (origin && url.isHttp(scopeBase) && url.parse(scopeBase).origin !== origin) {
        const id = url.stripHash(scopeBase);
        if (!trustedSchemaIds || !Object.hasOwn(trustedSchemaIds, id) || trustedSchemaIds[id] !== basePath) {
          $refs._addLocalAlias(basePath, id, sourcePath, node);
          return;
        }
      }
      $refs._addAlias(scopeBase, node, pathType, dynamicIdScope, legacyId, sourcePath);
    }
  });
}

/** Visit each object once per URI scope, keeping its physical path for resolvers and errors. */
export function walkSchema(
  value: unknown,
  basePath: string,
  dynamicIdScope: boolean,
  limits: OperationLimits,
  onObject: (node: object, path: string, scopeBase: string, legacyId: LegacyIdScope, parentBase: string) => void,
) {
  const seen = new Map<object, string | Set<string>>();
  let sharedScopeChars = 0;
  // A relative $id can change the scope on every turn around an object cycle.
  const parents = dynamicIdScope ? new Set<object>() : undefined;

  function visit(
    node: Record<string, unknown>,
    path: string,
    parentBase: string,
    depth: number,
    inheritedLegacyId?: LegacyIdScope,
  ) {
    limits.check();
    assertPathsFit(depth, path);
    if (parents?.has(node)) {
      return;
    }
    const legacyId = dynamicIdScope && getSchemaIdMode(node, inheritedLegacyId);
    const scopeBase = dynamicIdScope ? getSchemaBasePath(parentBase, node, inheritedLegacyId) : parentBase;
    const scopeKey = dynamicIdScope ? `${legacyId}:${scopeBase}` : scopeBase;
    const previous = seen.get(node);
    if (previous === undefined) {
      seen.set(node, scopeKey);
    } else {
      if (previous === scopeKey || (typeof previous !== "string" && previous.has(scopeKey))) {
        return;
      }
      sharedScopeChars = countSharedScope(sharedScopeChars, scopeBase, path);
      if (typeof previous === "string") {
        seen.set(node, new Set([previous, scopeKey]));
      } else {
        previous.add(scopeKey);
      }
    }
    parents?.add(node);
    onObject(node, path, scopeBase, legacyId, parentBase);

    const keys = Object.keys(node);
    if (previous !== undefined) {
      // Reusing a wide YAML mapping under another base revisits every key.
      limits.steps.add(keys.length);
    }
    for (const key of keys) {
      const child = node[key];
      if (isObject(child) && !ArrayBuffer.isView(child)) {
        visit(child, path + "/" + url.encodePointerToken(key), scopeBase, depth + 1, legacyId);
      }
    }
    parents?.delete(node);
  }

  if (isObject(value) && !ArrayBuffer.isView(value)) {
    visit(value, basePath + "#", basePath, 0);
  }
}

export function getSchemaId(value: unknown, inheritedLegacyId?: LegacyIdScope): string | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const legacyId = getSchemaIdMode(value, inheritedLegacyId);
  const schemaId = legacyId === "draft-04" ? value.id : value.$id;
  if (typeof schemaId === "string" && schemaId.length > 0) {
    // A document has no inherited scope. Keep its declared retrieval base
    // for compatibility, even when the document itself is a reference.
    if (inheritedLegacyId !== undefined && legacyId && typeof value.$ref === "string" && value.$ref.length > 0) {
      return undefined;
    }
    return schemaId;
  }

  return undefined;
}

export function getSchemaIdMode(value: unknown, inheritedLegacyId: LegacyIdScope = false): LegacyIdScope {
  if (!isObject(value)) {
    return inheritedLegacyId;
  }

  const schema = value.$schema;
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

  const openapi = value.openapi;
  if (typeof openapi === "string" && /^3\.1(?:\.|$)/.test(openapi)) {
    return false;
  }

  return inheritedLegacyId;
}
