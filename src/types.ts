import type { SerializeOptions } from "cookie";

/** @category Types */
export type CookieOptions = Partial<SerializeOptions>;
/** @category Types */
export type CookieOptionsWithName = { name?: string } & CookieOptions;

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
   * @experimental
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

/**
 * Cookie methods for `createServerClient` in which `setAll` is optional.
 *
 * Prefer {@link CookieMethodsServerReadWrite} or
 * {@link CookieMethodsServerReadOnly}, which make leaving out `setAll` an
 * explicit choice. Passing a value of this type to `createServerClient`
 * without `setAll` resolves to a deprecated overload.
 *
 * @category Types
 */
export type CookieMethodsServer = {
  /**
   * If set to `tokens-only`, only the user's access and refresh tokens will be encoded in cookies. The user object will be encoded in memory if the `userStorage` option is not provided when creating the client. Unset value defaults to `user-and-tokens`.
   *
   * You should keep this option the same between `createBrowserClient()` and `createServerClient()`. When set to `tokens-only` accessing the `user` property on the data returned from `getSession()` will not be possible. Use `getUser()` or preferably `getClaims()` instead.
   *
   * @experimental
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

  /**
   * Declares that this client cannot write cookies. See
   * {@link CookieMethodsServerReadOnly}.
   */
  readOnly?: boolean;
};

/**
 * Cookie methods for a server client that can write cookies: a proxy or
 * middleware, a route handler or a Server Action.
 *
 * @category Types
 */
export type CookieMethodsServerReadWrite = {
  /**
   * If set to `tokens-only`, only the user's access and refresh tokens will be encoded in cookies. The user object will be encoded in memory if the `userStorage` option is not provided when creating the client. Unset value defaults to `user-and-tokens`.
   *
   * You should keep this option the same between `createBrowserClient()` and `createServerClient()`. When set to `tokens-only` accessing the `user` property on the data returned from `getSession()` will not be possible. Use `getUser()` or preferably `getClaims()` instead.
   *
   * @experimental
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
  setAll: SetAllCookies;

  readOnly?: false;
};

/**
 * Cookie methods for a server client that cannot write cookies, such as one
 * used while rendering a React Server Component.
 *
 * `readOnly: true` makes the choice explicit, so that a cookie store passed
 * without `setAll` by mistake fails to compile instead. The client still
 * refreshes an expired session when it reads it; the refreshed cookies cannot
 * be written and are dropped with a warning, so refresh the session in a
 * proxy or middleware that can write cookies.
 *
 * @category Types
 */
export type CookieMethodsServerReadOnly = {
  /**
   * If set to `tokens-only`, only the user's access and refresh tokens will be encoded in cookies. The user object will be encoded in memory if the `userStorage` option is not provided when creating the client. Unset value defaults to `user-and-tokens`.
   *
   * You should keep this option the same between `createBrowserClient()` and `createServerClient()`. When set to `tokens-only` accessing the `user` property on the data returned from `getSession()` will not be possible. Use `getUser()` or preferably `getClaims()` instead.
   *
   * @experimental
   */
  encode?: "user-and-tokens" | "tokens-only";

  getAll: GetAllCookies;

  setAll?: never;

  readOnly: true;
};
