import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { createServerClient } from "./createServerClient";
import {
  createRefreshCoalescingFetch,
  resetRefreshCoalescingForTesting,
} from "./refreshCoalescing";
import { stringToBase64URL } from "./utils";

const SUPABASE_URL = "https://project-ref.supabase.co";
const REFRESH_URL = `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`;

function expiredSessionCookie(refreshToken: string) {
  return {
    name: "sb-project-ref-auth-token",
    value:
      "base64-" +
      stringToBase64URL(
        JSON.stringify({
          token_type: "bearer",
          access_token: "<expired-access-token>",
          refresh_token: refreshToken,
          expires_at: Math.floor(Date.now() / 1000),
          expires_in: 0,
          user: { id: "<user-id>" },
        }),
      ),
  };
}

function refreshed(refreshToken: string) {
  return new Response(
    JSON.stringify({
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      access_token: `<access-token-for-${refreshToken}>`,
      refresh_token: `<rotated-${refreshToken}>`,
      token_type: "bearer",
      user: { id: "<user-id>" },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

/** A mock Auth server that counts refreshes and answers after a tick. */
function mockAuth(respond = refreshed) {
  const calls: string[] = [];
  const fetch = vi.fn(async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input.url;

    if (url.endsWith("/token?grant_type=refresh_token")) {
      const token = JSON.parse(init.body).refresh_token;
      calls.push(token);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return respond(token);
    }

    throw new Error(`Unexpected request to ${url}`);
  });

  return { calls, fetch };
}

function client(
  refreshToken: string,
  fetch: typeof globalThis.fetch,
  refreshCoalescing: Parameters<
    typeof createServerClient
  >[2]["refreshCoalescing"],
) {
  const setAll = vi.fn();

  const supabase = createServerClient(SUPABASE_URL, "publishable-key", {
    cookies: {
      getAll: () => [expiredSessionCookie(refreshToken)],
      setAll,
    },
    global: { fetch },
    refreshCoalescing,
  });

  return { supabase, setAll };
}

describe("refreshCoalescing", () => {
  beforeEach(() => {
    resetRefreshCoalescingForTesting();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetRefreshCoalescingForTesting();
  });

  it("is off by default: each server client refreshes on its own", async () => {
    const { calls, fetch } = mockAuth();

    await Promise.all(
      [1, 2, 3].map(() =>
        client("<token-a>", fetch, undefined).supabase.auth.getSession(),
      ),
    );

    expect(calls).toEqual(["<token-a>", "<token-a>", "<token-a>"]);
  });

  it("makes one Auth call for concurrent refreshes of the same token across clients", async () => {
    const { calls, fetch } = mockAuth();
    const clients = [1, 2, 3].map(() => client("<token-a>", fetch, true));

    const results = await Promise.all(
      clients.map(({ supabase }) => supabase.auth.getSession()),
    );

    expect(calls).toEqual(["<token-a>"]);

    for (const { data, error } of results) {
      expect(error).toBeNull();
      expect(data.session?.access_token).toEqual(
        "<access-token-for-<token-a>>",
      );
    }

    // Every client still writes the refreshed session to its own response.
    for (const { setAll } of clients) {
      expect(setAll).toHaveBeenCalledTimes(1);
    }
  });

  it("replays a successful refresh to a later caller with the same token within reuseMs", async () => {
    const { calls, fetch } = mockAuth();

    await client("<token-a>", fetch, true).supabase.auth.getSession();
    const { data } = await client(
      "<token-a>",
      fetch,
      true,
    ).supabase.auth.getSession();

    expect(calls).toEqual(["<token-a>"]);
    expect(data.session?.refresh_token).toEqual("<rotated-<token-a>>");
  });

  it("refreshes again once reuseMs has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { calls, fetch } = mockAuth();

    await client("<token-a>", fetch, {
      reuseMs: 1000,
    }).supabase.auth.getSession();
    vi.setSystemTime(Date.now() + 1001);
    await client("<token-a>", fetch, {
      reuseMs: 1000,
    }).supabase.auth.getSession();

    expect(calls).toEqual(["<token-a>", "<token-a>"]);
  });

  it("never shares a refresh between different tokens", async () => {
    const { calls, fetch } = mockAuth();

    const [a, b] = await Promise.all([
      client("<token-a>", fetch, true).supabase.auth.getSession(),
      client("<token-b>", fetch, true).supabase.auth.getSession(),
    ]);

    expect(calls.sort()).toEqual(["<token-a>", "<token-b>"]);
    expect(a.data.session?.access_token).toEqual(
      "<access-token-for-<token-a>>",
    );
    expect(b.data.session?.access_token).toEqual(
      "<access-token-for-<token-b>>",
    );
  });

  it("shares an in-flight failure but does not replay it afterwards", async () => {
    const { calls, fetch } = mockAuth(
      () =>
        new Response(
          JSON.stringify({
            code: 400,
            error_code: "refresh_token_already_used",
            msg: "Invalid Refresh Token: Already Used",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        ),
    );

    const results = await Promise.all(
      [1, 2].map(() =>
        client("<token-a>", fetch, true).supabase.auth.getSession(),
      ),
    );

    expect(calls).toEqual(["<token-a>"]);

    for (const { data } of results) {
      expect(data.session).toBeNull();
    }

    await client("<token-a>", fetch, true).supabase.auth.getSession();
    expect(calls).toEqual(["<token-a>", "<token-a>"]);
  });

  it("passes every other request through", async () => {
    const base = vi.fn(async () => new Response("ok"));
    const coalescing = createRefreshCoalescingFetch(base);

    await coalescing(`${SUPABASE_URL}/rest/v1/items`, { method: "GET" });
    await coalescing(`${SUPABASE_URL}/auth/v1/user`, { method: "GET" });
    await coalescing(REFRESH_URL, { method: "POST", body: "not json" });
    await coalescing(REFRESH_URL, { method: "POST", body: "{}" });

    expect(base).toHaveBeenCalledTimes(4);
  });

  it("lets concurrent callers each read their own response body", async () => {
    const base = vi.fn(async () => refreshed("<token-a>"));
    const coalescing = createRefreshCoalescingFetch(base);
    const init = {
      method: "POST",
      body: JSON.stringify({ refresh_token: "<token-a>" }),
    };

    const responses = await Promise.all([
      coalescing(REFRESH_URL, init),
      coalescing(REFRESH_URL, init),
    ]);

    expect(base).toHaveBeenCalledTimes(1);
    const bodies = await Promise.all(responses.map((r) => r.json()));
    expect(bodies[0]).toEqual(bodies[1]);
    expect(responses[0].headers.get("content-type")).toEqual(
      "application/json",
    );
  });

  it("does not cache a thrown fetch", async () => {
    let attempt = 0;
    const base = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new TypeError("network down");
      }
      return refreshed("<token-a>");
    });
    const coalescing = createRefreshCoalescingFetch(base);
    const init = {
      method: "POST",
      body: JSON.stringify({ refresh_token: "<token-a>" }),
    };

    await expect(coalescing(REFRESH_URL, init)).rejects.toThrow("network down");
    expect((await coalescing(REFRESH_URL, init)).status).toEqual(200);
    expect(base).toHaveBeenCalledTimes(2);
  });
});
