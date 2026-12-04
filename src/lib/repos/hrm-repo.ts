import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  branches,
  departments,
  employees,
  orgMemberships,
  positions,
} from "@/db/schema";
import {
  NotFoundError,
  assertInternalId,
  requireOrgRole,
  type DbExecutor,
} from "@/lib/org-scope";
import { pgErrorParts } from "@/lib/db-errors";
import { ValidationError } from "@/lib/safe-redirect-error";
import { assertSafeAmount } from "@/lib/money";
import { isValidPhone } from "@/lib/whatsapp/notify";
import { recordAudit } from "@/lib/repos/audit-repo";

// Wave 1 compat re-exports for dashboard/laporan/kpi-aggregates; Wave 2 removes these.
export {
  listAttendances,
  countPresentToday,
  type Attendance,
} from "@/lib/attendance/service";

export type Employee = typeof employees.$inferSelect;

/** Target karyawan tidak ditemukan di org ini -> NotFoundError. */
async function requireEmployee(
  orgId: string,
  employeeId: string,
  exec: DbExecutor = db,
): Promise<Employee> {
  const [employee] = await exec
    .select()
    .from(employees)
    .where(and(eq(employees.id, employeeId), eq(employees.orgId, orgId)))
    .limit(1);
  if (!employee) {
    throw new NotFoundError("Karyawan tidak ditemukan.");
  }
  return employee;
}

/**
 * Unit organisasi (cabang/departemen/posisi) wajib milik org yang sama —
 * id lintas-org ditolak sebelum insert/update agar karyawan tidak bisa
 * ditempel ke unit org lain.
 */
async function requireOrgUnit(
  orgId: string,
  unit: "branch" | "department" | "position",
  id: string,
  exec: DbExecutor = db,
): Promise<void> {
  const table =
    unit === "branch"
      ? branches
      : unit === "department"
        ? departments
        : positions;
  const label =
    unit === "branch"
      ? "Cabang"
      : unit === "department"
        ? "Departemen"
        : "Posisi";
  const [row] = await exec
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.id, id), eq(table.orgId, orgId)))
    .limit(1);
  if (!row) {
    throw new NotFoundError(`${label} tidak ditemukan.`);
  }
}

async function requireEmployeeUnits(
  orgId: string,
  input: {
    branchId?: string | null;
    departmentId?: string | null;
    positionId?: string | null;
  },
  exec: DbExecutor = db,
): Promise<void> {
  if (input.branchId) await requireOrgUnit(orgId, "branch", input.branchId, exec);
  if (input.departmentId)
    await requireOrgUnit(orgId, "department", input.departmentId, exec);
  if (input.positionId)
    await requireOrgUnit(orgId, "position", input.positionId, exec);
}

// ---------------- Employees ----------------

export interface EmployeeInput {
  branchId?: string | null;
  departmentId?: string | null;
  positionId?: string | null;
  employeeNo: string;
  name: string;
  status?: "active" | "resigned" | "suspended";
  taxStatus?: "TK0" | "TK1" | "TK2" | "TK3" | "KI0" | "KI1" | "KI2" | "KI3";
  baseSalary: number;
  /** "YYYY-MM-DD"; dipakai prorasi THR. Null = anggap 12 bulan. */
  hireDate?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  /**
   * Link ke akun user org (internal UUID): pemiliknya bisa melihat slip
   * gaji karyawan ini. Null = lepas tautan; undefined (update) = biarkan.
   */
  linkedUserId?: string | null;
  /** Nomor WhatsApp; "" / spasi = kosong (null). Wajib valid bila diisi. */
  phone?: string | null;
  /** Opt-in notifikasi WA HR (issue #21). */
  waNotifyOptIn?: boolean;
}

/**
 * Nomor WA dari input: undefined = tidak diubah, "" / spasi = null, selain
 * itu wajib valid. Disimpan apa adanya setelah trim — dinormalisasi ke
 * format 62... hanya saat kirim (src/lib/whatsapp/notify.ts).
 */
function cleanPhoneInput(
  phone: string | null | undefined,
): string | null | undefined {
  if (phone === undefined) return undefined;
  const trimmed = phone?.trim() ?? "";
  if (!trimmed) return null;
  if (!isValidPhone(trimmed)) {
    throw new ValidationError("Nomor WhatsApp tidak valid.");
  }
  return trimmed;
}

/** Batas baca default daftar karyawan; halaman memakai +1 untuk probe. */
export const EMPLOYEE_LIST_DEFAULT_LIMIT = 500;

