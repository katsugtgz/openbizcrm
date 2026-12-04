import { cache } from "react";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { organizations, orgMemberships } from "@/db/schema";
import {
  NotFoundError,
  assertInternalId,
  requireOrgRole,
  type Role,
} from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";

export type Organization = typeof organizations.$inferSelect;

export interface UserOrgSummary {
  id: string;
  name: string;
  slug: string;
  role: Role;
}

export async function listUserOrgs(userId: string): Promise<UserOrgSummary[]> {
  assertInternalId("userId", userId);
  return db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      role: orgMemberships.role,
    })
    .from(orgMemberships)
    .innerJoin(organizations, eq(organizations.id, orgMemberships.orgId))
    .where(
      and(eq(orgMemberships.userId, userId), isNull(orgMemberships.revokedAt)),
    )
    .orderBy(asc(organizations.name));
}

async function getOrgOnce(id: string): Promise<Organization | null> {
  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, id))
    .limit(1);
  return org ?? null;
}

/**
 * Satu render = satu bacaan: layout (app) dan halaman sama-sama mengambil org
 * yang sama. Di luar render (server action, worker) cache React tidak aktif,
 * jadi perilakunya sama seperti fungsi biasa.
 */
export const getOrg = cache(getOrgOnce);

export async function getOrgBySlug(slug: string): Promise<Organization | null> {
  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.slug, slug))
    .limit(1);
  return org ?? null;
}

/**
 * Org + owner membership are inserted atomically: a missing user or a failed
 * membership insert rolls the whole creation back instead of leaving an
 * ownerless org whose slug blocks retries (cubic P1 org-repo:29).
 */
export async function createOrg(
  input: { name: string; slug: string },
  ownerId: string,
): Promise<Organization> {
  return db.transaction(async (tx) => {
    const [org] = await tx.insert(organizations).values(input).returning();
    await tx
      .insert(orgMemberships)
      .values({ orgId: org.id, userId: ownerId, role: "owner" });
    return org;
  });
}

export async function updateOrg(
  actorId: string,
  id: string,
  input: Partial<Pick<Organization, "name" | "slug">>,
): Promise<Organization> {
  // Renaming/re-slugging is owner/admin territory; without this guard any
  // caller forwarding an org id could modify another tenant (cubic P1
  // org-repo:36).
  await requireOrgRole(actorId, id, "admin");
  const [org] = await db
    .update(organizations)
    .set(input)
    .where(eq(organizations.id, id))
    .returning();
  if (!org) throw new NotFoundError("Organisasi tidak ditemukan.");
  return org;
}

/** Status kill-switch notifikasi WA HR org-wide (issue #21). */
export async function getOrgWaNotifyEnabled(orgId: string): Promise<boolean> {
  const [org] = await db
    .select({ waNotifyEnabled: organizations.waNotifyEnabled })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return org?.waNotifyEnabled ?? false;
}

/** Nyalakan/matikan notifikasi WA HR untuk seluruh org (admin ke atas). */
export async function setOrgWaNotifyEnabled(
  userId: string,
  orgId: string,
  enabled: boolean,
): Promise<void> {
  await requireOrgRole(userId, orgId, "admin");
  await db.transaction(async (tx) => {
    const [org] = await tx
      .update(organizations)
      .set({ waNotifyEnabled: enabled })
      .where(eq(organizations.id, orgId))
      .returning();
    if (!org) throw new NotFoundError("Organisasi tidak ditemukan.");
    await recordAudit(
      {
        orgId,
        userId,
        action: "org.wa_notify.update",
        entity: "organization",
        entityId: orgId,
        metadata: { enabled },
      },
      tx,
    );
  });
}
