const next: (callback: () => void) => void =
  typeof process !== "undefined" && typeof process.nextTick === "function"
    ? process.nextTick
    : typeof setImmediate === "function"
      ? setImmediate
      : (callback) => setTimeout(callback, 0);

export default next;
