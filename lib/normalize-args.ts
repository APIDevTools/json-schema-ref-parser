import { getNewOptions, type Options, type ParserOptions } from "./options.js";
import type { JSONSchema } from "./types/index.js";
import type { Callback } from "./util/maybe.js";

// The schema is an unvalidated input (for example, the result of loading
// YAML). Bundle and dereference can return a different shape from the input.
export type InputArguments<O, Input = unknown> =
  | [schema: Input, options?: O | undefined]
  | [path: string, schema: Input, options: O];

export type ContinueOnErrorArguments<O> =
  | [schema: unknown, options: O & { continueOnError: true }]
  | [path: string, schema: unknown, options: O & { continueOnError: true }];

export type CallbackArguments<O, C, Input = unknown> =
  | [schema: Input, callback: C]
  | [schema: Input, options: O, callback: C]
  | [path: string, schema: Input, options: O, callback: C];

export type OperationArguments<O, C, Input = unknown> = InputArguments<O, Input> | CallbackArguments<O, C, Input>;

export interface NormalizedArguments<S extends object, Result = S | boolean | null, Input = unknown> {
  path: string;
  schema: Input | undefined;
  options: Options<S>;
  callback: Callback<Result> | undefined;
}

function hasCallback<O, Result, Input>(
  args: OperationArguments<O, Callback<Result>, Input>,
): args is CallbackArguments<O, Callback<Result>, Input> {
  return typeof args[args.length - 1] === "function";
}

/**
 * The final argument can be a callback, even if reading the options or
 * cloning the input fails before normalization completes.
 */
export function getCallback<Result, O>(args: OperationArguments<O, Callback<Result>>): Callback<Result> | undefined {
  if (hasCallback(args)) {
    return args.length === 4 ? args[3] : args.length === 3 ? args[2] : args[1];
  }
  return undefined;
}

/**
 * Normalizes the given arguments, accounting for optional args.
 * Operations that delegate to parse can defer cloning until that call.
 */
export default function normalizeArgs<
  S extends object = JSONSchema,
  O extends ParserOptions<S> = ParserOptions<S>,
  Result = S | boolean | null,
  Input = S | boolean | string,
>(args: OperationArguments<O, Callback<Result>, Input>, cloneSchema = true): NormalizedArguments<S, Result, Input> {
  const path = typeof args[0] === "string" ? args[0] : "";
  let schema: Input | undefined;
  let settings: O | undefined;
  let callback: Callback<Result> | undefined;
  if (hasCallback(args)) {
    if (args.length === 4) {
      [, schema, settings, callback] = args;
    } else {
      schema = typeof args[0] === "string" ? undefined : args[0];
      if (args.length === 3) {
        [, settings, callback] = args;
      } else {
        callback = args[1];
      }
    }
  } else if (args.length === 3) {
    [, schema, settings] = args;
  } else {
    schema = typeof args[0] === "string" ? undefined : args[0];
    settings = args[1];
  }

  const options = getNewOptions<S>(settings);
  if (cloneSchema) {
    schema = copyInput(schema, options.mutateInputSchema);
  }
  return { path, schema, options, callback };
}

export function copyInput<T>(schema: T, mutate = true): T {
  return !mutate && schema !== null && typeof schema === "object" ? structuredClone(schema) : schema;
}
