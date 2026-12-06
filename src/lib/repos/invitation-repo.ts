import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { isUuid } from "@/app/api/_lib/guards";
import { db } from "@/db";
import {
  organizations,
  orgInvitations,
  orgMemberships,
  users,
} from "@/db/schema";
import {
  assertInternalId,
  NotFoundError,
  requireOrgRole,
  type Role,
} from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { ValidationError } from "@/lib/safe-redirect-error";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface PendingOrgInvitation {
  id: string;
  email: string;
  role: Role;
  expiresAt: Date;
  createdAt: Date;
}

export interface IncomingOrgInvitation {
  id: string;
  orgId: string;
  orgName: string;
  role: Role;
  expiresAt: Date;
}

/**
 * Invite an email to join an organization (H4 + M3).
 * Never queries global `users` outside the current org's active members,
 * preventing cross-tenant account enumeration, forced non-consensual org
 * membership, and cross-tenant PII disclosure.
 */
export async function createOrgInvitation(
  actorId: string,
  orgId: string,
  rawEmail: string,
  role: Role = "member",
): Promise<PendingOrgInvitation> {
  assertInternalId("userId", actorId);
  assertInternalId("orgId", orgId);
  const email = rawEmail.trim().toLowerCase();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`org-members:${orgId}`}))`,
    );
    await requireOrgRole(
      actorId,
      orgId,
      role === "owner" ? "owner" : "admin",
      tx,
    );

    // Check ONLY existing active members of THIS org (case-insensitive, M3).
    const [existingMember] = await tx
      .select({ id: orgMemberships.id })
      .from(orgMemberships)
      .innerJoin(users, eq(users.id, orgMemberships.userId))
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          isNull(orgMemberships.revokedAt),
          sql`lower(${users.email}) = ${email}`,
        ),
      )
      .limit(1);
    if (existingMember) {
      throw new ValidationError(
        "Pengguna tersebut sudah menjadi anggota organisasi ini.",
      );
    }

    const [existingInvite] = await tx
      .select()
      .from(orgInvitations)
      .where(
        and(
          eq(orgInvitations.orgId, orgId),
          eq(orgInvitations.status, "pending"),
          sql`lower(${orgInvitations.email}) = ${email}`,
        ),
      )
      .limit(1);

    let invite: typeof orgInvitations.$inferSelect;
    if (existingInvite) {
      if (existingInvite.role === "owner") {
        await requireOrgRole(actorId, orgId, "owner", tx);
      }
      [invite] = await tx
        .update(orgInvitations)
        .set({ role, invitedBy: actorId, expiresAt })
        .where(eq(orgInvitations.id, existingInvite.id))
        .returning();
    } else {
      [invite] = await tx
        .insert(orgInvitations)
        .values({
          orgId,
          email,
          role,
          invitedBy: actorId,
          status: "pending",
          expiresAt,
        })
        .returning();
    }

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: "org.invitation.create",
        entity: "org_invitation",
        entityId: invite.id,
        metadata: { email, role },
      },
      tx,
    );

    return {
      id: invite.id,
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt,
      createdAt: invite.createdAt,
    };
  });
}

export async function listOrgInvitations(
  actorId: string,
  orgId: string,
): Promise<PendingOrgInvitation[]> {
  await requireOrgRole(actorId, orgId, "admin");
  return db
    .select({
      id: orgInvitations.id,
      email: orgInvitations.email,
      role: orgInvitations.role,
      expiresAt: orgInvitations.expiresAt,
      createdAt: orgInvitations.createdAt,
    })
    .from(orgInvitations)
    .where(
      and(
        eq(orgInvitations.orgId, orgId),
        eq(orgInvitations.status, "pending"),
        gt(orgInvitations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(orgInvitations.createdAt))
    .limit(100);
}

export async function revokeOrgInvitation(
  actorId: string,
  orgId: string,
  invitationId: string,
): Promise<void> {
  assertInternalId("userId", actorId);
  assertInternalId("orgId", orgId);
  if (!isUuid(invitationId)) {
    throw new ValidationError("ID undangan tidak valid.");
  }
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`org-members:${orgId}`}))`,
    );
    await requireOrgRole(actorId, orgId, "admin", tx);
    const [existing] = await tx
      .select()
      .from(orgInvitations)
      .where(
        and(
          eq(orgInvitations.id, invitationId),
          eq(orgInvitations.orgId, orgId),
          eq(orgInvitations.status, "pending"),
        ),
      )
      .limit(1);
    if (!existing) {
      throw new NotFoundError("Undangan tidak ditemukan atau sudah diproses.");
    }
    if (existing.role === "owner") {
      await requireOrgRole(actorId, orgId, "owner", tx);
    }
    await tx
      .update(orgInvitations)
      .set({ status: "revoked" })
      .where(eq(orgInvitations.id, existing.id));
    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: "org.invitation.revoke",
        entity: "org_invitation",
        entityId: existing.id,
        metadata: { email: existing.email },
      },
      tx,
    );
  });
}

export async function listMyPendingInvitations(
  userId: string,
): Promise<IncomingOrgInvitation[]> {
  assertInternalId("userId", userId);
  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) return [];
  const emailLower = user.email.trim().toLowerCase();
  return db
    .select({
      id: orgInvitations.id,
      orgId: orgInvitations.orgId,
      orgName: organizations.name,
      role: orgInvitations.role,
      expiresAt: orgInvitations.expiresAt,
    })
    .from(orgInvitations)
    .innerJoin(organizations, eq(organizations.id, orgInvitations.orgId))
    .where(
      and(
        eq(orgInvitations.status, "pending"),
        gt(orgInvitations.expiresAt, new Date()),
        sql`lower(${orgInvitations.email}) = ${emailLower}`,
      ),
    )
    .orderBy(desc(orgInvitations.createdAt))
    .limit(50);
}

