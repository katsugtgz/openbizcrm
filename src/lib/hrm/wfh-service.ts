import { and, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  approvalRequests,
  employees,
  leaveRequests,
  orgMemberships,
} from "@/db/schema";
import {
  hasRole,
  NotFoundError,
  OrgScopeError,
  requireOrgRole,
} from "@/lib/org-scope";
import { pgErrorParts } from "@/lib/db-errors";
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
import { computeDuration, datesOverlap } from "@/lib/leave/service";
import { jakartaDateISO } from "@/lib/attendance/rules";
import { isUuid } from "@/app/api/_lib/guards";

// ---- Pure interfaces ----

export type RemoteWorkMode = "wfh" | "wfa";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isRemoteWorkMode(mode: string): mode is RemoteWorkMode {
  return mode === "wfh" || mode === "wfa";
}

function assertDate(value: string): string {
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) {
    throw new ValidationError("Tanggal harus berformat YYYY-MM-DD.");
  }
  const year = Number(trimmed.slice(0, 4));
  // L17: Reject year 0000 / out-of-range years that trigger PG 22008.
  if (year < 1900 || year > 2100) {
    throw new ValidationError("Tahun tanggal harus antara 1900 dan 2100.");
  }
  const d = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== trimmed) {
    throw new ValidationError("Tanggal tidak valid.");
  }
  return trimmed;
}

export function buildRemoteReason(
  mode: RemoteWorkMode,
  locationNote?: string | null,
  reason?: string | null,
): string | null {
  const tag = mode === "wfa" ? "WFA" : "WFH";
  const loc = locationNote?.trim() ?? "";
  const why = reason?.trim() ?? "";
  if (!loc && !why) return null;
  const header = loc ? `[${tag} · ${loc}]` : `[${tag}]`;
  const combined = why ? `${header} ${why}` : header;
  return combined.slice(0, 500);
}

export function validateRemoteRequestInput(input: {
  mode: string;
  startDate: string;
  endDate: string;
  locationNote?: string | null;
  reason?: string | null;
}): {
  mode: RemoteWorkMode;
  startDate: string;
  endDate: string;
  days: number;
  combinedReason: string | null;
} {
  if (!isRemoteWorkMode(input.mode)) {
    throw new ValidationError("Mode kerja jarak jauh harus WFH atau WFA.");
  }
  const startDate = assertDate(input.startDate);
  const endDate = assertDate(input.endDate);
  const days = computeDuration(startDate, endDate);
  if (days <= 0) {
    throw new ValidationError(
      "Tanggal selesai harus sama atau setelah tanggal mulai.",
    );
  }
  if (days > 60) {
    throw new ValidationError("Durasi pengajuan WFH/WFA maksimal 60 hari.");
  }
  const locationNote = input.locationNote?.trim() ?? "";
  if (locationNote.length > 160) {
    throw new ValidationError("Catatan lokasi maksimal 160 karakter.");
  }
  if (input.mode === "wfa" && !locationNote) {
    throw new ValidationError("Lokasi kerja wajib diisi untuk pengajuan WFA.");
  }
  const reason = input.reason?.trim() ?? "";
  if (reason.length > 500) {
    throw new ValidationError("Alasan maksimal 500 karakter.");
  }
  return {
    mode: input.mode,
    startDate,
    endDate,
    days,
    combinedReason: buildRemoteReason(input.mode, locationNote, reason),
  };
}

// ---- DB-backed interfaces ----

export interface RemoteRequestItem {
  id: string;
  orgId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  mode: RemoteWorkMode;
  startDate: string;
  endDate: string;
  days: number;
  reason: string | null;
  approvalId: string | null;
  status: ApprovalRequest["status"];
  currentApproverId: string | null;
  createdAt: Date;
}

