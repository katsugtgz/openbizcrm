"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { ACTIVE_ORG_COOKIE } from "@/lib/auth/config";

/** Signs out through the session seam, clearing active org selection first. */
export async function signOutAction(): Promise<void> {
  const user = await session.getSession();
  if (!user) redirect("/");
  try {
    (await cookies()).delete(ACTIVE_ORG_COOKIE);
  } catch {
    // Outside a request scope there is no cookie to clear.
  }
  await session.signOut();
  redirect("/");
}
