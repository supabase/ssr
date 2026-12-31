/**
 * Headers passed to `setAll` when auth cookies change, so that shared caches do
 * not store the response. Spread into a new object for each call: the caller
 * owns the object it receives.
 */
export const AUTH_CACHE_HEADERS = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
  Expires: "0",
  Pragma: "no-cache",
};
