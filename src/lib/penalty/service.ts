/**
 * Poin penalti karyawan (SPEC #25, HRM P1).
 *
 * Kontrak: orgId-first, admin+ untuk mencatat, member hanya membaca miliknya
 * sendiri (lewat tautan employees.userId), audit tiap pencatatan.
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  employeePenalties,
  employees,
  type EmployeePenalty,
  type PenaltySeverity,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { sendWaNotify } from "@/lib/whatsapp/hr-notify";
import {
  PenaltyValidationError,
  assertPenaltyNote,
  assertPenaltyPoints,
  assertPenaltyReason,
  assertPenaltySeverity,
} from "./validate";

export interface IssuePenaltyInput {
  employeeId: string;
  severity: string;
  points: number;
  reason: string;
  note?: string;
}

/** Batas baca daftar penalti (probe +1 pemotongan di halaman). */
export const PENALTY_LIST_LIMIT = 200;

export async function issuePenalty(
  userId: string,
  orgId: string,
  input: IssuePenaltyInput,
): Promise<EmployeePenalty> {
  await requireOrgRole(userId, orgId, "admin");
  const employeeId = input.employeeId.trim();
  if (!employeeId) throw new PenaltyValidationError("Pilih karyawan.");
  const severity: PenaltySeverity = assertPenaltySeverity(input.severity);
  assertPenaltyPoints(input.points);
  const reason = assertPenaltyReason(input.reason);
  const note = assertPenaltyNote(input.note ?? "");

  const row = await db.transaction(async (tx) => {
    const [employee] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.id, employeeId), eq(employees.orgId, orgId)))
      .limit(1);
    if (!employee) throw new NotFoundError("Karyawan tidak ditemukan.");

    const [inserted] = await tx
      .insert(employeePenalties)
      .values({
        orgId,
        employeeId: employee.id,
        severity,
        points: input.points,
        reason,
        note,
        issuedBy: userId,
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "penalty.issue",
        entity: "employee_penalty",
        entityId: inserted.id,
        metadata: {
          employeeId: employee.id,
          severity,
          points: input.points,
        },
      },
      tx,
    );
    return inserted;
  });

  // Best-effort setelah penalti tercatat (issue #21): notifikasi WA tidak
  // boleh menggagalkan pencatatan yang sudah sukses.
  try {
    await sendWaNotify(userId, orgId, {
      kind: "penalty_issued",
      employeeId: row.employeeId,
      severity,
      points: input.points,
      reason,
    });
  } catch (err) {
    console.warn("[penalty] notifikasi WA penalti gagal:", err);
  }
  return row;
}

export interface PenaltyRow {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  severity: PenaltySeverity;
  points: number;
  reason: string;
  note: string | null;
  issuedAt: Date;
}

/**
 * Admin+ melihat seluruh org; member hanya miliknya sendiri (karyawan yang
 * tertaut ke user-nya). Tanpa tautan = daftar kosong, bukan error.
 */
export async function listPenalties(
  userId: string,
  orgId: string,
): Promise<{
  rows: PenaltyRow[];
  totalPoints: number;
  scope: "all" | "own";
  truncated: boolean;
}> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const ownOnly = role === "member";

  const conds = [eq(employeePenalties.orgId, orgId)];
  if (ownOnly) conds.push(eq(employees.userId, userId));

  // Probe +1 (pola karyawan): tepat 200 = lengkap, bukan terpotong.
  const probe = await db
    .select({
      penalty: employeePenalties,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
    })
    .from(employeePenalties)
    .innerJoin(employees, eq(employees.id, employeePenalties.employeeId))
    .where(and(...conds))
    .orderBy(desc(employeePenalties.issuedAt))
    .limit(PENALTY_LIST_LIMIT + 1);
  const truncated = probe.length > PENALTY_LIST_LIMIT;
  const rows: PenaltyRow[] = probe.slice(0, PENALTY_LIST_LIMIT).map((r) => ({
    id: r.penalty.id,
    employeeId: r.penalty.employeeId,
    employeeName: r.employeeName,
    employeeNo: r.employeeNo,
    severity: r.penalty.severity,
    points: r.penalty.points,
    reason: r.penalty.reason,
    note: r.penalty.note,
    issuedAt: r.penalty.issuedAt,
  }));
  return {
    rows,
    totalPoints: rows.reduce((sum, r) => sum + r.points, 0),
    scope: ownOnly ? "own" : "all",
    truncated,
  };
}
