import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";

import {
  isBrowser,
  DEFAULT_COOKIE_OPTIONS,
  MAX_CHUNK_SIZE,
  stringToBase64URL,
} from "./utils";
import { CookieOptions } from "./types";

import {
  createStorageFromOptions,
  applyServerStorage,
  isPkceFlowIndexKey,
  isPkceVerifierSlotKey,
} from "./cookies";

describe("createStorageFromOptions in browser without cookie methods", () => {
  beforeEach(() => {
    const cookies: { [name: string]: { value: string; options: string[] } } =
      {};

    const doc = new Proxy<typeof document>({} as any, {
      get: (target, prop) => {
        if (prop === "cookie") {
          return Object.keys(cookies)
            .map((key) => `${key}=${cookies[key].value}`)
            .join(";");
        }

        return (target as any)[prop];
      },

      set: (target, prop, setValue) => {
        if (prop === "cookie") {
          const [cookie, ...options] = setValue.split(/\s*;\s*/);

          const [name, value] = cookie.split("=");

          if (options.indexOf("Max-Age=0") > -1) {
            delete cookies[name];
          } else {
            cookies[name] = { value, options };
          }

          return true;
        }

        (target as any)[prop] = setValue;

        return true;
      },
    });

    globalThis.window = {
      document: doc,
    } as any;

    (globalThis as any).document = doc;
  });

  afterEach(() => {
    delete (globalThis as any).window;
    delete (globalThis as any).document;
  });

  it("should setup mocks correctly", () => {
    expect(isBrowser()).toEqual(true);
    expect(document.cookie).toEqual("");

    document.cookie = "name-a=value-a; max-age=123";
    document.cookie = "name-b=value-b; max-age=123";

    expect(document.cookie).toEqual("name-a=value-a;name-b=value-b");

    document.cookie = "name-a=delete; Max-Age=0";

    expect(document.cookie).toEqual("name-b=value-b");
  });

  it("should access cookies with various uses of getItem, setItem and removeItem", async () => {
    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "raw", // to help test readability
      },
      false,
    );

    [
      { name: "storage-key.0", value: "val" },
      { name: "storage-key.1", value: "ue" },
      { name: "storage-key.4", value: "leftover" },
      { name: "random-cookie", value: "random" },
    ].forEach(({ name, value }) => {
      document.cookie = `${name}=${value}; Max-Age=123`;
    });

    const value = await storage.getItem("storage-key");
    expect(value).toEqual("value");

    await storage.setItem("storage-key", "value");

    expect(document.cookie).toEqual("random-cookie=random;storage-key=value");

    let newChunkedValue = Array.from(
      { length: MAX_CHUNK_SIZE + 1 },
      () => "x",
    ).join("");

    await storage.setItem("storage-key", newChunkedValue);
    await storage.removeItem("non-existent-item");

    expect(document.cookie).toEqual(
      `random-cookie=random;storage-key.0=${newChunkedValue.substring(0, MAX_CHUNK_SIZE)};storage-key.1=${newChunkedValue.substring(MAX_CHUNK_SIZE)}`,
    );

    document.cookie = "storage-key=value; Max-Age=123";

    await storage.removeItem("storage-key");

    expect(document.cookie).toEqual("random-cookie=random");

    newChunkedValue = Array.from(
      { length: 2 * MAX_CHUNK_SIZE + 1 },
      () => "x",
    ).join("");

    await storage.setItem("storage-key", newChunkedValue);

    expect(document.cookie).toEqual(
      `random-cookie=random;storage-key.0=${newChunkedValue.substring(0, MAX_CHUNK_SIZE)};storage-key.1=${newChunkedValue.substring(MAX_CHUNK_SIZE, 2 * MAX_CHUNK_SIZE)};storage-key.2=${newChunkedValue.substring(2 * MAX_CHUNK_SIZE)}`,
    );

    newChunkedValue = Array.from(
      { length: MAX_CHUNK_SIZE + 1 },
      () => "x",
    ).join("");

    await storage.setItem("storage-key", newChunkedValue);

    expect(document.cookie).toEqual(
      `random-cookie=random;storage-key.0=${newChunkedValue.substring(0, MAX_CHUNK_SIZE)};storage-key.1=${newChunkedValue.substring(MAX_CHUNK_SIZE)}`,
    );
  });

  it("falls back to document.cookie when cookies object only sets encode", async () => {
    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "raw",
        cookies: { encode: "tokens-only" },
      },
      false,
    );

    await storage.setItem("storage-key", "value");
    expect(document.cookie).toEqual("storage-key=value");

    const value = await storage.getItem("storage-key");
    expect(value).toEqual("value");

    await storage.removeItem("storage-key");
    expect(document.cookie).toEqual("");
  });

  it("falls back to document.cookie when cookies object is empty", async () => {
    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "raw",
        cookies: {},
      },
      false,
    );

    await storage.setItem("storage-key", "value");
    expect(document.cookie).toEqual("storage-key=value");
  });
});

