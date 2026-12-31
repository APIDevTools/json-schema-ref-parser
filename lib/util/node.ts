import type * as Dns from "node:dns/promises";
import type * as Http from "node:http";
import type * as Https from "node:https";
import type * as Stream from "node:stream";
import type * as StreamPromises from "node:stream/promises";
import type * as Zlib from "node:zlib";

interface NodeModules {
  "node:dns/promises": typeof Dns;
  "node:http": typeof Http;
  "node:https": typeof Https;
  "node:stream": typeof Stream;
  "node:stream/promises": typeof StreamPromises;
  "node:zlib": typeof Zlib;
}

// A variable specifier keeps Node-only network dependencies out of browser bundles.
export function importNodeModule<K extends keyof NodeModules>(name: K): Promise<NodeModules[K]> {
  return import(name);
}