export async function listRemoteRequests(
  userId: string,
  orgId: string,
  opts?: { limit?: number },
): Promise<RemoteRequestItem[]> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const limit = Math.min(Math.max(opts?.limit ?? 300, 1), 1000);

  let ownEmployeeId: string | null = null;
  if (!isAdmin) {
    const [emp] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    ownEmployeeId = emp?.id ?? null;
    // M26 & M28: Non-admins only view their own requests (no stale approver read),
    // and push the filter into SQL before LIMIT so history is never hidden.
    if (!ownEmployeeId) return [];
  }

  const conds = [
    eq(leaveRequests.orgId, orgId),
    inArray(leaveRequests.type, ["wfh", "wfa"]),
  ];
  if (!isAdmin && ownEmployeeId) {
    conds.push(eq(leaveRequests.employeeId, ownEmployeeId));
  }

  const rows = await db
    .select({
      leave: leaveRequests,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      state: approvalRequests.state,
    })
    .from(leaveRequests)
    .innerJoin(
      employees,
      and(
        eq(employees.id, leaveRequests.employeeId),
        eq(employees.orgId, orgId),
      ),
    )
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

  const items: RemoteRequestItem[] = [];
  for (const r of rows) {
    const cs = r.state ? currentState(r.state) : null;
    const status = cs?.status ?? "pending";
    const currentApproverId = cs?.currentApproverId ?? null;
    items.push({
      id: r.leave.id,
      orgId: r.leave.orgId,
      employeeId: r.leave.employeeId,
      employeeName: r.employeeName,
      employeeNo: r.employeeNo,
      mode: r.leave.type === "wfa" ? "wfa" : "wfh",
      startDate: r.leave.startDate,
      endDate: r.leave.endDate,
      days: computeDuration(r.leave.startDate, r.leave.endDate),
      reason: r.leave.reason,
      approvalId: r.leave.approvalId,
      status,
      currentApproverId,
      createdAt: r.leave.createdAt,
    });
  }
  return items;
}

export interface ActiveRemoteStaffItem {
  requestId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  mode: RemoteWorkMode;
  startDate: string;
  endDate: string;
  reason: string | null;
}

export async function listActiveRemoteStaff(
  userId: string,
  orgId: string,
  dateISO: string = jakartaDateISO(new Date()),
): Promise<ActiveRemoteStaffItem[]> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const targetDate = assertDate(dateISO);

  let ownEmployeeId: string | null = null;
  if (!isAdmin) {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    ownEmployeeId = own?.id ?? null;
  }

  // M31: Push date overlap, active flag, approved status, and LIMIT into SQL.
  const rows = await db
    .select({
      requestId: leaveRequests.id,
      employeeId: leaveRequests.employeeId,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      type: leaveRequests.type,
      startDate: leaveRequests.startDate,
      endDate: leaveRequests.endDate,
      reason: leaveRequests.reason,
      state: approvalRequests.state,
    })
    .from(leaveRequests)
    .innerJoin(
      employees,
      and(
        eq(employees.id, leaveRequests.employeeId),
        eq(employees.orgId, orgId),
      ),
    )
    .innerJoin(
      approvalRequests,
      and(
        eq(approvalRequests.id, leaveRequests.approvalId),
        eq(approvalRequests.organizationId, orgId),
      ),
    )
    .where(
      and(
        eq(leaveRequests.orgId, orgId),
        inArray(leaveRequests.type, ["wfh", "wfa"]),
        eq(leaveRequests.isActive, true),
        lte(leaveRequests.startDate, targetDate),
        gte(leaveRequests.endDate, targetDate),
        sql`${approvalRequests.state}->>'status' = 'approved'`,
      ),
    )
    .orderBy(employees.name)
    .limit(500);

  const active: ActiveRemoteStaffItem[] = [];
  for (const r of rows) {
    const cs = currentState(r.state);
    if (cs.status !== "approved") continue;
    if (!datesOverlap(r.startDate, r.endDate, targetDate, targetDate)) continue;
    active.push({
      requestId: r.requestId,
      employeeId: r.employeeId,
      employeeName: r.employeeName,
      employeeNo: r.employeeNo,
      mode: r.type === "wfa" ? "wfa" : "wfh",
      startDate: r.startDate,
      endDate: r.endDate,
      // M30: Redact private WFH/WFA reason & home location note for colleagues.
      reason: isAdmin || r.employeeId === ownEmployeeId ? r.reason : null,
    });
  }
  return active;
}