describe("createStorageFromOptions for createServerClient", () => {
  describe("storage without setAll or without set / remove cookie methods", () => {
    let warnings: any[][] = [];

    beforeEach(() => {
      (console as any).originalWarn = console.warn;
      console.warn = (...args: any[]) => {
        warnings.push(args);
      };
    });

    afterEach(() => {
      warnings = [];
      console.warn = (console as any).originalWarn;
      delete (console as any).originalWarn;
    });

    it("should log a warning when only getAll is configured", async () => {
      const { setAll } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [];
            },
          },
        },
        true,
      );

      await setAll(
        [
          {
            name: "cookie",
            value: "value",
            options: { ...DEFAULT_COOKIE_OPTIONS },
          },
        ],
        {},
      );

      expect(warnings).toEqual([
        [
          "@supabase/ssr: createServerClient was configured without the setAll cookie method, but the client needs to set cookies. This can lead to issues such as random logouts, early session termination or increased token refresh requests. If in NextJS, check your middleware.ts file, route handlers and server actions for correctness.",
        ],
      ]);
    });

    it("should log a warning when only get is configured", async () => {
      const { setAll } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            get: async () => {
              return null;
            },
          },
        },
        true,
      );

      await setAll(
        [
          {
            name: "cookie",
            value: "value",
            options: { ...DEFAULT_COOKIE_OPTIONS },
          },
        ],
        {},
      );

      expect(warnings).toEqual([
        [
          "@supabase/ssr: createServerClient was configured without set and remove cookie methods, but the client needs to set cookies. This can lead to issues such as random logouts, early session termination or increased token refresh requests. If in NextJS, check your middleware.ts file, route handlers and server actions for correctness. Consider switching to the getAll and setAll cookie methods instead of get, set and remove which are deprecated and can be difficult to use correctly.",
        ],
      ]);
    });
  });

  describe("storage with getAll, setAll", () => {
    type SetAllCall = {
      cookies: { name: string; value: string; options: CookieOptions }[];
      headers: Record<string, string>;
    };

    const createServerStorageWithSetAll = (
      setAll: (
        setCookies: SetAllCall["cookies"],
        headers: SetAllCall["headers"],
      ) => Promise<void> | void,
      getAll: () => Promise<{ name: string; value: string }[]> = async () => [],
    ) =>
      createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll,
            setAll,
          },
        },
        true,
      );

    it("should retry cache headers when setAll rejects", async () => {
      const cacheHeaders = {
        "Cache-Control": "no-store",
        Expires: "0",
        Pragma: "no-cache",
      };
      const cookiesToSet = [{ name: "cookie", value: "value", options: {} }];
      const receivedHeaders: Record<string, string>[] = [];
      let setAllCalls = 0;

      const { setAll } = createServerStorageWithSetAll(
        async (_setCookies, headers) => {
          setAllCalls += 1;
          receivedHeaders.push(headers);

          if (setAllCalls === 1) {
            throw new Error("setAll failed");
          }
        },
      );

      await expect(setAll(cookiesToSet, cacheHeaders)).rejects.toThrow(
        "setAll failed",
      );
      await expect(setAll(cookiesToSet, cacheHeaders)).resolves.toBeUndefined();

      expect(receivedHeaders).toEqual([cacheHeaders, cacheHeaders]);
    });

    it("should not call setAll on setItem", async () => {
      let setAllCalled = false;

      const { storage, setItems, removedItems } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [];
            },

            setAll: async () => {
              setAllCalled = true;
            },
          },
        },
        true,
      );

      await storage.setItem("storage-key", "value");

      expect(setAllCalled).toBeFalsy();
      expect(setItems).toEqual({ "storage-key": "value" });
      expect(removedItems).toEqual({});
    });

    it("should not call setAll on removeItem", async () => {
      let setAllCalled = false;

      const { storage, setItems, removedItems } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [];
            },

            setAll: async () => {
              setAllCalled = true;
            },
          },
        },
        true,
      );

      await storage.removeItem("storage-key");

      expect(setAllCalled).toBeFalsy();
      expect(setItems).toEqual({});
      expect(removedItems).toEqual({ "storage-key": true });
    });

    describe("PKCE code verifier keys", () => {
      // auth-js has no `onAuthStateChange` event to announce a verifier write,
      // so the storage is applied immediately for the verifier key family.
      const STORAGE_KEY = "sb-project-ref-auth-token";
      const LEGACY_KEY = `${STORAGE_KEY}-code-verifier`;
      const INDEX_KEY = `${STORAGE_KEY}-flows-code-verifier`;
      const slotKey = (flowId: string) =>
        `${STORAGE_KEY}-flow-${flowId}-code-verifier`;
      // shaped like a real flow id: 32 hex characters
      const FLOW_ID = "0123456789abcdef0123456789abcdef";

      const removedCookieOptions = { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 };

      const recordInto =
        (calls: SetAllCall[]) =>
        async (
          cookies: SetAllCall["cookies"],
          headers: SetAllCall["headers"],
        ) => {
          calls.push({ cookies, headers });
        };

      it("recognizes only per-flow slot keys as verifier slots", () => {
        const slots = [slotKey(FLOW_ID), slotKey("flow-id-with-dashes")];
        const notSlots = [
          // the fixed key and the flow index are not slots
          LEGACY_KEY,
          INDEX_KEY,
          STORAGE_KEY,
          // too short to be a flow id, so a storage key that happens to
          // contain `-flow-` does not look like a slot
          "my-flow-abc-code-verifier",
        ];

        expect(slots.filter(isPkceVerifierSlotKey)).toEqual(slots);
        expect(notSlots.filter(isPkceVerifierSlotKey)).toEqual([]);

        // the index is matched separately, and only the index
        expect(isPkceFlowIndexKey(INDEX_KEY)).toBe(true);
        expect(slots.filter(isPkceFlowIndexKey)).toEqual([]);
        expect(isPkceFlowIndexKey(LEGACY_KEY)).toBe(false);
      });

      it("should call setAll on setItem for the fixed code verifier key", async () => {
        const setAllCalls: SetAllCall[] = [];
        const { storage, setItems } = createServerStorageWithSetAll(
          recordInto(setAllCalls),
        );

        await storage.setItem(LEGACY_KEY, "verifier-value");

        expect(setAllCalls).toHaveLength(1);
        expect(setAllCalls[0].cookies).toEqual([
          {
            name: LEGACY_KEY,
            value: "verifier-value",
            options: { ...DEFAULT_COOKIE_OPTIONS },
          },
        ]);
        // the buffer is still updated so a later applyServerStorage agrees
        expect(setItems).toEqual({ [LEGACY_KEY]: "verifier-value" });
      });

      it("should call setAll on removeItem for a verifier slot key", async () => {
        const setAllCalls: SetAllCall[] = [];
        const { storage, setItems, removedItems } =
          createServerStorageWithSetAll(recordInto(setAllCalls), async () => [
            { name: slotKey(FLOW_ID), value: "verifier-value" },
          ]);

        await storage.removeItem(slotKey(FLOW_ID));

        expect(setAllCalls).toHaveLength(1);
        expect(setAllCalls[0].cookies).toEqual([
          {
            name: slotKey(FLOW_ID),
            value: "",
            options: removedCookieOptions,
          },
        ]);
        expect(setItems).toEqual({});
        expect(removedItems).toEqual({ [slotKey(FLOW_ID)]: true });
      });

      it("should not call setAll on removeItem for the fixed code verifier key", async () => {
        const setAllCalls: SetAllCall[] = [];
        const { storage, removedItems } = createServerStorageWithSetAll(
          recordInto(setAllCalls),
          async () => [{ name: LEGACY_KEY, value: "verifier-value" }],
        );

        await storage.removeItem(LEGACY_KEY);

        // stays buffered: the exchange that removes it is followed by an auth
        // event which applies the storage
        expect(setAllCalls).toEqual([]);
        expect(removedItems).toEqual({ [LEGACY_KEY]: true });
      });

      it("should call setAll on removeItem for the flow index key", async () => {
        // the index is dropped when the last pending flow goes away, which
        // happens from a catch block on a failed flow with no auth event to
        // apply the storage. Leaving it buffered would keep an index in the
        // browser naming a slot that was already cleared.
        const setAllCalls: SetAllCall[] = [];
        const { storage, removedItems } = createServerStorageWithSetAll(
          recordInto(setAllCalls),
          async () => [{ name: INDEX_KEY, value: "[]" }],
        );

        await storage.removeItem(INDEX_KEY);

        expect(setAllCalls).toHaveLength(1);
        expect(setAllCalls[0].cookies).toEqual([
          { name: INDEX_KEY, value: "", options: removedCookieOptions },
        ]);
        expect(removedItems).toEqual({ [INDEX_KEY]: true });
      });

      it("clears the evicted slot cookie when a flow start overflows the ring", async () => {
        // auth-js bounds concurrent flows at 5. Starting a 6th evicts the
        // oldest slot and rewrites the index without it. The index write is
        // applied, so if the eviction were only buffered -- no auth event
        // fires on a flow *start* -- the evicted cookie would survive with
        // nothing left referencing it.
        const flowIds = [1, 2, 3, 4, 5, 6].map((n) => `${n}`.repeat(32));
        const cookieStore: Record<string, string> = {
          [LEGACY_KEY]: "verifier-5",
          [INDEX_KEY]: JSON.stringify(flowIds.slice(0, 5)),
        };
        flowIds.slice(0, 5).forEach((flowId, i) => {
          cookieStore[slotKey(flowId)] = `verifier-${i + 1}`;
        });

        const { storage } = createServerStorageWithSetAll(
          async (setCookies) => {
            setCookies.forEach(({ name, value }) => {
              if (value) {
                cookieStore[name] = value;
              } else {
                delete cookieStore[name];
              }
            });
          },
          async () =>
            Object.entries(cookieStore).map(([name, value]) => ({
              name,
              value,
            })),
        );

        // the writes auth-js performs when starting the 6th flow
        await storage.setItem(slotKey(flowIds[5]), "verifier-6");
        await storage.removeItem(slotKey(flowIds[0]));
        await storage.setItem(INDEX_KEY, JSON.stringify(flowIds.slice(1)));
        await storage.setItem(LEGACY_KEY, "verifier-6");

        expect(Object.keys(cookieStore).filter(isPkceVerifierSlotKey)).toEqual(
          flowIds.slice(1).map(slotKey),
        );
        // the evicted slot is gone rather than orphaned
        expect(cookieStore[slotKey(flowIds[0])]).toBeUndefined();
        expect(cookieStore[slotKey(flowIds[5])]).toBe("verifier-6");
      });
    });

    it("should not call getAll if item has already been set", async () => {
      let getAllCalled = false;

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              getAllCalled = true;

              return [];
            },

            setAll: async () => {},
          },
        },
        true,
      );

      await storage.setItem("storage-key", "value");

      const value = await storage.getItem("storage-key");

      expect(value).toEqual("value");
      expect(getAllCalled).toBeFalsy();
    });

    it("should not call getAll if item has already been removed", async () => {
      let getAllCalled = false;

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              getAllCalled = true;

              return [];
            },

            setAll: async () => {},
          },
        },
        true,
      );

      await storage.removeItem("storage-key");

      const value = await storage.getItem("storage-key");

      expect(value).toBeNull();
      expect(getAllCalled).toBeFalsy();
    });

    it("should call getAll each time getItem is called until setItem or removeItem", async () => {
      let getAllCalled = 0;

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              getAllCalled += 1;

              return [];
            },

            setAll: async () => {},
          },
        },
        true,
      );

      await storage.getItem("storage-key");

      expect(getAllCalled).toEqual(1);

      await storage.getItem("storage-key");

      expect(getAllCalled).toEqual(2);

      await storage.setItem("storage-key", "value");

      await storage.getItem("storage-key");

      expect(getAllCalled).toEqual(2);
    });

    it("should return item value from getAll without chunks", async () => {
      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [
                {
                  name: "storage-key",
                  value: "value",
                },
                {
                  name: "other-cookie",
                  value: "other-value",
                },
                {
                  name: "storage-key.0",
                  value: "leftover-chunk-value",
                },
              ];
            },

            setAll: async () => {},
          },
        },
        true,
      );

      const value = await storage.getItem("storage-key");

      expect(value).toEqual("value");
    });

    it("should return item value from getAll with chunks", async () => {
      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [
                {
                  name: "other-cookie",
                  value: "other-value",
                },
                {
                  name: "storage-key.0",
                  value: "val",
                },
                {
                  name: "storage-key.1",
                  value: "ue",
                },
                {
                  name: "storage-key.2",
                  value: "",
                },
                {
                  name: "storage-key.3",
                  value: "leftover-chunk-value",
                },
              ];
            },

            setAll: async () => {},
          },
        },
        true,
      );

      const value = await storage.getItem("storage-key");

      expect(value).toEqual("value");
    });

    it("skips no-op server setAll batches across distinct setAll closures when getAll reflects previous writes", async () => {
      const cookieStore: Record<string, string> = {};
      const setAllCalls: SetAllCall[] = [];
      const createStorage = () =>
        createServerStorageWithSetAll(
          async (setCookies, headers) => {
            setAllCalls.push({ cookies: setCookies, headers });

            setCookies.forEach(({ name, value }) => {
              if (value) {
                cookieStore[name] = value;
              } else {
                delete cookieStore[name];
              }
            });
          },
          async () =>
            Object.entries(cookieStore).map(([name, value]) => ({
              name,
              value,
            })),
        );

      const first = createStorage();
      const second = createStorage();

      expect(first.setAll).not.toBe(second.setAll);

      await first.storage.setItem("storage-key", "value");
      await second.storage.setItem("storage-key", "value");

      await applyServerStorage(first, {
        cookieEncoding: "raw", // to help test readability
      });
      await applyServerStorage(second, {
        cookieEncoding: "raw", // to help test readability
      });

      expect(setAllCalls).toEqual([
        {
          cookies: [
            {
              name: "storage-key",
              value: "value",
              options: { ...DEFAULT_COOKIE_OPTIONS },
            },
          ],
          headers: {
            "Cache-Control":
              "private, no-cache, no-store, must-revalidate, max-age=0",
            Expires: "0",
            Pragma: "no-cache",
          },
        },
      ]);
    });

    it("writes server setAll batches when the reflected payload differs", async () => {
      const cookieStore: Record<string, string> = {};
      const setAllCalls: SetAllCall[] = [];
      const createStorage = () =>
        createServerStorageWithSetAll(
          async (setCookies, headers) => {
            setAllCalls.push({ cookies: setCookies, headers });

            setCookies.forEach(({ name, value }) => {
              if (value) {
                cookieStore[name] = value;
              } else {
                delete cookieStore[name];
              }
            });
          },
          async () =>
            Object.entries(cookieStore).map(([name, value]) => ({
              name,
              value,
            })),
        );

      const first = createStorage();
      const second = createStorage();

      await first.storage.setItem("storage-key", "value");
      await second.storage.setItem("storage-key", "new-value");

      await applyServerStorage(first, {
        cookieEncoding: "raw", // to help test readability
      });
      await applyServerStorage(second, {
        cookieEncoding: "raw", // to help test readability
      });

      expect(setAllCalls.map(({ cookies }) => cookies)).toEqual([
        [
          {
            name: "storage-key",
            value: "value",
            options: { ...DEFAULT_COOKIE_OPTIONS },
          },
        ],
        [
          {
            name: "storage-key",
            value: "new-value",
            options: { ...DEFAULT_COOKIE_OPTIONS },
          },
        ],
      ]);
    });
  });

  describe("storage with get, set, remove", () => {
    it("should call get multiple times for the storage key and its chunks", async () => {
      const getNames: string[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            get: async (name: string) => {
              getNames.push(name);

              if (name === "storage-key") {
                return "value";
              }

              return null;
            },
            set: async () => {},
            remove: async () => {},
          },
        },
        true,
      );

      const value = await storage.getItem("storage-key");

      expect(value).toEqual("value");

      expect(getNames).toEqual([
        "storage-key",
        "storage-key.0",
        "storage-key.1",
        "storage-key.2",
        "storage-key.3",
        "storage-key.4",
      ]);
    });

    it("should reconstruct storage value from chunks", async () => {
      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            get: async (name: string) => {
              if (name === "storage-key.0") {
                return "val";
              }

              if (name === "storage-key.1") {
                return "ue";
              }

              if (name === "storage-key.3") {
                return "leftover-chunk-value";
              }

              return null;
            },
            set: async () => {},
            remove: async () => {},
          },
        },
        true,
      );

      const value = await storage.getItem("storage-key");

      expect(value).toEqual("value");
    });
  });

  describe("setAll when using set, remove", () => {
    it("should call set and remove depending on the values sent to setAll", async () => {
      const setCalls: { name: string; value: string }[] = [];
      const removeCalls: string[] = [];

      const { setAll } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            get: async (name: string) => {
              return null;
            },
            set: async (name, value) => {
              setCalls.push({ name, value });
            },
            remove: async (name) => {
              removeCalls.push(name);
            },
          },
        },
        true,
      );

      await setAll(
        [
          {
            name: "a",
            value: "b",
            options: { maxAge: 10 },
          },
          {
            name: "b",
            value: "c",
            options: { maxAge: 10 },
          },
          {
            name: "c",
            value: "",
            options: { maxAge: 0 },
          },
        ],
        {},
      );

      expect(setCalls).toEqual([
        { name: "a", value: "b" },
        { name: "b", value: "c" },
      ]);

      expect(removeCalls).toEqual(["c"]);
    });
  });
});

