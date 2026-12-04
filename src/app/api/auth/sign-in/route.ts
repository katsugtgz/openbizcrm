import { connection, NextResponse } from "next/server";
import { getSignInUrl } from "@workos-inc/authkit-nextjs";
import { isDemoLoginActive, isWorkosConfigured } from "@/lib/auth/config";

function resolveLoginRedirectTarget(): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (appUrl) {
    try {
      const parsed = new URL(appUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return new URL("/login", parsed.origin).toString();
      }
    } catch {
      // Fall through to relative redirect.
    }
  }
  return "/login";
}

/**
 * WorkOS AuthKit sign-in initiator (C1).
 * `getSignInUrl()` writes the PKCE verifier cookie via `cookies().set()`, which
 * Next.js forbids during Server Component rendering (`ReadonlyRequestCookiesError`).
 * Running it in a Route Handler sets the cookie on the redirect response safely.
 */
export async function GET() {
  // Force per-request dynamic rendering under Next.js 16 Cache Components so
  // runtime env vars (WORKOS_*, SHOWCASE_MODE) and PKCE state are never frozen
  // into a static prerender at `next build` time.
  try {
    await connection();
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "digest" in err &&
      (err as { digest?: unknown }).digest === "HANGING_PROMISE_REJECTION"
    ) {
      throw err;
    }
    // Outside Next.js request scope (Vitest unit tests): continue synchronously.
  }

  if (isDemoLoginActive() || !isWorkosConfigured()) {
    // Use public origin or relative Location (never internal request.url bind host)
    // and prevent CDN/proxy caching of auth redirects.
    return new Response(null, {
      status: 307,
      headers: {
        Location: resolveLoginRedirectTarget(),
        "Cache-Control": "no-store, private",
      },
    });
  }
  const signInUrl = await getSignInUrl();
  const res = NextResponse.redirect(signInUrl);
  // Never allow proxies/CDNs to cache a PKCE verifier Set-Cookie + authorize redirect.
  res.headers.set("Cache-Control", "no-store, private");
  return res;
}
