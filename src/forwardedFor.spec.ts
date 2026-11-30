import { describe, it, expect } from "vitest";

import { createForwardedForFetch } from "./forwardedFor";

const SUPABASE_URL = "https://project-ref.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_test";
const SECRET_KEY = "sb_secret_test";
const IP = "203.0.113.7";

function recordingFetch() {
  const calls: { url: string; init: RequestInit | undefined }[] = [];

  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: input.toString(), init });
    return new Response("{}", { status: 200 });
  };

  return { calls, fetch };
}

function defaultAuthHeaders() {
  return {
    apikey: PUBLISHABLE_KEY,
    Authorization: `Bearer ${PUBLISHABLE_KEY}`,
    "Content-Type": "application/json;charset=UTF-8",
  };
}

describe("createForwardedForFetch", () => {
  ["refresh_token", "pkce"].forEach((grantType) => {
    it(`swaps the apikey, drops the key bearer and adds Sb-Forwarded-For on /token?grant_type=${grantType}`, async () => {
      const { calls, fetch } = recordingFetch();
      const wrapped = createForwardedForFetch(
        SUPABASE_URL,
        PUBLISHABLE_KEY,
        { ip: IP, secretKey: SECRET_KEY },
        fetch,
      );

      await wrapped(`${SUPABASE_URL}/auth/v1/token?grant_type=${grantType}`, {
        method: "POST",
        headers: defaultAuthHeaders(),
        body: "{}",
      });

      expect(calls).toHaveLength(1);
      const headers = new Headers(calls[0].init?.headers);
      expect(headers.get("apikey")).toEqual(SECRET_KEY);
      expect(headers.get("sb-forwarded-for")).toEqual(IP);
      expect(headers.has("authorization")).toBe(false);
      expect(headers.get("content-type")).toEqual(
        "application/json;charset=UTF-8",
      );
      expect(calls[0].init?.body).toEqual("{}");
    });
  });

  it("keeps an Authorization header that is not the API key bearer", async () => {
    const { calls, fetch } = recordingFetch();
    const wrapped = createForwardedForFetch(
      SUPABASE_URL,
      PUBLISHABLE_KEY,
      { ip: IP, secretKey: SECRET_KEY },
      fetch,
    );

    await wrapped(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: new Headers({
        apikey: PUBLISHABLE_KEY,
        Authorization: "Bearer custom-jwt",
      }),
    });

    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get("apikey")).toEqual(SECRET_KEY);
    expect(headers.get("authorization")).toEqual("Bearer custom-jwt");
  });

  const untouched: [string, string, string][] = [
    [
      "password grant (captcha-protected)",
      "POST",
      `${SUPABASE_URL}/auth/v1/token?grant_type=password`,
    ],
    [
      "web3 grant (captcha-protected)",
      "POST",
      `${SUPABASE_URL}/auth/v1/token?grant_type=web3`,
    ],
    ["/token without a grant_type", "POST", `${SUPABASE_URL}/auth/v1/token`],
    ["other Auth endpoints", "POST", `${SUPABASE_URL}/auth/v1/otp`],
    ["GET /user", "GET", `${SUPABASE_URL}/auth/v1/user`],
    [
      "non-POST /token",
      "GET",
      `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
    ],
    [
      "a lookalike path",
      "POST",
      `${SUPABASE_URL}/auth/v1/token/extra?grant_type=refresh_token`,
    ],
    [
      "a different origin",
      "POST",
      "https://example.com/auth/v1/token?grant_type=refresh_token",
    ],
    [
      "PostgREST",
      "POST",
      `${SUPABASE_URL}/rest/v1/token?grant_type=refresh_token`,
    ],
  ];

  untouched.forEach(([name, method, url]) => {
    it(`passes ${name} through unchanged`, async () => {
      const { calls, fetch } = recordingFetch();
      const wrapped = createForwardedForFetch(
        SUPABASE_URL,
        PUBLISHABLE_KEY,
        { ip: IP, secretKey: SECRET_KEY },
        fetch,
      );

      const init = { method, headers: defaultAuthHeaders() };
      await wrapped(url, init);

      expect(calls).toEqual([{ url, init }]);
    });
  });

  [null, undefined, ""].forEach((ip) => {
    it(`passes requests through unchanged when ip is ${JSON.stringify(ip)}`, async () => {
      const { calls, fetch } = recordingFetch();
      const wrapped = createForwardedForFetch(
        SUPABASE_URL,
        PUBLISHABLE_KEY,
        { ip, secretKey: SECRET_KEY },
        fetch,
      );

      const url = `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`;
      const init = { method: "POST", headers: defaultAuthHeaders() };
      await wrapped(url, init);

      expect(calls).toEqual([{ url, init }]);
    });
  });

  it("passes Request objects through unchanged", async () => {
    const { calls, fetch } = recordingFetch();
    const wrapped = createForwardedForFetch(
      SUPABASE_URL,
      PUBLISHABLE_KEY,
      { ip: IP, secretKey: SECRET_KEY },
      fetch,
    );

    const request = new Request(
      `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
      { method: "POST", headers: defaultAuthHeaders() },
    );
    await wrapped(request);

    expect(calls).toHaveLength(1);
    expect(calls[0].init).toBeUndefined();
  });

  it("matches the Auth URL of a project URL with a path prefix", async () => {
    const { calls, fetch } = recordingFetch();
    const wrapped = createForwardedForFetch(
      "http://localhost:8000/supabase",
      PUBLISHABLE_KEY,
      { ip: IP, secretKey: SECRET_KEY },
      fetch,
    );

    await wrapped(
      "http://localhost:8000/supabase/auth/v1/token?grant_type=refresh_token",
      { method: "POST", headers: defaultAuthHeaders() },
    );

    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get("apikey")).toEqual(SECRET_KEY);
    expect(headers.get("sb-forwarded-for")).toEqual(IP);
  });
});
