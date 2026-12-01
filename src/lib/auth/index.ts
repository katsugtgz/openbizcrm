/**
 * Session module entry point. Consumers import { session } from here —
 * never the adapters directly. AuthKit loads lazily: its module graph pulls
 * "server-only" and the WorkOS SDK, which must not load under AUTH_FAKE=1
 * (dev without WorkOS, jsdom tests).
 */
import { cache } from "react";
import { SessionFake } from "./fake";
import { isWorkosEnvPresent } from "./config";
import type { AuthSession } from "./types";

export type { AuthSession, SessionUser } from "./types";

let adapter: Promise<AuthSession> | null = null;

/**
 * Adapter selection matrix (pick order matters):
 * 1. Production (NODE_ENV=production) → AuthKit, always. The fake session is
 *    hard-disabled regardless of AUTH_FAKE or missing config (impersonation).
 * 2. AUTH_FAKE=1 → SessionFake (dev/tests without WorkOS).
 * 3. WorkOS unconfigured (missing API key / client ID / cookie password)
 *    → SessionFake, so the login page's "belum dikonfigurasi" fallback can
 *    render instead of AuthKit throwing. Presence-only: a short cookie
 *    password fails closed through AuthKit (cubic pr10 auth-config:36).
 * 4. Otherwise → AuthKit (real WorkOS).
 */
function pick(): Promise<AuthSession> {
  adapter ??= allowFake()
    ? Promise.resolve(SessionFake)
    : import("./authkit").then(({ AuthKitSession }) => AuthKitSession);
  return adapter;
}

/**
 * Fake adapter is ever selectable only outside production: explicit
 * AUTH_FAKE=1, or WorkOS left unconfigured (so the login page's
 * "belum dikonfigurasi" guidance renders instead of AuthKit throwing).
 * Production builds never serve the fake session regardless of env.
 */
function allowFake(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return process.env.AUTH_FAKE === "1" || !isWorkosEnvPresent();
}

/**
 * Whether the fake adapter is (or would be) selected. resolveSessionIds uses
 * this to keep auto-provisioning AuthKit-only: fake mode resolves strictly
 * from seeded rows.
 */
export function fakeSessionActive(): boolean {
  return allowFake();
}

export const session: AuthSession = {
  // Satu render = satu bacaan sesi: hasilnya juga jadi kunci cache
  // resolveSessionIds, yang dipanggil layout dan halaman.
  getSession: cache(() => pick().then((a) => a.getSession())),
  signOut: () => pick().then((a) => a.signOut()),
};
