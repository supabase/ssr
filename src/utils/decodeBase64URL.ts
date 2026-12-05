import { stringFromBase64URL } from "./base64url";

/**
 * Base64-URL as this library writes it: the URL-safe alphabet only, with no
 * padding and no whitespace.
 */
const PLAIN_BASE64URL = /^[A-Za-z0-9_-]*$/;

let utf8Decoder: TextDecoder | undefined;

/**
 * Decodes Base64-URL to bytes with whatever the runtime provides, or returns
 * `null` when it provides nothing. May throw on input the runtime rejects.
 */
function bytesFromBase64URL(str: string): Uint8Array | null {
  const fromBase64 = (
    Uint8Array as unknown as {
      fromBase64?: (str: string, options: { alphabet: string }) => Uint8Array;
    }
  ).fromBase64;

  if (typeof fromBase64 === "function") {
    return fromBase64.call(Uint8Array, str, { alphabet: "base64url" });
  }

  const NodeBuffer = (
    globalThis as unknown as {
      Buffer?: { from?: (str: string, encoding: string) => Uint8Array };
    }
  ).Buffer;

  if (typeof NodeBuffer?.from === "function") {
    return NodeBuffer.from(str, "base64url");
  }

  if (typeof atob === "function") {
    const binary = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
  }

  return null;
}

/**
 * Converts a Base64-URL encoded string into a JavaScript string, like
 * {@link stringFromBase64URL}, but with the runtime's own decoder
 * (`Uint8Array.fromBase64`, `Buffer` or `atob`, then `TextDecoder`) when the
 * input allows it. That is many times faster for a session cookie, which is
 * decoded on every server request.
 *
 * The result is the same as {@link stringFromBase64URL} for every input. The
 * fast path only takes input in the plain URL-safe alphabet and only keeps a
 * result that is well-formed UTF-8. Anything else, and any error from the
 * runtime, goes to {@link stringFromBase64URL}, which then returns or throws
 * as before.
 *
 * @param str The Base64-URL encoded string.
 */
export function decodeBase64URL(str: string): string {
  if (typeof TextDecoder === "function" && PLAIN_BASE64URL.test(str)) {
    try {
      const bytes = bytesFromBase64URL(str);

      if (bytes) {
        if (!utf8Decoder) {
          utf8Decoder = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          });
        }

        return utf8Decoder.decode(bytes);
      }
    } catch {
      // fall through to the portable decoder
    }
  }

  return stringFromBase64URL(str);
}
