import * as url from "./url.js";
import { assertPathsFit } from "./limits.js";
import { isObject } from "./object.js";
import type { ParserOptions } from "../options.js";
import type { JSONSchema } from "../index.js";
import type $Ref from "../ref.js";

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
  return resolveId(basePath, getSchemaId(value, legacyId), owner);
}

/** Document roots can inherit a dialect but have no parent resource. */
export function getDocumentBase<S extends object, O extends ParserOptions<S>>(ref: $Ref<S, O>) {
  return ref.dynamicIdScope
    ? resolveId(ref.path, getSchemaId(ref.value, ref.legacyIdScope, false), ref.$refs)
    : ref.path;
}

function resolveId(basePath: string, schemaId?: string, owner?: object) {
  return schemaId ? ((owner && registeredId(owner, basePath, schemaId)) ?? url.resolve(basePath, schemaId)) : basePath;
}

export function usesDynamicIdScope(value: unknown) {
  if (!isObject(value) || ArrayBuffer.isView(value)) {
    return false;
  }
  // An explicit $id also establishes a base in a document without $schema.
  if (declaredIdMode(value) !== undefined) {
    return true;
  }
  const id = value.$id;
  return typeof id === "string" && id.length > 0;
}

export function registerSchemaResources<S extends object = JSONSchema, O extends ParserOptions<S> = ParserOptions<S>>(
  ref: $Ref<S, O>,
  trustedSchemaIds?: ParserOptions<S>["trustedSchemaIds"],
  hasRetrievalPath = true,
) {
  const { $refs, path: basePath, pathType, dynamicIdScope } = ref;
  if (!dynamicIdScope) {
    return;
  }

  // The browser's page URL is only a fallback base for an object supplied without a URL.
  const origin = hasRetrievalPath && url.isHttp(basePath) ? url.parse(basePath).origin : undefined;
  walkSchema(ref, (node, sourcePath, scopeBase, legacyId, parentBase, schemaId) => {
    if (scopeBase !== parentBase) {
      if (schemaId && !scopeBase.includes("#")) {
        rememberId($refs, parentBase, schemaId, scopeBase);
      }
      const id = url.stripHash(scopeBase);
      if (
        origin &&
        url.isHttp(scopeBase) &&
        url.parse(scopeBase).origin !== origin &&
        (!trustedSchemaIds || !Object.hasOwn(trustedSchemaIds, id) || trustedSchemaIds[id] !== basePath)
      ) {
        $refs._addLocalAlias(basePath, id, sourcePath, node);
      } else {
        $refs._addAlias(scopeBase, node, pathType, dynamicIdScope, legacyId, sourcePath);
      }
    }

    // Drafts 4–7 use fragment-only identifiers. Later dialects separate
    // static anchors from resource identifiers.
    const anchor = legacyId
      ? schemaId?.startsWith("#") && schemaId.slice(1)
      : Object.hasOwn(node, "$anchor") && node.$anchor;
    if (typeof anchor === "string" && /^[A-Za-z_][A-Za-z0-9._:-]*$/.test(anchor)) {
      $refs._addAnchor(scopeBase, sourcePath, anchor);
    }
  });
}

/** Visit each object once per URI scope, keeping its physical path for resolvers and errors. */
export function walkSchema<S extends object, O extends ParserOptions<S>>(
  ref: $Ref<S, O>,
  onObject: (
    node: Record<string, unknown>,
    path: string,
    scopeBase: string,
    legacyId: LegacyIdScope,
    parentBase: string,
    schemaId?: string,
  ) => void,
) {
  const { value, path: basePath, dynamicIdScope, $refs: owner } = ref;
  const limits = owner._limits;
  let hasMergeableRefs = false;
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
    const legacyId =
      dynamicIdScope &&
      (inheritedLegacyId === undefined ? ref.legacyIdScope : getSchemaIdMode(node, inheritedLegacyId));
    const schemaId = dynamicIdScope ? readSchemaId(node, legacyId, inheritedLegacyId !== undefined) : undefined;
    const scopeBase = resolveId(parentBase, schemaId, owner);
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
    const extended = !hasMergeableRefs && keys.length > 1 && "$ref" in node;
    if (shared) {
      // Reusing a wide YAML mapping under another base revisits every key.
      limits.steps.add(keys.length);
    }
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const child = node[key];
      if (extended && isObject(child)) {
        hasMergeableRefs = true;
      }
      if (isObject(child) && !ArrayBuffer.isView(child)) {
        visit(child, path + "/" + url.encodePointerToken(key), scopeBase, depth + 1, legacyId, scopeKey);
      }
    }
    parents?.delete(node);
  }

  if (isObject(value) && !ArrayBuffer.isView(value)) {
    visit(value, basePath + "#", basePath, 0);
  }
  ref.hasMergeableRefs = hasMergeableRefs;
}

/** Nested locations already carry the dialect selected by their own $schema. */
export function getSchemaId(value: unknown, mode?: LegacyIdScope, nested = mode !== undefined) {
  return isObject(value) ? readSchemaId(value, mode ?? getSchemaIdMode(value), nested) : undefined;
}

function readSchemaId(value: Record<string, unknown>, legacyId: LegacyIdScope, nested: boolean) {
  const schemaId = legacyId === "draft-04" ? value.id : value.$id;
  if (typeof schemaId === "string" && schemaId.length > 0) {
    // A document has no inherited scope. Keep its declared retrieval base
    // for compatibility, even when the document itself is a reference.
    const ref = nested && legacyId && value.$ref;
    if (typeof ref === "string" && ref.length) {
      return undefined;
    }
    return schemaId;
  }

  return undefined;
}

export function getSchemaIdMode(value: unknown, inheritedLegacyId: LegacyIdScope = false): LegacyIdScope {
  return isObject(value) ? (declaredIdMode(value) ?? inheritedLegacyId) : inheritedLegacyId;
}

/** An explicit modern dialect resets inherited legacy rules. */
function declaredIdMode(value: Record<string, unknown>): LegacyIdScope | undefined {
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
  return typeof openapi === "string" && /^3\.1(?:\.|$)/.test(openapi) ? false : undefined;
}
