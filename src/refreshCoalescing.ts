/**
 * Options for coalescing concurrent server-side refreshes of the same refresh
 * token across `createServerClient` instances.
 *
 * @category Types
 */
export type RefreshCoalescingOptions = {
  /**
   * How long, in milliseconds, a successful refresh response is replayed to a
   * later request that presents the same refresh token. Keep it at or below
   * the Auth server's refresh token reuse interval (10 seconds by default),
   * since the server would itself accept the old token within that window.
   * Defaults to 10000. Set it to 0 to share only refreshes that are in flight.
   */
  reuseMs?: number;
};

type Settled = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
  at: number;
};

type Registry = {
  inflight: Map<string, Promise<Settled>>;
  recent: Map<string, Settled>;
};

const DEFAULT_REUSE_MS = 10_000;

/**
 * Process-wide, on `globalThis` behind a registered symbol, so separate module
 * graphs in one process (e.g. several bundles of this package) share it.
 */
const REGISTRY_KEY = Symbol.for("@supabase/ssr:refresh-coalescing");

function registry(): Registry {
  const holder = globalThis as unknown as Record<symbol, Registry | undefined>;

  return (holder[REGISTRY_KEY] ??= { inflight: new Map(), recent: new Map() });
}

/** Only exported for tests. */
export function resetRefreshCoalescingForTesting() {
  const shared = registry();
  shared.inflight.clear();
  shared.recent.clear();
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }

  return input instanceof URL ? input.href : input.url;
}

function refreshTokenOf(
  input: RequestInfo | URL,
  init?: RequestInit,
): string | null {
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();

  if (method !== "POST" || !urlOf(input).includes("grant_type=refresh_token")) {
    return null;
  }

  if (typeof init?.body !== "string") {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(init.body);
    const token =
      parsed && typeof parsed === "object"
        ? (parsed as { refresh_token?: unknown }).refresh_token
        : undefined;

    return typeof token === "string" && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

function responseOf(settled: Settled): Response {
  return new Response(settled.body, {
    status: settled.status,
    statusText: settled.statusText,
    headers: settled.headers,
  });
}

/**
 * Wraps a `fetch` so that `POST /token?grant_type=refresh_token` requests for
 * the same URL and refresh token, made by any client in the process, share one
 * request to Auth. Callers that arrive while it is in flight wait for it, and a
 * successful response is replayed for `reuseMs` to callers that present the
 * same refresh token. The key is the refresh token the caller sent, so a
 * response is only ever replayed to a caller that already held that token.
 * Every other request passes through unchanged.
 */
export function createRefreshCoalescingFetch(
  customFetch: typeof fetch | undefined,
  options: RefreshCoalescingOptions = {},
): typeof fetch {
  const reuseMs = options.reuseMs ?? DEFAULT_REUSE_MS;
  const base: typeof fetch = (input, init) =>
    (customFetch ?? globalThis.fetch)(input, init);

  return async (input, init) => {
    const token = refreshTokenOf(input, init);

    if (token === null) {
      return base(input, init);
    }

    const shared = registry();
    const key = `${urlOf(input)}\n${token}`;
    const now = Date.now();

    for (const [name, entry] of shared.recent) {
      if (now - entry.at >= reuseMs) {
        shared.recent.delete(name);
      }
    }

    const recent = shared.recent.get(key);

    if (recent) {
      return responseOf(recent);
    }

    let running = shared.inflight.get(key);

    if (!running) {
      running = (async (): Promise<Settled> => {
        const response = await base(input, init);

        return {
          status: response.status,
          statusText: response.statusText,
          headers: [...response.headers],
          body: await response.text(),
          at: Date.now(),
        };
      })();

      const request = running;
      shared.inflight.set(key, request);

      request.then(
        (settled) => {
          if (shared.inflight.get(key) === request) {
            shared.inflight.delete(key);
          }

          if (reuseMs > 0 && settled.status >= 200 && settled.status < 300) {
            shared.recent.set(key, settled);
          }
        },
        () => {
          if (shared.inflight.get(key) === request) {
            shared.inflight.delete(key);
          }
        },
      );
    }

    return responseOf(await running);
  };
}
