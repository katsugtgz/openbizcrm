import { and, asc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  chatConversations,
  organizations,
  orgMemberships,
  reviewAssignments,
  users,
} from "@/db/schema";
import { pgErrorParts } from "@/lib/db-errors";
import {
  assertInternalId,
  NotFoundError,
  requireOrgRole,
} from "@/lib/org-scope";
import type { Role } from "@/lib/org-scope";

export type OrgMembership = typeof orgMemberships.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function lockOrgMembers(tx: Tx, orgId: string): Promise<void> {
  assertInternalId("orgId", orgId);
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`org-members:${orgId}`}))`,
  );
}

export async function listMembers(actorId: string, orgId: string) {
  // Member PII (emails, names) is org-confidential: the caller must belong
  // to the org before any rows are returned (cubic P1 member-repo:9).
  await requireOrgRole(actorId, orgId, "member");
  return db
    .select({
      membership: orgMemberships,
      user: {
        id: users.id,
        email: users.email,
        name: users.name,
        avatarUrl: users.avatarUrl,
      },
    })
    .from(orgMemberships)
    .innerJoin(users, eq(users.id, orgMemberships.userId))
    .where(
      and(eq(orgMemberships.orgId, orgId), isNull(orgMemberships.revokedAt)),
    );
}

export async function getMembership(
  orgId: string,
  userId: string,
): Promise<OrgMembership | null> {
  const [membership] = await db
    .select()
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.userId, userId),
        isNull(orgMemberships.revokedAt),
      ),
    )
    .limit(1);
  return membership ?? null;
}

export async function addMember(
  actorId: string,
  orgId: string,
  userId: string,
  role: Role = "member",
): Promise<OrgMembership> {
  assertInternalId("userId", actorId);
  assertInternalId("userId", userId);
  assertInternalId("orgId", orgId);
  return db.transaction(async (tx) => {
    await lockOrgMembers(tx, orgId);
    // Hanya owner boleh menciptakan owner lain — admin tidak boleh eskalasi.
    await requireOrgRole(
      actorId,
      orgId,
      role === "owner" ? "owner" : "admin",
      tx,
    );
    const [existing] = await tx
      .select()
      .from(orgMemberships)
      .where(
        and(eq(orgMemberships.orgId, orgId), eq(orgMemberships.userId, userId)),
      )
      .limit(1)
      .for("update");
    if (existing && existing.revokedAt !== null) {
      const [reactivated] = await tx
        .update(orgMemberships)
        .set({ role, revokedAt: null })
        .where(eq(orgMemberships.id, existing.id))
        .returning();
      return reactivated;
    }
    const [membership] = await tx
      .insert(orgMemberships)
      .values({ orgId, userId, role })
      .returning();
    return membership;
  });
}

export async function updateMemberRole(
  actorId: string,
  orgId: string,
  userId: string,
  role: Role,
): Promise<OrgMembership> {
  assertInternalId("userId", actorId);
  assertInternalId("userId", userId);
  assertInternalId("orgId", orgId);
  return db.transaction(async (tx) => {
    // H6: Per-org advisory lock + in-tx requireOrgRole eliminates TOCTOU owner
    // RBAC bypass and AB-BA lock-order deadlocks (40P01).
    await lockOrgMembers(tx, orgId);
    await requireOrgRole(actorId, orgId, "owner", tx);
    await guardLastOwner(tx, orgId, userId, role);
    const [membership] = await tx
      .update(orgMemberships)
      .set({ role })
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.userId, userId),
          isNull(orgMemberships.revokedAt),
        ),
      )
      .returning();
    if (!membership) throw new NotFoundError("Membership tidak ditemukan.");
    return membership;
  });
}

export async function removeMember(
  actorId: string,
  orgId: string,
  userId: string,
): Promise<void> {
  assertInternalId("userId", actorId);
  assertInternalId("userId", userId);
  assertInternalId("orgId", orgId);
  await db.transaction(async (tx) => {
    // H6: Per-org advisory lock + in-tx requireOrgRole eliminates TOCTOU owner
    // RBAC bypass and AB-BA lock-order deadlocks (40P01).
    await lockOrgMembers(tx, orgId);
    await requireOrgRole(actorId, orgId, "owner", tx);
    await guardLastOwner(tx, orgId, userId, null);

    // H5: If the member is referenced in any 360 review assignment (where
    // ON DELETE RESTRICT protects review history), soft-revoke via `revokedAt`
    // so the offboarded user immediately loses ALL org access without breaking
    // review FK integrity.
    const [reviewRef] = await tx
      .select({ id: reviewAssignments.id })
      .from(reviewAssignments)
      .where(
        and(
          eq(reviewAssignments.orgId, orgId),
          or(
            eq(reviewAssignments.reviewerUserId, userId),
            eq(reviewAssignments.revieweeUserId, userId),
          ),
        ),
      )
      .limit(1);

    if (reviewRef) {
      await tx
        .update(orgMemberships)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(orgMemberships.orgId, orgId),
            eq(orgMemberships.userId, userId),
            isNull(orgMemberships.revokedAt),
          ),
        );
    } else {
      try {
        // Use a SAVEPOINT (nested tx.transaction) so a concurrent 23503 FK
        // violation rolls back only the DELETE instead of aborting the outer
        // transaction with PG 25P02 before the soft-revoke fallback runs.
        await tx.transaction(async (sp) => {
          await sp
            .delete(orgMemberships)
            .where(
              and(
                eq(orgMemberships.orgId, orgId),
                eq(orgMemberships.userId, userId),
              ),
            );
        });
      } catch (error) {
        const { code, constraint } = pgErrorParts(error);
        if (
          code === "23503" &&
          (constraint === "review_assignments_reviewer_member_fk" ||
            constraint === "review_assignments_reviewee_member_fk")
        ) {
          await tx
            .update(orgMemberships)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(orgMemberships.orgId, orgId),
                eq(orgMemberships.userId, userId),
                isNull(orgMemberships.revokedAt),
              ),
            );
        } else {
          throw error;
        }
      }
    }

    // M15: Rotate Jitsi meeting tokens for org conversations so an offboarded
    // member cannot rejoin future calls using previously seen room URLs.
    await tx
      .update(chatConversations)
      .set({ meetingToken: sql`gen_random_uuid()` })
      .where(eq(chatConversations.orgId, orgId));

    // M1: Lock the user row FOR NO KEY UPDATE as the final leaf lock (matching
    // acceptOrgInvitation's org-members:<orgId> -> users(userId) hierarchy) so
    // concurrent removeMember/acceptOrgInvitation across orgs cannot leave
    // currentOrgId null when another active org exists or dangling on a removed org.
    const [targetUser] = await tx
      .select({ currentOrgId: users.currentOrgId })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .for("no key update");

    if (targetUser?.currentOrgId === orgId) {
      const [fallbackOrg] = await tx
        .select({ orgId: orgMemberships.orgId })
        .from(orgMemberships)
        .innerJoin(organizations, eq(organizations.id, orgMemberships.orgId))
        .where(
          and(
            eq(orgMemberships.userId, userId),
            ne(orgMemberships.orgId, orgId),
            isNull(orgMemberships.revokedAt),
          ),
        )
        .orderBy(asc(organizations.name), asc(orgMemberships.id))
        .limit(1);

      await tx
        .update(users)
        .set({ currentOrgId: fallbackOrg?.orgId ?? null })
        .where(eq(users.id, userId));
    }
  });
}

/**
 * Cegah org yatim: operasi yang menghilangkan owner terakhir ditolak.
 * `newRole === null` berarti penghapusan/pencabutan membership.
 *
 * Dipanggil selalu di bawah `lockOrgMembers(tx, orgId)` + order deterministik
 * sehingga dua mutasi konkuren tidak bisa deadlock (H6) atau meninggalkan 0 owner.
 */
async function guardLastOwner(
  tx: Tx,
  orgId: string,
  userId: string,
  newRole: Role | null,
): Promise<void> {
  if (newRole === "owner") return;
  const owners = await tx
    .select({ id: orgMemberships.id, userId: orgMemberships.userId })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.role, "owner"),
        isNull(orgMemberships.revokedAt),
      ),
    )
    .orderBy(asc(orgMemberships.id))
    .for("update");
  const isTargetOwner = owners.some((o) => o.userId === userId);
  if (!isTargetOwner) return;
  if (owners.length <= 1) {
    throw new LastOwnerError();
  }
}

export class LastOwnerError extends Error {
  constructor() {
    super("Organisasi harus memiliki minimal satu owner; operasi ditolak.");
    this.name = "LastOwnerError";
  }
}