export async function submitRemoteRequest(
  userId: string,
  orgId: string,
  input: {
    mode: "wfh" | "wfa";
    startDate: string;
    endDate: string;
    locationNote?: string | null;
    reason?: string | null;
    approverId: string;
    employeeId?: string;
  },
) {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const validated = validateRemoteRequestInput(input);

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
        "Tidak dapat mengajukan WFH/WFA untuk karyawan lain.",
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

  // M25: Segregation of duties — the subject employee cannot also approve their own request.
  if (targetEmpUserId && input.approverId === targetEmpUserId) {
    throw new ValidationError(
      "Karyawan yang diajukan tidak boleh menjadi approver untuk pengajuannya sendiri.",
    );
  }

  return db.transaction(async (tx) => {
    // Share advisory lock key with leave requests so overlapping cuti/WFH/WFA
    // submissions serialize atomically.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`leave:${orgId}:${employeeId}`}))`,
    );

    const existing = await tx
      .select({
        startDate: leaveRequests.startDate,
        endDate: leaveRequests.endDate,
        state: approvalRequests.state,
      })
      .from(leaveRequests)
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
          eq(leaveRequests.employeeId, employeeId),
          lte(leaveRequests.startDate, validated.endDate),
          gte(leaveRequests.endDate, validated.startDate),
        ),
      );

    for (const row of existing) {
      const status = row.state ? currentState(row.state).status : "pending";
      if (status === "rejected") continue;
      if (
        datesOverlap(
          row.startDate,
          row.endDate,
          validated.startDate,
          validated.endDate,
        )
      ) {
        throw new ValidationError(
          "Tanggal bertabrakan dengan pengajuan cuti/WFH/WFA yang sudah ada.",
        );
      }
    }

    const requestId = `wfh-${crypto.randomUUID()}`;
    const approvalReq = createApproval({
      requestId,
      requestedBy: userId,
      chain: [{ approverId: input.approverId }],
    });
    const savedApproval = await saveApprovalRequestTx(tx, orgId, approvalReq);

    let created;
    try {
      const [inserted] = await tx
        .insert(leaveRequests)
        .values({
          orgId,
          employeeId,
          type: validated.mode,
          startDate: validated.startDate,
          endDate: validated.endDate,
          reason: validated.combinedReason,
          approvalId: savedApproval.id,
          isActive: true,
        })
        .returning();
      created = inserted;
    } catch (error) {
      if (pgErrorParts(error).code === "23P01") {
        throw new ValidationError(
          "Tanggal bertabrakan dengan pengajuan cuti/WFH/WFA yang sudah ada.",
        );
      }
      throw error;
    }

    await recordAudit(
      {
        orgId,
        userId,
        action: "hrm.wfh.submit",
        entity: "leave_request",
        entityId: created.id,
        metadata: {
          mode: validated.mode,
          startDate: validated.startDate,
          endDate: validated.endDate,
          days: validated.days,
        },
      },
      tx,
    );

    return { request: created, approvalRequestId: approvalReq.requestId };
  });
}

export async function actRemoteRequest(
  actorId: string,
  orgId: string,
  leaveOrApprovalId: string,
  decision: "approve" | "reject",
  note?: string,
): Promise<{ status: "approved" | "rejected" | "pending"; requestId: string }> {
  if (!isUuid(leaveOrApprovalId)) {
    throw new ValidationError("ID pengajuan tidak valid.");
  }

  return db.transaction(async (tx) => {
    // M26: Require active admin/owner role at approval time (blocks demoted ex-admins).
    await requireOrgRole(actorId, orgId, "admin", tx);

    const [lr] = await tx
      .select()
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.orgId, orgId),
          inArray(leaveRequests.type, ["wfh", "wfa"]),
          sql`(${leaveRequests.id} = ${leaveOrApprovalId} OR ${leaveRequests.approvalId} = ${leaveOrApprovalId})`,
        ),
      )
      .limit(1);

    if (!lr || !lr.approvalId) {
      throw new NotFoundError("Pengajuan WFH/WFA tidak ditemukan.");
    }

    // M25 defense-in-depth: block self-approval even if employee.userId was
    // linked after submission or existed in a legacy pending row.
    const [subjectEmp] = await tx
      .select({ userId: employees.userId })
      .from(employees)
      .where(and(eq(employees.id, lr.employeeId), eq(employees.orgId, orgId)))
      .limit(1);
    if (subjectEmp?.userId && subjectEmp.userId === actorId) {
      throw new ValidationError(
        "Karyawan tidak boleh menyetujui atau menolak pengajuannya sendiri.",
      );
    }

    const { state: stored } = await getApprovalRequestByRowIdForUpdate(
      tx,
      orgId,
      lr.approvalId,
    );

    const next =
      decision === "approve"
        ? approve(stored, actorId, note)
        : reject(stored, actorId, note);
    await saveApprovalRequestTx(tx, orgId, next);

    const cs = currentState(next);
    // M12: Release exclusion-constraint slot on rejection.
    if (cs.status === "rejected") {
      await tx
        .update(leaveRequests)
        .set({ isActive: false })
        .where(
          and(eq(leaveRequests.id, lr.id), eq(leaveRequests.orgId, orgId)),
        );
    }

    await recordAudit(
      {
        orgId,
        userId: actorId,
        action: `hrm.wfh.${decision}`,
        entity: "leave_request",
        entityId: lr.id,
        metadata: { status: cs.status, mode: lr.type },
      },
      tx,
    );

    return { status: cs.status, requestId: lr.id };
  });
}
