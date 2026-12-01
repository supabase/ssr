import type { Session } from "@supabase/supabase-js";

import { decodeChunkedCookieValue } from "./cookies";
import type { CookieOptionsWithName, GetAllCookies } from "./types";
import { combineChunks } from "./utils";

/**
 * The session as `createServerClient` and `createBrowserClient` store it in
 * cookies. `user` is absent when `cookies.encode` is `"tokens-only"`.
 *
 * @category Types
 */
export type CookieSession = Pick<Session, "access_token" | "refresh_token"> &
  Partial<Omit<Session, "access_token" | "refresh_token">>;

/**
 * Returns the name of the auth cookie the clients in this package use for a
 * project: `cookieOptions.name` when it is set, otherwise the supabase-js
 * default storage key, `sb-<first label of the hostname>-auth-token`.
 *
 * A large session is split across chunk cookies named `<name>.0`, `<name>.1`
 * and so on. {@link readSessionFromCookies} reads both forms.
 *
 * @param supabaseUrl The Supabase project URL passed to the client.
 * @param cookieOptions The `cookieOptions` passed to the client, if any.
 */
export function getAuthCookieName(
  supabaseUrl: string,
  cookieOptions?: CookieOptionsWithName | null,
): string {
  if (cookieOptions?.name) {
    return cookieOptions.name;
  }

  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}

/**
 * Reads the stored session from the request cookies without creating a
 * client. It combines chunked cookies and decodes the `base64-` encoding the
 * same way the clients do.
 *
 * It never calls Supabase Auth, never refreshes and never verifies the access
 * token. Like `getSession()` on the server, the result comes from a cookie the
 * client controls and must not be trusted for authorization. Use it for
 * decisions such as whether a refresh is due, and call `getClaims()` or
 * `getUser()` before trusting the identity.
 *
 * @param getAll Returns the request cookies, like the `getAll` cookie method.
 * @param options.cookieName The auth cookie name, usually from
 * {@link getAuthCookieName}.
 *
 * @returns The stored session, or `null` when the cookie is absent, cannot be
 * decoded, combines chunks from different writes, or holds no tokens.
 */
export async function readSessionFromCookies(
  getAll: GetAllCookies,
  options: { cookieName: string },
): Promise<CookieSession | null> {
  const cookies = (await getAll()) ?? [];
  const combined = await combineChunks(
    options.cookieName,
    (chunkName: string) =>
      cookies.find(({ name }) => name === chunkName)?.value ?? null,
  );

  if (!combined) {
    return null;
  }

  const decoded = decodeChunkedCookieValue(combined);

  if (!decoded) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(decoded);
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as CookieSession).access_token !== "string" ||
    typeof (parsed as CookieSession).refresh_token !== "string"
  ) {
    return null;
  }

  return parsed as CookieSession;
}