describe("createStorageFromOptions for createBrowserClient", () => {
  describe("storage with getAll, setAll", () => {
    it("should call getAll on each getItem", async () => {
      let getAllCalls = 0;

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              getAllCalls += 1;

              return [
                {
                  name: "random-cookie",
                  value: "random-value",
                },
                { name: "storage-key", value: "value" },
                { name: "storage-key.4", value: "leftover-chunk-value" },
              ];
            },

            setAll: async () => {},
          },
        },
        false,
      );

      const value = await storage.getItem("storage-key");

      expect(value).toEqual("value");
      expect(getAllCalls).toEqual(1);

      const nonExistingValue = await storage.getItem("whatever");
      expect(nonExistingValue).toBeNull();
      expect(getAllCalls).toEqual(2);
    });

    it("should call getAll, setAll on each setItem", async () => {
      let getAllCalls = 0;
      let setAllCalls = 0;

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              getAllCalls += 1;

              return [];
            },

            setAll: async () => {
              setAllCalls += 1;
            },
          },
        },
        false,
      );

      await storage.setItem("storage-key", "value");

      expect(getAllCalls).toEqual(1);
      expect(setAllCalls).toEqual(1);
    });

    it("should call getAll, setAll on each removeItem", async () => {
      let getAllCalls = 0;
      let setAllCalls = 0;

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              getAllCalls += 1;

              return [
                {
                  name: "storage-key",
                  value: "value",
                },
              ];
            },

            setAll: async () => {
              setAllCalls += 1;
            },
          },
        },
        false,
      );

      await storage.removeItem("storage-key");

      expect(getAllCalls).toEqual(1);
      expect(setAllCalls).toEqual(1);
    });

    it("should do chunk management with setAll (non-chunked => chunked case)", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [
                {
                  name: "random-cookie",
                  value: "random-value",
                },
                {
                  name: "storage-key",
                  value: "value",
                },
                {
                  name: "storage-key.4",
                  value: "leftover-chunk-value",
                },
              ];
            },

            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      const chunkedValue = Array.from(
        { length: MAX_CHUNK_SIZE + 1 },
        () => "x",
      ).join("");

      await storage.setItem("storage-key", chunkedValue);

      expect(setAllCalls).toEqual([
        {
          name: "storage-key",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.4",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.0",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: chunkedValue.substring(0, MAX_CHUNK_SIZE),
        },
        {
          name: "storage-key.1",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: chunkedValue.substring(MAX_CHUNK_SIZE),
        },
      ]);
    });

    it("should do chunk management with setAll (less chunks => more chunks case)", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [
                {
                  name: "random-cookie",
                  value: "random-value",
                },
                {
                  name: "storage-key.0",
                  value: "val",
                },
                {
                  name: "storage-key.1",
                  value: "ue",
                },
                {
                  name: "storage-key.4",
                  value: "leftover-chunk-value",
                },
              ];
            },

            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      const chunkedValue = Array.from(
        { length: 2 * MAX_CHUNK_SIZE + 1 },
        () => "x",
      ).join("");

      await storage.setItem("storage-key", chunkedValue);

      expect(setAllCalls).toEqual([
        {
          name: "storage-key.4",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.0",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: chunkedValue.substring(0, MAX_CHUNK_SIZE),
        },
        {
          name: "storage-key.1",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: chunkedValue.substring(MAX_CHUNK_SIZE, 2 * MAX_CHUNK_SIZE),
        },
        {
          name: "storage-key.2",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: chunkedValue.substring(2 * MAX_CHUNK_SIZE),
        },
      ]);
    });

    it("should do chunk management with setAll (more chunks => less chunks case)", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [
                {
                  name: "random-cookie",
                  value: "random-value",
                },
                {
                  name: "storage-key.0",
                  value: "va",
                },
                {
                  name: "storage-key.1",
                  value: "lu",
                },
                {
                  name: "storage-key.2",
                  value: "e",
                },
                {
                  name: "storage-key.4",
                  value: "leftover-chunk-value",
                },
              ];
            },

            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      const chunkedValue = Array.from(
        { length: MAX_CHUNK_SIZE + 1 },
        () => "x",
      ).join("");

      await storage.setItem("storage-key", chunkedValue);

      expect(setAllCalls).toEqual([
        {
          name: "storage-key.2",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.4",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.0",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: chunkedValue.substring(0, MAX_CHUNK_SIZE),
        },
        {
          name: "storage-key.1",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: chunkedValue.substring(MAX_CHUNK_SIZE),
        },
      ]);
    });

    it("should do chunk management with setAll (chunked => non-chunked case)", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [
                {
                  name: "random-cookie",
                  value: "random-value",
                },
                {
                  name: "storage-key.0",
                  value: "va",
                },
                {
                  name: "storage-key.1",
                  value: "lu",
                },
                {
                  name: "storage-key.2",
                  value: "e",
                },
                {
                  name: "storage-key.4",
                  value: "leftover-chunk-value",
                },
              ];
            },

            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      await storage.setItem("storage-key", "value");

      expect(setAllCalls).toEqual([
        {
          name: "storage-key.0",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.1",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.2",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key.4",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
          value: "",
        },
        {
          name: "storage-key",
          options: { ...DEFAULT_COOKIE_OPTIONS },
          value: "value",
        },
      ]);
    });
  });
});

