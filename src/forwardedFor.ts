import type { ForwardedForOptions } from "./types";

type Fetch = typeof fetch;

/**
 * Grant types of `POST /auth/v1/token` that get `Sb-Forwarded-For`. These are
 * the server-side session flows. Captcha-protected grants (`password`,
 * `web3`) are left alone because Auth skips captcha verification for requests
 * made with the secret key.
 */
const FORWARDED_GRANT_TYPES = ["refresh_token", "pkce"];

/**
 * Wraps `fetch` so that session refreshes and PKCE code exchanges made by a
 * server client carry the end-user's IP address in `Sb-Forwarded-For`, which
 * Supabase Auth only honors for requests made with a secret API key. Every
 * other request is passed through unchanged.
 */
export function createForwardedForFetch(
  supabaseUrl: string,
  supabaseKey: string,
  { ip, secretKey }: ForwardedForOptions,
  customFetch?: Fetch,
): Fetch {
  // Mirrors how supabase-js derives the Auth URL from the project URL.
  const trimmedUrl = supabaseUrl.trim();
  const baseUrl = new URL(
    trimmedUrl.endsWith("/") ? trimmedUrl : `${trimmedUrl}/`,
  );
  const tokenUrl = `${new URL("auth/v1", baseUrl).href}/token`;

  return async (input, init) => {
    const doFetch = customFetch ?? fetch;

    if (!ip || (typeof input === "object" && !(input instanceof URL))) {
      return doFetch(input, init);
    }

    const url = new URL(input.toString());

    if (
      `${url.origin}${url.pathname}` !== tokenUrl ||
      init?.method?.toUpperCase() !== "POST" ||
      !FORWARDED_GRANT_TYPES.includes(url.searchParams.get("grant_type") ?? "")
    ) {
      return doFetch(input, init);
    }

    const headers = new Headers(init.headers);
    headers.set("apikey", secretKey);
    headers.set("sb-forwarded-for", ip);

    // The key is sent as a bearer token by default; the secret key replaces it.
    if (headers.get("authorization") === `Bearer ${supabaseKey}`) {
      headers.delete("authorization");
    }

    return doFetch(input, { ...init, headers });
  };
}
