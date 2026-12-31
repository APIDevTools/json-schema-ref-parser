import type { ParserOptions } from "../options.js";
import { isObject } from "./object.js";
import { TimeoutError } from "./errors.js";
import { encodePointerToken } from "./url.js";

type LimitOptions = Pick<ParserOptions, "timeoutMs" | "maxExternalDocuments" | "maxExternalBytes" | "dereference">;
const maxPathChars = 50_000_000;

export function assertDepth(depth: number, maxDepth: number, path: string) {
  if (depth > maxDepth) {
    throw new RangeError(
      `Maximum dereference depth (${maxDepth}) exceeded at ${path}. ` +
        "This likely indicates an extremely deep or recursive schema. " +
        "You can increase this limit with the dereference.maxDepth option.",
    );
  }
}

/** Bound the path strings retained by the active ancestors of a nested reference. */
export function assertPathsFit(depth: number, path: string, childKey?: string) {
  if (childKey !== undefined) {
    // A scalar needs no path unless the encoded key could put it over the
    // limit. Each character expands to at most three characters (%25).
    if (depth * (path.length + 1 + 3 * childKey.length) <= maxPathChars) {
      return;
    }
    path += "/" + encodePointerToken(childKey);
  }
  if (depth * path.length > maxPathChars) {
    throw new RangeError(`The paths of nested references are too long at ${path.slice(0, 100)}...`);
  }
}

/** A counter shared by all branches of one operation. Charge before allocating copies. */
export class Budget {
  private used = 0;

  constructor(
    private readonly option: "maxMergedProperties" | "maxClonedProperties" | "maxClonedBytes" | "maxReferenceSteps",
    private readonly limit = 1_000_000,
  ) {}

  add(count = 1) {
    this.used += count;
    this.check();
  }

  check() {
    if (this.used > this.limit) {
      throw new RangeError(`Exceeded dereference.${this.option} (${this.limit}) while expanding references.`);
    }
  }
}

/** Reset when parse() creates a new registry. All later phases use the same totals and deadline. */
export class OperationLimits {
  readonly merges: Budget;
  readonly steps: Budget;
  private readonly timeout: number;
  private readonly deadline: number;
  private readonly maxDocuments: number;
  private readonly maxBytes: number;
  private documents = 0;
  private bytes = 0;
  private identifierChars = 0;
  private activeLoads = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(options?: LimitOptions, start = Date.now()) {
    this.merges = new Budget("maxMergedProperties", options?.dereference?.maxMergedProperties);
    this.steps = new Budget("maxReferenceSteps", options?.dereference?.maxReferenceSteps);
    this.timeout = options?.timeoutMs ?? 0;
    this.deadline = this.timeout ? start + this.timeout : Infinity;
    this.maxDocuments = options?.maxExternalDocuments ?? 256;
    this.maxBytes = options?.maxExternalBytes ?? 100 * 1024 * 1024;
  }

  check() {
    if (this.timeout && Date.now() >= this.deadline) {
      throw new TimeoutError(this.timeout);
    }
    // Other resolver branches can still be in flight when a sibling exhausts a limit.
    this.steps.check();
    this.merges.check();
    if (this.identifierChars > 5_000_000) {
      throw new RangeError("Too many distinct URI scopes for schema identifiers");
    }
    if (this.documents > this.maxDocuments) {
      throw new RangeError(`Exceeded maxExternalDocuments (${this.maxDocuments}) while resolving references.`);
    }
    if (this.bytes > this.maxBytes) {
      throw new RangeError(`Exceeded maxExternalBytes (${this.maxBytes}) while resolving references.`);
    }
  }