describe("applyServerStorage", () => {
  it("should call setAll with the correct cookies for a variety of changes to the storage state", async () => {
    const setAllCalls: {
      name: string;
      value: string;
      options: CookieOptions;
    }[] = [];
    let setAllHeaders: Record<string, string> = {};

    const { storage, getAll, setAll, setItems, removedItems } =
      createStorageFromOptions(
        {
          cookieEncoding: "raw", // to help test readability
          cookies: {
            getAll: async () => {
              return [
                {
                  name: "random-cookie",
                  value: "random-value",
                },
                {
                  name: "storage-key.0",
                  value: "va",
                },
                {
                  name: "storage-key.1",
                  value: "lu",
                },
                {
                  name: "storage-key.2",
                  value: "e",
                },
                {
                  name: "storage-key.4",
                  value: "leftover-chunk-value",
                },
                {
                  name: "non-chunked",
                  value: "non-chunked-value",
                },
                {
                  name: "remove-value",
                  value: "remove",
                },
                {
                  name: "remove-value.0",
                  value: "remove",
                },
                {
                  name: "remove-value.2",
                  value: "remove",
                },
              ];
            },

            setAll: async (setCookies, headers) => {
              setAllCalls.push(...setCookies);
              setAllHeaders = headers;
            },
          },
        },
        true,
      );

    const newChunkedValue = Array.from(
      { length: MAX_CHUNK_SIZE + 1 },
      () => "x",
    ).join("");

    await storage.setItem("storage-key", newChunkedValue);
    await storage.setItem("new-chunked-value", newChunkedValue);
    await storage.setItem("new-value", "value");
    await storage.removeItem("remove-value");
    await storage.removeItem("non-existent-value");

    await applyServerStorage(
      { getAll, setAll, setItems, removedItems },
      {
        cookieEncoding: "raw", // to help test readability
      },
    );

    expect(setAllHeaders).toEqual({
      "Cache-Control":
        "private, no-cache, no-store, must-revalidate, max-age=0",
      Expires: "0",
      Pragma: "no-cache",
    });

    expect(setAllCalls).toEqual([
      {
        name: "remove-value",
        value: "",
        options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
      },
      {
        name: "remove-value.0",
        value: "",
        options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
      },
      {
        name: "remove-value.2",
        value: "",
        options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
      },
      {
        name: "storage-key.2",
        value: "",
        options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
      },
      {
        name: "storage-key.4",
        value: "",
        options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
      },

      {
        name: "storage-key.0",
        value: newChunkedValue.substring(0, MAX_CHUNK_SIZE),
        options: { ...DEFAULT_COOKIE_OPTIONS },
      },
      {
        name: "storage-key.1",
        value: newChunkedValue.substring(MAX_CHUNK_SIZE),
        options: { ...DEFAULT_COOKIE_OPTIONS },
      },
      {
        name: "new-chunked-value.0",
        value: newChunkedValue.substring(0, MAX_CHUNK_SIZE),
        options: { ...DEFAULT_COOKIE_OPTIONS },
      },
      {
        name: "new-chunked-value.1",
        value: newChunkedValue.substring(MAX_CHUNK_SIZE),
        options: { ...DEFAULT_COOKIE_OPTIONS },
      },
      {
        name: "new-value",
        value: "value",
        options: { ...DEFAULT_COOKIE_OPTIONS },
      },
    ]);
  });
});