export async function acceptOrgInvitation(
  userId: string,
  invitationId: string,
): Promise<{ orgId: string; role: Role }> {
  assertInternalId("userId", userId);
  if (!isUuid(invitationId)) {
    throw new ValidationError("ID undangan tidak valid.");
  }
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({
        id: users.id,
        email: users.email,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) throw new NotFoundError("Akun pengguna tidak ditemukan.");

    // Read orgId WITHOUT FOR UPDATE first so we acquire the per-org advisory
    // lock in the SAME order as createOrgInvitation / revokeOrgInvitation
    // (advisory lock -> org_invitations FOR UPDATE), preventing AB-BA deadlocks.
    const [peek] = await tx
      .select({ orgId: orgInvitations.orgId })
      .from(orgInvitations)
      .where(eq(orgInvitations.id, invitationId))
      .limit(1);
    if (!peek) {
      throw new NotFoundError(
        "Undangan tidak ditemukan atau sudah kedaluwarsa.",
      );
    }

    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`org-members:${peek.orgId}`}))`,
    );

    const [invite] = await tx
      .select()
      .from(orgInvitations)
      .where(eq(orgInvitations.id, invitationId))
      .limit(1)
      .for("update");
    if (
      !invite ||
      invite.status !== "pending" ||
      invite.expiresAt <= new Date() ||
      invite.email.trim().toLowerCase() !== user.email.trim().toLowerCase()
    ) {
      throw new NotFoundError(
        "Undangan tidak ditemukan atau sudah kedaluwarsa.",
      );
    }

    const [existingMember] = await tx
      .select()
      .from(orgMemberships)
      .where(
        and(
          eq(orgMemberships.orgId, invite.orgId),
          eq(orgMemberships.userId, userId),
        ),
      )
      .limit(1)
      .for("update");

    let effectiveRole: Role = invite.role;
    if (existingMember) {
      if (existingMember.revokedAt !== null) {
        await tx
          .update(orgMemberships)
          .set({ role: invite.role, revokedAt: null })
          .where(eq(orgMemberships.id, existingMember.id));
      } else {
        effectiveRole = existingMember.role;
      }
    } else {
      await tx.insert(orgMemberships).values({
        orgId: invite.orgId,
        userId,
        role: invite.role,
      });
    }

    await tx
      .update(orgInvitations)
      .set({ status: "accepted", acceptedAt: new Date() })
      .where(eq(orgInvitations.id, invite.id));

    await recordAudit(
      {
        orgId: invite.orgId,
        userId,
        action: "org.invitation.accept",
        entity: "org_invitation",
        entityId: invite.id,
        metadata: { role: effectiveRole },
      },
      tx,
    );

    // Lock the user row FOR NO KEY UPDATE as the final leaf lock (same
    // org-members:<orgId> -> users(userId) hierarchy as removeMember) so
    // concurrent acceptOrgInvitation(orgB) + removeMember(orgA) cannot
    // race under READ COMMITTED and leave currentOrgId null or stale.
    const [freshUser] = await tx
      .select({ currentOrgId: users.currentOrgId })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .for("no key update");
    const currentOrgId = freshUser?.currentOrgId ?? null;
    let shouldUpdateCurrentOrg = !currentOrgId;
    if (!shouldUpdateCurrentOrg && currentOrgId !== invite.orgId) {
      const [activeCurrentMembership] = await tx
        .select({ id: orgMemberships.id })
        .from(orgMemberships)
        .where(
          and(
            eq(orgMemberships.orgId, currentOrgId!),
            eq(orgMemberships.userId, userId),
            isNull(orgMemberships.revokedAt),
          ),
        )
        .limit(1);
      if (!activeCurrentMembership) {
        shouldUpdateCurrentOrg = true;
      }
    }
    if (shouldUpdateCurrentOrg) {
      await tx
        .update(users)
        .set({ currentOrgId: invite.orgId })
        .where(eq(users.id, userId));
    }

    return { orgId: invite.orgId, role: effectiveRole };
  });
}

export async function declineOrgInvitation(
  userId: string,
  invitationId: string,
): Promise<void> {
  assertInternalId("userId", userId);
  if (!isUuid(invitationId)) {
    throw new ValidationError("ID undangan tidak valid.");
  }
  await db.transaction(async (tx) => {
    const [user] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) throw new NotFoundError("Akun pengguna tidak ditemukan.");

    // Read orgId WITHOUT FOR UPDATE first so we acquire the per-org advisory
    // lock in the SAME order as createOrgInvitation / revokeOrgInvitation /
    // acceptOrgInvitation (advisory lock -> org_invitations FOR UPDATE),
    // preventing AB-BA deadlocks.
    const [peek] = await tx
      .select({ orgId: orgInvitations.orgId })
      .from(orgInvitations)
      .where(eq(orgInvitations.id, invitationId))
      .limit(1);
    if (!peek) {
      throw new NotFoundError("Undangan tidak ditemukan atau sudah diproses.");
    }

    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`org-members:${peek.orgId}`}))`,
    );

    const [invite] = await tx
      .select()
      .from(orgInvitations)
      .where(eq(orgInvitations.id, invitationId))
      .limit(1)
      .for("update");
    if (
      !invite ||
      invite.status !== "pending" ||
      invite.email.trim().toLowerCase() !== user.email.trim().toLowerCase()
    ) {
      throw new NotFoundError("Undangan tidak ditemukan atau sudah diproses.");
    }

    await tx
      .update(orgInvitations)
      .set({ status: "revoked" })
      .where(eq(orgInvitations.id, invite.id));
  });
}
