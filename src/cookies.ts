import { parse, serialize } from "cookie";

import {
  DEFAULT_COOKIE_OPTIONS,
  combineChunks,
  createChunks,
  isBrowser,
  isChunkLike,
  stringFromBase64URL,
  stringToBase64URL,
} from "./utils";

import { warnOnce } from "./warnOnce";

import type {
  CookieMethodsServer,
  CookieMethodsServerDeprecated,
  CookieMethodsBrowser,
  CookieMethodsBrowserDeprecated,
  CookieOptions,
  CookieOptionsWithName,
  GetAllCookies,
  SetAllCookies,
} from "./types";

const BASE64_PREFIX = "base64-";

/**
 * Matches the storage key auth-js uses for a single in-flight PKCE flow's code
 * verifier: `<storageKey>-flow-<flowId>-code-verifier`.
 *
 * The length bound mirrors auth-js's own flow id validation, so a storage key
 * that happens to contain `-flow-` is not mistaken for a verifier slot.
 *
 * Deliberately does not match the two neighbouring keys:
 * - `<storageKey>-code-verifier`, the fixed key written for every flow.
 * - `<storageKey>-flows-code-verifier`, the index of pending flow ids. There is
 *   no `-` after `flow` there, so the pattern cannot match it.
 */
const PKCE_VERIFIER_SLOT_KEY = /-flow-[A-Za-z0-9_-]{8,64}-code-verifier$/;

export function isPkceVerifierSlotKey(key: string): boolean {
  return PKCE_VERIFIER_SLOT_KEY.test(key);
}

const PKCE_FLOW_INDEX_SUFFIX = "-flows-code-verifier";

/**
 * Matches auth-js's index of pending PKCE flow ids,
 * `<storageKey>-flows-code-verifier`. Storage adapters cannot enumerate keys,
 * so this entry is what makes the verifier slots discoverable for eviction and
 * for teardown on sign-out.
 */
export function isPkceFlowIndexKey(key: string): boolean {
  return key.endsWith(PKCE_FLOW_INDEX_SUFFIX);
}

/**
 * Size in bytes of one stored item, summed over its chunks, above which a
 * warning is logged. Cookies travel in the request headers of every request,
 * and servers cap those: Node.js rejects a request whose headers exceed 16 KB
 * with a 431 by default. Half of that leaves room for the other cookies and
 * headers.
 */
const LARGE_COOKIE_WARNING_BYTES = 8192;

/**
 * Warns once per item name when the chunks about to be written for it add up
 * to more than {@link LARGE_COOKIE_WARNING_BYTES}. Chunking has no upper
 * limit, so without this a session that has grown too large is only noticed
 * when a server starts rejecting the requests that carry it.
 */
function warnIfCookieIsLarge(
  key: string,
  chunks: { name: string; value: string }[],
) {
  if (chunks.length < 2) {
    // a single cookie is at most MAX_CHUNK_SIZE, well below the threshold
    return;
  }

  const size = chunks.reduce(
    (total, { name, value }) =>
      total + name.length + 1 + encodeURIComponent(value).length,
    0,
  );

  if (size > LARGE_COOKIE_WARNING_BYTES) {
    warnOnce(
      `@supabase/ssr: the auth cookie "${key}" is larger than ${LARGE_COOKIE_WARNING_BYTES} bytes across its chunks. It is sent with every request, and servers limit the size of request headers (Node.js rejects more than 16 KB with a 431 by default), so requests can start to fail. Reduce what the session carries (custom claims, user metadata, provider tokens), or set cookies.encode to "tokens-only" on both clients to keep the user object out of the cookie.`,
    );
  }
}

