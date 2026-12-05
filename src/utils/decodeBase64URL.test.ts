import { afterEach, describe, expect, test, vi } from "vitest";

import { stringFromBase64URL, stringToBase64URL } from "./base64url";
import { decodeBase64URL } from "./decodeBase64URL";

const EXAMPLES = [
  "",
  "a",
  "ab",
  "abc",
  "abcd",
  "hello world",
  "нешто на кирилица",
  "something with emojis 🤙🏾 ",
  "Supabaseは、オープンソースの Firebase 代替製品です。",
  "𠮷野家 𩸽 𪚲 \u{10FFFF}",
  "﻿starts with a byte order mark",
  JSON.stringify({
    access_token: "a".repeat(700),
    refresh_token: "r",
    user: { id: "u", user_metadata: { name: "José 🤙🏾" } },
  }),
];

const toBase64URL = (bytes: number[] | Uint8Array) =>
  Buffer.from(bytes).toString("base64url");

// Inputs the runtime decoders and the portable decoder could disagree on.
const EDGE_CASES = [
  // whitespace and padding, which the portable decoder skips anywhere
  "\r\t\n " + toBase64URL(Buffer.from("hello world")),
  "aGVsbG8gd29ybGQ=",
  "aGVs bG8=",
  "aGVs=bG8",
  // a single trailing character, which carries less than a byte
  "aGVsbG8gd29ybGQx",
  "aGVsbG8gd29ybGQxa",
  // trailing bits that are not zero
  "YR",
  "YWJ",
  // characters outside the URL-safe alphabet
  "*",
  "aGVs*bG8",
  "aGVsbG8+",
  "aGVsbG8/",
  // not UTF-8
  toBase64URL([0xff]),
  toBase64URL([0x80]),
  toBase64URL([0xf8, 0x01]),
  toBase64URL([0xe0, 0x01]),
  // overlong, surrogate and out of range sequences
  toBase64URL([0xc0, 0x80]),
  toBase64URL([0xe0, 0x80, 0x80]),
  toBase64URL([0xed, 0xa0, 0x80]),
  toBase64URL([0xf4, 0x90, 0x80, 0x80]),
  // a sequence cut off at the end
  toBase64URL([0x61, 0xe2, 0x82]),
  // a lead byte where a continuation byte belongs
  toBase64URL([0xe2, 0xc3, 0xa9]),
];

function pseudoRandomBytes(seed: number, length: number) {
  const bytes = new Uint8Array(length);
  let state = seed;

  for (let i = 0; i < length; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    // mostly ASCII, with enough high bytes to form (in)valid sequences
    const byte = state >>> 24;
    bytes[i] = state & 0x300 ? byte & 0x7f : byte;
  }

  return bytes;
}

const RANDOM_CASES = Array.from({ length: 300 }, (_, i) =>
  toBase64URL(pseudoRandomBytes(i + 1, i % 40)),
);

function outcome(decode: (str: string) => string, input: string) {
  try {
    return { value: decode(input) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

// What Uint8Array.fromBase64 does with { alphabet: "base64url" } for input in
// the plain URL-safe alphabet, for Node versions that do not have it yet.
function fromBase64Standin(str: string) {
  if (str.length % 4 === 1) {
    throw new SyntaxError(
      "The base64 input terminates with a single character",
    );
  }

  return new Uint8Array(Buffer.from(str, "base64url"));
}

const RUNTIMES: { name: string; setup: () => void }[] = [
  {
    name: "Uint8Array.fromBase64",
    setup: () => {
      if (typeof (Uint8Array as any).fromBase64 !== "function") {
        (Uint8Array as any).fromBase64 = fromBase64Standin;
      }
    },
  },
  {
    name: "Buffer",
    setup: () => {
      delete (Uint8Array as any).fromBase64;
    },
  },
  {
    name: "atob",
    setup: () => {
      delete (Uint8Array as any).fromBase64;
      vi.stubGlobal("Buffer", undefined);
    },
  },
  {
    name: "no runtime decoder",
    setup: () => {
      delete (Uint8Array as any).fromBase64;
      vi.stubGlobal("Buffer", undefined);
      vi.stubGlobal("atob", undefined);
    },
  },
  {
    name: "no TextDecoder",
    setup: () => {
      vi.stubGlobal("TextDecoder", undefined);
    },
  },
];

describe("decodeBase64URL", () => {
  const nativeFromBase64 = Object.getOwnPropertyDescriptor(
    Uint8Array,
    "fromBase64",
  );

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (Uint8Array as any).fromBase64;

    if (nativeFromBase64) {
      Object.defineProperty(Uint8Array, "fromBase64", nativeFromBase64);
    }
  });

  RUNTIMES.forEach(({ name, setup }) => {
    describe(`with ${name}`, () => {
      test("decodes what stringToBase64URL encodes", () => {
        const encoded = EXAMPLES.map((example) => stringToBase64URL(example));

        setup();

        expect(encoded.map((value) => decodeBase64URL(value))).toEqual(
          EXAMPLES.map((_, i) => stringFromBase64URL(encoded[i])),
        );
      });

      test("returns or throws exactly what stringFromBase64URL does", () => {
        const inputs = [
          ...EXAMPLES.map((example) =>
            toBase64URL(Buffer.from(example, "utf8")),
          ),
          ...EDGE_CASES,
          ...RANDOM_CASES,
        ];

        setup();

        inputs.forEach((input) => {
          expect(outcome(decodeBase64URL, input), input).toEqual(
            outcome(stringFromBase64URL, input),
          );
        });
      });
    });
  });

  test("uses the runtime decoder for plain Base64-URL input", () => {
    const input = toBase64URL(Buffer.from("hello world"));
    const from = vi.spyOn(Buffer, "from");

    delete (Uint8Array as any).fromBase64;

    try {
      expect(decodeBase64URL(input)).toEqual("hello world");
      expect(from).toHaveBeenCalledWith(input, "base64url");
    } finally {
      from.mockRestore();
    }
  });
});
