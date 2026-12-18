import next from "./next.js";

export type Callback<T> = (err: Error | null, result?: T) => void;
export default function maybe<T>(cb: Callback<T> | undefined, promise: Promise<T>): Promise<T> | void {
  if (cb) {
    promise.then(
      function (result) {
        next(function () {
          cb(null, result);
        });
      },
      function (reason: unknown) {
        // Plugins and user-defined getters can throw arbitrary values.
        const error =
          reason instanceof Error
            ? reason
            : new Error(typeof reason === "string" ? reason : "Operation failed", { cause: reason });
        next(function () {
          cb(error);
        });
      },
    );
    return undefined;
  } else {
    return promise;
  }
}
