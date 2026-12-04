/**
 * Attendance service: the only DB-facing layer for presensi. Resolves the
 * caller's membership + employee + branch context, asks the pure rules engine
 * for the verdict, then persists to `attendances` + audit log in one tx.
 */
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { attendances, officeWifi, shifts } from "@/db/schema";
import { requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { getEmployeeByUser } from "@/lib/repos/hrm-repo";
import { sendWaNotify } from "@/lib/whatsapp/hr-notify";
import {
  evaluateCheckIn,
  computeOvertimeMinutes,
  jakartaDateISO,
  type CheckInResult,
  type LatLng,
} from "./rules";

export type Attendance = typeof attendances.$inferSelect;

export class AttendanceError extends Error {
  constructor(
    code:
      | "NO_EMPLOYEE"
      | "NO_SHIFT"
      | "NOT_ALLOWED"
      | "ALREADY_CHECKED_IN"
      | "NO_OPEN_ATTENDANCE",
    message: string,
  ) {
    super(message);
    this.name = "AttendanceError";
    this.code = code;
  }
  code!: string;
}

async function getOrgShift(orgId: string) {
  const [shift] = await db
    .select()
    .from(shifts)
    .where(eq(shifts.orgId, orgId))
    .limit(1);
  return shift ?? null;
}

async function getAllowedSsids(orgId: string, branchId: string | null) {
  const rows = await db
    .select({ ssid: officeWifi.ssid })
    .from(officeWifi)
    .where(
      branchId
        ? and(eq(officeWifi.orgId, orgId), eq(officeWifi.branchId, branchId))
        : eq(officeWifi.orgId, orgId),
    );
  return rows.map((r) => r.ssid);
}

async function getOfficePoint(branchId: string | null): Promise<LatLng | null> {
  // Office coordinates come from the branch row when present. Branches have
  // no lat/lon columns; for now the office point is null so GPS is skipped
  // and Wi-Fi decides. ponytail: add branch.lat/lon columns when GPS-first
  // branches are needed; upgrade path is a nullable column + this lookup.
  void branchId;
  return null;
}

export interface CheckInParams {
  orgId: string;
  userId: string;
  now?: Date;
  gps?: LatLng | null;
  ssid?: string | null;
  wfh?: boolean;
}

/**
 * Check-in for today (WIB). Enforces member role, resolves employee + shift
 * context, then locks/reads and upserts today's attendance + audit in one tx.
 */
export async function checkIn(
  params: CheckInParams,
): Promise<{ attendanceId: string; result: CheckInResult }> {
  await requireOrgRole(params.userId, params.orgId, "member");
  const employee = await getEmployeeByUser(params.orgId, params.userId);
  if (!employee) {
    throw new AttendanceError(
      "NO_EMPLOYEE",
      "Anda tidak terdaftar sebagai karyawan di organisasi ini.",
    );
  }
  const [shift, allowedSsids, office] = await Promise.all([
    getOrgShift(params.orgId),
    getAllowedSsids(params.orgId, employee.branchId),
    getOfficePoint(employee.branchId),
  ]);
  if (!shift) {
    throw new AttendanceError(
      "NO_SHIFT",
      "Shift belum dikonfigurasi untuk organisasi ini.",
    );
  }

  const now = params.now ?? new Date();
  const dateISO = jakartaDateISO(now);

  const { row, verdict } = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: attendances.id,
        checkInAt: attendances.checkInAt,
        status: attendances.status,
      })
      .from(attendances)
      .where(
        and(
          eq(attendances.orgId, params.orgId),
          eq(attendances.employeeId, employee.id),
          eq(attendances.date, dateISO),
        ),
      )
      .limit(1);
    if (existing?.checkInAt) {
      throw new AttendanceError(
        "ALREADY_CHECKED_IN",
        "Anda sudah melakukan presensi masuk hari ini.",
      );
    }

    const verdict = evaluateCheckIn({
      now,
      shift,
      office,
      gps: params.gps ?? null,
      ssid: params.ssid ?? null,
      allowedSsids,
      wfh: params.wfh ?? existing?.status === "wfh",
      holidayDates: [],
    });
    if (!verdict.ok) {
      throw new AttendanceError("NOT_ALLOWED", verdict.reason);
    }

    const [saved] = existing
      ? await tx
          .update(attendances)
          .set({
            checkInAt: now,
            method: verdict.method,
            status: verdict.status,
          })
          .where(
            and(
              eq(attendances.id, existing.id),
              eq(attendances.orgId, params.orgId),
            ),
          )
          .returning()
      : await tx
          .insert(attendances)
          .values({
            orgId: params.orgId,
            employeeId: employee.id,
            date: dateISO,
            checkInAt: now,
            method: verdict.method,
            status: verdict.status,
          })
          .returning();

    await recordAudit(
      {
        orgId: params.orgId,
        userId: params.userId,
        action: "attendance.check_in",
        entity: "attendance",
        entityId: saved.id,
        metadata: { method: verdict.method, status: verdict.status },
      },
      tx,
    );

    return { row: saved, verdict };
  });

  // Best-effort setelah presensi tercatat (issue #21): notifikasi WA tidak
  // boleh menggagalkan check-in yang sudah sukses.
  if (verdict.status === "late") {
    try {
      await sendWaNotify(params.userId, params.orgId, {
        kind: "attendance_late",
        employeeId: employee.id,
        date: dateISO,
        checkInAt: now,
      });
    } catch (err) {
      console.warn("[attendance] notifikasi WA terlambat gagal:", err);
    }
  }

  return { attendanceId: row.id, result: verdict };
}

