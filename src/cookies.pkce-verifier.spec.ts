import { describe, expect, it } from "vitest";

import { createServerClient } from "./createServerClient";
import { parseCookieHeader } from "./utils/helpers";

/**
 * `getAll` reads the incoming request while `setAll` queues response cookies,
 * as in the README's middleware example. A PKCE verifier written earlier in the
 * same request is therefore never visible to `getAll`, and its removal has to
 * be derived from what this client already wrote.
 */
function createRequestScopedClient(pendingCookies: Array<{ name: string; value: string; options: any }>) {
  const request = new Request("https://app.example.invalid/signup");

  return createServerClient("https://example.supabase.co", "test-key", {
    cookies: {
      getAll: () => parseCookieHeader(request.headers.get("Cookie") ?? ""),
      setAll: (cookiesToSet) => {
        pendingCookies.push(...cookiesToSet);
      },
    },
    global: {
      fetch: async () =>
        new Response(JSON.stringify({ code: "weak_password", msg: "weak password" }), {
          status: 400,
          headers: {
            "content-type": "application/json",
            "x-supabase-api-version": "2024-01-01",
          },
        }),
    },
  } as any);
}

const cookieKind = (name: string) =>
  name.endsWith("-flows-code-verifier")
    ? "index"
    : /-flow-[^-]+-code-verifier$/.test(name)
      ? "slot"
      : "other";

describe("failed PKCE signup with request-scoped cookies", () => {
  it("clears the per-flow verifier and the pending-flow index in the response", async () => {
    const pendingCookies: Array<{ name: string; value: string; options: any }> = [];
    const supabase = createRequestScopedClient(pendingCookies);

    const { error } = await supabase.auth.signUp({
      email: "user@example.invalid",
      password: "test-password",
    });

    expect(error?.status).toBe(400);

    const maxAgeByName = new Map<string, number>();
    for (const { name, options } of pendingCookies) {
      maxAgeByName.set(name, options?.maxAge);
    }

    // The fixed legacy verifier key is buffered on purpose and is not part of
    // this report; only the per-flow slot and the pending-flow index are.
    const remaining = [...maxAgeByName.entries()]
      .filter(([name]) => cookieKind(name) !== "other")
      .filter(([, maxAge]) => maxAge !== 0)
      .map(([name, maxAge]) => `${cookieKind(name)}:${maxAge}`);

    expect(remaining).toEqual([]);
  });
});
