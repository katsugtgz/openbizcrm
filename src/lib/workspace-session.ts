import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import type { SessionUser } from "@/lib/auth/types";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  hasRole,
  OrgScopeError,
  requireOrgRole,
  type Role,
} from "@/lib/org-scope";

export interface WorkspaceSession {
  user: SessionUser;
  userId: string;
  orgId: string;
  role: Role;
}

async function resolveRole(
  ids: { userId: string; orgId: string; role?: Role },
  minRole?: Role,
): Promise<Role> {
  if (ids.role !== undefined) {
    if (minRole && !hasRole(ids.role, minRole)) {
      throw new OrgScopeError(
        "INSUFFICIENT_ROLE",
        `Peran ${minRole} atau lebih tinggi dibutuhkan.`,
      );
    }
    return ids.role;
  }
  // Fallback only for legacy test mocks that stub resolveSessionIds without `role`.
  if (minRole) {
    const { role } = await requireOrgRole(ids.userId, ids.orgId, minRole);
    return role;
  }
  return "member";
}

/**
 * Server Component & Server Action workspace gate: resolves the session user,
 * maps external WorkOS IDs to internal DB UUIDs + membership role, redirects
 * `!user` -> `"/login"` and `!ids` -> `"/dashboard"`, and enforces `minRole`
 * in memory without an extra `org_memberships` query.
 */
export async function requireWorkspaceSession(
  minRole?: Role,
): Promise<WorkspaceSession> {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) redirect("/dashboard");
  const role = await resolveRole(ids, minRole);
  return { user, userId: ids.userId, orgId: ids.orgId, role };
}

/**
 * API Route workspace gate: returns `{ user, userId, orgId, role }` or a
 * 401/403 JSON `Response`, verifying `minRole` in memory when `ids` includes
 * `role`.
 */
export async function resolveApiWorkspaceSession(
  minRole?: Role,
): Promise<WorkspaceSession | Response> {
  const user = await session.getSession();
  if (!user) {
    return Response.json({ error: "Belum masuk." }, { status: 401 });
  }
  const ids = await resolveSessionIds(user);
  if (!ids) {
    return Response.json({ error: "Akses ditolak." }, { status: 403 });
  }
  try {
    const role = await resolveRole(ids, minRole);
    return { user, userId: ids.userId, orgId: ids.orgId, role };
  } catch (error) {
    if (error instanceof OrgScopeError) {
      return Response.json({ error: "Akses ditolak." }, { status: 403 });
    }
    throw error;
  }
}

/**
 * Non-redirecting workspace session lookup for views with signed-out /
 * onboarding states (e.g. dashboard).
 */
export async function getOptionalWorkspaceSession(): Promise<WorkspaceSession | null> {
  let user: SessionUser | null = null;
  try {
    user = await session.getSession();
  } catch {
    return null;
  }
  if (!user) return null;

  try {
    const ids = await resolveSessionIds(user);
    if (!ids) return null;
    const role = await resolveRole(ids);
    return { user, userId: ids.userId, orgId: ids.orgId, role };
  } catch {
    return null;
  }
}
