import type { SerializeOptions } from "cookie";

/** @category Types */
export type CookieOptions = Partial<SerializeOptions>;
/** @category Types */
export type CookieOptionsWithName = { name?: string } & CookieOptions;

/**
 * How `createBrowserClient()` and `createServerClient()` write values to
 * cookies. Readers accept every format regardless of this option, so a client
 * configured with `base64url` reads cookies written with `compact`, and the
 * other way around.
 *
 * - `base64url` (default): the stored JSON is Base64-URL encoded and prefixed
 *   with `base64-`.
 * - `raw`: the stored JSON is written as-is. JSON is not a valid cookie value,
 *   so this is not recommended.
 * - `compact`: for use with `cookies.encode: "tokens-only"`. A tokens-only
 *   session is written as
 *   `tokens-v1.<access_token>~<refresh_token>~<expires_at>~<expires_in>`,
 *   without the JSON and Base64-URL overhead, which is about a third smaller.
 *   Every other value, such as a session that still carries the user object or
 *   a PKCE code verifier, is written as with `base64url`.
 *
 *   Only versions of this library that know the compact format can read it,
 *   and an older reader treats the cookie as a missing session. Enable it only
 *   when every client that reads the cookies (browser and server, and other
 *   apps that share them) runs a version that reads it.
 *
 * @category Types
 */
export type CookieEncoding = "raw" | "base64url" | "compact";

/** @category Types */
export type GetCookie = (
  name: string,
) => Promise<string | null | undefined> | string | null | undefined;

/** @category Types */
export type SetCookie = (
  name: string,
  value: string,
  options: CookieOptions,
) => Promise<void> | void;
/** @category Types */
export type RemoveCookie = (
  name: string,
  options: CookieOptions,
) => Promise<void> | void;

/** @category Types */
export type GetAllCookies = () =>
  | Promise<{ name: string; value: string }[] | null>
  | { name: string; value: string }[]
  | null;

/** @category Types */
export type SetAllCookies = (
  cookies: { name: string; value: string; options: CookieOptions }[],
  /**
   * Headers that must be set on the HTTP response alongside the cookies.
   * Responses that set auth cookies must not be cached by CDNs or
   * reverse proxies, otherwise one user's session token can be served
   * to a different user.
   *
   * For a server client, the cache headers are delivered only with the first
   * cookie write. A new server client must be created for each request;
   * reusing one across requests would leave later responses without the
   * required cache headers. This object is empty on later calls from the same
   * client.
   *
   * The library passes the following headers when auth cookies are set:
   * - `Cache-Control: private, no-cache, no-store, must-revalidate, max-age=0`
   * - `Expires: 0`
   * - `Pragma: no-cache`
   *
   * @example
   * ```ts
   * // Next.js middleware
   * setAll(cookiesToSet, headers) {
   *   cookiesToSet.forEach(({ name, value, options }) =>
   *     response.cookies.set(name, value, options)
   *   )
   *   Object.entries(headers).forEach(([key, value]) =>
   *     response.headers.set(key, value)
   *   )
   * }
   * ```
   */
  headers: Record<string, string>,
) => Promise<void> | void;

/** @category Types */
export type CookieMethodsBrowserDeprecated = {
  get: GetCookie;
  set: SetCookie;
  remove: RemoveCookie;
};

/** @category Types */
export type CookieMethodsBrowser = {
  /**
   * If set to true, only the user's session (access and refresh tokens) will be encoded in cookies. The user object will be encoded in local storage if the `userStorage` option is not provided when creating the client.
   *
   * You should keep this option the same between `createBrowserClient()` and `createServerClient()`. When set to `tokens-only` accessing the `user` property on the data returned from `getSession()` will only be possible if the user has already been stored in the separate storage. It's best to use `getClaims()` instead to avoid surprises.
   *
   * Combine it with `cookieEncoding: "compact"` to write the tokens without the JSON and Base64-URL overhead.
   */
  encode?: "user-and-tokens" | "tokens-only";

  /**
   * Required when reading cookies from a custom store. If both `getAll` and
   * `setAll` are omitted in a browser runtime, the client falls back to
   * reading via `document.cookie`. Tokens and PKCE code verifiers are still
   * persisted in cookies regardless of the `encode` option, so cookie access
   * (custom or fallback) is required for auth to work.
   */
  getAll?: GetAllCookies;
  /**
   * Required alongside `getAll` when using a custom cookie store. If both
   * `getAll` and `setAll` are omitted in a browser runtime, the client falls
   * back to writing via `document.cookie`.
   */
  setAll?: SetAllCookies;
};

/** @category Types */
export type CookieMethodsServerDeprecated = {
  get: GetCookie;
  set?: SetCookie;
  remove?: RemoveCookie;
};

/** @category Types */
export type CookieMethodsServer = {
  /**
   * If set to `tokens-only`, only the user's access and refresh tokens will be encoded in cookies. The user object will be encoded in memory if the `userStorage` option is not provided when creating the client. Unset value defaults to `user-and-tokens`.
   *
   * You should keep this option the same between `createBrowserClient()` and `createServerClient()`. When set to `tokens-only` accessing the `user` property on the data returned from `getSession()` will not be possible. Use `getUser()` or preferably `getClaims()` instead.
   *
   * Combine it with `cookieEncoding: "compact"` to write the tokens without the JSON and Base64-URL overhead.
   */
  encode?: "user-and-tokens" | "tokens-only";

  getAll: GetAllCookies;

  /**
   * Called by the Supabase Client to write cookies to the response after a
   * token refresh or auth state change.
   *
   * **IMPORTANT:** Call `await supabase.auth.getClaims()` (or `getSession()`/
   * `getUser()`) early in your request handler — before any response is
   * generated. If a token refresh completes after the HTTP response has
   * already been committed, the updated session cannot be written here and
   * will be lost, causing the next request to refresh again.
   *
   * **CDN and reverse proxy caching.**
   *
   * Token refreshes write `Set-Cookie` headers to the response. If your app is
   * behind a CDN or reverse proxy (e.g. CloudFront, Vercel Edge, Cloudflare),
   * set `Cache-Control: private, no-store` on routes that handle authentication
   * (typically your middleware) to prevent these responses from being cached.
   *
   * See the [official server-side rendering guides](https://supabase.com/docs/guides/auth/server-side)
   * for guidance on choosing between `getSession()`, `getUser()`, and `getClaims()`.
   */
  setAll?: SetAllCookies;
};
