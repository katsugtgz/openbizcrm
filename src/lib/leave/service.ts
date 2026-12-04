/**
 * Unified leave service: pure rules (mid-year proration & duration) plus the
 * entire transactional leave lifecycle (submit, decide, list, balance, count).
 */
import { and, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  approvalRequests,
  employees,
  leaveBalances,
  leaveRequests,
  orgMemberships,
  users,
} from "@/db/schema";
import {
  approve as approveApproval,
  createApproval,
  currentState,
  getApprovalRequestByRowIdForUpdate,
  reject as rejectApproval,
  saveApprovalRequest,
  type ApprovalRequest,
} from "@/lib/approval";
import {
  NotFoundError,
  OrgScopeError,
  hasRole,
  requireOrgRole,
  type DbExecutor,
} from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { getEmployee, getEmployeeByUser } from "@/lib/repos/hrm-repo";
import { ValidationError } from "@/lib/safe-redirect-error";

export const MID_YEAR_DATE = { month: 6, date: 1 }; // 0-indexed: July 1
export const DEFAULT_LEAVE_ALLOWANCE = 12;

export type LeaveType = "cuti" | "izin" | "sakit" | "wfh";
export type LeaveRow = typeof leaveRequests.$inferSelect;
export type LeaveBalanceRow = typeof leaveBalances.$inferSelect;

export interface LeaveListItem extends LeaveRow {
  requesterName: string | null;
  status: ApprovalRequest["status"];
  currentApproverId: string | null;
}

export interface LeaveBalanceSummary {
  orgId: string;
  employeeId: string;
  year: number;
  cutiRemaining: number;
  izinRemaining: number;
}

export interface SubmitLeaveInput {
  startDate: string;
  endDate: string;
  type?: LeaveType;
  reason?: string | null;
  attachmentUrl?: string | null;
  employeeId?: string;
  approverId?: string;
}

export interface DecideLeaveInput {
  approvalId: string;
  decision: "approve" | "reject";
  note?: string;
}

/**
 * Saldo tak cukup saat approval: user-actionable (approver perlu tahu
 * kenapa keputusan gagal), jadi subclass ValidationError agar
 * safeRedirectError merefleksikannya, bukan fallback generik.
 */
export class InsufficientBalanceError extends ValidationError {
  constructor(message = "Sisa cuti/izin tidak cukup.") {
    super(message);
    this.name = "InsufficientBalanceError";
  }
}

const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Cuti default Juli-November; Jan-Jun dan Desember default izin.
 * Flag eksplisit menang.
 */
export function inferType(input: {
  isPermission?: boolean;
  date?: string;
}): LeaveType {
  if (input.isPermission !== undefined) {
    return input.isPermission ? "izin" : "cuti";
  }
  if (!input.date) return "izin";
  const m = Number(input.date.slice(5, 7));
  return m >= 7 && m <= 11 ? "cuti" : "izin";
}

/** Hari kalender inklusif; terbalik atau <= 0 => 0. */
export function computeDuration(start: string, end: string): number {
  const a = new Date(`${start}T00:00:00Z`).getTime();
  const b = new Date(`${end}T00:00:00Z`).getTime();
  const diff = Math.round((b - a) / 86_400_000) + 1;
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

async function resolveApprover(
  tx: DbExecutor,
  userId: string,
  orgId: string,
  approverId?: string,
): Promise<{ id: string; name: string | null }> {
  if (approverId) {
    if (approverId === userId) {
      throw new ValidationError("Pemohon tidak boleh menjadi approver.");
    }
    const [row] = await tx
      .select({
        id: users.id,
        name: users.name,
        role: orgMemberships.role,
      })
      .from(orgMemberships)
      .innerJoin(users, eq(users.id, orgMemberships.userId))
      .where(
        and(
          eq(orgMemberships.orgId, orgId),
          eq(orgMemberships.userId, approverId),
        ),
      )
      .limit(1);
    if (!row || !hasRole(row.role, "admin")) {
      throw new ValidationError("Approver tidak valid di organisasi ini.");
    }
    return { id: row.id, name: row.name };
  }

  const [approver] = await tx
    .select({ id: users.id, name: users.name })
    .from(orgMemberships)
    .innerJoin(users, eq(users.id, orgMemberships.userId))
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        inArray(orgMemberships.role, ["admin", "owner"]),
        ne(orgMemberships.userId, userId),
      ),
    )
    .limit(1);
  if (!approver) {
    throw new ValidationError("Tidak ada approver lain di organisasi ini.");
  }
  return approver;
}

