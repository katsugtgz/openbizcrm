"use server";

import { randomUUID } from "crypto";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { ACTIVE_ORG_COOKIE, isDemoLoginActive } from "@/lib/auth/config";
import { FAKE_SESSION_COOKIE } from "@/lib/auth/fake";
import { FAKE_USERS, type FakeUserId } from "@/lib/auth/fake-users";

/**
 * Demo & showcase sign-in (non-production AUTH_FAKE=1 or explicit
 * SHOWCASE_MODE=1 without WorkOS): mints a per-browser fake session cookie for
 * an allowlisted seeded user, then enters the app. The form carries only `id`;
 * the identity is resolved server-side from FAKE_USERS — posted email/name are
 * ignored so enabling demo/showcase mode cannot let a caller impersonate an
 * arbitrary identity.
 */
// react-doctor-disable-next-line react-doctor/server-auth-actions
export async function fakeSignInAction(formData: FormData): Promise<void> {
  if (!isDemoLoginActive()) {
    redirect("/login");
  }

  const id = String(formData.get("id") ?? "") as FakeUserId;
  // Own-property check: FAKE_USERS["constructor"] is a truthy inherited
  // function, not a seeded user (the cookie reader already rejects it).
  if (!Object.hasOwn(FAKE_USERS, id)) redirect("/login");

  // Clear any stale active-org cookie from a previous user before setting the
  // new session cookie so switching demo accounts never leaks org selection.
  const cookieStore = await cookies();
  cookieStore.delete?.(ACTIVE_ORG_COOKIE);

  // Per-browser cookie (httpOnly, session-lived): concurrent dev/showcase
  // browsers no longer share one process-global identity.
  const sessionId = `fake-${randomUUID()}`;
  cookieStore.set(FAKE_SESSION_COOKIE, `${id}:${sessionId}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  });
  redirect("/dashboard");
}
