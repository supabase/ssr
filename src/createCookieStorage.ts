import { createStorageFromOptions } from "./cookies";
import type {
  CookieMethodsBrowser,
  CookieMethodsBrowserDeprecated,
  CookieOptionsWithName,
} from "./types";

/**
 * The storage `createBrowserClient` passes to supabase-js as `auth.storage`.
 *
 * @category Types
 */
export type CookieStorage = {
  isServer: false;
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
};

/**
 * Creates the cookie storage `createBrowserClient` uses, so a client built
 * directly on `@supabase/auth-js` (for example an auth-only browser client
 * that leaves out PostgREST, Storage and Functions) reads and writes the same
 * session cookies as `createBrowserClient` and `createServerClient`.
 *
 * The storage chunks large values across cookies, applies the `base64-`
 * encoding, treats chunks from different writes as absent, and clears stale
 * chunks and PKCE verifier cookies, exactly as `createBrowserClient` does.
 *
 * Pass the same `cookies`, `cookieOptions` and `cookieEncoding` you would pass
 * to `createBrowserClient`, and use `cookieOptions.name` (or the default
 * `sb-<project ref>-auth-token`) as the auth client's `storageKey`. Set
 * `flowType: "pkce"`, as `createBrowserClient` does, so server-side code
 * exchange can read the code verifier cookie.
 *
 * @example
 * ```ts
 * import { AuthClient } from "@supabase/supabase-js";
 * import { createCookieStorage } from "@supabase/ssr";
 *
 * const { storage } = createCookieStorage();
 * const auth = new AuthClient({
 *   url: `${SUPABASE_URL}/auth/v1`,
 *   headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
 *   storageKey: "sb-<project ref>-auth-token",
 *   storage,
 *   flowType: "pkce",
 * });
 * ```
 *
 * @param options.cookies Cookie methods. In a browser, omit them to use
 * `document.cookie`.
 * @param options.cookieOptions Options for the cookies that are written.
 * @param options.cookieEncoding Defaults to `"base64url"`, as in
 * `createBrowserClient`.
 *
 * @category Clients
 */
export function createCookieStorage(options?: {
  cookies?: CookieMethodsBrowser | CookieMethodsBrowserDeprecated;
  cookieOptions?: CookieOptionsWithName;
  cookieEncoding?: "raw" | "base64url";
}): { storage: CookieStorage } {
  const { storage } = createStorageFromOptions(
    {
      ...options,
      cookieEncoding: options?.cookieEncoding ?? "base64url",
    },
    false,
  );

  return { storage: storage as CookieStorage };
}
