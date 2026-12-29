import { describe, expect, it } from "vitest";

import { createServerClient } from "./createServerClient";
import { parseCookieHeader } from "./utils/helpers";

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

function session(exp: number) {
  const access_token = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({
    sub: "00000000-0000-0000-0000-000000000001",
    role: "authenticated",
    aud: "authenticated",
    exp,
  })}.signature`;

  return {
    access_token,
    refresh_token: "refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user: { id: "00000000-0000-0000-0000-000000000001" },
  };
}

/**
 * `getAll` reads the incoming request, so a session written during this request
 * is only ever present in the queued response cookies. Signing out in the same
 * request has to clear it from there.
 */
describe("sign out after the session was written in the same request", () => {
  it("clears the session cookie it wrote earlier", async () => {
    const pendingCookies: Array<{ name: string; value: string; options: any }> = [];
    const body = session(now() + 3600);

    const supabase = createServerClient("https://example.supabase.co", "test-key", {
      cookies: {
        getAll: () => parseCookieHeader(""),
        setAll: (cookiesToSet) => {
          pendingCookies.push(...cookiesToSet);
        },
      },
      global: {
        fetch: async (input: any) => {
          const url = String(input?.url ?? input);
          if (url.includes("/logout")) {
            return new Response(null, { status: 204 });
          }
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-supabase-api-version": "2024-01-01",
            },
          });
        },
      },
    } as any);

    const { error } = await supabase.auth.signInWithPassword({
      email: "user@example.invalid",
      password: "test-password",
    });
    expect(error).toBeNull();

    const written = pendingCookies.filter(({ name }) => name.includes("-auth-token"));
    expect(written.length).toBeGreaterThan(0);

    await supabase.auth.signOut();

    const maxAgeByName = new Map<string, number>();
    for (const { name, options } of pendingCookies) {
      if (name.includes("-auth-token")) maxAgeByName.set(name, options?.maxAge);
    }
    expect([...maxAgeByName.entries()].filter(([, maxAge]) => maxAge !== 0)).toEqual([]);
  });
});
