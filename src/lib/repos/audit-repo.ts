import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, orgMemberships } from "@/db/schema";
import { OrgScopeError, requireOrgRole } from "@/lib/org-scope";

export type AuditLog = typeof auditLogs.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Audit transaction-aware (cubic P1 audit-repo: accounting:183 /
 * invoicing:271 / pos:57): pemanggil di dalam transaksi wajib pass tx agar
 * audit tidak menyewa koneksi kedua dari global pool dan ikut atomic dengan
 * transaksi. Default `db` untuk pemanggil tanpa tx.
 */
export async function recordAudit(
  input: {
    orgId: string;
    userId: string;
    action: string;
    entity?: string | null;
    entityId?: string | null;
    metadata?: Record<string, unknown> | null;
  },
  exec: Tx | typeof db = db,
): Promise<AuditLog> {
  // The attributed user must actually belong to the org, or any caller could
  // fabricate cross-tenant / falsely attributed audit history
  // (cubic P2 audit-repo:16).
  const [membership] = await exec
    .select({ id: orgMemberships.id })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, input.orgId),
        eq(orgMemberships.userId, input.userId),
        isNull(orgMemberships.revokedAt),
      ),
    )
    .limit(1);
  if (!membership) {
    throw new OrgScopeError(
      "NO_MEMBERSHIP",
      "Pengguna bukan anggota organisasi ini.",
    );
  }
  const [log] = await exec
    .insert(auditLogs)
    .values({
      orgId: input.orgId,
      userId: input.userId,
      action: input.action,
      entity: input.entity ?? null,
      entityId: input.entityId ?? null,
      metadata: input.metadata ?? null,
    })
    .returning();
  return log;
}

// postgres.js refuses a statement with 65,534 parameters or more
// (MAX_PARAMETERS_EXCEEDED) and one audit row binds 7, a failure that rolls
// back the caller's whole transaction. 1,000 rows leave room for new columns.
const INSERT_CHUNK = 1000;

/**
 * Several audit rows from one action (one org, one user): membership is
 * checked once, then one INSERT statement per INSERT_CHUNK rows. createdAt
 * comes from the database clock, now() plus one millisecond per row in input
 * order, so a history sorted by createdAt does not tie when rows are written
 * together.
 * A caller inside a transaction must pass tx so the batch stays atomic.
 * Empty input runs no query.
 */

export async function recordAuditBatch(
  inputs: Parameters<typeof recordAudit>[0][],
  exec: Tx | typeof db = db,
): Promise<AuditLog[]> {
  const [first] = inputs;
  if (!first) return [];
  const { orgId, userId } = first;
  // Membership is checked once for one org + user pair; a mixed batch would
  // pass without a check for the remaining rows.
  if (
    inputs.some((input) => input.orgId !== orgId || input.userId !== userId)
  ) {
    throw new OrgScopeError(
      "NO_MEMBERSHIP",
      "Satu batch audit wajib satu organisasi dan satu pengguna.",
    );
  }
  // Same reason as recordAudit: the recorded user is truly an org member.
  const [membership] = await exec
    .select({ id: orgMemberships.id })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.userId, userId),
        isNull(orgMemberships.revokedAt),
      ),
    )
    .limit(1);
  if (!membership) {
    throw new OrgScopeError(
      "NO_MEMBERSHIP",
      "Pengguna bukan anggota organisasi ini.",
    );
  }
  // Same clock as the createdAt default of recordAudit: now() is fixed for
  // the whole transaction, and the offset counts rows of the whole batch, so
  // the order keeps rising from one chunk to the next.
  const rows = inputs.map((input, i) => ({
    orgId: input.orgId,
    userId: input.userId,
    action: input.action,
    entity: input.entity ?? null,
    entityId: input.entityId ?? null,
    metadata: input.metadata ?? null,
    createdAt: sql`now() + (${i} * interval '1 millisecond')`,
  }));
  const logs: AuditLog[] = [];
  for (let at = 0; at < rows.length; at += INSERT_CHUNK) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the chunks share one connection and run one after another
    const inserted = await exec
      .insert(auditLogs)
      .values(rows.slice(at, at + INSERT_CHUNK))
      .returning();
    logs.push(...inserted);
  }
  return logs;
}

export type AuditTx = Tx;

export async function listAuditLogs(
  userId: string,
  orgId: string,
  limit = 50,
): Promise<AuditLog[]> {
  await requireOrgRole(userId, orgId, "member");
  return db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.orgId, orgId))
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);
}

export async function listAuditLogsByEntity(
  userId: string,
  orgId: string,
  entity: string,
  entityId: string,
): Promise<AuditLog[]> {
  await requireOrgRole(userId, orgId, "member");
  return db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.orgId, orgId),
        eq(auditLogs.entity, entity),
        eq(auditLogs.entityId, entityId),
      ),
    )
    .orderBy(desc(auditLogs.createdAt));
}
