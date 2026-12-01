import { describe, it, expect } from "vitest";
import { AuthClient } from "@supabase/supabase-js";

import { createCookieStorage } from "./createCookieStorage";
import { createServerClient } from "./createServerClient";
import { MAX_CHUNK_SIZE, stringToBase64URL } from "./utils";

const SUPABASE_URL = "https://project-ref.supabase.co";
const STORAGE_KEY = "sb-project-ref-auth-token";

function cookieJar(initial: { name: string; value: string }[] = []) {
  const jar = new Map(initial.map(({ name, value }) => [name, value]));

  return {
    jar,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (
        cookies: {
          name: string;
          value: string;
          options: { maxAge?: number };
        }[],
      ) => {
        for (const { name, value, options } of cookies) {
          if (!value || options.maxAge === 0) {
            jar.delete(name);
          } else {
            jar.set(name, value);
          }
        }
      },
    },
  };
}

function session(userId: string) {
  return {
    token_type: "bearer",
    access_token: "<access-token>",
    refresh_token: "<refresh-token>",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    user: { id: userId },
  };
}

function serverClient(cookies: ReturnType<typeof cookieJar>["cookies"]) {
  return createServerClient(SUPABASE_URL, "publishable-key", {
    cookies,
    global: {
      fetch: async () => {
        throw new Error("Should not be called");
      },
    },
  });
}

describe("createCookieStorage", () => {
  it("writes cookies createServerClient reads", async () => {
    const { cookies, jar } = cookieJar();
    const { storage } = createCookieStorage({ cookies });

    expect(storage.isServer).toBe(false);

    await storage.setItem(STORAGE_KEY, JSON.stringify(session("<user-id>")));

    expect(jar.get(STORAGE_KEY)?.startsWith("base64-")).toBe(true);

    const {
      data: { session: stored },
    } = await serverClient(cookies).auth.getSession();

    expect(stored?.user.id).toEqual("<user-id>");
  });

  it("chunks large values and reads them back", async () => {
    const { cookies, jar } = cookieJar();
    const { storage } = createCookieStorage({ cookies });
    const large = JSON.stringify(session("x".repeat(MAX_CHUNK_SIZE * 2)));

    await storage.setItem(STORAGE_KEY, large);

    expect(jar.has(`${STORAGE_KEY}.0`)).toBe(true);
    expect(jar.has(`${STORAGE_KEY}.1`)).toBe(true);
    expect(await storage.getItem(STORAGE_KEY)).toEqual(large);

    await storage.removeItem(STORAGE_KEY);
    expect([...jar.keys()]).toEqual([]);
  });

  it("gives an auth-only client the session written by the SSR clients", async () => {
    const { cookies } = cookieJar([
      {
        name: STORAGE_KEY,
        value:
          "base64-" + stringToBase64URL(JSON.stringify(session("<user-id>"))),
      },
    ]);
    const { storage } = createCookieStorage({ cookies });

    const auth = new AuthClient({
      url: `${SUPABASE_URL}/auth/v1`,
      headers: { apikey: "publishable-key" },
      storageKey: STORAGE_KEY,
      storage,
      flowType: "pkce",
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: true,
      fetch: async () => {
        throw new Error("Should not be called");
      },
    });

    const {
      data: { session: stored },
    } = await auth.getSession();

    expect(stored?.user.id).toEqual("<user-id>");
  });

  it("honors cookieEncoding and cookieOptions", async () => {
    const written: { name: string; value: string; options: object }[] = [];
    const { storage } = createCookieStorage({
      cookies: { getAll: () => [], setAll: (c) => void written.push(...c) },
      cookieOptions: { path: "/app" },
      cookieEncoding: "raw",
    });

    await storage.setItem(STORAGE_KEY, "{}");

    expect(written).toEqual([
      {
        name: STORAGE_KEY,
        value: "{}",
        options: expect.objectContaining({ path: "/app" }),
      },
    ]);
  });
});
