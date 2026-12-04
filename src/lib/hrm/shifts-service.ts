import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { branches, employeeShifts, employees, shifts } from "@/db/schema";
import {
  assertInternalId,
  hasRole,
  NotFoundError,
  requireOrgRole,
} from "@/lib/org-scope";
import { ValidationError } from "@/lib/safe-redirect-error";
import { pgErrorParts } from "@/lib/db-errors";
import { recordAudit } from "@/lib/repos/audit-repo";
import { createShift, listShifts, type Shift } from "@/lib/repos/hrm-repo";
import { isUuid } from "@/app/api/_lib/guards";

// ---- Pure validation interfaces ----

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateShiftTime(hhmm: string): string {
  const trimmed = hhmm.trim();
  if (!HHMM_RE.test(trimmed)) {
    throw new ValidationError("Jam shift harus berformat HH:MM (00:00–23:59).");
  }
  return trimmed;
}

export function validateShiftWindow(
  startTime: string,
  endTime: string,
): { startTime: string; endTime: string } {
  const start = validateShiftTime(startTime);
  const end = validateShiftTime(endTime);
  if (start === end) {
    throw new ValidationError(
      "Jam mulai dan jam selesai shift tidak boleh sama.",
    );
  }
  return { startTime: start, endTime: end };
}

export function validateShiftName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new ValidationError("Nama shift wajib diisi.");
  }
  if (trimmed.length > 100) {
    throw new ValidationError("Nama shift maksimal 100 karakter.");
  }
  return trimmed;
}

export function validateIsoDate(value: string): string {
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

// ---- DB-backed interfaces ----

export interface ShiftAssignmentRow {
  id: string;
  orgId: string;
  employeeId: string;
  employeeName: string;
  employeeNo: string;
  shiftId: string;
  shiftName: string;
  startTime: string;
  endTime: string;
  branchId: string | null;
  branchName: string | null;
  effectiveDate: string;
  createdAt: Date;
}

export async function listOrgShifts(
  userId: string,
  orgId: string,
): Promise<Shift[]> {
  await requireOrgRole(userId, orgId, "member");
  return listShifts(orgId);
}

export async function createValidatedShift(
  actorId: string,
  orgId: string,
  input: { name: string; startTime: string; endTime: string },
): Promise<Shift> {
  const name = validateShiftName(input.name);
  const { startTime, endTime } = validateShiftWindow(
    input.startTime,
    input.endTime,
  );
  return createShift(actorId, orgId, { name, startTime, endTime });
}

export async function listShiftAssignments(
  userId: string,
  orgId: string,
  opts?: { employeeId?: string; limit?: number },
): Promise<ShiftAssignmentRow[]> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const isAdmin = hasRole(role, "admin");
  const limit = Math.min(Math.max(opts?.limit ?? 500, 1), 2000);

  let targetEmployeeId = opts?.employeeId;
  if (targetEmployeeId && !isUuid(targetEmployeeId)) {
    throw new ValidationError("ID karyawan tidak valid.");
  }
  if (!isAdmin) {
    const [own] = await db
      .select({ id: employees.id })
      .from(employees)
      .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
      .limit(1);
    if (!own) return [];
    targetEmployeeId = own.id;
  }

  const conds = [eq(employeeShifts.orgId, orgId)];
  if (targetEmployeeId) {
    conds.push(eq(employeeShifts.employeeId, targetEmployeeId));
  }

  const rows = await db
    .select({
      id: employeeShifts.id,
      orgId: employeeShifts.orgId,
      employeeId: employeeShifts.employeeId,
      employeeName: employees.name,
      employeeNo: employees.employeeNo,
      shiftId: employeeShifts.shiftId,
      shiftName: shifts.name,
      startTime: shifts.startTime,
      endTime: shifts.endTime,
      branchId: employeeShifts.branchId,
      branchName: branches.name,
      effectiveDate: employeeShifts.effectiveDate,
      createdAt: employeeShifts.createdAt,
    })
    .from(employeeShifts)
    .innerJoin(
      employees,
      and(
        eq(employees.id, employeeShifts.employeeId),
        eq(employees.orgId, orgId),
      ),
    )
    .innerJoin(
      shifts,
      and(eq(shifts.id, employeeShifts.shiftId), eq(shifts.orgId, orgId)),
    )
    .leftJoin(
      branches,
      and(eq(branches.id, employeeShifts.branchId), eq(branches.orgId, orgId)),
    )
    .where(and(...conds))
    .orderBy(desc(employeeShifts.effectiveDate), desc(employeeShifts.createdAt))
    .limit(limit);

  return rows;
}