  /** Stop waiting for an asynchronous plugin. A late result must never resume parsing. */
  async waitFor<T>(run: () => Promise<T>): Promise<T> {
    this.check();
    const remaining = this.timeout ? this.deadline - Date.now() : Infinity;
    // A disabled timeout needs no timer. Larger delays overflow setTimeout.
    if (remaining > 0x7fffffff) {
      const result = await run();
      this.check();
      return result;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(this.timeout)), remaining);
      });
      const result = await Promise.race([run(), expired]);
      this.check();
      return result;
    } catch (error) {
      // A synchronous plugin may finish with an error after its time ran out.
      this.check();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Bound expanded relative IDs before registering them as string keys. */
  addIdentifier(uri: string) {
    this.identifierChars += uri.length;
    this.check();
  }

  /** Keep concurrent responses bounded. Release the slot before crawling descendants. */
  async loadExternal<T>(load: () => Promise<T>) {
    this.documents++;
    this.check();
    if (this.activeLoads < 8) {
      this.activeLoads++;
    } else {
      await new Promise<void>((ready) => this.waiting.push(ready));
    }
    try {
      this.check();
      return await load();
    } finally {
      const next = this.waiting.shift();
      if (next) {
        next();
      } else {
        this.activeLoads--;
      }
    }
  }

  addData(data: string | object) {
    if (typeof data === "string") {
      this.bytes += 2 * data.length;
    } else if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) {
      this.bytes += data.byteLength;
    } else if (isObject(data)) {
      // Custom resolvers can return an already parsed document.
      countData(new Set([data]), (bytes) => {
        this.bytes += bytes;
        this.check();
      });
    }
    this.check();
  }
}

/** Count strings and backing buffers once per object graph, without invoking accessors. */
export function countData(objects: Set<object>, addBytes: (bytes: number) => void, properties?: Budget) {
  for (const node of objects) {
    if (ArrayBuffer.isView(node)) {
      // structuredClone copies the entire backing buffer, even for a slice.
      objects.add(node.buffer);
      continue;
    }
    if (node instanceof ArrayBuffer) {
      addBytes(node.byteLength);
      continue;
    }
    const keys = Object.keys(node);
    properties?.add(keys.length);
    for (const key of keys) {
      addBytes(2 * key.length);
      const child: unknown = Object.getOwnPropertyDescriptor(node, key)?.value;
      if (typeof child === "string") {
        addBytes(2 * child.length);
      } else if (isObject(child)) {
        objects.add(child);
      }
    }
  }
}

/**
 * Nested pointers depend on the active chain, so a reusable shortcut is not always possible.
 * Allow the common short lookups independently, then charge the operation for additional work.
 */
export class LookupSteps {
  static readonly allowance = 50;
  private free: number = LookupSteps.allowance;

  constructor(private readonly total: Budget) {}

  reset() {
    this.free = LookupSteps.allowance;
  }

  add(count: number) {
    if (count <= this.free) {
      this.free -= count;
      return;
    }
    // Following one hop or pointer token costs more than visiting a single property.
    this.total.add(10 * (count - this.free));
    this.free = 0;
  }

  pointer(path: string, tokens: string[]) {
    this.add(1 + tokens.length + Math.floor(path.length / 256));
  }

  /** A legacy slash lookup scans the object's property names even if it finds no match. */
  addNames(count: number) {
    this.total.add(Math.floor(count / 8));
  }
}

export type ReferenceSources = WeakMap<object, Map<string, Record<string, unknown>>>;

/** Shared only by the pointer lookups of one bundle or dereference pass, or of one call to `$refs`. */
export class ResolutionContext {
  private readonly chains = new Map<string, { next: string; path: string; indirections: number }>();
  /** The steps of the lookup in progress */
  readonly lookup: LookupSteps;

  // An earlier in-place replacement must not change the siblings a later
  // merge sees. Keep the authored slots for just this dereference pass.
  sources?: ReferenceSources;

  constructor(readonly limits = new OperationLimits()) {
    this.lookup = new LookupSteps(limits.steps);
  }

  rememberSource(parent: object, key: string, value: Record<string, unknown>) {
    const sources: ReferenceSources = (this.sources ??= new WeakMap());
    let properties = sources.get(parent);
    if (!properties) {
      properties = new Map();
      sources.set(parent, properties);
    }
    properties.set(key, value);
  }

  /** Walk overlong chains normally to report the exact link that exceeds maxDepth. */
  getShortcut(path: string, next: string, remainingDepth: number) {
    const cached = this.chains.get(path);
    return cached?.next === next && cached.indirections <= remainingDepth ? cached : undefined;
  }

  /** The final hop already points directly to the target or used an existing shortcut. */
  rememberChain(start: string, hops: string[], target: string, indirections: number) {
    for (let i = 0; i + 1 < hops.length; i++) {
      this.chains.set(start, { next: hops[i], path: target, indirections: indirections - i });
      start = hops[i];
    }
  }
}
