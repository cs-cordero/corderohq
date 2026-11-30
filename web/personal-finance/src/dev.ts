// The guard on `window` lets a unit test import a module that imports this one. A test runs in Node.
export const IS_DEV =
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname.startsWith("dev."));