async function ensureBalance(
  tx: DbExecutor,
  orgId: string,
  employeeId: string,
  year: number,
): Promise<LeaveBalanceRow> {
  const scope = [
    eq(leaveBalances.orgId, orgId),
    eq(leaveBalances.employeeId, employeeId),
    eq(leaveBalances.year, year),
  ];
  const [existing] = await tx
    .select()
    .from(leaveBalances)
    .where(and(...scope))
    .limit(1);
  if (existing) return existing;
  const [created] = await tx
    .insert(leaveBalances)
    .values({ orgId, employeeId, year })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [row] = await tx
    .select()
    .from(leaveBalances)
    .where(and(...scope))
    .limit(1);
  return row;
}

/**
 * Debit atomik bersyarat untuk keputusan approval: predikat
 * `remaining >= days` di dalam satu UPDATE — overdraft melempar
 * InsufficientBalanceError, bukan clamp diam-diam.
 */
async function debitBalanceChecked(
  tx: DbExecutor,
  orgId: string,
  employeeId: string,
  year: number,
  field: "cutiRemaining" | "izinRemaining",
  days: number,
): Promise<LeaveBalanceRow> {
  const column =
    field === "cutiRemaining"
      ? leaveBalances.cutiRemaining
      : leaveBalances.izinRemaining;
  const scope = [
    eq(leaveBalances.orgId, orgId),
    eq(leaveBalances.employeeId, employeeId),
    eq(leaveBalances.year, year),
  ];
  const [row] = await tx
    .update(leaveBalances)
    .set(
      field === "cutiRemaining"
        ? { cutiRemaining: sql`${column} - ${days}` }
        : { izinRemaining: sql`${column} - ${days}` },
    )
    .where(and(...scope, gte(column, days)))
    .returning();
  if (row) return row;

  const [existing] = await tx
    .select()
    .from(leaveBalances)
    .where(and(...scope))
    .limit(1);
  if (!existing) {
    throw new NotFoundError("Saldo cuti tidak ditemukan.");
  }
  const label = field === "cutiRemaining" ? "cuti" : "izin";
  throw new InsufficientBalanceError(
    `Sisa ${label} tidak cukup (butuh ${days}, sisa ${existing[field]}).`,
  );
}

/**
 * Ajukan cuti/izin secara atomik (approval + leave_requests + audit dalam
 * satu transaksi agar tidak pernah meninggalkan baris approval yatim).
 */