/**
 * Check-out for today: requires an open check-in, computes overtime from
 * the shift end (threshold-aware), and updates + records audit in one tx.
 */
export async function checkOut(params: {
  orgId: string;
  userId: string;
  now?: Date;
}): Promise<{ attendanceId: string; overtimeMinutes: number }> {
  await requireOrgRole(params.userId, params.orgId, "member");
  const employee = await getEmployeeByUser(params.orgId, params.userId);
  if (!employee) {
    throw new AttendanceError(
      "NO_EMPLOYEE",
      "Anda tidak terdaftar sebagai karyawan di organisasi ini.",
    );
  }
  const shift = await getOrgShift(params.orgId);
  if (!shift) {
    throw new AttendanceError(
      "NO_SHIFT",
      "Shift belum dikonfigurasi untuk organisasi ini.",
    );
  }

  const now = params.now ?? new Date();
  const dateISO = jakartaDateISO(now);

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: attendances.id, checkInAt: attendances.checkInAt })
      .from(attendances)
      .where(
        and(
          eq(attendances.orgId, params.orgId),
          eq(attendances.employeeId, employee.id),
          eq(attendances.date, dateISO),
        ),
      )
      .limit(1);
    if (!row?.checkInAt) {
      throw new AttendanceError(
        "NO_OPEN_ATTENDANCE",
        "Presensi masuk belum ada; presensi keluar ditolak.",
      );
    }

    const overtimeMinutes = computeOvertimeMinutes(now, shift.endTime) ?? 0;
    await tx
      .update(attendances)
      .set({ checkOutAt: now, overtimeMinutes })
      .where(
        and(eq(attendances.id, row.id), eq(attendances.orgId, params.orgId)),
      );
    await recordAudit(
      {
        orgId: params.orgId,
        userId: params.userId,
        action: "attendance.check_out",
        entity: "attendance",
        entityId: row.id,
        metadata: { overtimeMinutes },
      },
      tx,
    );
    return { attendanceId: row.id, overtimeMinutes };
  });
}

/** Rentang presensi dibatasi supaya year-wide query tidak menumpuk row. */
const MAX_ATTENDANCE_RANGE_DAYS = 62;
const MAX_ATTENDANCE_ROWS = 5000;

export async function listAttendances(
  orgId: string,
  range: { from: string; to: string; employeeId?: string },
): Promise<Attendance[]> {
  const spanMs =
    new Date(`${range.to}T00:00:00Z`).getTime() -
    new Date(`${range.from}T00:00:00Z`).getTime();
  const spanDays = Math.round(spanMs / 86_400_000) + 1;
  if (!Number.isFinite(spanDays) || spanDays < 1) {
    throw new Error("Rentang tanggal presensi tidak valid.");
  }
  if (spanDays > MAX_ATTENDANCE_RANGE_DAYS) {
    throw new Error(
      `Rentang presensi maksimal ${MAX_ATTENDANCE_RANGE_DAYS} hari.`,
    );
  }
  const conds = [
    eq(attendances.orgId, orgId),
    gte(attendances.date, range.from),
    lte(attendances.date, range.to),
  ];
  if (range.employeeId) {
    conds.push(eq(attendances.employeeId, range.employeeId));
  }
  return db
    .select()
    .from(attendances)
    .where(and(...conds))
    .orderBy(asc(attendances.date), asc(attendances.employeeId))
    .limit(MAX_ATTENDANCE_ROWS);
}

/** Attendance statuses counted as present: on time, late, or WFH. */
const PRESENT_STATUSES = ["ontime", "late", "wfh"] as const;

/**
 * Number of employees present on one date ("YYYY-MM-DD"), an aggregate query
 * with NO cap: the attendance list is limited to MAX_ATTENDANCE_ROWS, so
 * counting from that list is wrong once the daily rows exceed the limit.
 */
export async function countPresentToday(
  orgId: string,
  today: string,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(attendances)
    .where(
      and(
        eq(attendances.orgId, orgId),
        eq(attendances.date, today),
        inArray(attendances.status, [...PRESENT_STATUSES]),
      ),
    );
  return row?.n ?? 0;
}