describe("createStorageFromOptions chunked cookie corruption", () => {
  let warnings: any[][];
  let warnSpy: any;

  beforeEach(() => {
    warnings = [];
    warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: any[]) => {
      warnings.push(args);
    });
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  // Splits a single string into N roughly-equal contiguous chunks.
  const splitInto = (value: string, parts: number): string[] => {
    const size = Math.ceil(value.length / parts);
    const out: string[] = [];
    for (let i = 0; i < parts; i += 1) {
      out.push(value.slice(i * size, (i + 1) * size));
    }
    return out;
  };

  it("returns null and warns when base64url-prefixed chunks decode to invalid JSON", async () => {
    // Simulates the issue #169 scenario: combined chunks are valid base64url
    // (stringFromBase64URL succeeds) but the decoded payload is not JSON.
    // This is what happens when chunk .0 of a fresh session write gets
    // concatenated with a stale chunk .1 from a previous session — the bytes
    // remain in the base64url alphabet but no longer form valid JSON.
    const garbage = "trailing-garbage-from-previous-session";
    const payload = "base64-" + stringToBase64URL(garbage);

    const [chunk0, chunk1] = splitInto(payload, 2);

    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "base64url",
        cookies: {
          getAll: async () => [
            { name: "storage-key.0", value: chunk0 },
            { name: "storage-key.1", value: chunk1 },
          ],
          setAll: async () => {},
        },
      },
      true,
    );

    const value = await storage.getItem("storage-key");

    expect(value).toBeNull();
    expect(warnings.length).toEqual(1);
    expect(warnings[0][0]).toMatch(/invalid JSON/);
  });

  it("returns the decoded value when base64url-prefixed chunks decode to valid JSON", async () => {
    const session = '{"access_token":"a","refresh_token":"b","expires_at":1}';
    const payload = "base64-" + stringToBase64URL(session);

    const [chunk0, chunk1] = splitInto(payload, 2);

    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "base64url",
        cookies: {
          getAll: async () => [
            { name: "storage-key.0", value: chunk0 },
            { name: "storage-key.1", value: chunk1 },
          ],
          setAll: async () => {},
        },
      },
      true,
    );

    const value = await storage.getItem("storage-key");

    expect(value).toEqual(session);
    expect(warnings).toEqual([]);
  });

  it("returns null and warns when the base64url payload itself is not decodable", async () => {
    // A `!` is not a valid base64url character; stringFromBase64URL throws.
    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "base64url",
        cookies: {
          getAll: async () => [
            { name: "storage-key", value: "base64-not!valid!base64url" },
          ],
          setAll: async () => {},
        },
      },
      true,
    );

    const value = await storage.getItem("storage-key");

    expect(value).toBeNull();
    expect(warnings.length).toEqual(1);
    expect(warnings[0][0]).toMatch(/could not base64url-decode/);
  });

  it("does not validate JSON for raw (non-base64) cookies", async () => {
    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "raw",
        cookies: {
          getAll: async () => [
            { name: "storage-key", value: "not json at all" },
          ],
          setAll: async () => {},
        },
      },
      true,
    );

    const value = await storage.getItem("storage-key");

    expect(value).toEqual("not json at all");
    expect(warnings).toEqual([]);
  });
});

