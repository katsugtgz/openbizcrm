import { Suspense } from "react";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  getOrg,
  listUserOrgs,
  type UserOrgSummary,
} from "@/lib/repos/org-repo";
import { getUserByWorkosId } from "@/lib/repos/user-repo";
import { AppShell } from "@/components/app-shell";
import { BrandMark } from "@/components/brand-mark";
import { Toaster } from "@/components/ui/sonner";

/**
 * Authenticated workspace subtree: opt out of instant-navigation prerender
 * validation per Next.js 16 authentication-with-cache-components guide.
 */
export const instant = false;

/**
 * Runtime session gate + chrome. Session read lives in the Suspense hole
 * (cacheComponents forbids uncached data in the static shell); the shell
 * chrome itself is static.
 */
async function AuthenticatedShell({
  children,
}: {
  children: import("react").ReactNode;
}) {
  const user = await session.getSession();
  if (!user) redirect("/");

  const displayName =
    [user.firstName, user.lastName].filter(Boolean).join(" ") ||
    user.email.split("@")[0];

  let organizationName: string | null = null;
  let activeOrgId: string | null = null;
  let organizations: UserOrgSummary[] = [];
  try {
    const ids = await resolveSessionIds(user);
    if (ids) {
      activeOrgId = ids.orgId;
      organizations = await listUserOrgs(ids.userId);
      organizationName =
        organizations.find((o) => o.id === ids.orgId)?.name ??
        (await getOrg(ids.orgId))?.name ??
        null;
    } else {
      // M1: Even when the active org was removed/revoked, still load remaining
      // org memberships so OrgSwitcher stays available to switch orgs.
      const dbUser = await getUserByWorkosId(user.id);
      if (dbUser) {
        organizations = await listUserOrgs(dbUser.id);
      }
    }
  } catch {
    // Non-fatal: fallback ke organizationId / "Organisasi" di AppShell.
  }

  return (
    <AppShell
      user={{
        name: displayName,
        email: user.email,
        organizationId: activeOrgId ?? user.organizationId ?? null,
        organizationName,
      }}
      organizations={organizations}
      activeOrgId={activeOrgId}
    >
      {children}
      <Toaster position="top-right" richColors />
    </AppShell>
  );
}

export default function AppLayout({
  children,
}: {
  children: import("react").ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background text-sm text-muted-foreground">
          <BrandMark size="md" className="animate-pulse" />
          <span>Memuat ruang kerja…</span>
        </div>
      }
    >
      <AuthenticatedShell>{children}</AuthenticatedShell>
    </Suspense>
  );
}