export async function submitLeave(
  userId: string,
  orgId: string,
  input: SubmitLeaveInput,
): Promise<{ request: LeaveRow; approvalId: string; requestId: string }> {
  if (!input.startDate || !input.endDate) {
    throw new ValidationError("Tanggal mulai dan selesai wajib diisi.");
  }
  const days =
    DATE_ISO_RE.test(input.startDate) && DATE_ISO_RE.test(input.endDate)
      ? computeDuration(input.startDate, input.endDate)
      : 0;
  if (days <= 0) {
    throw new ValidationError("Rentang tanggal tidak valid.");
  }

  return db.transaction(async (tx) => {
    const { role } = await requireOrgRole(userId, orgId, "member", tx);

    let employeeId: string;
    if (input.employeeId) {
      const target = await getEmployee(orgId, input.employeeId, tx);
      if (!target) {
        throw new NotFoundError("Karyawan tidak ditemukan.");
      }
      if (!hasRole(role, "admin") && target.userId !== userId) {
        throw new OrgScopeError(
          "INSUFFICIENT_ROLE",
          "Hanya admin yang dapat mengajukan cuti atas nama karyawan lain.",
        );
      }
      employeeId = target.id;
    } else {
      const self = await getEmployeeByUser(orgId, userId, tx);
      if (!self) {
        throw new ValidationError("Profil karyawan tidak ditemukan.");
      }
      employeeId = self.id;
    }

    const approver = await resolveApprover(tx, userId, orgId, input.approverId);
    const type: LeaveType = input.type ?? inferType({ date: input.startDate });
    const requestId = `LV-${crypto.randomUUID()}`;
    const approval = createApproval({
      requestId,
      requestedBy: userId,
      chain: [{ approverId: approver.id, label: approver.name ?? "Atasan" }],
    });

    const { id: approvalId } = await saveApprovalRequest(orgId, approval, tx);
    const [request] = await tx
      .insert(leaveRequests)
      .values({
        orgId,
        employeeId,
        type,
        startDate: input.startDate,
        endDate: input.endDate,
        reason: input.reason?.trim() || null,
        attachmentUrl: input.attachmentUrl ?? null,
        approvalId,
      })
      .returning();

    await recordAudit(
      {
        orgId,
        userId,
        action: "leave.submit",
        entity: "leave_request",
        entityId: requestId,
        metadata: {
          type,
          startDate: input.startDate,
          endDate: input.endDate,
          days,
        },
      },
      tx,
    );

    return { request, approvalId, requestId };
  });
}

/**
 * Setujui atau tolak permintaan cuti/izin dalam satu transaksi: kunci baris
 * approval (FOR UPDATE), transisikan status, debit saldo bersyarat bila
 * approved (cuti/izin saja), dan catat audit.
 */
export async function decideLeave(
  actorId: string,
  orgId: string,
  input: DecideLeaveInput,
): Promise<{ status: ApprovalRequest["status"]; requestId: string }> {
  if (
    !UUID_RE.test(input.approvalId) ||
    (input.decision !== "approve" && input.decision !== "reject")
  ) {
    throw new ValidationError("Keputusan tidak valid.");
  }
  const note = input.note?.trim() || undefined;

  return db.transaction(async (tx) => {
    await requireOrgRole(actorId, orgId, "member", tx);

    const approval = await getApprovalRequestByRowIdForUpdate(
      orgId,
      input.approvalId,
      tx,
    );
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- both reads share one transaction connection, and the FOR UPDATE lock above must come first
    const [leave] = await tx
      .select({
        employeeId: leaveRequests.employeeId,
        type: leaveRequests.type,
        startDate: leaveRequests.startDate,
        endDate: leaveRequests.endDate,
      })
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.approvalId, input.approvalId),
          eq(leaveRequests.orgId, orgId),
        ),
      )
      .limit(1);
    if (!leave) {
      throw new NotFoundError("Permintaan cuti tidak ditemukan.");
    }

    const nextApproval =
      input.decision === "approve"
        ? approveApproval(approval.state, actorId, note)
        : rejectApproval(approval.state, actorId, note);

    await saveApprovalRequest(orgId, nextApproval, tx);

    if (
      nextApproval.status === "approved" &&
      (leave.type === "cuti" || leave.type === "izin")
    ) {
      const year = Number(leave.startDate.slice(0, 4));
      const days = computeDuration(
        leave.startDate,
        leave.endDate ?? leave.startDate,
      );
      await ensureBalance(tx, orgId, leave.employeeId, year);
      await debitBalanceChecked(
        tx,
        orgId,
        leave.employeeId,
        year,
        leave.type === "izin" ? "izinRemaining" : "cutiRemaining",
        days,
      );
    }

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: `leave.${input.decision}`,
        entity: "leave_request",
        entityId: approval.state.requestId,
        metadata: { note },
      },
      tx,
    );

    return {
      status: nextApproval.status,
      requestId: approval.state.requestId,
    };
  });
}