describe("host-only also-clear when cookieOptions.domain is set", () => {
  describe("browser client removeItem", () => {
    it("emits one Set-Cookie per chunk when no domain is configured (baseline)", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw",
          cookies: {
            getAll: async () => [
              { name: "storage-key", value: "value" },
              { name: "storage-key.0", value: "chunk-0" },
              { name: "unrelated", value: "ignored" },
            ],
            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      await storage.removeItem("storage-key");

      expect(setAllCalls).toEqual([
        {
          name: "storage-key",
          value: "",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
        },
        {
          name: "storage-key.0",
          value: "",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
        },
      ]);
    });

    it("emits two Set-Cookies per chunk when domain is configured (host-only + with-domain)", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw",
          cookieOptions: { domain: ".example.com" },
          cookies: {
            getAll: async () => [
              { name: "storage-key", value: "value" },
              { name: "storage-key.0", value: "chunk-0" },
            ],
            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      await storage.removeItem("storage-key");

      const withDomain = {
        ...DEFAULT_COOKIE_OPTIONS,
        domain: ".example.com",
        maxAge: 0,
      };
      const hostOnly = { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 };

      expect(setAllCalls).toEqual([
        { name: "storage-key", value: "", options: hostOnly },
        { name: "storage-key.0", value: "", options: hostOnly },
        { name: "storage-key", value: "", options: withDomain },
        { name: "storage-key.0", value: "", options: withDomain },
      ]);
    });

    it("emits no Set-Cookie when there are no chunks to clear (with or without domain)", async () => {
      const setAllCalls: unknown[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw",
          cookieOptions: { domain: ".example.com" },
          cookies: {
            getAll: async () => [{ name: "unrelated", value: "ignored" }],
            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      await storage.removeItem("storage-key");

      expect(setAllCalls).toEqual([]);
    });
  });

  describe("name-keyed cookie store (Next.js ResponseCookies semantics)", () => {
    // Next.js backs cookies() / NextResponse.cookies with a store keyed by
    // cookie name only, so a later set() for the same name overwrites the
    // earlier one when it rewrites the Set-Cookie headers. When a domain is
    // configured, the best-effort host-only clear must not displace the
    // domain-scoped deletion that actually matches the cookies this library
    // set, otherwise the session cookie is never removed on signOut (#256).
    it("keeps the domain-scoped deletion after a same-name host-only clear", async () => {
      const store = new Map<string, CookieOptions>();

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw",
          cookieOptions: { domain: ".example.com" },
          cookies: {
            getAll: async () => [
              { name: "storage-key", value: "value" },
              { name: "storage-key.0", value: "chunk-0" },
            ],
            setAll: async (setCookies) => {
              // model @edge-runtime/cookies: last write for a name wins
              setCookies.forEach(({ name, options }) =>
                store.set(name, options),
              );
            },
          },
        },
        false,
      );

      await storage.removeItem("storage-key");

      expect(store.get("storage-key")?.domain).toBe(".example.com");
      expect(store.get("storage-key.0")?.domain).toBe(".example.com");
    });

    it("keeps the domain-scoped deletion through applyServerStorage", async () => {
      // same store semantics as above, but through the server path that
      // powers signOut() in Next.js Route Handlers and Server Actions
      const store = new Map<string, CookieOptions>();

      const { storage, getAll, setAll, setItems, removedItems } =
        createStorageFromOptions(
          {
            cookieEncoding: "raw",
            cookieOptions: { domain: ".example.com" },
            cookies: {
              getAll: async () => [
                { name: "remove-key", value: "value" },
                { name: "remove-key.0", value: "chunk-0" },
              ],
              setAll: async (setCookies) => {
                // model @edge-runtime/cookies: last write for a name wins
                setCookies.forEach(({ name, options }) =>
                  store.set(name, options),
                );
              },
            },
          },
          true,
        );

      await storage.removeItem("remove-key");
      await applyServerStorage(
        { getAll, setAll, setItems, removedItems },
        {
          cookieEncoding: "raw",
          cookieOptions: { domain: ".example.com" },
        },
      );

      expect(store.get("remove-key")?.domain).toBe(".example.com");
      expect(store.get("remove-key.0")?.domain).toBe(".example.com");
    });
  });

  describe("browser client setItem chunk-cleanup", () => {
    it("clears stale chunks at both scopes when domain is configured", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage } = createStorageFromOptions(
        {
          cookieEncoding: "raw",
          cookieOptions: { domain: ".example.com" },
          cookies: {
            getAll: async () => [
              { name: "storage-key", value: "old-non-chunked" },
              { name: "storage-key.4", value: "stale-chunk" },
            ],
            setAll: async (setCookies) => {
              setAllCalls.push(...setCookies);
            },
          },
        },
        false,
      );

      await storage.setItem("storage-key", "new-value");

      const withDomainRemove = {
        ...DEFAULT_COOKIE_OPTIONS,
        domain: ".example.com",
        maxAge: 0,
      };
      const hostOnlyRemove = { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 };
      const withDomainSet = {
        ...DEFAULT_COOKIE_OPTIONS,
        domain: ".example.com",
      };

      // Order: host-only removes, then with-domain removes, then the set.
      expect(setAllCalls).toEqual([
        { name: "storage-key.4", value: "", options: hostOnlyRemove },
        { name: "storage-key.4", value: "", options: withDomainRemove },
        { name: "storage-key", value: "new-value", options: withDomainSet },
      ]);
    });
  });

  describe("applyServerStorage", () => {
    it("clears removed items at both scopes when domain is configured", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage, getAll, setAll, setItems, removedItems } =
        createStorageFromOptions(
          {
            cookieEncoding: "raw",
            cookieOptions: { domain: ".example.com" },
            cookies: {
              getAll: async () => [
                { name: "remove-key", value: "old" },
                { name: "remove-key.0", value: "old-chunk" },
              ],
              setAll: async (setCookies) => {
                setAllCalls.push(...setCookies);
              },
            },
          },
          true,
        );

      await storage.removeItem("remove-key");
      await applyServerStorage(
        { getAll, setAll, setItems, removedItems },
        {
          cookieEncoding: "raw",
          cookieOptions: { domain: ".example.com" },
        },
      );

      const withDomain = {
        ...DEFAULT_COOKIE_OPTIONS,
        domain: ".example.com",
        maxAge: 0,
      };
      const hostOnly = { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 };

      expect(setAllCalls).toEqual([
        { name: "remove-key", value: "", options: hostOnly },
        { name: "remove-key.0", value: "", options: hostOnly },
        { name: "remove-key", value: "", options: withDomain },
        { name: "remove-key.0", value: "", options: withDomain },
      ]);
    });

    it("does not emit host-only removes when no domain is configured (baseline)", async () => {
      const setAllCalls: {
        name: string;
        value: string;
        options: CookieOptions;
      }[] = [];

      const { storage, getAll, setAll, setItems, removedItems } =
        createStorageFromOptions(
          {
            cookieEncoding: "raw",
            cookies: {
              getAll: async () => [{ name: "remove-key", value: "old" }],
              setAll: async (setCookies) => {
                setAllCalls.push(...setCookies);
              },
            },
          },
          true,
        );

      await storage.removeItem("remove-key");
      await applyServerStorage(
        { getAll, setAll, setItems, removedItems },
        { cookieEncoding: "raw" },
      );

      expect(setAllCalls).toEqual([
        {
          name: "remove-key",
          value: "",
          options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 },
        },
      ]);
    });
  });
});

