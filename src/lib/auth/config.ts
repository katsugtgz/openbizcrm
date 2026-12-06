/**
 * WorkOS & Showcase readiness predicates — single source of truth shared by
 * src/proxy.ts, the login page, server actions, and the session adapter picker
 * so the checks cannot drift. Side-effect free (no authkit import) so server
 * components, the proxy, and the picker can all use them.
 */

/**
 * Minimum WorkOS cookie password length (seal requirement). A short cookie
 * is a misconfiguration that fails closed through AuthKit — it must never
 * select the fake adapter (cubic pr10 auth-config:36).
 */
export const WORKOS_MIN_COOKIE_PASSWORD_LENGTH = 32;

/** Cookie holding the user's actively selected organization UUID. */
export const ACTIVE_ORG_COOKIE = "ob_active_org";

/**
 * True if ANY WorkOS credential/config variable is set (H2).
 * Used to fail closed on `SHOWCASE_MODE=1`: a single blanked or partially
 * misconfigured WorkOS variable must NEVER activate passwordless showcase mode.
 */
export function isAnyWorkosEnvSet(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.WORKOS_API_KEY?.trim() ||
    env.WORKOS_CLIENT_ID?.trim() ||
    env.WORKOS_COOKIE_PASSWORD?.trim() ||
    env.NEXT_PUBLIC_WORKOS_REDIRECT_URI?.trim(),
  );
}

/**
 * Presence-only variant for the fake-fallback predicate: only a truly
 * absent WorkOS config falls back to fake outside production. Length is
 * deliberately NOT checked here (cubic pr10 auth-config:36).
 */
export function isWorkosEnvPresent(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    !!env.WORKOS_API_KEY?.trim() &&
    !!env.WORKOS_CLIENT_ID?.trim() &&
    !!env.WORKOS_COOKIE_PASSWORD?.trim()
  );
}

/**
 * Session-readiness: can AuthKit read a session without throwing? Presence
 * plus the seal length. Unlike isWorkosConfigured this omits AUTH_FAKE and
 * the redirect URI (only needed to mint sign-in URLs, not to read
 * sessions). Built on isWorkosEnvPresent so the key/client checks can't
 * drift (cubic pr10 r2:2258).
 */
export function isWorkosSessionEnvReady(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const cookiePassword = env.WORKOS_COOKIE_PASSWORD ?? "";
  return (
    isWorkosEnvPresent(env) &&
    cookiePassword.length >= WORKOS_MIN_COOKIE_PASSWORD_LENGTH
  );
}

/**
 * Explicit public showcase opt-in (`SHOWCASE_MODE=1`).
 * Never enabled when ANY WorkOS credential is present (H2), and never triggered
 * by `AUTH_FAKE=1` alone in `NODE_ENV=production`.
 */
export function isShowcaseModeEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.SHOWCASE_MODE === "1" && !isAnyWorkosEnvSet(env);
}

/**
 * Whether ready-to-click seeded demo login is active:
 * - non-production `AUTH_FAKE=1`, OR
 * - explicit `SHOWCASE_MODE=1` (with ALL WorkOS env vars absent).
 */
export function isDemoLoginActive(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    (env.AUTH_FAKE === "1" && env.NODE_ENV !== "production") ||
    isShowcaseModeEnabled(env)
  );
}

export function isWorkosConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // H3: align with SessionFake/AuthKit selector (`!isDemoLoginActive(env)`),
  // so a leftover `AUTH_FAKE=1` in `NODE_ENV=production` does not skip
  // `authkitProxy()` while `AuthKitSession` calls `withAuth()`.
  return (
    !isDemoLoginActive(env) &&
    isWorkosSessionEnvReady(env) &&
    !!env.NEXT_PUBLIC_WORKOS_REDIRECT_URI?.trim()
  );
}