export async function listLeaveRequests(
  userId: string,
  orgId: string,
  opts?: { employeeId?: string; limit?: number },
): Promise<LeaveListItem[]> {
  await requireOrgRole(userId, orgId, "member");
  const conds = [eq(leaveRequests.orgId, orgId)];
  if (opts?.employeeId) {
    conds.push(eq(leaveRequests.employeeId, opts.employeeId));
  }
  const limit = Math.min(Math.max(opts?.limit ?? 500, 1), 5000);
  const rows = await db
    .select({
      leave: leaveRequests,
      requesterName: employees.name,
      state: approvalRequests.state,
    })
    .from(leaveRequests)
    .leftJoin(employees, eq(employees.id, leaveRequests.employeeId))
    // Approval state only from this org: a cross-org approval_id reads as
    // "no state" (pending), not as another org's status.
    .leftJoin(
      approvalRequests,
      and(
        eq(approvalRequests.id, leaveRequests.approvalId),
        eq(approvalRequests.organizationId, orgId),
      ),
    )
    .where(and(...conds))
    .orderBy(desc(leaveRequests.startDate), desc(leaveRequests.createdAt))
    .limit(limit);
  return rows.map(({ leave, requesterName, state }) => {
    const cs = state ? currentState(state) : null;
    return {
      ...leave,
      requesterName,
      status: cs?.status ?? "pending",
      currentApproverId: cs?.currentApproverId ?? null,
    };
  });
}

/**
 * Saldo cuti/izin untuk SATU karyawan pada tahun tertentu. Member hanya bisa
 * melihat miliknya sendiri; admin+ bisa melihat karyawan org manapun.
 */
export async function getEmployeeLeaveBalance(
  userId: string,
  orgId: string,
  employeeId: string,
  year: number,
): Promise<LeaveBalanceSummary> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const employee = await getEmployee(orgId, employeeId);
  if (!employee) {
    throw new NotFoundError("Karyawan tidak ditemukan.");
  }
  if (!hasRole(role, "admin") && employee.userId !== userId) {
    throw new OrgScopeError(
      "INSUFFICIENT_ROLE",
      "Anda hanya dapat melihat saldo cuti Anda sendiri.",
    );
  }
  const [row] = await db
    .select({
      orgId: leaveBalances.orgId,
      employeeId: leaveBalances.employeeId,
      year: leaveBalances.year,
      cutiRemaining: leaveBalances.cutiRemaining,
      izinRemaining: leaveBalances.izinRemaining,
    })
    .from(leaveBalances)
    .where(
      and(
        eq(leaveBalances.orgId, orgId),
        eq(leaveBalances.employeeId, employeeId),
        eq(leaveBalances.year, year),
      ),
    )
    .limit(1);
  return (
    row ?? {
      orgId,
      employeeId,
      year,
      cutiRemaining: DEFAULT_LEAVE_ALLOWANCE,
      izinRemaining: DEFAULT_LEAVE_ALLOWANCE,
    }
  );
}

/**
 * Number of leaves waiting for approval, an aggregate query with NO cap:
 * status is read from the approval state, and rows without a state count as
 * pending (matching listLeaveRequests).
 */
export async function countPendingLeaves(
  userId: string,
  orgId: string,
): Promise<number> {
  await requireOrgRole(userId, orgId, "member");
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(leaveRequests)
    // The org condition sits in the ON join, not WHERE: rows without an
    // approval state still count as pending (exactly like listLeaveRequests).
    .leftJoin(
      approvalRequests,
      and(
        eq(approvalRequests.id, leaveRequests.approvalId),
        eq(approvalRequests.organizationId, orgId),
      ),
    )
    .where(
      and(
        eq(leaveRequests.orgId, orgId),
        sql`coalesce(${approvalRequests.state}->>'status', 'pending') = 'pending'`,
      ),
    );
  return row?.n ?? 0;
}
