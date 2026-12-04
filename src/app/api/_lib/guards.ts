/**
 * Route-layer guards shared by API routes: UUID pre-validation, fixed-window
 * rate limit, same-origin CSRF check, and domain-error mapping.
 *
 * Limiter state is in-memory per instance: it bounds abuse on a single
 * server but is not a distributed throttle — document, do not rely on it
 * across replicas.
 *
 * DEPLOYMENT REQUIREMENT (cubic pr10 guards:96/chat:147): single Next.js
 * instance. Rate-limiter buckets are per-process (an attacker gets one budget
 * per replica); horizontal scaling needs a shared throttle before a second
 * replica is added.
 */
import { isUuid, NotFoundError, OrgScopeError } from "@/lib/org-scope";
import { PayrollError } from "@/lib/payroll/service";
import { __resetRateLimits, checkRateLimit } from "@/lib/rate-limit";

export { __resetRateLimits, checkRateLimit, isUuid };

// ---- same-origin CSRF check for cookie-authed routes ----

/**
 * When the browser sends Origin or Referer it must match the request origin;
 * mismatches are cross-site forgery attempts. Requests with neither header
 * (curl, server-to-server) pass — browsers always attach Origin on
 * cross-site POSTs, which is the attack this blocks.
 */
export function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  if (!origin && !referer) return true;
  let expected: string;
  try {
    expected = new URL(request.url).origin;
  } catch {
    return false;
  }
  for (const value of [origin, referer]) {
    if (!value) continue;
    let actual: string;
    try {
      actual = new URL(value).origin;
    } catch {
      return false;
    }
    if (actual !== expected) return false;
  }
  return true;
}

// ---- domain-error mapping (no raw internals to clients) ----

/**
 * Map known domain throws to status responses; null when unknown (caller
 * logs and returns a generic 500). PayrollError/NotFoundError messages are
 * static Indonesian strings — safe to reflect.
 */
export function toDomainErrorResponse(e: unknown): Response | null {
  if (e instanceof OrgScopeError) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  if (e instanceof NotFoundError) {
    return Response.json({ error: e.message }, { status: 404 });
  }
  if (e instanceof PayrollError) {
    if (e.code === "NOT_FOUND") {
      return new Response("Run tidak ditemukan.", { status: 404 });
    }
    return new Response(e.message, { status: 400 });
  }
  return null;
}
