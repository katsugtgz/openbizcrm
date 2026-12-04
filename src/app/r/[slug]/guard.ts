import { timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { reviewAssignments, reviewPeriods } from "@/db/schema";

/**
 * M38: Separate bounded stores for per-requester buckets, per-IP global buckets,
 * and per-resource global backstop buckets so flooding random slugs cannot
 * FIFO-evict an active target slug's global backstop.
 */
const requesterBuckets = new Map<string, number[]>();
const ipAggregateBuckets = new Map<string, number[]>();
const globalBackstopBuckets = new Map<string, number[]>();
const MAX_BUCKETS = 10_000;

function pruneExpired(store: Map<string, number[]>, cutoff: number): void {
  for (const [k, hits] of store) {
    let i = 0;
    while (i < hits.length && hits[i] <= cutoff) i++;
    if (i > 0) hits.splice(0, i);
    if (hits.length === 0) store.delete(k);
  }
}

function checkBucket(
  store: Map<string, number[]>,
  key: string,
  limit: number,
  windowMs: number,
  failClosedWhenFull: boolean,
): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  let hits = store.get(key);
  if (!hits) {
    if (store.size >= MAX_BUCKETS) {
      pruneExpired(store, cutoff);
      if (store.size >= MAX_BUCKETS) {
        if (failClosedWhenFull) {
          // Never evict an active global backstop under a random-slug flood.
          return false;
        }
        const oldest = store.keys().next();
        if (!oldest.done) store.delete(oldest.value);
      }
    }
    hits = [];
    store.set(key, hits);
  }
  let i = 0;
  while (i < hits.length && hits[i] <= cutoff) i++;
  if (i > 0) hits.splice(0, i);
  if (hits.length >= limit) return false;
  hits.push(now);
  return true;
}

/** true = boleh lanjut; false = over limit (jangan hit DB). */
export function checkThrottle(
  key: string,
  limit: number,
  windowMs = 60_000,
): boolean {
  return checkBucket(requesterBuckets, key, limit, windowMs, false);
}

/**
 * M38: Extract client IP without trusting the spoofable leftmost X-Forwarded-For
 * entry. Prefer single-valued proxy-set headers (x-nf-client-connection-ip,
 * cf-connecting-ip, x-real-ip), and fall back to the RIGHTMOST X-Forwarded-For
 * entry appended by the nearest reverse proxy.
 */
export function extractClientIpFromHeaders(h: {
  get(name: string): string | null;
}): string | null {
  const trustedSingle =
    h.get("x-nf-client-connection-ip")?.trim() ||
    h.get("cf-connecting-ip")?.trim() ||
    h.get("x-real-ip")?.trim();
  if (trustedSingle) return trustedSingle;
  const fwd = h.get("x-forwarded-for");
  if (!fwd) return null;
  const parts = fwd
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : null;
}

async function requesterIp(): Promise<string | null> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    return extractClientIpFromHeaders(h);
  } catch {
    // Di luar scope request (tes/unit): tak ada identitas requester.
    return null;
  }
}

/**
 * Two-layer throttle for login-less public endpoints:
 * 1. Per-IP aggregate cap across all slugs (stops random-slug rotation).
 * 2. Per-IP per-resource cap.
 * 3. Isolated global backstop per resource (fail-closed when full so random
 *    slug floods can never FIFO-evict an active target slug's counter).
 */
export async function checkPublicThrottle(
  requesterBase: string,
  requesterLimit: number,
  globalBase: string,
  globalLimit: number,
  windowMs = 60_000,
): Promise<boolean> {
  const ip = await requesterIp();
  if (ip) {
    const ipCap = Math.max(requesterLimit * 2, 120);
    if (!checkBucket(ipAggregateBuckets, ip, ipCap, windowMs, false)) {
      return false;
    }
    if (
      !checkBucket(
        requesterBuckets,
        `${ip}:${requesterBase}`,
        requesterLimit,
        windowMs,
        false,
      )
    ) {
      return false;
    }
  }
  return checkBucket(
    globalBackstopBuckets,
    globalBase,
    globalLimit,
    windowMs,
    true,
  );
}

/** Test helper to clear in-memory throttle state between tests. */
export function _resetPublicThrottleForTests(): void {
  requesterBuckets.clear();
  ipAggregateBuckets.clear();
  globalBackstopBuckets.clear();
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Perbandingan token konstan-waktu (case-insensitive untuk UUID hex).
 */
export function timingSafeTokenMatch(
  expected: string,
  actual: string,
): boolean {
  const bufA = Buffer.from(expected.toLowerCase(), "utf8");
  const bufB = Buffer.from(actual.toLowerCase(), "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Token ?a=<publicToken> valid hanya jika assignment-nya terikat ke form+org
 * yang sama (assignment -> period -> form) dan cocok dengan public_token
 * (timingSafeEqual). Tidak pernah menerima assignment.id mentah agar UUID
 * row tidak bisa dienumerasi (bughunt M3). UUID tak valid langsung false
 * (tanpa query, cegah PG 22P02).
 */
export async function verifyAssignmentToken(
  token: string,
  formId: string,
  orgId: string,
): Promise<boolean> {
  if (!UUID_RE.test(token)) return false;
  const [row] = await db
    .select({ publicToken: reviewAssignments.publicToken })
    .from(reviewAssignments)
    .innerJoin(
      reviewPeriods,
      and(
        eq(reviewPeriods.id, reviewAssignments.periodId),
        eq(reviewPeriods.orgId, reviewAssignments.orgId),
      ),
    )
    .where(
      and(
        eq(reviewAssignments.publicToken, token),
        eq(reviewAssignments.orgId, orgId),
        // L21: Only render public form when both assignment is pending and period is open.
        eq(reviewAssignments.status, "pending"),
        eq(reviewPeriods.formId, formId),
        eq(reviewPeriods.status, "open"),
      ),
    )
    .limit(1);
  if (!row) return false;
  return timingSafeTokenMatch(row.publicToken, token);
}
