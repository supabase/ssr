import { describe, it, expect, vi, afterEach } from "vitest";

import { createServerClient } from "./createServerClient";
import { getAuthCookieName, readSessionFromCookies } from "./session";
import { createChunks, MAX_CHUNK_SIZE, stringToBase64URL } from "./utils";

const SUPABASE_URL = "https://project-ref.supabase.co";

function encode(value: unknown) {
  return "base64-" + stringToBase64URL(JSON.stringify(value));
}

const session = {
  token_type: "bearer",
  access_token: "<access-token>",
  refresh_token: "<refresh-token>",
  expires_at: 1_700_000_000,
  expires_in: 3600,
  user: { id: "<user-id>" },
};

describe("getAuthCookieName", () => {
  it("derives the supabase-js default storage key from the URL", () => {
    expect(getAuthCookieName(SUPABASE_URL)).toEqual(
      "sb-project-ref-auth-token",
    );
    expect(getAuthCookieName("http://127.0.0.1:54321")).toEqual(
      "sb-127-auth-token",
    );
  });

  it("uses cookieOptions.name when set", () => {
    expect(getAuthCookieName(SUPABASE_URL, { name: "my-cookie" })).toEqual(
      "my-cookie",
    );
    expect(getAuthCookieName(SUPABASE_URL, { path: "/" })).toEqual(
      "sb-project-ref-auth-token",
    );
  });

  it("names the cookie createServerClient reads", async () => {
    const name = getAuthCookieName(SUPABASE_URL);
    const supabase = createServerClient(SUPABASE_URL, "anon-key", {
      cookies: {
        getAll: () => [
          {
            name,
            value: encode({
              ...session,
              expires_at: Math.floor(Date.now() / 1000) + 300,
            }),
          },
        ],
        setAll: () => {},
      },
      global: {
        fetch: async () => {
          throw new Error("Should not be called");
        },
      },
    });

    const {
      data: { session: stored },
    } = await supabase.auth.getSession();

    expect(stored?.access_token).toEqual("<access-token>");
  });
});

describe("readSessionFromCookies", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const cookieName = "sb-project-ref-auth-token";

  it("reads a base64url encoded session", async () => {
    const result = await readSessionFromCookies(
      () => [
        { name: "other", value: "x" },
        { name: cookieName, value: encode(session) },
      ],
      { cookieName },
    );

    expect(result).toEqual(session);
  });

  it("reads a tokens-only session without a user", async () => {
    const { user: _user, ...tokensOnly } = session;
    const result = await readSessionFromCookies(
      async () => [{ name: cookieName, value: encode(tokensOnly) }],
      { cookieName },
    );

    expect(result).toEqual(tokensOnly);
    expect(result?.user).toBeUndefined();
  });

  it("reads a raw (unencoded) session", async () => {
    const result = await readSessionFromCookies(
      () => [{ name: cookieName, value: JSON.stringify(session) }],
      { cookieName },
    );

    expect(result).toEqual(session);
  });

  it("combines chunked cookies", async () => {
    const large = { ...session, user: { id: "x".repeat(MAX_CHUNK_SIZE * 2) } };
    const chunks = createChunks(cookieName, encode(large));

    expect(chunks.length).toBeGreaterThan(1);

    const result = await readSessionFromCookies(() => chunks.reverse(), {
      cookieName,
    });

    expect(result).toEqual(large);
  });

  it("returns null when the cookie is absent", async () => {
    expect(await readSessionFromCookies(() => [], { cookieName })).toBeNull();
    expect(await readSessionFromCookies(() => null, { cookieName })).toBeNull();
  });

  it("returns null when chunks from different writes are combined", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const large = { ...session, user: { id: "x".repeat(MAX_CHUNK_SIZE * 2) } };
    const [first] = createChunks(cookieName, encode(large));
    // A later write whose payload starts with a different length, so its
    // second chunk no longer lines up with the first chunk of the old one.
    const [, second] = createChunks(
      cookieName,
      encode({ ...large, access_token: "<a-longer-access-token>" }),
    );

    const result = await readSessionFromCookies(() => [first, second], {
      cookieName,
    });

    expect(result).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it("returns null when the value holds no tokens", async () => {
    const result = await readSessionFromCookies(
      () => [{ name: cookieName, value: encode({ access_token: "only" }) }],
      { cookieName },
    );

    expect(result).toBeNull();

    expect(
      await readSessionFromCookies(
        () => [{ name: cookieName, value: "not json" }],
        { cookieName },
      ),
    ).toBeNull();

    expect(
      await readSessionFromCookies(
        () => [{ name: cookieName, value: encode("a string") }],
        { cookieName },
      ),
    ).toBeNull();
  });
});
