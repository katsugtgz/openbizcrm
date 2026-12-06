import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  approvalRequests,
  employees,
  orgMemberships,
  reimbursements,
} from "@/db/schema";
import { assertSafeAmount } from "@/lib/money";
import {
  hasRole,
  NotFoundError,
  OrgScopeError,
  requireOrgRole,
} from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  approve,
  createApproval,
  currentState,
  reject,
  type ApprovalRequest,
} from "@/lib/approval";
import {
  getApprovalRequestByRowIdForUpdate,
  saveApprovalRequestTx,
} from "@/lib/approval/store";
import { isUuid } from "@/app/api/_lib/guards";

// ---- Pure interfaces ----

export type ReimbursementKind = "reimbursement" | "kasbon";
export type ClaimDisplayStatus = "pending" | "approved" | "rejected" | "paid";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isReimbursementKind(kind: string): kind is ReimbursementKind {
  return kind === "reimbursement" || kind === "kasbon";
}

export function validateClaimAmount(amount: number): number {
  assertSafeAmount(amount, "Nominal klaim");
  if (amount <= 0) {
    throw new ValidationError("Nominal klaim harus lebih dari Rp0.");
  }
  return amount;
}

export function canDisburseClaim(
  approvalStatus: string,
  paidAt: Date | null,
): boolean {
  return approvalStatus === "approved" && paidAt === null;
}

export function deriveClaimDisplayStatus(
  approvalStatus: ApprovalRequest["status"],
  paidAt: Date | null,
): ClaimDisplayStatus {
  if (paidAt !== null) return "paid";
  return approvalStatus;
}

export function validateReimbursementInput(input: {
  kind: string;
  title: string;
  amount: number;
  expenseDate: string;
  notes?: string | null;
}) {
  if (!isReimbursementKind(input.kind)) {
    throw new ValidationError("Jenis klaim harus Reimbursement atau Kas Bon.");
  }
  const title = input.title.trim();
  if (!title) {
    throw new ValidationError("Judul / keperluan klaim wajib diisi.");
  }
  if (title.length > 150) {
    throw new ValidationError("Judul klaim maksimal 150 karakter.");
  }
  const amount = validateClaimAmount(input.amount);

  const expenseDate = input.expenseDate.trim();
  if (!ISO_DATE_RE.test(expenseDate)) {
    throw new ValidationError(
      "Tanggal pengeluaran harus berformat YYYY-MM-DD.",
    );
  }
  const year = Number(expenseDate.slice(0, 4));
  // L17: Reject year 0000 / out-of-range years that trigger PG 22008.
  if (year < 1900 || year > 2100) {
    throw new ValidationError(
      "Tahun tanggal pengeluaran harus antara 1900 dan 2100.",
    );
  }
  const d = new Date(`${expenseDate}T00:00:00Z`);
  if (
    Number.isNaN(d.getTime()) ||
    d.toISOString().slice(0, 10) !== expenseDate
  ) {
    throw new ValidationError("Tanggal pengeluaran tidak valid.");
  }

  const notes = input.notes?.trim() ?? "";
  if (notes.length > 1000) {
    throw new ValidationError("Catatan maksimal 1000 karakter.");
  }

  return {
    kind: input.kind,
    title,
    amount,
    expenseDate,
    notes: notes || null,
  };
}

// ---- DB-backed interfaces ----

export interface ReimbursementItem {
  id: string;
  orgId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  kind: ReimbursementKind;
  title: string;
  amount: number;
  expenseDate: string;
  notes: string | null;
  approvalId: string | null;
  approvalStatus: ApprovalRequest["status"];
  displayStatus: ClaimDisplayStatus;
  currentApproverId: string | null;
  paidAt: Date | null;
  createdAt: Date;
}