/**
 * Decodes a chunked cookie value that may carry the `base64-` prefix written
 * by this module. When the prefix is present, the underlying payload is always
 * JSON encoded by auth-js (`setItemAsync` runs `JSON.stringify` on every
 * write). If the decoded value cannot be parsed as JSON, the chunks are
 * mismatched (e.g. a partial cookie write left the browser holding a mix of
 * old and new generations) and we treat the entry as absent so the SDK does
 * not propagate or re-save the corrupted payload.
 */
function decodeChunkedCookieValue(value: string): string | null {
  if (!value.startsWith(BASE64_PREFIX)) {
    return value;
  }

  let decoded: string;

  try {
    decoded = stringFromBase64URL(value.substring(BASE64_PREFIX.length));
  } catch (error) {
    console.warn(
      "@supabase/ssr: could not base64url-decode chunked cookie value, treating as absent. Cookie chunks may have been written partially across responses.",
      error,
    );
    return null;
  }

  try {
    JSON.parse(decoded);
  } catch {
    console.warn(
      "@supabase/ssr: chunked cookie decoded to invalid JSON, treating as absent. This usually indicates that cookie chunks from different writes were combined (e.g. response committed before all Set-Cookie headers were sent).",
    );
    return null;
  }

  return decoded;
}

/**
 * Creates a storage client that handles cookies correctly for browser and
 * server clients with or without properly provided cookie methods.
 *
 * @param options The options passed to createBrowserClient or createServer client.
 *
 * @param isServerClient Whether it's called from createServerClient.
 */
