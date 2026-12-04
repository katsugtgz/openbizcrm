/**
 * Fixed-window in-memory rate limiter shared by API routes and login-less
 * public endpoints.
 *
 * DEPLOYMENT REQUIREMENT: single Next.js instance. Bucket state is per-process
 * (an attacker gets one budget per replica); horizontal scaling needs a shared
 * throttle (e.g. Redis) before adding a second replica.
 */

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const PURGE_THRESHOLD = 5_000;
const MAX_BUCKETS = 10_000;

function purgeExpiredBuckets(now: number): void {
  for (const [key, bucket] of buckets) {
    if (now >= bucket.resetAt) buckets.delete(key);
  }
}

/**
 * Fixed-window throttle check: returns `{ ok: true, retryAfterSec: 0 }` while
 * within `limit` for `windowMs`, or `{ ok: false, retryAfterSec }` once over.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): { ok: boolean; retryAfterSec: number } {
  if (buckets.size > PURGE_THRESHOLD) purgeExpiredBuckets(now);
  const bucket = buckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    if (!bucket && buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next();
      if (!oldest.done) buckets.delete(oldest.value);
    }
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
  return { ok: true, retryAfterSec: 0 };
}

/** Test-only: reset limiter state. */
export function __resetRateLimits(): void {
  buckets.clear();
}

/**
 * Best-effort requester identity for public throttling: the first
 * x-forwarded-for entry (or x-real-ip when absent).
 *
 * DEPLOYMENT REQUIREMENT: these headers are only meaningful when the edge
 * proxy scrubs inbound X-Forwarded-For and appends the real client IP —
 * without a trusted proxy an attacker spoofs the IP and only the global
 * backstop holds. Null outside a request scope (tests) or when absent so
 * callers skip the per-IP layer rather than sharing one "unknown" bucket.
 */
async function requesterIp(): Promise<string | null> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const fwd = h.get("x-forwarded-for");
    if (fwd) return fwd.split(",")[0].trim() || null;
    return h.get("x-real-ip")?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Two-layer throttle for login-less public endpoints: a requester layer
 * (per IP per resource) plus a global backstop per resource. Short-circuits on
 * the requester layer so one abusive IP does not burn the global budget.
 */
export async function checkPublicThrottle(
  requesterBase: string,
  requesterLimit: number,
  globalBase: string,
  globalLimit: number,
  windowMs = 60_000,
  now: number = Date.now(),
): Promise<boolean> {
  const ip = await requesterIp();
  if (
    ip &&
    !checkRateLimit(`${ip}:${requesterBase}`, requesterLimit, windowMs, now).ok
  ) {
    return false;
  }
  return checkRateLimit(globalBase, globalLimit, windowMs, now).ok;
}
