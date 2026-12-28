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

/** Only objects shared by different URI scopes need a set of visited scopes. */
export class ScopeVisits {
  private readonly seen = new Map<object, string | Set<string>>();

  visit(value: object, key: string) {
    const previous = this.seen.get(value);
    if (previous === undefined) {
      this.seen.set(value, key);
      return "first";
    }
    if (previous === key || (typeof previous !== "string" && previous.has(key))) {
      return "seen";
    }
    if (typeof previous === "string") {
      this.seen.set(value, new Set([previous, key]));
    } else {
      previous.add(key);
    }
    return "shared";
  }
}

// Registration already resolves each identifier. Keep those strings for the
// later walks of the same registry. The exact parent and spelling matter:
// siblings can have different bases, and a bundle can rewrite identifiers.
const registeredIds = new WeakMap<object, Map<string, Map<string, string>>>();

export function registeredId(owner: object, parent: string, id: string) {
  return registeredIds.get(owner)?.get(parent)?.get(id);
}

function rememberId(owner: object, parent: string, id: string, resolved: string) {
  let bases = registeredIds.get(owner);
  if (!bases) {
    bases = new Map();
    registeredIds.set(owner, bases);
  }
  let ids = bases.get(parent);
  if (!ids) {
    ids = new Map();
    bases.set(parent, ids);
  }
  ids.set(id, resolved);
}

export function getSchemaBasePath(basePath: string, value: unknown, legacyId?: LegacyIdScope, owner?: object) {
  const schemaId = getSchemaId(value, legacyId);
  return schemaId ? ((owner && registeredId(owner, basePath, schemaId)) ?? url.resolve(basePath, schemaId)) : basePath;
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
  walkSchema(value, basePath, dynamicIdScope, $refs, (node, sourcePath, scopeBase, legacyId, parentBase, schemaId) => {
    if (scopeBase !== parentBase) {
      if (schemaId && !scopeBase.includes("#")) {
        rememberId($refs, parentBase, schemaId, scopeBase);
      }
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
  owner: { readonly _limits: OperationLimits },
  onObject: (
    node: object,
    path: string,
    scopeBase: string,
    legacyId: LegacyIdScope,
    parentBase: string,
    schemaId?: string,
  ) => void,
) {
  const limits = owner._limits;
  const seen = dynamicIdScope ? new ScopeVisits() : new Set<object>();
  let sharedScopeChars = 0;
  // A relative $id can change the scope on every turn around an object cycle.
  const parents = dynamicIdScope ? new Set<object>() : undefined;

  function visit(
    node: Record<string, unknown>,
    path: string,
    parentBase: string,
    depth: number,
    inheritedLegacyId?: LegacyIdScope,
    parentKey?: string,
  ) {
    limits.check();
    assertPathsFit(depth, path);
    if (parents?.has(node)) {
      return;
    }
    const legacyId = dynamicIdScope && getSchemaIdMode(node, inheritedLegacyId);
    const schemaId = dynamicIdScope ? getSchemaId(node, inheritedLegacyId) : undefined;
    const scopeBase = schemaId
      ? (registeredId(owner, parentBase, schemaId) ?? url.resolve(parentBase, schemaId))
      : parentBase;
    let scopeKey = parentKey;
    let shared = false;
    if (seen instanceof Set) {
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
    } else {
      if (scopeKey === undefined || legacyId !== inheritedLegacyId || scopeBase !== parentBase) {
        scopeKey = `${legacyId}:${scopeBase}`;
      }
      const visit = seen.visit(node, scopeKey);
      if (visit === "seen") {
        return;
      }
      if (visit === "shared") {
        shared = true;
        sharedScopeChars = countSharedScope(sharedScopeChars, scopeBase, path);
      }
    }
    parents?.add(node);
    onObject(node, path, scopeBase, legacyId, parentBase, schemaId);

    const keys = Object.keys(node);
    if (shared) {
      // Reusing a wide YAML mapping under another base revisits every key.
      limits.steps.add(keys.length);
    }
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const child = node[key];
      if (isObject(child) && !ArrayBuffer.isView(child)) {
        visit(child, path + "/" + url.encodePointerToken(key), scopeBase, depth + 1, legacyId, scopeKey);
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