export function createStorageFromOptions(
  options: {
    cookieEncoding: "raw" | "base64url";
    cookies?:
      | CookieMethodsBrowser
      | CookieMethodsBrowserDeprecated
      | CookieMethodsServer
      | CookieMethodsServerDeprecated;
    cookieOptions?: CookieOptionsWithName;
  },
  isServerClient: boolean,
) {
  // A cookies object without accessors (e.g. only `encode`) is treated the
  // same as omitting cookies, so the runtime-specific defaults below apply.
  const cookies =
    options.cookies && ("get" in options.cookies || "getAll" in options.cookies)
      ? options.cookies
      : null;
  const cookieEncoding = options.cookieEncoding;

  const setItems: { [key: string]: string } = {};
  const removedItems: { [key: string]: boolean } = {};

  let getAll: (keyHints: string[]) => ReturnType<GetAllCookies>;
  let setAll: SetAllCookies;

  const documentCookieGetAll = () => {
    const parsed = parse(document.cookie);

    return Object.keys(parsed).map((name) => ({
      name,
      value: parsed[name] ?? "",
    }));
  };

  const documentCookieSetAll: SetAllCookies = (setCookies) => {
    setCookies.forEach(({ name, value, options }) => {
      document.cookie = serialize(name, value, options);
    });
  };

  if (cookies) {
    if ("get" in cookies) {
      // Just get is not enough, because the client needs to see what cookies
      // are already set and unset them if necessary. To attempt to fix this
      // behavior for most use cases, we pass "hints" which is the keys of the
      // storage items. They are then converted to their corresponding cookie
      // chunk names and are fetched with get. Only 5 chunks are fetched, which
      // should be enough for the majority of use cases, but does not solve
      // those with very large sessions.

      const getWithHints = async (keyHints: string[]) => {
        // optimistically find the first 5 potential chunks for the specified key
        const chunkNames = keyHints.flatMap((keyHint) => [
          keyHint,
          ...Array.from({ length: 5 }).map((_, i) => `${keyHint}.${i}`),
        ]);

        const chunks: ReturnType<GetAllCookies> = [];

        for (let i = 0; i < chunkNames.length; i += 1) {
          const value = await cookies.get(chunkNames[i]);

          if (!value && typeof value !== "string") {
            continue;
          }

          chunks.push({ name: chunkNames[i], value });
        }

        // TODO: detect and log stale chunks error

        return chunks;
      };

      getAll = async (keyHints: string[]) => await getWithHints(keyHints);

      if ("set" in cookies && "remove" in cookies) {
        setAll = async (setCookies) => {
          for (let i = 0; i < setCookies.length; i += 1) {
            const { name, value, options } = setCookies[i];

            if (value) {
              await cookies.set!(name, value, options);
            } else {
              await cookies.remove!(name, options);
            }
          }
        };
      } else if (isServerClient) {
        setAll = async () => {
          console.warn(
            "@supabase/ssr: createServerClient was configured without set and remove cookie methods, but the client needs to set cookies. This can lead to issues such as random logouts, early session termination or increased token refresh requests. If in NextJS, check your middleware.ts file, route handlers and server actions for correctness. Consider switching to the getAll and setAll cookie methods instead of get, set and remove which are deprecated and can be difficult to use correctly.",
          );
        };
      } else {
        throw new Error(
          "@supabase/ssr: createBrowserClient requires configuring a getAll and setAll cookie method (deprecated: alternatively both get, set and remove can be used)",
        );
      }
    } else if ("getAll" in cookies) {
      getAll = async () => await cookies.getAll!();

      if ("setAll" in cookies) {
        setAll = cookies.setAll!;
      } else if (isServerClient) {
        setAll = async () => {
          console.warn(
            "@supabase/ssr: createServerClient was configured without the setAll cookie method, but the client needs to set cookies. This can lead to issues such as random logouts, early session termination or increased token refresh requests. If in NextJS, check your middleware.ts file, route handlers and server actions for correctness.",
          );
        };
      } else {
        throw new Error(
          "@supabase/ssr: createBrowserClient requires configuring both getAll and setAll cookie methods (deprecated: alternatively both get, set and remove can be used)",
        );
      }
    } else {
      // neither get nor getAll is present on cookies, only will occur if pure JavaScript is used, but cookies is an object
      throw new Error(
        `@supabase/ssr: ${isServerClient ? "createServerClient" : "createBrowserClient"} requires configuring getAll and setAll cookie methods (deprecated: alternatively use get, set and remove).${isBrowser() ? " As this is called in a browser runtime, consider removing the cookies option object to use the document.cookie API automatically." : ""}`,
      );
    }
  } else if (!isServerClient && isBrowser()) {
    // The environment is browser, so use the document.cookie API to implement getAll and setAll.
    getAll = () => documentCookieGetAll();
    setAll = documentCookieSetAll;
  } else if (isServerClient) {
    throw new Error(
      "@supabase/ssr: createServerClient must be initialized with cookie options that specify getAll and setAll functions (deprecated, not recommended: alternatively use get, set and remove)",
    );
  } else {
    // getting cookies when there's no window but we're in browser mode can be OK, because the developer probably is not using auth functions
    getAll = () => {
      return [];
    };

    // this is NOT OK because the developer is using auth functions that require setting some state, so that must error out
    setAll = () => {
      throw new Error(
        "@supabase/ssr: createBrowserClient in non-browser runtimes (including Next.js pre-rendering mode) was not initialized cookie options that specify getAll and setAll functions (deprecated: alternatively use get, set and remove), but they were needed",
      );
    };
  }

  if (!isServerClient) {
    // This is the storage client to be used in browsers. It only
    // works on the cookies abstraction, unlike the server client
    // which only uses cookies to read the initial state. When an
    // item is set, cookies are both cleared and set to values so
    // that stale chunks are not left remaining.
    return {
      getAll, // for type consistency
      setAll, // for type consistency
      setItems, // for type consistency
      removedItems, // for type consistency
      storage: {
        isServer: false,
        getItem: async (key: string) => {
          const allCookies = await getAll([key]);
          const chunkedCookie = await combineChunks(
            key,
            async (chunkName: string) => {
              const cookie =
                allCookies?.find(({ name }) => name === chunkName) || null;

              if (!cookie) {
                return null;
              }

              return cookie.value;
            },
          );

          if (!chunkedCookie) {
            return null;
          }

          return decodeChunkedCookieValue(chunkedCookie);
        },
        setItem: async (key: string, value: string) => {
          const allCookies = await getAll([key]);
          const cookieNames = allCookies?.map(({ name }) => name) || [];

          const removeCookies = new Set(
            cookieNames.filter((name) => isChunkLike(name, key)),
          );

          let encoded = value;

          if (cookieEncoding === "base64url") {
            encoded = BASE64_PREFIX + stringToBase64URL(value);
          }

          const setCookies = createChunks(key, encoded);

          warnIfCookieIsLarge(key, setCookies);

          setCookies.forEach(({ name }) => {
            removeCookies.delete(name);
          });

          const removeCookieOptions = {
            ...DEFAULT_COOKIE_OPTIONS,
            ...options?.cookieOptions,
            maxAge: 0,
          };
          const setCookieOptions = {
            ...DEFAULT_COOKIE_OPTIONS,
            ...options?.cookieOptions,
            maxAge: DEFAULT_COOKIE_OPTIONS.maxAge,
          };

          // the NextJS cookieStore API can get confused if the `name` from
          // options.cookieOptions leaks
          delete removeCookieOptions.name;
          delete setCookieOptions.name;

          // See removeItem below for the host-only also-clear rationale.
          // Same logic applies here: when overwriting an existing session,
          // stale chunks at a previous scope must be cleared at that scope.
          const hostOnlyRemoveOptions = removeCookieOptions.domain
            ? (() => {
                const { domain: _domain, ...rest } = removeCookieOptions;
                return rest;
              })()
            : null;

          const allToSet = [
            ...(hostOnlyRemoveOptions
              ? [...removeCookies].map((name) => ({
                  name,
                  value: "",
                  options: hostOnlyRemoveOptions,
                }))
              : []),
            ...[...removeCookies].map((name) => ({
              name,
              value: "",
              options: removeCookieOptions,
            })),
            ...setCookies.map(({ name, value }) => ({
              name,
              value,
              options: setCookieOptions,
            })),
          ];

          if (allToSet.length > 0) {
            await setAll(allToSet, {});
          }
        },
        removeItem: async (key: string) => {
          const allCookies = await getAll([key]);
          const cookieNames = allCookies?.map(({ name }) => name) || [];
          const removeCookies = cookieNames.filter((name) =>
            isChunkLike(name, key),
          );

          if (removeCookies.length === 0) {
            return;
          }

          const removeCookieOptions = {
            ...DEFAULT_COOKIE_OPTIONS,
            ...options?.cookieOptions,
            maxAge: 0,
          };

          // the NextJS cookieStore API can get confused if the `name` from
          // options.cookieOptions leaks
          delete removeCookieOptions.name;

          // When a parent Domain is configured, also clear the host-only
          // counterpart. Migrating host-only -> `.parent.tld` leaves the old
          // host-only cookies behind; the browser returns both in the Cookie
          // header and parsers may pick the stale one, resurrecting the
          // session after signOut. A Set-Cookie clear for a scope the host
          // doesn't own is silently ignored, so this is a no-op when there's
          // nothing stale to clear.
          //
          // The host-only clear is emitted *before* the domain-scoped one so
          // that cookie stores keyed by name only (e.g. Next.js
          // ResponseCookies) keep the domain-scoped deletion -- the one that
          // matches the cookies this library set -- instead of letting the
          // best-effort host-only clear overwrite it, which would leave the
          // session cookie undeleted (#256). Stores that emit a Set-Cookie
          // per entry still receive both.
          const hostOnlyOptions = removeCookieOptions.domain
            ? (() => {
                const { domain: _domain, ...rest } = removeCookieOptions;
                return rest;
              })()
            : null;

          const toSet = [
            ...(hostOnlyOptions
              ? removeCookies.map((name) => ({
                  name,
                  value: "",
                  options: hostOnlyOptions,
                }))
              : []),
            ...removeCookies.map((name) => ({
              name,
              value: "",
              options: removeCookieOptions,
            })),
          ];

          await setAll(toSet, {});
        },
      },
    };
  }

  const originalSetAll = setAll;
  let hasSentHeaders = false;

  setAll = async (setCookies, headers) => {
    const shouldSendHeaders =
      !hasSentHeaders && Object.keys(headers).length > 0;

    await originalSetAll(setCookies, shouldSendHeaders ? headers : {});

    if (shouldSendHeaders) {
      hasSentHeaders = true;
    }
  };

  // This is the server client. It only uses getAll to read the initial
  // state. Any subsequent changes to the items is persisted in the
  // setItems and removedItems objects. createServerClient *must* use
  // getAll, setAll and the values in setItems and removedItems to
  // persist the changes *at once* when appropriate (usually only when
  // the TOKEN_REFRESHED, USER_UPDATED or SIGNED_OUT events are fired by
  // the Supabase Auth client).
  return {
    getAll,
    setAll,
    setItems,
    removedItems,
    storage: {
      // to signal to the libraries that these cookies are
      // coming from a server environment and their value
      // should not be trusted
      isServer: true,
      getItem: async (key: string) => {
        if (typeof setItems[key] === "string") {
          return setItems[key];
        }

        if (removedItems[key]) {
          return null;
        }

        const allCookies = await getAll([key]);
        const chunkedCookie = await combineChunks(
          key,
          async (chunkName: string) => {
            const cookie =
              allCookies?.find(({ name }) => name === chunkName) || null;

            if (!cookie) {
              return null;
            }

            return cookie.value;
          },
        );

        if (!chunkedCookie) {
          return null;
        }

        if (typeof chunkedCookie !== "string") {
          return chunkedCookie;
        }

        return decodeChunkedCookieValue(chunkedCookie);
      },
      setItem: async (key: string, value: string) => {
        // We don't have an `onAuthStateChange` event that can let us know that
        // the PKCE code verifier is being set. Therefore, if we see it being
        // set, we need to apply the storage (call `setAll` so the cookie is
        // set properly).
        if (key.endsWith("-code-verifier")) {
          await applyServerStorage(
            {
              getAll,
              setAll,
              // pretend only that the code verifier was set
              setItems: { [key]: value },
              // pretend that nothing was removed
              removedItems: {},
            },
            {
              cookieOptions: options?.cookieOptions ?? null,
              cookieEncoding,
            },
          );
        }

        setItems[key] = value;
        delete removedItems[key];
      },
      removeItem: async (key: string) => {
        // Intentionally not applying the storage when the key is the fixed
        // PKCE code verifier, as usually right after it's removed other items
        // are set, so application of the storage will be handled by the
        // `onAuthStateChange` callback that follows removal -- usually as part
        // of the `exchangeCodeForSession` call. That key holds a single value
        // which the next flow's `setItem` overwrites (applied immediately, see
        // setItem above), so a removal that never reaches the browser is not
        // observable.
        //
        // The per-flow verifier slots and the index of pending flow ids are
        // the exception, because they can be removed on paths that emit no
        // auth event at all: auth-js's ring evicts the oldest slot during a
        // flow *start*, and a flow that fails removes its own slot (and the
        // index entry, when it was the last one) from a catch block. Leaving
        // those buffered would strand a verifier cookie in the browser with
        // nothing referencing it, or an index that names a slot which is
        // already gone.
        if (isPkceVerifierSlotKey(key) || isPkceFlowIndexKey(key)) {
          await applyServerStorage(
            {
              getAll,
              setAll,
              // pretend that nothing was set
              setItems: {},
              // pretend only that this verifier key was removed
              removedItems: { [key]: true },
            },
            {
              cookieOptions: options?.cookieOptions ?? null,
              cookieEncoding,
            },
          );
        }

        delete setItems[key];
        removedItems[key] = true;
      },
    },
  };
}