export async function listEmployees(
  orgId: string,
  opts?: { limit?: number },
): Promise<Employee[]> {
  // Default cap: halaman karyawan me-render seluruh tabel tanpa ini.
  const limit = Math.min(
    Math.max(opts?.limit ?? EMPLOYEE_LIST_DEFAULT_LIMIT, 1),
    5000,
  );
  return db
    .select()
    .from(employees)
    .where(eq(employees.orgId, orgId))
    .orderBy(employees.employeeNo)
    .limit(limit);
}

export interface EmployeeStats {
  total: number;
  active: number;
  /** Resigned or suspended. */
  inactive: number;
}

/**
 * Employee count for the whole org, ONE aggregate query with NO cap: the
 * stats card derived from listEmployees (cap 500) is wrong once there are
 * > 500 employees.
 */
export async function getEmployeeStats(orgId: string): Promise<EmployeeStats> {
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${employees.status} = 'active')::int`,
    })
    .from(employees)
    .where(eq(employees.orgId, orgId));
  const total = row?.total ?? 0;
  const active = row?.active ?? 0;
  return { total, active, inactive: total - active };
}

export interface PayrollStaffRow {
  id: string;
  name: string;
  taxStatus: Employee["taxStatus"];
  baseSalary: number;
  hireDate: string | null;
  status: Employee["status"];
}

/**
 * Seluruh karyawan org, TANPA cap (cubic pr10 hrm:184): satu-satunya sumber
 * untuk run + preview payroll — preview memakai listEmployees (cap 500)
 * melaporkan total kurang saat org > 500, sementara run membayar semua.
 * Kolom minimal (agregasi saja, tak pernah di-render per-baris).
 */
export async function listEmployeesForPayroll(
  orgId: string,
): Promise<PayrollStaffRow[]> {
  return db
    .select({
      id: employees.id,
      name: employees.name,
      taxStatus: employees.taxStatus,
      baseSalary: employees.baseSalary,
      hireDate: employees.hireDate,
      status: employees.status,
    })
    .from(employees)
    .where(eq(employees.orgId, orgId))
    .orderBy(employees.employeeNo);
}

/**
 * userId yang sudah tertaut ke karyawan (untuk filter dropdown linking —
 * cubic pr10 r2:2232): memilih user tertaut pasti gagal validasi, jadi
 * jangan tawarkan.
 */
export async function listLinkedUserIds(orgId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: employees.userId })
    .from(employees)
    .where(and(eq(employees.orgId, orgId), isNotNull(employees.userId)));
  return rows.flatMap((r) => (r.userId ? [r.userId] : []));
}

export async function getEmployee(
  orgId: string,
  id: string,
  exec: DbExecutor = db,
): Promise<Employee | null> {
  const [row] = await exec
    .select()
    .from(employees)
    .where(and(eq(employees.id, id), eq(employees.orgId, orgId)))
    .limit(1);
  return row ?? null;
}

/** Resolved employee row from the session user in an org (null if unlinked). */
export async function getEmployeeByUser(
  orgId: string,
  userId: string,
  exec: DbExecutor = db,
): Promise<Employee | null> {
  const [row] = await exec
    .select()
    .from(employees)
    .where(and(eq(employees.orgId, orgId), eq(employees.userId, userId)))
    .limit(1);
  return row ?? null;
}

/**
 * Link karyawan<->user didukung penuh (cubic pr10 payslip:73): target
 * wajib member org ini (UUID internal) dan belum tertaut ke karyawan
 * lain di org yang sama. exceptEmployeeId untuk update milik sendiri.
 */
async function requireLinkableUser(
  orgId: string,
  linkedUserId: string,
  exceptEmployeeId?: string,
  exec: DbExecutor = db,
): Promise<void> {
  assertInternalId("userId", linkedUserId);
  const [membership] = await exec
    .select({ userId: orgMemberships.userId })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.userId, linkedUserId),
      ),
    )
    .limit(1);
  if (!membership) {
    // User-actionable: pilih member aktif (cubic pr10 r3:9069) — typed
    // agar safeRedirectError menampilkannya, bukan fallback generik.
    throw new ValidationError("User tidak terdaftar di organisasi ini.");
  }
  const conds = [
    eq(employees.orgId, orgId),
    eq(employees.userId, linkedUserId),
  ];
  if (exceptEmployeeId) conds.push(ne(employees.id, exceptEmployeeId));
  const [taken] = await exec
    .select({ id: employees.id })
    .from(employees)
    .where(and(...conds))
    .limit(1);
  if (taken) {
    throw new ValidationError("User sudah tertaut ke karyawan lain.");
  }
}

/**
 * Map a concurrent link race to a friendly ValidationError: when two
 * pre-checks pass together, the employees_org_user_unique unique index
 * speaks last. Reads through drizzle's cause wrapper, where the
 * constraint name lives (it is absent from the outer error message).
 * Anything else is rethrown unchanged. Exported so the branch mapping
 * is covered by deterministic tests.
 */
export function throwIfLinkRace(error: unknown): never {
  const { code, constraint } = pgErrorParts(error);
  if (code === "23505" && constraint === "employees_org_user_unique") {
    throw new ValidationError("User sudah tertaut ke karyawan lain.");
  }
  throw error;
}

export async function createEmployee(
  userId: string,
  orgId: string,
  input: EmployeeInput,
): Promise<Employee> {
  return db.transaction(async (tx) => {
    await requireOrgRole(userId, orgId, "admin", tx);
    assertSafeAmount(input.baseSalary, "Gaji pokok");
    const phone = cleanPhoneInput(input.phone) ?? null;
    await requireEmployeeUnits(orgId, input, tx);
    // Eksplisit != null (cubic pr10 r2:2261): "" bukan tautan valid dan
    // tidak boleh diam-diam menjadi NULL (unlink).
    if (input.linkedUserId != null) {
      await requireLinkableUser(orgId, input.linkedUserId, undefined, tx);
    }
    let row: Employee;
    try {
      const [created] = await tx
        .insert(employees)
        .values({
          orgId,
          userId: input.linkedUserId ?? null,
          branchId: input.branchId ?? null,
          departmentId: input.departmentId ?? null,
          positionId: input.positionId ?? null,
          employeeNo: input.employeeNo,
          name: input.name,
          status: input.status ?? "active",
          taxStatus: input.taxStatus ?? "TK0",
          baseSalary: input.baseSalary,
          hireDate: input.hireDate ?? null,
          bankName: input.bankName ?? null,
          bankAccount: input.bankAccount ?? null,
          phone,
          waNotifyOptIn: input.waNotifyOptIn ?? false,
        })
        .returning();
      row = created;
    } catch (error) {
      throwIfLinkRace(error);
    }
    await recordAudit(
      {
        orgId,
        userId,
        action: "hrm.employee.create",
        entity: "employee",
        entityId: row.id,
        // Metadata audit member-readable: tanpa gaji/rekening.
        metadata: { employeeNo: row.employeeNo },
      },
      tx,
    );
    return row;
  });
}

export async function updateEmployee(
  userId: string,
  orgId: string,
  id: string,
  input: Partial<EmployeeInput>,
): Promise<Employee> {
  return db.transaction(async (tx) => {
    await requireOrgRole(userId, orgId, "admin", tx);
    if (input.baseSalary !== undefined) {
      assertSafeAmount(input.baseSalary, "Gaji pokok");
    }
    const { linkedUserId, ...restInput } = input;
    const rest =
      restInput.phone !== undefined
        ? { ...restInput, phone: cleanPhoneInput(restInput.phone) }
        : restInput;
    // Nilai yang SAMA dengan tautan existing dilewati tanpa validasi
    // (cubic pr10 r2:2200): user yang keluar org tak boleh membuat update
    // lain gagal — tautan basi dipertahankan sampai admin menggantinya.
    const current = await requireEmployee(orgId, id, tx);
    await requireEmployeeUnits(orgId, input, tx);
    // linkedUserId bukan nama kolom (kolomnya userId): validasi + petakan
    // eksplisit; undefined = biarkan tautan, null = lepas tautan.
    if (linkedUserId != null && linkedUserId !== current.userId) {
      await requireLinkableUser(orgId, linkedUserId, id, tx);
    }
    let row: Employee;
    try {
      const [updated] = await tx
        .update(employees)
        .set(
          linkedUserId === undefined ? rest : { ...rest, userId: linkedUserId },
        )
        .where(and(eq(employees.id, id), eq(employees.orgId, orgId)))
        .returning();
      if (!updated) throw new NotFoundError("Karyawan tidak ditemukan.");
      row = updated;
    } catch (error) {
      throwIfLinkRace(error);
    }
    // Metadata audit member-readable: input mentah bisa memuat gaji pokok,
    // rekening, dan nomor WA — selalu strip field sensitif sebelum dicatat.
    // (waNotifyOptIn tetap dicatat: jejak siapa mengubah opt-in kapan.)
    const metadata = { ...input } as Record<string, unknown>;
    delete metadata.baseSalary;
    delete metadata.bankName;
    delete metadata.bankAccount;
    delete metadata.phone;
    await recordAudit(
      {
        orgId,
        userId,
        action: "hrm.employee.update",
        entity: "employee",
        entityId: id,
        metadata,
      },
      tx,
    );
    return row;
  });
}