export async function listReimbursements(
  userId: string,
  orgId: string,
  opts?: { limit?: number },
): Promise<ReimbursementItem[]> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const limit = Math.min(Math.max(opts?.limit ?? 300, 1), 1000);

  let ownEmployeeId: string | null = null;
  if (!isAdmin) {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    ownEmployeeId = own?.id ?? null;
    // M26 & M28: Non-admins only view their own claims; push into SQL WHERE before LIMIT.
    if (!ownEmployeeId) return [];
  }

  const conds = [eq(reimbursements.orgId, orgId)];
  if (!isAdmin && ownEmployeeId) {
    conds.push(eq(reimbursements.employeeId, ownEmployeeId));
  }

  const rows = await db
    .select({
      row: reimbursements,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      state: approvalRequests.state,
    })
    .from(reimbursements)
    .innerJoin(
      employees,
      and(
        eq(employees.id, reimbursements.employeeId),
        eq(employees.orgId, orgId),
      ),
    )
    .leftJoin(
      approvalRequests,
      and(
        eq(approvalRequests.id, reimbursements.approvalId),
        eq(approvalRequests.organizationId, orgId),
      ),
    )
    .where(and(...conds))
    .orderBy(desc(reimbursements.createdAt))
    .limit(limit);

  const items: ReimbursementItem[] = [];
  for (const r of rows) {
    const cs = r.state ? currentState(r.state) : null;
    const approvalStatus = cs?.status ?? "pending";
    const currentApproverId = cs?.currentApproverId ?? null;
    items.push({
      id: r.row.id,
      orgId: r.row.orgId,
      employeeId: r.row.employeeId,
      employeeName: r.employeeName,
      employeeNo: r.employeeNo,
      kind: r.row.kind,
      title: r.row.title,
      amount: r.row.amount,
      expenseDate: r.row.expenseDate,
      notes: r.row.notes,
      approvalId: r.row.approvalId,
      approvalStatus,
      displayStatus: deriveClaimDisplayStatus(approvalStatus, r.row.paidAt),
      currentApproverId,
      paidAt: r.row.paidAt,
      createdAt: r.row.createdAt,
    });
  }
  return items;
}

export async function submitReimbursement(
  userId: string,
  orgId: string,
  input: {
    kind: ReimbursementKind;
    title: string;
    amount: number;
    expenseDate: string;
    notes?: string | null;
    approverId: string;
    employeeId?: string;
  },
) {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const validated = validateReimbursementInput(input);

  if (!isUuid(input.approverId)) {
    throw new ValidationError("ID approver tidak valid.");
  }
  if (input.approverId === userId) {
    throw new ValidationError("Pemohon tidak boleh menjadi approver sendiri.");
  }

  const [approverMembership] = await db
    .select({ role: orgMemberships.role })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.userId, input.approverId),
        isNull(orgMemberships.revokedAt),
      ),
    )
    .limit(1);
  if (!approverMembership || !hasRole(approverMembership.role, "admin")) {
    throw new ValidationError("Approver harus admin atau owner organisasi.");
  }

  let employeeId = input.employeeId?.trim();
  let targetEmpUserId: string | null = null;
  if (employeeId) {
    if (!isUuid(employeeId)) {
      throw new ValidationError("ID karyawan tidak valid.");
    }
    const [emp] = await db
      .select({ id: employees.id, userId: employees.userId })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.orgId, orgId)))
      .limit(1);
    if (!emp) {
      throw new NotFoundError("Karyawan tidak ditemukan di organisasi ini.");
    }
    if (!hasRole(role, "admin") && emp.userId !== userId) {
      throw new OrgScopeError(
        "INSUFFICIENT_ROLE",
        "Tidak dapat mengajukan klaim untuk karyawan lain.",
      );
    }
    targetEmpUserId = emp.userId;
  } else {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    if (!own) {
      throw new ValidationError(
        "Profil karyawan Anda belum tertaut pada akun ini.",
      );
    }
    employeeId = own.id;
    targetEmpUserId = userId;
  }

  // M25: Segregation of duties — subject employee cannot approve their own claim.
  if (targetEmpUserId && input.approverId === targetEmpUserId) {
    throw new ValidationError(
      "Karyawan yang diajukan tidak boleh menjadi approver untuk klaimnya sendiri.",
    );
  }

  return db.transaction(async (tx) => {
    const requestId = `reimb-${crypto.randomUUID()}`;
    const approvalReq = createApproval({
      requestId,
      requestedBy: userId,
      chain: [{ approverId: input.approverId }],
    });
    const savedApproval = await saveApprovalRequestTx(tx, orgId, approvalReq);

    const [created] = await tx
      .insert(reimbursements)
      .values({
        orgId,
        employeeId,
        kind: validated.kind,
        title: validated.title,
        amount: validated.amount,
        expenseDate: validated.expenseDate,
        notes: validated.notes,
        approvalId: savedApproval.id,
      })
      .returning();

    await recordAudit(
      {
        orgId,
        userId,
        action: "hrm.reimbursement.submit",
        entity: "reimbursement",
        entityId: created.id,
        metadata: {
          kind: validated.kind,
          amount: validated.amount,
          expenseDate: validated.expenseDate,
        },
      },
      tx,
    );

    return { reimbursement: created, approvalRequestId: approvalReq.requestId };
  });
}

