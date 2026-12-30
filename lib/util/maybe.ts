import next from "./next.js";

export type Callback<T> = (err: Error | null, result?: T) => void;

export default function maybe<T>(cb: Callback<T> | undefined, promise: Promise<T>): Promise<T> | void {
  if (!cb) {
    return promise;
  }
  promise.then(
    (result) => next(() => cb(null, result)),
    (reason: unknown) => {
      // Plugins and user-defined getters can throw arbitrary values.
      const error =
        reason instanceof Error
          ? reason
          : new Error(typeof reason === "string" ? reason : "Operation failed", { cause: reason });
      next(() => cb(error));
    },
  );
}
