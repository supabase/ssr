// IMPORTANT: this file MUST stay free of top-level side effects so the
// package can advertise `"sideEffects": false` in package.json. Any new
// runtime initialization belongs inside a function called explicitly by a
// consumer entry point (createBrowserClient / createServerClient), not at
// module load time.

export * from "./createBrowserClient.js";
export * from "./createServerClient.js";
export * from "./types.js";
export * from "./utils/index.js";
export { clearAuthCookiesAtScopes } from "./clearAuthCookiesAtScopes.js";
export { warnIfUsingDeprecatedAuthHelpersPackage } from "./warnDeprecatedPackage.js";
