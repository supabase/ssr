/**
 * Prefix of the compact cookie format for tokens-only sessions. It cannot be
 * confused with the other formats this library reads: values written with
 * `cookieEncoding: "base64url"` start with `base64-`, and values written with
 * `cookieEncoding: "raw"` are JSON text, which cannot start with `tokens-`.
 */
export const COMPACT_SESSION_PREFIX = "tokens-v1.";

const COMPACT_SESSION_SEPARATOR = "~";

/**
 * Characters a token may contain to be written in the compact format. JWTs
 * (base64url segments joined by `.`) and Supabase refresh tokens fit. The set
 * excludes the separator and every character that is not allowed in a cookie
 * value, so the compact value never needs escaping.
 */
const COMPACT_TOKEN = /^[A-Za-z0-9._-]+$/;

const COMPACT_NUMBER = /^(0|[1-9][0-9]{0,15})$/;

/**
 * The exact set of keys a session must have to be written in the compact
 * format. This is what auth-js stores under the storage key when the user
 * object goes to `userStorage` (`encode: "tokens-only"`).
 */
const COMPACT_SESSION_KEYS = [
  "access_token",
  "token_type",
  "expires_in",
  "expires_at",
  "refresh_token",
];

function isCompactNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    COMPACT_NUMBER.test(String(value))
  );
}

/**
 * Encodes a storage value in the compact format when it is a tokens-only
 * session: a JSON object with exactly `access_token`, `token_type`
 * (`"bearer"`), `expires_in`, `expires_at` and `refresh_token`.
 *
 * Returns `null` for every other value (a session that still carries the user
 * object or provider tokens, a PKCE code verifier, anything that is not
 * JSON), so the caller can fall back to another encoding. A value that is
 * encoded decodes to an equal object with {@link decodeCompactSession}.
 */
export function encodeCompactSession(value: string): string | null {
  let session: unknown;

  try {
    session = JSON.parse(value);
  } catch {
    return null;
  }

  if (!session || typeof session !== "object" || Array.isArray(session)) {
    return null;
  }

  const record = session as Record<string, unknown>;
  const keys = Object.keys(record);

  if (
    keys.length !== COMPACT_SESSION_KEYS.length ||
    !COMPACT_SESSION_KEYS.every((key) => keys.includes(key))
  ) {
    return null;
  }

  const {
    access_token: accessToken,
    token_type: tokenType,
    expires_in: expiresIn,
    expires_at: expiresAt,
    refresh_token: refreshToken,
  } = record;

  if (
    typeof accessToken !== "string" ||
    !COMPACT_TOKEN.test(accessToken) ||
    typeof refreshToken !== "string" ||
    !COMPACT_TOKEN.test(refreshToken) ||
    tokenType !== "bearer" ||
    !isCompactNumber(expiresAt) ||
    !isCompactNumber(expiresIn)
  ) {
    return null;
  }

  return (
    COMPACT_SESSION_PREFIX +
    [accessToken, refreshToken, expiresAt, expiresIn].join(
      COMPACT_SESSION_SEPARATOR,
    )
  );
}

/**
 * Decodes a value written by {@link encodeCompactSession} back to the session
 * JSON that auth-js expects from storage. Returns `null` when the value does
 * not have the compact shape, for example because chunks from different
 * writes were combined.
 */
export function decodeCompactSession(value: string): string | null {
  if (!value.startsWith(COMPACT_SESSION_PREFIX)) {
    return null;
  }

  const parts = value
    .substring(COMPACT_SESSION_PREFIX.length)
    .split(COMPACT_SESSION_SEPARATOR);

  if (parts.length !== 4) {
    return null;
  }

  const [accessToken, refreshToken, expiresAt, expiresIn] = parts;

  if (
    !COMPACT_TOKEN.test(accessToken) ||
    !COMPACT_TOKEN.test(refreshToken) ||
    !COMPACT_NUMBER.test(expiresAt) ||
    !COMPACT_NUMBER.test(expiresIn)
  ) {
    return null;
  }

  return JSON.stringify({
    access_token: accessToken,
    token_type: "bearer",
    expires_in: Number(expiresIn),
    expires_at: Number(expiresAt),
    refresh_token: refreshToken,
  });
}