describe("compact cookie encoding for tokens-only sessions", () => {
  let warnings: any[][];
  let warnSpy: any;

  beforeEach(() => {
    warnings = [];
    warnSpy = vi.spyOn(console, "warn").mockImplementation((...args: any[]) => {
      warnings.push(args);
    });
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  // A JWT-shaped token (three base64url segments) of exactly `length` chars.
  const makeAccessToken = (length: number) => {
    const header = "eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9";
    const signature = "c2lnbmF0dXJlLWJ5dGVzLXNpZ25hdHVyZS1ieXRlcw";
    const payloadLength = length - header.length - signature.length - 2;

    return `${header}.${"x".repeat(payloadLength)}.${signature}`;
  };

  const makeSession = (accessTokenLength: number) =>
    JSON.stringify({
      access_token: makeAccessToken(accessTokenLength),
      token_type: "bearer",
      expires_in: 3600,
      expires_at: 2114380800,
      refresh_token: "y2kbn6dk5drs",
    });

  const writeWithServerStorage = async (
    cookieEncoding: "raw" | "base64url" | "compact",
    items: { [key: string]: string },
  ) => {
    const setCookies: { name: string; value: string }[] = [];

    await applyServerStorage(
      {
        getAll: async () => [],
        setAll: async (cookies) => {
          setCookies.push(
            ...cookies.map(({ name, value }) => ({ name, value })),
          );
        },
        setItems: items,
        removedItems: {},
      },
      { cookieEncoding },
    );

    return setCookies;
  };

  const readWithServerStorage = async (
    cookieEncoding: "raw" | "base64url" | "compact",
    cookies: { name: string; value: string }[],
    key = "storage-key",
  ) => {
    const { storage } = createStorageFromOptions(
      {
        cookieEncoding,
        cookies: {
          getAll: async () => cookies,
          setAll: async () => {},
        },
      },
      true,
    );

    return storage.getItem(key);
  };

  it("writes a tokens-only session without JSON or Base64-URL and reads it back", async () => {
    const session = makeSession(798);

    const setCookies = await writeWithServerStorage("compact", {
      "storage-key": session,
    });

    expect(setCookies).toHaveLength(1);
    expect(setCookies[0].name).toEqual("storage-key");
    expect(setCookies[0].value).toMatch(/^tokens-v1\./);
    expect(setCookies[0].value).toEqual(
      `tokens-v1.${makeAccessToken(798)}~y2kbn6dk5drs~2114380800~3600`,
    );

    const value = await readWithServerStorage("compact", setCookies);

    expect(JSON.parse(value!)).toEqual(JSON.parse(session));
    expect(warnings).toEqual([]);
  });

  it("is about a third smaller than base64url", async () => {
    for (const accessTokenLength of [798, 2251]) {
      const session = makeSession(accessTokenLength);

      const [base64url] = await writeWithServerStorage("base64url", {
        "storage-key": session,
      });
      const [compact] = await writeWithServerStorage("compact", {
        "storage-key": session,
      });

      expect(compact.value.length).toBeLessThan(base64url.value.length * 0.8);
    }
  });

  it("keeps a session in one cookie that base64url splits into two", async () => {
    const session = makeSession(2400);

    const base64url = await writeWithServerStorage("base64url", {
      "storage-key": session,
    });
    const compact = await writeWithServerStorage("compact", {
      "storage-key": session,
    });

    expect(base64url.map(({ name }) => name)).toEqual([
      "storage-key.0",
      "storage-key.1",
    ]);
    expect(compact.map(({ name }) => name)).toEqual(["storage-key"]);
  });

  it("chunks at the same threshold as other encodings and reads chunks back", async () => {
    // Length of the compact value without the access token.
    const overhead =
      "tokens-v1.".length + "~y2kbn6dk5drs~2114380800~3600".length;

    const atLimit = makeSession(MAX_CHUNK_SIZE - overhead);
    const overLimit = makeSession(MAX_CHUNK_SIZE - overhead + 1);
    const twoChunksFull = makeSession(MAX_CHUNK_SIZE * 2 - overhead);
    const threeChunks = makeSession(MAX_CHUNK_SIZE * 2 - overhead + 1);

    const atLimitCookies = await writeWithServerStorage("compact", {
      "storage-key": atLimit,
    });
    expect(atLimitCookies.map(({ name }) => name)).toEqual(["storage-key"]);
    expect(atLimitCookies[0].value.length).toEqual(MAX_CHUNK_SIZE);

    const overLimitCookies = await writeWithServerStorage("compact", {
      "storage-key": overLimit,
    });
    expect(overLimitCookies.map(({ name }) => name)).toEqual([
      "storage-key.0",
      "storage-key.1",
    ]);
    expect(overLimitCookies[1].value.length).toEqual(1);

    const twoChunksCookies = await writeWithServerStorage("compact", {
      "storage-key": twoChunksFull,
    });
    expect(twoChunksCookies.map(({ name }) => name)).toEqual([
      "storage-key.0",
      "storage-key.1",
    ]);

    const threeChunksCookies = await writeWithServerStorage("compact", {
      "storage-key": threeChunks,
    });
    expect(threeChunksCookies.map(({ name }) => name)).toEqual([
      "storage-key.0",
      "storage-key.1",
      "storage-key.2",
    ]);

    for (const [session, cookies] of [
      [atLimit, atLimitCookies],
      [overLimit, overLimitCookies],
      [twoChunksFull, twoChunksCookies],
      [threeChunks, threeChunksCookies],
    ] as const) {
      const value = await readWithServerStorage("compact", [...cookies]);
      expect(JSON.parse(value!)).toEqual(JSON.parse(session));
    }

    expect(warnings).toEqual([]);
  });

  it("falls back to base64url for values that are not tokens-only sessions", async () => {
    const sessionWithUser = JSON.stringify({
      ...JSON.parse(makeSession(798)),
      user: { id: "user-id" },
    });
    const codeVerifier = JSON.stringify("code-verifier-value");

    const setCookies = await writeWithServerStorage("compact", {
      "storage-key": sessionWithUser,
      "storage-key-code-verifier": codeVerifier,
    });

    expect(setCookies).toEqual([
      {
        name: "storage-key",
        value: "base64-" + stringToBase64URL(sessionWithUser),
      },
      {
        name: "storage-key-code-verifier",
        value: "base64-" + stringToBase64URL(codeVerifier),
      },
    ]);
  });

  it.each(["raw", "base64url"] as const)(
    "is read by a client configured with cookieEncoding %s",
    async (readerEncoding) => {
      const session = makeSession(798);

      const setCookies = await writeWithServerStorage("compact", {
        "storage-key": session,
      });

      const value = await readWithServerStorage(readerEncoding, setCookies);

      expect(JSON.parse(value!)).toEqual(JSON.parse(session));
    },
  );

  it.each(["raw", "base64url"] as const)(
    "reads legacy values written with cookieEncoding %s",
    async (writerEncoding) => {
      const session = makeSession(2400);

      const setCookies = await writeWithServerStorage(writerEncoding, {
        "storage-key": session,
      });

      const value = await readWithServerStorage("compact", setCookies);

      expect(value).toEqual(session);
      expect(warnings).toEqual([]);
    },
  );

  it("returns null and warns when compact chunks are combined with chunks of another write", async () => {
    // A partial write while switching from base64url to compact: the new
    // compact chunk 0 next to the stale base64url chunk 1.
    const session = makeSession(4000);

    const compact = await writeWithServerStorage("compact", {
      "storage-key": session,
    });
    const base64url = await writeWithServerStorage("base64url", {
      "storage-key": session,
    });

    const value = await readWithServerStorage("compact", [
      compact[0],
      base64url[1],
    ]);

    expect(value).toBeNull();
    expect(warnings.length).toEqual(1);
    expect(warnings[0][0]).toMatch(/compact tokens-only cookie value/);
  });

  it("writes and reads compact values with the browser storage", async () => {
    const cookies: { [name: string]: string } = {};

    const { storage } = createStorageFromOptions(
      {
        cookieEncoding: "compact",
        cookies: {
          getAll: async () =>
            Object.keys(cookies).map((name) => ({
              name,
              value: cookies[name],
            })),
          setAll: async (setCookies) => {
            setCookies.forEach(({ name, value }) => {
              if (value) {
                cookies[name] = value;
              } else {
                delete cookies[name];
              }
            });
          },
        },
      },
      false,
    );

    const large = makeSession(4000);
    await storage.setItem("storage-key", large);

    expect(Object.keys(cookies)).toEqual(["storage-key.0", "storage-key.1"]);
    expect(cookies["storage-key.0"]).toMatch(/^tokens-v1\./);
    expect(JSON.parse((await storage.getItem("storage-key"))!)).toEqual(
      JSON.parse(large),
    );

    const small = makeSession(798);
    await storage.setItem("storage-key", small);

    expect(Object.keys(cookies)).toEqual(["storage-key"]);
    expect(JSON.parse((await storage.getItem("storage-key"))!)).toEqual(
      JSON.parse(small),
    );
  });
});
