import { describe, it, expect, vi } from "vitest";

import { createServerAuthClient } from "./createServerAuthClient";
import { stringToBase64URL } from "./utils";

const SUPABASE_URL = "https://project-ref.supabase.co";

function sessionCookie(
  expiresAt: number,
  name = "sb-project-ref-auth-token",
  extra: object = { user: { id: "<user-id>" } },
) {
  return {
    name,
    value:
      "base64-" +
      stringToBase64URL(
        JSON.stringify({
          token_type: "bearer",
          access_token: "<access-token>",
          refresh_token: "<refresh-token>",
          expires_at: expiresAt,
          expires_in: expiresAt - Math.floor(Date.now() / 1000),
          ...extra,
        }),
      ),
  };
}

const refreshResponse = () =>
  new Response(
    JSON.stringify({
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      access_token: "<new-access-token>",
      refresh_token: "<new-refresh-token>",
      token_type: "bearer",
      user: { id: "<user-id>" },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );

describe("createServerAuthClient", () => {
  it("requires a URL and a key", () => {
    const cookies = { getAll: () => [], setAll: () => {} };

    expect(() => createServerAuthClient("", "key", { cookies })).toThrow();
    expect(() =>
      createServerAuthClient(SUPABASE_URL, "", { cookies }),
    ).toThrow();
  });

  it("reads a valid session from cookies without a network call", async () => {
    const setAll = vi.fn();
    const auth = createServerAuthClient(SUPABASE_URL, "publishable-key", {
      cookies: {
        getAll: () => [sessionCookie(Math.floor(Date.now() / 1000) + 300)],
        setAll,
      },
      global: {
        fetch: async () => {
          throw new Error("Should not be called");
        },
      },
    });

    const {
      data: { session },
    } = await auth.getSession();

    expect(session?.user.id).toEqual("<user-id>");
    expect(setAll).not.toHaveBeenCalled();
  });

  it("refreshes an expired session and writes cookies and cache headers once", async () => {
    const setAll = vi.fn();
    const fetch = vi.fn(async (input: any, init?: any) => {
      expect(input).toEqual(
        `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
      );
      expect(init.method).toEqual("POST");
      expect(init.headers.apikey).toEqual("publishable-key");
      expect(init.headers["X-Client-Info"]).toMatch(
        /^supabase-ssr\/.+ createServerAuthClient$/,
      );
      return refreshResponse();
    });

    const auth = createServerAuthClient(SUPABASE_URL, "publishable-key", {
      cookies: {
        getAll: () => [sessionCookie(Math.floor(Date.now() / 1000))],
        setAll,
      },
      global: { fetch },
    });

    const {
      data: { session },
    } = await auth.getSession();

    expect(session?.access_token).toEqual("<new-access-token>");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(setAll).toHaveBeenCalledTimes(1);

    const [cookies, headers] = setAll.mock.calls[0];
    expect(cookies).toEqual([
      expect.objectContaining({
        name: "sb-project-ref-auth-token",
        value: expect.stringMatching(/^base64-/),
      }),
    ]);
    expect(headers["Cache-Control"]).toMatch(/no-store/);
  });

  it("uses cookieOptions.name as the storage key", async () => {
    const auth = createServerAuthClient(SUPABASE_URL, "publishable-key", {
      cookieOptions: { name: "custom-name" },
      cookies: {
        getAll: () => [
          sessionCookie(Math.floor(Date.now() / 1000) + 300, "custom-name"),
        ],
        setAll: () => {},
      },
    });

    const {
      data: { session },
    } = await auth.getSession();

    expect(session?.access_token).toEqual("<access-token>");
  });

  it("clears the session cookies on sign out", async () => {
    const setAll = vi.fn();
    const auth = createServerAuthClient(SUPABASE_URL, "publishable-key", {
      cookies: {
        getAll: () => [sessionCookie(Math.floor(Date.now() / 1000) + 300)],
        setAll,
      },
      global: { fetch: async () => new Response(null, { status: 204 }) },
    });

    await auth.signOut();

    expect(setAll).toHaveBeenCalledTimes(1);
    expect(setAll.mock.calls[0][0]).toEqual([
      expect.objectContaining({
        name: "sb-project-ref-auth-token",
        value: "",
        options: expect.objectContaining({ maxAge: 0 }),
      }),
    ]);
  });

  it("reads a tokens-only session", async () => {
    const auth = createServerAuthClient(SUPABASE_URL, "publishable-key", {
      cookies: {
        encode: "tokens-only",
        getAll: () => [
          sessionCookie(
            Math.floor(Date.now() / 1000) + 300,
            "sb-project-ref-auth-token",
            {},
          ),
        ],
        setAll: () => {},
      },
    });

    const {
      data: { session },
    } = await auth.getSession();

    expect(session?.access_token).toEqual("<access-token>");
  });
});
