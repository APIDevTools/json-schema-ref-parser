import { getSchemaBasePath, getSchemaIdMode, type LegacyIdScope } from "./schema-resources.js";
import type { LookupSteps } from "./limits.js";
import { isObject } from "./object.js";
import { cwd, encodePointerToken } from "./url.js";

export { isObject };

/** The original URI scope of one value, independent of where a merge places it. */
export interface ReferenceLocation {
  value: unknown;
  path: string;
  scopeBase: string;
  dynamicIdScope: boolean;
  legacyIdScope: LegacyIdScope;
  child?: (key: string, value: unknown, steps?: LookupSteps) => ReferenceLocation;
}

/** Only external references can opt into resolution from the working directory. */
export function referenceBase(
  reference: string,
  location: Pick<ReferenceLocation, "dynamicIdScope" | "scopeBase" | "path">,
  mode: "relative" | "root" | undefined,
) {
  if (mode === "root" && reference[0] !== "#") {
    return cwd();
  }
  return location.dynamicIdScope ? location.scopeBase : location.path;
}

// Metadata belongs to a parser's reference registry, never to the user's schema.
const mergedLocations = new WeakMap<object, WeakMap<object, ReferenceLocation>>();

// Replacing a reference with a primitive removes all of its siblings. Keep
// their source for other pointers until this dereference operation finishes.
const scalarSources = new WeakMap<object, WeakMap<object, Map<string, object>>>();

export function rememberScalarSource(options: object, parent: object, key: string, source: object) {
  let parents = scalarSources.get(options);
  if (!parents) {
    parents = new WeakMap();
    scalarSources.set(options, parents);
  }
  let sources = parents.get(parent);
  if (!sources) {
    sources = new Map();
    parents.set(parent, sources);
  }
  sources.set(key, source);
}

export function getScalarSource(options: object, parent: object, key: string) {
  return scalarSources.get(options)?.get(parent)?.get(key);
}

export function getReferenceLocation(owner: object, value: unknown): ReferenceLocation | undefined {
  return isObject(value) ? mergedLocations.get(owner)?.get(value) : undefined;
}

export function locateChild(
  owner: object,
  parent: ReferenceLocation,
  key: string,
  value: unknown,
  steps?: LookupSteps,
): ReferenceLocation {
  if (parent.child) {
    return parent.child(key, value, steps);
  }

  const known = getReferenceLocation(owner, value);
  if (known) {
    return known;
  }

  const legacyIdScope = getSchemaIdMode(value, parent.legacyIdScope);
  const scopeBase =
    parent.dynamicIdScope && isObject(value) && !ArrayBuffer.isView(value)
      ? getSchemaBasePath(parent.scopeBase, value, legacyIdScope, owner)
      : parent.scopeBase;
  const path = (parent.path.includes("#") ? parent.path : parent.path + "#") + "/" + encodePointerToken(key);

  return { value, path, scopeBase, dynamicIdScope: parent.dynamicIdScope, legacyIdScope };
}

/**
 * Describes an existing extended-reference merge without traversing its children.
 * This mirrors the property choices in $Ref.dereference/deepMerge while retaining
 * the separate source and target scopes, including through subsequent merges.
 */
export function locateMergedValue(
  owner: object,
  value: unknown,
  target: ReferenceLocation,
  source: ReferenceLocation,
  mergeKeys: boolean,
  ignoreSourceRef = true,
): ReferenceLocation {
  if (!isObject(value) || !isObject(target.value) || !isObject(source.value)) {
    return { ...target, value };
  }

  const targetObject = target.value;
  const sourceObject = source.value;
  // A nested merge can retain a reference from either side. That keyword's
  // location controls the next reference hop; each sibling keeps its own origin.
  const referenceOrigin = !ignoreSourceRef && Object.hasOwn(sourceObject, "$ref") ? source : target;
  const location: ReferenceLocation = {
    ...referenceOrigin,
    value,
    child(key, childValue, steps) {
      const fromSource = (!ignoreSourceRef || key !== "$ref") && Object.hasOwn(sourceObject, key);
      // The first merge has already paid for its properties. Forwarding through
      // earlier merges requires additional lookups in the current operation.
      if ((fromSource ? source : target).child) {
        steps?.add(1);
      }
      if (!fromSource) {
        return locateChild(owner, target, key, childValue, steps);
      }

      if (!mergeKeys || !isObject(childValue)) {
        return locateChild(owner, source, key, childValue, steps);
      }

      const sourceValue = sourceObject[key];
      const sourceChild = locateChild(owner, source, key, sourceValue, steps);
      if (!isObject(sourceValue) || Array.isArray(sourceValue)) {
        return { ...sourceChild, value: childValue };
      }
      const targetValue = Object.hasOwn(targetObject, key) ? targetObject[key] : undefined;
      if (isObject(targetValue) && !Array.isArray(targetValue)) {
        const known = getReferenceLocation(owner, childValue);
        if (known) {
          return known;
        }
        if (target.child) {
          steps?.add(1);
        }
        const targetChild = locateChild(owner, target, key, targetValue, steps);
        return locateMergedValue(owner, childValue, targetChild, sourceChild, true, false);
      }

      return { ...sourceChild, value: childValue };
    },
  };

  let locations = mergedLocations.get(owner);
  if (!locations) {
    locations = new WeakMap();
    mergedLocations.set(owner, locations);
  }
  locations.set(value, location);
  return location;
}
