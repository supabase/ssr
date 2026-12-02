import { describe, expect, it } from "vitest";

import {
  COMPACT_SESSION_PREFIX,
  decodeCompactSession,
  encodeCompactSession,
} from "./compactSession";

const ACCESS_TOKEN =
  "eyJhbGciOiJFUzI1NiIsImtpZCI6ImtleS1pZCIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLWJ5dGVz_-";

const session = {
  access_token: ACCESS_TOKEN,
  token_type: "bearer",
  expires_in: 3600,
  expires_at: 2114380800,
  refresh_token: "y2kbn6dk5drs",
};

describe("encodeCompactSession", () => {
  it("encodes a tokens-only session without JSON or Base64-URL", () => {
    expect(encodeCompactSession(JSON.stringify(session))).toEqual(
      `${COMPACT_SESSION_PREFIX}${ACCESS_TOKEN}~y2kbn6dk5drs~2114380800~3600`,
    );
  });

  it("round trips to an equal session regardless of key order", () => {
    const reordered = JSON.stringify({
      refresh_token: session.refresh_token,
      expires_at: session.expires_at,
      access_token: session.access_token,
      expires_in: session.expires_in,
      token_type: session.token_type,
    });

    const encoded = encodeCompactSession(reordered);

    expect(encoded).not.toBeNull();
    expect(JSON.parse(decodeCompactSession(encoded!)!)).toEqual(session);
  });

  it("round trips a session that expired", () => {
    const expired = { ...session, expires_in: 0, expires_at: 0 };

    const encoded = encodeCompactSession(JSON.stringify(expired));

    expect(JSON.parse(decodeCompactSession(encoded!)!)).toEqual(expired);
  });

  it.each([
    ["a session with the user object", { ...session, user: { id: "id" } }],
    [
      "a session with provider tokens",
      { ...session, provider_token: "provider-token" },
    ],
    ["a session with a null extra field", { ...session, weak_password: null }],
    ["a session without expires_in", { ...session, expires_in: undefined }],
    ["a token type other than bearer", { ...session, token_type: "mac" }],
    [
      "an access token with characters outside the token set",
      { ...session, access_token: "<access-token>" },
    ],
    [
      "a refresh token containing the separator",
      { ...session, refresh_token: "a~b" },
    ],
    ["an empty refresh token", { ...session, refresh_token: "" }],
    ["a fractional expires_at", { ...session, expires_at: 1.5 }],
    ["a negative expires_in", { ...session, expires_in: -1 }],
    ["a string expires_at", { ...session, expires_at: "2114380800" }],
  ])("returns null for %s", (_, value) => {
    expect(encodeCompactSession(JSON.stringify(value))).toBeNull();
  });

  it.each([
    ["a PKCE code verifier", JSON.stringify("code-verifier-value")],
    ["a JSON array", "[]"],
    ["JSON null", "null"],
    ["text that is not JSON", "not json"],
  ])("returns null for %s", (_, value) => {
    expect(encodeCompactSession(value)).toBeNull();
  });
});

describe("decodeCompactSession", () => {
  it("returns null for values without the prefix", () => {
    expect(decodeCompactSession(JSON.stringify(session))).toBeNull();
    expect(decodeCompactSession("base64-eyJ9")).toBeNull();
  });

  it.each([
    ["too few parts", `${COMPACT_SESSION_PREFIX}${ACCESS_TOKEN}~rt~1`],
    ["too many parts", `${COMPACT_SESSION_PREFIX}${ACCESS_TOKEN}~rt~1~2~3`],
    ["an empty token", `${COMPACT_SESSION_PREFIX}~rt~1~2`],
    ["a non-numeric expires_at", `${COMPACT_SESSION_PREFIX}at~rt~soon~2`],
    ["a leading zero", `${COMPACT_SESSION_PREFIX}at~rt~01~2`],
    ["characters outside the token set", `${COMPACT_SESSION_PREFIX}a=t~rt~1~2`],
  ])("returns null for %s", (_, value) => {
    expect(decodeCompactSession(value)).toBeNull();
  });
});