export async function assignShift(
  actorId: string,
  orgId: string,
  input: {
    employeeId: string;
    shiftId: string;
    branchId?: string | null;
    effectiveDate: string;
  },
) {
  await requireOrgRole(actorId, orgId, "admin");
  assertInternalId("orgId", orgId);
  if (!isUuid(input.employeeId)) {
    throw new ValidationError("ID karyawan tidak valid.");
  }
  if (!isUuid(input.shiftId)) {
    throw new ValidationError("ID shift tidak valid.");
  }
  const branchId = input.branchId?.trim() || null;
  if (branchId && !isUuid(branchId)) {
    throw new ValidationError("ID cabang tidak valid.");
  }
  const effectiveDate = validateIsoDate(input.effectiveDate);

  const [emp] = await db
    .select({ id: employees.id })
    .from(employees)
    .where(and(eq(employees.id, input.employeeId), eq(employees.orgId, orgId)))
    .limit(1);
  if (!emp) {
    throw new NotFoundError("Karyawan tidak ditemukan di organisasi ini.");
  }

  const [shift] = await db
    .select({ id: shifts.id })
    .from(shifts)
    .where(and(eq(shifts.id, input.shiftId), eq(shifts.orgId, orgId)))
    .limit(1);
  if (!shift) {
    throw new NotFoundError("Shift tidak ditemukan di organisasi ini.");
  }

  if (branchId) {
    const [branch] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.orgId, orgId)))
      .limit(1);
    if (!branch) {
      throw new NotFoundError("Cabang tidak ditemukan di organisasi ini.");
    }
  }

  let row;
  try {
    const [inserted] = await db
      .insert(employeeShifts)
      .values({
        orgId,
        employeeId: input.employeeId,
        shiftId: input.shiftId,
        branchId,
        effectiveDate,
      })
      .returning();
    row = inserted;
  } catch (error) {
    const { code, constraint } = pgErrorParts(error);
    if (
      code === "23505" &&
      constraint === "employee_shifts_org_emp_date_unique"
    ) {
      throw new ValidationError(
        "Karyawan ini sudah memiliki jadwal shift pada tanggal efektif tersebut. Ubah atau hapus jadwal yang ada.",
      );
    }
    throw error;
  }

  await recordAudit({
    orgId,
    userId: actorId,
    action: "hrm.shift.assign",
    entity: "employee_shift",
    entityId: row.id,
    metadata: {
      employeeId: input.employeeId,
      shiftId: input.shiftId,
      branchId,
      effectiveDate,
    },
  });

  return row;
}

/**
 * M29: Edit an existing shift assignment (shift, branch, or effective date).
 */
export async function updateShiftAssignment(
  actorId: string,
  orgId: string,
  assignmentId: string,
  input: {
    shiftId: string;
    branchId?: string | null;
    effectiveDate: string;
  },
) {
  await requireOrgRole(actorId, orgId, "admin");
  assertInternalId("orgId", orgId);
  if (!isUuid(assignmentId)) {
    throw new ValidationError("ID penugasan shift tidak valid.");
  }
  if (!isUuid(input.shiftId)) {
    throw new ValidationError("ID shift tidak valid.");
  }
  const branchId = input.branchId?.trim() || null;
  if (branchId && !isUuid(branchId)) {
    throw new ValidationError("ID cabang tidak valid.");
  }
  const effectiveDate = validateIsoDate(input.effectiveDate);

  const [existing] = await db
    .select({ id: employeeShifts.id, employeeId: employeeShifts.employeeId })
    .from(employeeShifts)
    .where(
      and(eq(employeeShifts.id, assignmentId), eq(employeeShifts.orgId, orgId)),
    )
    .limit(1);
  if (!existing) {
    throw new NotFoundError("Penugasan shift tidak ditemukan.");
  }

  const [shift] = await db
    .select({ id: shifts.id })
    .from(shifts)
    .where(and(eq(shifts.id, input.shiftId), eq(shifts.orgId, orgId)))
    .limit(1);
  if (!shift) {
    throw new NotFoundError("Shift tidak ditemukan di organisasi ini.");
  }

  if (branchId) {
    const [branch] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.orgId, orgId)))
      .limit(1);
    if (!branch) {
      throw new NotFoundError("Cabang tidak ditemukan di organisasi ini.");
    }
  }

  let updated;
  try {
    const [row] = await db
      .update(employeeShifts)
      .set({
        shiftId: input.shiftId,
        branchId,
        effectiveDate,
      })
      .where(
        and(
          eq(employeeShifts.id, assignmentId),
          eq(employeeShifts.orgId, orgId),
        ),
      )
      .returning();
    updated = row;
  } catch (error) {
    const { code, constraint } = pgErrorParts(error);
    if (
      code === "23505" &&
      constraint === "employee_shifts_org_emp_date_unique"
    ) {
      throw new ValidationError(
        "Karyawan ini sudah memiliki jadwal shift lain pada tanggal efektif tersebut.",
      );
    }
    throw error;
  }

  if (!updated) {
    throw new NotFoundError("Penugasan shift tidak ditemukan.");
  }

  await recordAudit({
    orgId,
    userId: actorId,
    action: "hrm.shift.assign.update",
    entity: "employee_shift",
    entityId: updated.id,
    metadata: {
      employeeId: existing.employeeId,
      shiftId: input.shiftId,
      branchId,
      effectiveDate,
    },
  });

  return updated;
}

/**
 * M29: Delete an existing shift assignment.
 */
export async function deleteShiftAssignment(
  actorId: string,
  orgId: string,
  assignmentId: string,
) {
  await requireOrgRole(actorId, orgId, "admin");
  assertInternalId("orgId", orgId);
  if (!isUuid(assignmentId)) {
    throw new ValidationError("ID penugasan shift tidak valid.");
  }

  const [deleted] = await db
    .delete(employeeShifts)
    .where(
      and(eq(employeeShifts.id, assignmentId), eq(employeeShifts.orgId, orgId)),
    )
    .returning();
  if (!deleted) {
    throw new NotFoundError("Penugasan shift tidak ditemukan.");
  }

  await recordAudit({
    orgId,
    userId: actorId,
    action: "hrm.shift.assign.delete",
    entity: "employee_shift",
    entityId: deleted.id,
    metadata: {
      employeeId: deleted.employeeId,
      effectiveDate: deleted.effectiveDate,
    },
  });

  return deleted;
}