/**
 * When createServerClient needs to apply the created storage to cookies, it
 * should call this function which handles correctly setting cookies for stored
 * and removed items in the storage.
 */
export async function applyServerStorage(
  {
    getAll,
    setAll,
    setItems,
    removedItems,
  }: {
    getAll: (keyHints: string[]) => ReturnType<GetAllCookies>;
    setAll: SetAllCookies;
    setItems: { [name: string]: string };
    removedItems: { [name: string]: boolean };
  },
  options: {
    cookieEncoding: "raw" | "base64url";
    cookieOptions?: CookieOptions | null;
  },
) {
  const cookieEncoding = options.cookieEncoding;
  const cookieOptions = options.cookieOptions ?? null;

  const allCookies = await getAll([
    ...(setItems ? (Object.keys(setItems) as string[]) : []),
    ...(removedItems ? (Object.keys(removedItems) as string[]) : []),
  ]);
  const cookieNames = allCookies?.map(({ name }) => name) || [];
  const currentByName = new Map(
    allCookies?.map(({ name, value }) => [name, value]) || [],
  );

  const removeCookies: string[] = Object.keys(removedItems).flatMap(
    (itemName) => {
      return cookieNames.filter((name) => isChunkLike(name, itemName));
    },
  );

  const setCookies = Object.keys(setItems).flatMap((itemName) => {
    const removeExistingCookiesForItem = new Set(
      cookieNames.filter((name) => isChunkLike(name, itemName)),
    );

    let encoded = setItems[itemName];

    if (cookieEncoding === "base64url") {
      encoded = BASE64_PREFIX + stringToBase64URL(encoded);
    }

    const chunks = createChunks(itemName, encoded);

    warnIfCookieIsLarge(itemName, chunks);

    chunks.forEach((chunk) => {
      removeExistingCookiesForItem.delete(chunk.name);
    });

    removeCookies.push(...removeExistingCookiesForItem);

    return chunks;
  });
  const setCookiesToWrite = setCookies.filter(
    ({ name, value }) => currentByName.get(name) !== value,
  );
  const removeCookiesToWrite = removeCookies.filter((name) =>
    currentByName.has(name),
  );

  const removeCookieOptions = {
    ...DEFAULT_COOKIE_OPTIONS,
    ...cookieOptions,
    maxAge: 0,
  };
  const setCookieOptions = {
    ...DEFAULT_COOKIE_OPTIONS,
    ...cookieOptions,
    maxAge: DEFAULT_COOKIE_OPTIONS.maxAge,
  };

  // the NextJS cookieStore API can get confused if the `name` from
  // options.cookieOptions leaks
  delete (removeCookieOptions as any).name;
  delete (setCookieOptions as any).name;

  // See removeItem in createStorageFromOptions for the host-only also-clear
  // rationale. Same logic on the server-side response path.
  const hostOnlyRemoveOptions =
    removeCookieOptions.domain && removeCookiesToWrite.length > 0
      ? (() => {
          const { domain: _domain, ...rest } = removeCookieOptions;
          return rest;
        })()
      : null;

  if (removeCookiesToWrite.length === 0 && setCookiesToWrite.length === 0) {
    return;
  }

  await setAll(
    [
      ...(hostOnlyRemoveOptions
        ? removeCookiesToWrite.map((name) => ({
            name,
            value: "",
            options: hostOnlyRemoveOptions,
          }))
        : []),
      ...removeCookiesToWrite.map((name) => ({
        name,
        value: "",
        options: removeCookieOptions,
      })),
      ...setCookiesToWrite.map(({ name, value }) => ({
        name,
        value,
        options: setCookieOptions,
      })),
    ],
    {
      "Cache-Control":
        "private, no-cache, no-store, must-revalidate, max-age=0",
      Expires: "0",
      Pragma: "no-cache",
    },
  );
}
