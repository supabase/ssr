import { AuthClient } from "@supabase/supabase-js";
import type { GoTrueClientOptions } from "@supabase/supabase-js";

import {
  applyServerStorageOnAuthStateChange,
  createStorageFromOptions,
} from "./cookies";
import type { CookieMethodsServer, CookieOptionsWithName } from "./types";
import { memoryLocalStorageAdapter } from "./utils/helpers";
import { VERSION } from "./version";

/**
 * Creates only the Supabase Auth client for use on the server, backed by the
 * same cookie storage as {@link createServerClient}.
 *
 * It is meant for a proxy or middleware that only refreshes the session and
 * writes the cookies back: it builds an `AuthClient` without the PostgREST,
 * Storage, Functions and Realtime clients that `createServerClient` also
 * constructs, so a bundler can leave their code out. Cookie handling is the
 * same: the session is read with `getAll`, and changes are written with
 * `setAll` together with the cache headers after `TOKEN_REFRESHED`,
 * `SIGNED_OUT` and the other session events.
 *
 * Use `createServerClient` when the same code also queries the database.
 *
 * @example
 * ```ts
 * const auth = createServerAuthClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
 *   cookies: {
 *     getAll: () => request.cookies.getAll(),
 *     setAll: (cookiesToSet, headers) => {
 *       // write cookiesToSet and headers to the response
 *     },
 *   },
 * });
 *
 * await auth.getClaims();
 * ```
 *
 * @param supabaseUrl The URL of the Supabase project.
 * @param supabaseKey The publishable (or `anon`) API key of the project.
 * @param options.cookies The `getAll` and `setAll` cookie methods.
 * @param options.cookieOptions Options for the cookies that are written.
 * `cookieOptions.name` is also the storage key.
 * @param options.cookieEncoding Defaults to `"base64url"`, as in
 * `createServerClient`.
 * @param options.auth Auth client options. The storage, flow type and refresh
 * settings are fixed, as in `createServerClient`.
 * @param options.global A custom `fetch` and extra request headers.
 *
 * @category Clients
 */
export function createServerAuthClient(
  supabaseUrl: string,
  supabaseKey: string,
  options: {
    cookies: CookieMethodsServer;
    cookieOptions?: CookieOptionsWithName;
    cookieEncoding?: "raw" | "base64url";
    auth?: Pick<
      GoTrueClientOptions,
      | "storageKey"
      | "userStorage"
      | "debug"
      | "throwOnError"
      | "experimental"
      | "lock"
      | "lockAcquireTimeout"
    >;
    global?: {
      fetch?: typeof fetch;
      headers?: Record<string, string>;
    };
  },
): InstanceType<typeof AuthClient> {
  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      `Your project's URL and Key are required to create a Supabase client!\n\nCheck your Supabase project's API settings to find these values\n\nhttps://supabase.com/dashboard/project/_/settings/api`,
    );
  }

  const cookieEncoding = options.cookieEncoding ?? "base64url";
  const { storage, getAll, setAll, setItems, removedItems } =
    createStorageFromOptions({ ...options, cookieEncoding }, true);

  const baseUrl = new URL(
    supabaseUrl.endsWith("/") ? supabaseUrl : `${supabaseUrl}/`,
  );

  const auth = new AuthClient({
    storageKey:
      options.cookieOptions?.name ??
      `sb-${baseUrl.hostname.split(".")[0]}-auth-token`,
    ...options.auth,
    url: new URL("auth/v1", baseUrl).href,
    headers: {
      Authorization: `Bearer ${supabaseKey}`,
      apikey: supabaseKey,
      ...options.global?.headers,
      "X-Client-Info": `supabase-ssr/${VERSION} createServerAuthClient`,
    },
    fetch: options.global?.fetch,
    flowType: "pkce",
    autoRefreshToken: false,
    detectSessionInUrl: false,
    persistSession: true,
    skipAutoInitialize: true,
    storage,
    ...(options.cookies.encode === "tokens-only"
      ? {
          userStorage: options.auth?.userStorage ?? memoryLocalStorageAdapter(),
        }
      : null),
    hasCustomAuthorizationHeader: Object.keys(
      options.global?.headers ?? {},
    ).some((key) => key.toLowerCase() === "authorization"),
  });

  applyServerStorageOnAuthStateChange(
    auth,
    { getAll, setAll, setItems, removedItems },
    { cookieOptions: options.cookieOptions ?? null, cookieEncoding },
  );

  return auth;
}
