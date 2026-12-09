/**
 * Deliberately minimal — only what's genuinely useful and safe to
 * carry through every async continuation of a request. NEVER add
 * passwords, OTPs, authorization tokens, cookies, request bodies, or
 * any other sensitive value here: this object is read from deep
 * service code and error logs, both far from the HTTP boundary where
 * such data would normally be handled carefully.
 */
export interface RequestContext {
  correlationId: string;
  method: string;
  path: string;
  /** Promotions anti-abuse (2026-12-04): the app's device id (header `x-hatly-device`), hashed; null when not sent. */
  deviceHash?: string | null;
  /** The caller's network address (as seen behind the proxy), for promo-code guessing limits. */
  clientIp?: string | null;
  /** PD-028 A: the signed-in caller (id + role only), set once authenticated — decides which staff names a response may show. */
  viewer?: { id: string; role: string } | null;
}
