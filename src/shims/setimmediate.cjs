// Replaces the `setimmediate` polyfill (uses `new Function`); jszip only needs the global to exist.
globalThis.setImmediate ??= (fn, ...args) => setTimeout(fn, 0, ...args);