export async function actReimbursementApproval(
  actorId: string,
  orgId: string,
  id: string,
  action: "approve" | "reject",
  note?: string,
): Promise<{ status: "approved" | "rejected" | "pending"; id: string }> {
  if (!isUuid(id)) {
    throw new ValidationError("ID pengajuan tidak valid.");
  }

  return db.transaction(async (tx) => {
    // M26: Require active admin/owner role at approval time (blocks demoted ex-admins).
    await requireOrgRole(actorId, orgId, "admin", tx);

    const [row] = await tx
      .select()
      .from(reimbursements)
      .where(and(eq(reimbursements.id, id), eq(reimbursements.orgId, orgId)))
      .limit(1);

    if (!row || !row.approvalId) {
      throw new NotFoundError(
        "Pengajuan reimbursement/kas bon tidak ditemukan.",
      );
    }

    // M25 defense-in-depth: block self-approval at decision time too.
    const [subjectEmp] = await tx
      .select({ userId: employees.userId })
      .from(employees)
      .where(and(eq(employees.id, row.employeeId), eq(employees.orgId, orgId)))
      .limit(1);
    if (subjectEmp?.userId && subjectEmp.userId === actorId) {
      throw new ValidationError(
        "Karyawan tidak boleh menyetujui atau menolak klaimnya sendiri.",
      );
    }

    const { state: stored } = await getApprovalRequestByRowIdForUpdate(
      tx,
      orgId,
      row.approvalId,
    );
    const next =
      action === "approve"
        ? approve(stored, actorId, note)
        : reject(stored, actorId, note);
    await saveApprovalRequestTx(tx, orgId, next);
    const cs = currentState(next);

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: `hrm.reimbursement.${action}`,
        entity: "reimbursement",
        entityId: row.id,
        metadata: { status: cs.status },
      },
      tx,
    );

    return { status: cs.status, id: row.id };
  });
}

export async function markReimbursementPaid(
  actorId: string,
  orgId: string,
  id: string,
) {
  await requireOrgRole(actorId, orgId, "admin");
  if (!isUuid(id)) {
    throw new ValidationError("ID pengajuan tidak valid.");
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(reimbursements)
      .where(and(eq(reimbursements.id, id), eq(reimbursements.orgId, orgId)))
      .limit(1)
      .for("update");

    if (!row || !row.approvalId) {
      throw new NotFoundError(
        "Pengajuan reimbursement/kas bon tidak ditemukan.",
      );
    }

    if (row.paidAt !== null) {
      throw new ValidationError("Klaim ini sudah ditandai dibayar.");
    }

    const { state } = await getApprovalRequestByRowIdForUpdate(
      tx,
      orgId,
      row.approvalId,
    );
    const cs = currentState(state);

    if (!canDisburseClaim(cs.status, row.paidAt)) {
      throw new ValidationError(
        "Hanya pengajuan yang sudah disetujui yang dapat dibayar.",
      );
    }

    const paidAt = new Date();
    const [updated] = await tx
      .update(reimbursements)
      .set({ paidAt })
      .where(and(eq(reimbursements.id, id), eq(reimbursements.orgId, orgId)))
      .returning();

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: "hrm.reimbursement.pay",
        entity: "reimbursement",
        entityId: row.id,
        metadata: { amount: row.amount, kind: row.kind },
      },
      tx,
    );

    return updated;
  });
}
