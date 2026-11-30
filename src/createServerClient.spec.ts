import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { MAX_CHUNK_SIZE, stringToBase64URL } from "./utils";
import { CookieOptions } from "./types";
import { createServerClient } from "./createServerClient";
import { resetWarnOnceForTesting } from "./warnOnce";

describe("createServerClient", () => {
  describe("validation", () => {
    it("should throw an error on empty URL and anon key", async () => {
      expect(() => {
        createServerClient("URL", "", {
          cookies: {
            getAll() {
              return [];
            },

            setAll(cookiesToSet) {
              // no-op
            },
          },
        });
      }).toThrow();

      expect(() => {
        createServerClient("", "anon key", {
          cookies: {
            getAll() {
              return [];
            },

            setAll(cookiesToSet) {
              // no-op
            },
          },
        });
      }).toThrow();
    });
  });

  describe("use cases", () => {
    const storageKeys = [null, "custom-storage-key"];

    it("should not repeat cache headers across PKCE cookie writes", async () => {
      const cookieStore = new Map<string, string>();
      const responseHeaders = new Map<string, string>();
      let setAllCalls = 0;

      const supabase = createServerClient(
        "https://project-ref.supabase.co",
        "anon-key",
        {
          cookies: {
            getAll() {
              return [...cookieStore].map(([name, value]) => ({ name, value }));
            },

            setAll(cookiesToSet, headers) {
              setAllCalls += 1;

              cookiesToSet.forEach(({ name, value }) => {
                if (value) {
                  cookieStore.set(name, value);
                } else {
                  cookieStore.delete(name);
                }
              });

              Object.entries(headers).forEach(([name, value]) => {
                const normalizedName = name.toLowerCase();

                if (responseHeaders.has(normalizedName)) {
                  throw new Error(`"${name}" header is already set`);
                }

                responseHeaders.set(normalizedName, value);
              });
            },
          },

          global: {
            fetch: async () =>
              new Response("{}", {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
          },
        },
      );

      const { error } = await supabase.auth.signInWithOtp({
        email: "user@example.com",
      });

      expect(error).toBeNull();
      expect(setAllCalls).toEqual(3);
      expect(Object.fromEntries(responseHeaders)).toEqual({
        "cache-control":
          "private, no-cache, no-store, must-revalidate, max-age=0",
        expires: "0",
        pragma: "no-cache",
      });
    });

    storageKeys.forEach((storageKey) => {
      it(`should set PKCE code verifier correctly (storage key = ${storageKey})`, async () => {
        let setAllCalls = 0;
        let getAllCalls = 0;

        const setCookies: {
          name: string;
          value: string;
          options: CookieOptions;
        }[] = [];

        const supabase = createServerClient(
          "https://project-ref.supabase.co",
          "anon-key",
          {
            ...(storageKey ? { cookieOptions: { name: storageKey } } : null),
            cookies: {
              getAll() {
                getAllCalls += 1;

                return [];
              },

              setAll(cookiesToSet) {
                setAllCalls += 1;
                setCookies.push(...cookiesToSet);
              },
            },

            global: {
              fetch: async (a: any, b?: any) => {
                throw new Error("Should not be called");
              },
            },
          },
        );

        const {
          data: { url },
          error,
        } = await supabase.auth.signInWithOAuth({
          provider: "google",
          options: { skipBrowserRedirect: true },
        });

        expect(error).toBeNull();
        // since supabase-js 2.111.0 a flow start writes three keys (per-flow
        // verifier slot, flow index, legacy fixed verifier key) and the server
        // storage adapter flushes each one immediately
        expect(setAllCalls).toEqual(3);

        // change cookie values and the random flow id in slot cookie names to
        // fixed values so snapshots don't change due to randomness
        setCookies.forEach((obj) => {
          if (typeof obj.value === "string") {
            obj.value = "<RANDOM VALUE>";
          }
          obj.name = obj.name.replace(
            /-flow-[A-Za-z0-9_-]+-code-verifier$/,
            "-flow-<FLOW ID>-code-verifier",
          );
        });

        expect(setCookies).toMatchSnapshot();
      });

      it(`should set exchange PKCE code for session correctly (storage key = ${storageKey})`, async () => {
        let setAllCalls = 0;
        let getAllCalls = 0;

        const setCookies: {
          name: string;
          value: string;
          options: CookieOptions;
        }[] = [];

        const supabase = createServerClient(
          "https://project-ref.supabase.co",
          "anon-key",
          {
            ...(storageKey ? { cookieOptions: { name: storageKey } } : null),
            cookies: {
              getAll() {
                getAllCalls += 1;

                return [
                  {
                    name: storageKey
                      ? `${storageKey}-code-verifier`
                      : "sb-project-ref-auth-token-code-verifier",
                    value:
                      "base64-" +
                      stringToBase64URL(JSON.stringify("<RANDOM VALUE>")),
                  },
                ];
              },

              setAll(cookiesToSet) {
                setAllCalls += 1;
                setCookies.push(...cookiesToSet);
              },
            },

            global: {
              fetch: async (a: any, b?: any) => {
                if (
                  a.endsWith("/token?grant_type=pkce") &&
                  b.method === "POST"
                ) {
                  return new Response(
                    JSON.stringify({
                      expires_in: 3600,
                      expires_at: Math.floor(
                        new Date("2037-01-01T00:00:00Z").getTime() / 1000.0,
                      ), // to make sure the snapshot does not change with Date.now()
                      access_token: "<access-token>",
                      refresh_token: "<refresh-token>",
                      user: {
                        id: "<user-id-refresh-token>",
                        // to force chunking
                        email:
                          Array.from(
                            { length: MAX_CHUNK_SIZE },
                            () => "x",
                          ).join("") + "@example.com",
                      },
                    }),
                    {
                      status: 200,
                      headers: {
                        "Content-Type": "application/json; charset=UTF-8",
                      },
                    },
                  );
                } else {
                  throw new Error("Bad mock!");
                }
              },
            },
          },
        );

        const { data, error } =
          await supabase.auth.exchangeCodeForSession("<code>");

        expect(error).toBeNull();
        expect(setAllCalls).toEqual(1);
        expect(setCookies).toMatchSnapshot();
        expect(data).toMatchSnapshot();
      });

      it(`should refresh session correctly as typically used in middlewares (storage key = ${storageKey})`, async () => {
        let setAllCalls = 0;
        let getAllCalls = 0;

        const setCookies: {
          name: string;
          value: string;
          options: CookieOptions;
        }[] = [];

        const supabase = createServerClient(
          "https://project-ref.supabase.co",
          "anon-key",
          {
            ...(storageKey ? { cookieOptions: { name: storageKey } } : null),
            cookies: {
              getAll() {
                getAllCalls += 1;

                return [
                  {
                    name: storageKey ? storageKey : "sb-project-ref-auth-token",
                    value:
                      "base64-" +
                      stringToBase64URL(
                        JSON.stringify({
                          token_type: "bearer",
                          access_token: "<access-token-to-be-refreshed>",
                          refresh_token: "<initial-refresh-token>",
                          expires_at: Math.floor(Date.now() / 1000),
                          expires_in: 0,
                          user: {
                            id: "<user-to-be-refreshed>",
                          },
                        }),
                      ),
                  },
                ];
              },

              setAll(cookiesToSet) {
                setAllCalls += 1;
                setCookies.push(...cookiesToSet);
              },
            },

            global: {
              fetch: async (a: any, b?: any) => {
                if (typeof a !== "string" && typeof b !== "object") {
                  throw new Error("Bad mock!");
                }

                if (
                  a.endsWith("/token?grant_type=refresh_token") &&
                  b.method === "POST"
                ) {
                  return new Response(
                    JSON.stringify({
                      expires_in: 3600,
                      expires_at: Math.floor(
                        new Date("2037-01-01T00:00:00Z").getTime() / 1000.0,
                      ), // to make sure the snapshot does not change with Date.now()
                      access_token: "<access-token>",
                      refresh_token: "<refresh-token>",
                      user: {
                        id: "<user-id-refresh-token>",
                        // to force chunking
                        email:
                          Array.from(
                            { length: MAX_CHUNK_SIZE },
                            () => "x",
                          ).join("") + "@example.com",
                      },
                    }),
                    {
                      status: 200,
                      headers: {
                        "Content-Type": "application/json; charset=UTF-8",
                      },
                    },
                  );
                } else if (a.endsWith("/user") && b.method === "GET") {
                  return new Response(
                    JSON.stringify({
                      id: "<user-id-user>",
                    }),
                    {
                      status: 200,
                      headers: {
                        "Content-Type": "application/json; charset=UTF-8",
                      },
                    },
                  );
                } else {
                  throw new Error("Bad mock!");
                }
              },
            },
          },
        );

        const {
          data: { user },
          error,
        } = await supabase.auth.getUser();

        expect(error).toBeNull();
        expect(getAllCalls > 1).toBeTruthy();
        expect(setAllCalls).toEqual(1);

        expect(user).toMatchSnapshot();
        expect(setCookies).toMatchSnapshot();
      });

      it(`should not set cookies if the session does not need to be refreshed (storage key = ${storageKey})`, async () => {
        let setAllCalls = 0;
        let getAllCalls = 0;

        const supabase = createServerClient(
          "https://project-ref.supabase.co",
          "anon-key",
          {
            ...(storageKey ? { cookieOptions: { name: storageKey } } : null),
            cookies: {
              getAll() {
                getAllCalls += 1;

                return [
                  {
                    name: storageKey ? storageKey : "sb-project-ref-auth-token",
                    value:
                      "base64-" +
                      stringToBase64URL(
                        JSON.stringify({
                          token_type: "bearer",
                          access_token: "<access-token-to-be-refreshed>",
                          refresh_token: "<initial-refresh-token>",
                          expires_at: Math.floor(Date.now() / 1000) + 5 * 60, // expires in 5 mins
                          expires_in: 5 * 60,
                          user: {
                            id: "<user-to-be-refreshed>",
                          },
                        }),
                      ),
                  },
                ];
              },

              setAll(cookiesToSet) {
                setAllCalls += 1;
              },
            },

            global: {
              fetch: async (a: any, b?: any) => {
                if (typeof a !== "string" && typeof b !== "object") {
                  throw new Error("Bad mock!");
                }

                if (
                  a.endsWith("/token?grant_type=refresh_token") &&
                  b.method === "POST"
                ) {
                  throw new Error(
                    "Refreshing the session should not take place!",
                  );
                } else if (a.endsWith("/user") && b.method === "GET") {
                  return new Response(
                    JSON.stringify({
                      id: "<user-id-user>",
                    }),
                    {
                      status: 200,
                      headers: {
                        "Content-Type": "application/json; charset=UTF-8",
                      },
                    },
                  );
                } else {
                  throw new Error("Bad mock!");
                }
              },
            },
          },
        );

        const {
          data: { user },
          error,
        } = await supabase.auth.getUser();

        expect(getAllCalls > 1).toBeTruthy();
        expect(setAllCalls).toEqual(0);

        expect(error).toBeNull();
        expect(user).toMatchSnapshot();
      });

      it(`should return valid session via getSession() without calling initialize() (storage key = ${storageKey})`, async () => {
        let setAllCalls = 0;

        const supabase = createServerClient(
          "https://project-ref.supabase.co",
          "anon-key",
          {
            ...(storageKey ? { cookieOptions: { name: storageKey } } : null),
            cookies: {
              getAll() {
                return [
                  {
                    name: storageKey ? storageKey : "sb-project-ref-auth-token",
                    value:
                      "base64-" +
                      stringToBase64URL(
                        JSON.stringify({
                          token_type: "bearer",
                          access_token: "<valid-access-token>",
                          refresh_token: "<valid-refresh-token>",
                          expires_at: Math.floor(Date.now() / 1000) + 5 * 60, // expires in 5 mins
                          expires_in: 5 * 60,
                          user: {
                            id: "<valid-user-id>",
                          },
                        }),
                      ),
                  },
                ];
              },

              setAll(cookiesToSet) {
                setAllCalls += 1;
              },
            },

            global: {
              fetch: async (a: any, b?: any) => {
                throw new Error("Should not be called");
              },
            },
          },
        );

        const {
          data: { session },
          error,
        } = await supabase.auth.getSession();

        expect(error).toBeNull();
        expect(session).not.toBeNull();
        expect(session!.user.id).toEqual("<valid-user-id>");
        expect(setAllCalls).toEqual(0);
      });

      it(`getSession() reads from cookies without a network call; getUser() always contacts the auth server (storage key = ${storageKey})`, async () => {
        let fetchCalls = 0;

        const supabase = createServerClient(
          "https://project-ref.supabase.co",
          "anon-key",
          {
            ...(storageKey ? { cookieOptions: { name: storageKey } } : null),
            cookies: {
              getAll() {
                return [
                  {
                    name: storageKey ? storageKey : "sb-project-ref-auth-token",
                    value:
                      "base64-" +
                      stringToBase64URL(
                        JSON.stringify({
                          token_type: "bearer",
                          access_token: "<valid-access-token>",
                          refresh_token: "<valid-refresh-token>",
                          expires_at: Math.floor(Date.now() / 1000) + 5 * 60,
                          expires_in: 5 * 60,
                          user: {
                            id: "<valid-user-id>",
                          },
                        }),
                      ),
                  },
                ];
              },
              setAll() {},
            },

            global: {
              fetch: async (a: any, b?: any) => {
                fetchCalls += 1;

                if (a.endsWith("/user") && b.method === "GET") {
                  return new Response(
                    JSON.stringify({ id: "<valid-user-id>" }),
                    {
                      status: 200,
                      headers: {
                        "Content-Type": "application/json; charset=UTF-8",
                      },
                    },
                  );
                }

                throw new Error("Unexpected fetch call");
              },
            },
          },
        );

        // getSession() reads directly from the cookie — no network call
        const { data: sessionData, error: sessionError } =
          await supabase.auth.getSession();

        expect(sessionError).toBeNull();
        expect(sessionData.session).not.toBeNull();
        expect(sessionData.session!.user.id).toEqual("<valid-user-id>");
        expect(fetchCalls).toEqual(0);

        // getUser() always contacts the auth server to verify the token
        const { data: userData, error: userError } =
          await supabase.auth.getUser();

        expect(userError).toBeNull();
        expect(userData.user).not.toBeNull();
        expect(userData.user!.id).toEqual("<valid-user-id>");
        expect(fetchCalls).toEqual(1);
      });

      it(`should refresh expired session via getSession() without calling initialize() (storage key = ${storageKey})`, async () => {
        let setAllCalls = 0;

        const supabase = createServerClient(
          "https://project-ref.supabase.co",
          "anon-key",
          {
            ...(storageKey ? { cookieOptions: { name: storageKey } } : null),
            cookies: {
              getAll() {
                return [
                  {
                    name: storageKey ? storageKey : "sb-project-ref-auth-token",
                    value:
                      "base64-" +
                      stringToBase64URL(
                        JSON.stringify({
                          token_type: "bearer",
                          access_token: "<access-token-to-be-refreshed>",
                          refresh_token: "<initial-refresh-token>",
                          expires_at: Math.floor(Date.now() / 1000),
                          expires_in: 0,
                          user: {
                            id: "<user-to-be-refreshed>",
                          },
                        }),
                      ),
                  },
                ];
              },

              setAll(cookiesToSet) {
                setAllCalls += 1;
              },
            },

            global: {
              fetch: async (a: any, b?: any) => {
                if (
                  a.endsWith("/token?grant_type=refresh_token") &&
                  b.method === "POST"
                ) {
                  return new Response(
                    JSON.stringify({
                      expires_in: 3600,
                      expires_at: Math.floor(
                        new Date("2037-01-01T00:00:00Z").getTime() / 1000.0,
                      ),
                      access_token: "<new-access-token>",
                      refresh_token: "<new-refresh-token>",
                      user: {
                        id: "<refreshed-user-id>",
                      },
                    }),
                    {
                      status: 200,
                      headers: {
                        "Content-Type": "application/json; charset=UTF-8",
                      },
                    },
                  );
                } else {
                  throw new Error("Bad mock!");
                }
              },
            },
          },
        );

        const {
          data: { session },
          error,
        } = await supabase.auth.getSession();

        expect(error).toBeNull();
        expect(session).not.toBeNull();
        expect(session!.access_token).toEqual("<new-access-token>");
        expect(setAllCalls).toEqual(1);
      });
    });
  });

  describe("explicit session initialization", () => {
    it("should not auto-initialize on creation", async () => {
      let fetchCallCount = 0;

      createServerClient("https://project-ref.supabase.co", "publishable-key", {
        cookies: {
          getAll() {
            return [];
          },
          setAll() {},
        },
        global: {
          fetch: async () => {
            fetchCallCount++;
            return new Response("{}", { status: 200 });
          },
        },
      });

      // Give any async initialization a chance to run
      await new Promise((resolve) => setTimeout(resolve, 10));

      // Constructor must not trigger any network activity
      expect(fetchCallCount).toBe(0);
    });
  });

  describe("storage option", () => {
    let warnings: any[][];
    let warnSpy: any;

    beforeEach(() => {
      resetWarnOnceForTesting();
      warnings = [];
      warnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation((...args: any[]) => {
          warnings.push(args);
        });
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    it("warns when `auth.storage` is passed, since it is always ignored", () => {
      createServerClient("https://project-ref.supabase.co", "anon-key", {
        cookies: {
          getAll() {
            return [];
          },
          setAll() {
            // no-op
          },
        },
        auth: { storage: {} as any },
      });

      expect(warnings.some((args) => /auth\.storage/.test(args[0]))).toBe(true);
    });

    it("warns only once across multiple calls", () => {
      const options = {
        cookies: {
          getAll() {
            return [];
          },
          setAll() {
            // no-op
          },
        },
        auth: { storage: {} as any },
      };

      createServerClient(
        "https://project-ref.supabase.co",
        "anon-key",
        options,
      );
      createServerClient(
        "https://project-ref.supabase.co",
        "anon-key",
        options,
      );

      expect(
        warnings.filter((args) => /auth\.storage/.test(args[0])).length,
      ).toBe(1);
    });

    it("does not warn when `auth.storage` is not passed", () => {
      createServerClient("https://project-ref.supabase.co", "anon-key", {
        cookies: {
          getAll() {
            return [];
          },
          setAll() {
            // no-op
          },
        },
      });

      expect(warnings.some((args) => /auth\.storage/.test(args[0]))).toBe(
        false,
      );
    });

    it("still uses the cookie-backed storage even when `auth.storage` is passed", async () => {
      const customStorageCalls: string[] = [];

      const supabase = createServerClient(
        "https://project-ref.supabase.co",
        "anon-key",
        {
          cookies: {
            getAll() {
              return [
                {
                  name: "sb-project-ref-auth-token",
                  value:
                    "base64-" +
                    stringToBase64URL(
                      JSON.stringify({
                        token_type: "bearer",
                        access_token: "<valid-access-token>",
                        refresh_token: "<valid-refresh-token>",
                        expires_at: Math.floor(Date.now() / 1000) + 5 * 60, // expires in 5 mins
                        expires_in: 5 * 60,
                        user: {
                          id: "<valid-user-id>",
                        },
                      }),
                    ),
                },
              ];
            },

            setAll() {
              // no-op
            },
          },

          auth: {
            storage: {
              getItem: async (key: string) => {
                customStorageCalls.push(key);
                return null;
              },
              setItem: async (key: string) => {
                customStorageCalls.push(key);
              },
              removeItem: async (key: string) => {
                customStorageCalls.push(key);
              },
            },
          },

          global: {
            fetch: async () => {
              throw new Error("Should not be called");
            },
          },
        },
      );

      const {
        data: { session },
        error,
      } = await supabase.auth.getSession();

      expect(error).toBeNull();
      expect(session).not.toBeNull();
      expect(session!.user.id).toEqual("<valid-user-id>");
      expect(customStorageCalls).toEqual([]);
    });
  });
});

describe("createServerClient forwardedFor option", () => {
  const PUBLISHABLE_KEY = "sb_publishable_test";
  const SECRET_KEY = "sb_secret_test";
  const IP = "203.0.113.7";

  function sessionCookies(expired: boolean) {
    return [
      {
        name: "sb-project-ref-auth-token",
        value:
          "base64-" +
          stringToBase64URL(
            JSON.stringify({
              token_type: "bearer",
              access_token: "<access-token>",
              refresh_token: "<refresh-token>",
              expires_at: expired
                ? Math.floor(Date.now() / 1000)
                : Math.floor(Date.now() / 1000) + 3600,
              expires_in: expired ? 0 : 3600,
              user: { id: "<user-id>" },
            }),
          ),
      },
    ];
  }

  function mockFetch() {
    const calls: { url: string; method: string; headers: Headers }[] = [];

    const fetch = async (input: any, init?: any) => {
      const url = input.toString();
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
      });

      if (url.includes("/auth/v1/token?grant_type=")) {
        return new Response(
          JSON.stringify({
            expires_in: 3600,
            expires_at: Math.floor(
              new Date("2037-01-01T00:00:00Z").getTime() / 1000.0,
            ),
            access_token: "<new-access-token>",
            refresh_token: "<new-refresh-token>",
            user: { id: "<user-id>" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: "<user-id>" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    return { calls, fetch };
  }

  function createClient(
    fetch: ReturnType<typeof mockFetch>["fetch"],
    {
      expired = true,
      forwardedFor,
    }: {
      expired?: boolean;
      forwardedFor?: { ip: string | null; secretKey: string };
    } = {},
  ) {
    return createServerClient(
      "https://project-ref.supabase.co",
      PUBLISHABLE_KEY,
      {
        cookies: {
          getAll: () => sessionCookies(expired),
          setAll: () => {},
        },
        global: { fetch },
        ...(forwardedFor ? { forwardedFor } : null),
      },
    );
  }

  it("sends Sb-Forwarded-For with the secret key on session refreshes", async () => {
    const { calls, fetch } = mockFetch();
    const supabase = createClient(fetch, {
      forwardedFor: { ip: IP, secretKey: SECRET_KEY },
    });

    const {
      data: { session },
      error,
    } = await supabase.auth.getSession();

    expect(error).toBeNull();
    expect(session!.access_token).toEqual("<new-access-token>");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(
      /\/auth\/v1\/token\?grant_type=refresh_token$/,
    );
    expect(calls[0].headers.get("apikey")).toEqual(SECRET_KEY);
    expect(calls[0].headers.get("sb-forwarded-for")).toEqual(IP);
    expect(calls[0].headers.has("authorization")).toBe(false);
  });

  it("sends Sb-Forwarded-For with the secret key on PKCE code exchanges", async () => {
    const { calls, fetch } = mockFetch();
    const supabase = createServerClient(
      "https://project-ref.supabase.co",
      PUBLISHABLE_KEY,
      {
        cookies: {
          getAll: () => [
            {
              name: "sb-project-ref-auth-token-code-verifier",
              value:
                "base64-" + stringToBase64URL(JSON.stringify("<verifier>")),
            },
          ],
          setAll: () => {},
        },
        global: { fetch },
        forwardedFor: { ip: IP, secretKey: SECRET_KEY },
      },
    );

    const { error } = await supabase.auth.exchangeCodeForSession("<code>");

    expect(error).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/auth\/v1\/token\?grant_type=pkce$/);
    expect(calls[0].headers.get("apikey")).toEqual(SECRET_KEY);
    expect(calls[0].headers.get("sb-forwarded-for")).toEqual(IP);
    expect(calls[0].headers.has("authorization")).toBe(false);
  });

  it("does not change other Auth, PostgREST or password sign-in requests", async () => {
    const { calls, fetch } = mockFetch();
    const supabase = createClient(fetch, {
      expired: false,
      forwardedFor: { ip: IP, secretKey: SECRET_KEY },
    });

    await supabase.auth.getUser();
    await supabase.from("todos").select();
    await supabase.auth.signInWithPassword({
      email: "user@example.com",
      password: "password",
    });

    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      "GET https://project-ref.supabase.co/auth/v1/user",
      "GET https://project-ref.supabase.co/rest/v1/todos?select=*",
      "POST https://project-ref.supabase.co/auth/v1/token?grant_type=password",
    ]);

    calls.forEach(({ headers }) => {
      expect(headers.get("apikey")).toEqual(PUBLISHABLE_KEY);
      expect(headers.has("sb-forwarded-for")).toBe(false);
    });

    expect(calls[0].headers.get("authorization")).toEqual(
      "Bearer <access-token>",
    );
    expect(calls[1].headers.get("authorization")).toEqual(
      "Bearer <access-token>",
    );
  });

  it("does not change refresh requests when the option is absent", async () => {
    const { calls, fetch } = mockFetch();
    const supabase = createClient(fetch);

    await supabase.auth.getSession();

    expect(calls).toHaveLength(1);
    expect(calls[0].headers.get("apikey")).toEqual(PUBLISHABLE_KEY);
    expect(calls[0].headers.get("authorization")).toEqual(
      `Bearer ${PUBLISHABLE_KEY}`,
    );
    expect(calls[0].headers.has("sb-forwarded-for")).toBe(false);
  });

  it("does not change refresh requests when no client IP is known", async () => {
    const { calls, fetch } = mockFetch();
    const supabase = createClient(fetch, {
      forwardedFor: { ip: null, secretKey: SECRET_KEY },
    });

    await supabase.auth.getSession();

    expect(calls).toHaveLength(1);
    expect(calls[0].headers.get("apikey")).toEqual(PUBLISHABLE_KEY);
    expect(calls[0].headers.has("sb-forwarded-for")).toBe(false);
  });

  describe("in a browser", () => {
    beforeEach(() => {
      globalThis.window = { document: {} } as any;
    });

    afterEach(() => {
      delete (globalThis as any).window;
    });

    it("throws so the secret key is never used from a browser", () => {
      expect(() =>
        createClient(mockFetch().fetch, {
          forwardedFor: { ip: IP, secretKey: SECRET_KEY },
        }),
      ).toThrow(/forwardedFor/);
    });
  });
});
