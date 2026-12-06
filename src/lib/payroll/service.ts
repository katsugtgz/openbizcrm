/**
 * Payroll service: org-scoped DB layer for payroll runs, payslips, and
 * bank-transfer CSV export. Pure math lives in engine.ts; attendance and
 * employee reads go through repos/hrm. Unpaid-leave days come from approved
 * `izin` leave requests (izin tanpa saldo memotong gaji; cuti/sakit tidak).
 */
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  approvalRequests,
  employeeLoans,
  employees,
  leaveRequests,
  payrollRuns,
  payslips,
  type PayrollRun,
} from "@/db/schema";
import { listEmployeesForPayroll } from "@/lib/repos/hrm-repo";
import { pgErrorParts } from "@/lib/db-errors";
import { requireOrgRole, hasRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { currentState } from "@/lib/approval";
import {
  computeNextLoanInstallment,
  listActiveLoanInstallmentsForOrg,
  nextLoanStateAfterInstallment,
  type ActiveLoanInstallmentSummary,
} from "@/lib/hrm/savings-loans-service";
import {
  sendWaNotifyBatch,
  type HrNotifyEvent,
} from "@/lib/whatsapp/hr-notify";
import {
  DEFAULT_WORKING_DAYS,
  computePayslip,
  type PayslipInput,
  type Payslip as PayslipBreakdown,
} from "./engine";

export class PayrollError extends Error {
  constructor(
    public code:
      "DUPLICATE_PERIOD" | "EMPTY_RUN" | "NOT_FOUND" | "INVALID_MONTH",
    message: string,
  ) {
    super(message);
    this.name = "PayrollError";
  }
}

/** "YYYY-MM-DD" .. "YYYY-MM-DD" untuk satu bulan kalender. */
function monthRange(year: number, month: number): { from: string; to: string } {
  const mm = String(month).padStart(2, "0");
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${year}-${mm}-01`, to: `${year}-${mm}-${last}` };
}

/** Hari izin approved pada bulan tsb per karyawan. */
async function unpaidLeaveDaysByEmployee(
  orgId: string,
  year: number,
  month: number,
): Promise<Map<string, number>> {
  const { from, to } = monthRange(year, month);
  const rows = await db
    .select({
      employeeId: leaveRequests.employeeId,
      type: leaveRequests.type,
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
        lte(leaveRequests.startDate, to),
        gte(leaveRequests.endDate, from),
      ),
    );
  const result = new Map<string, number>();
  for (const r of rows) {
    if (r.type !== "izin") continue;
    if (!r.state) {
      console.warn("[payroll] izin tanpa status approval dilewati:", {
        employeeId: r.employeeId,
      });
      continue;
    }
    const cs = currentState(r.state);
    if (cs?.status !== "approved") continue;
    // Overlap [start,end] ∩ bulan, HARI KERJA SAJA Senin–Jumat (cubic
    // pr10 payroll:205): prorateBase berdenominator 21 hari kerja —
    // menghitung Sabtu/Minggu menggelembungkan potongan (18 hari kerja +
    // weekend = 24 hari kalender → clamp → gaji 0!).
    const s = r.startDate > from ? r.startDate : from;
    const e = r.endDate < to ? r.endDate : to;
    let days = 0;
    for (
      let d = new Date(`${s}T00:00:00Z`).getTime();
      d <= new Date(`${e}T00:00:00Z`).getTime();
      d += 86_400_000
    ) {
      const dow = new Date(d).getUTCDay();
      if (dow !== 0 && dow !== 6) days++;
    }
    if (days > 0) {
      result.set(r.employeeId, (result.get(r.employeeId) ?? 0) + days);
    }
  }
  return result;
}

type PayrollStaffRow = Awaited<
  ReturnType<typeof listEmployeesForPayroll>
>[number];

/**
 * Payslip input SHARED by run + preview: real unpaid days (prorata
 * clamp) + real tenure. A preview using static 0/12 lies for approved
 * izin and mid-year hires — this constructor is the single source of
 * truth for both.
 */
function buildPayslipInput(
  emp: PayrollStaffRow,
  unpaidDaysRaw: number,
  year: number,
  month: number,
  loanDeduction = 0,
): PayslipInput {
  // Bulan 22–23 weekday yang semuanya izin melebihi denominator 21:
  // clamp ke batas prorasi (gaji 0 — sebulan penuh absen) supaya satu
  // karyawan tidak menggagalkan run se-organisasi. Kontrak throw
  // prorateBase untuk input liar tetap dipertahankan di engine.
  // (Hari libur nasional belum dikecualikan: repo belum punya
  // kalender libur.)
  const unpaidDays = Math.min(unpaidDaysRaw, DEFAULT_WORKING_DAYS);
  return {
    employeeId: emp.id,
    name: emp.name,
    taxStatus: emp.taxStatus,
    baseSalary: emp.baseSalary,
    unpaidLeaveDays: unpaidDays,
    weekdayOvertimeHours: 0, // ponytail: agregasi jam lembur dari attendances
    restdayOvertimeHours: 0, // saat kolom otomatis tersedia; input manual menyusul.
    monthsWorked: monthsWorkedAt(emp.hireDate, year, month),
    includeThr: month === 12,
    loanDeduction,
  };
}

function groupLoansByEmployee(
  loans: readonly ActiveLoanInstallmentSummary[],
): Map<string, ActiveLoanInstallmentSummary[]> {
  const map = new Map<string, ActiveLoanInstallmentSummary[]>();
  for (const loan of loans) {
    const list = map.get(loan.employeeId);
    if (list) list.push(loan);
    else map.set(loan.employeeId, [loan]);
  }
  return map;
}

function computeEmployeeSlipWithLoans(
  emp: PayrollStaffRow,
  unpaidDaysRaw: number,
  year: number,
  month: number,
  empLoans: readonly ActiveLoanInstallmentSummary[],
): {
  breakdown: PayslipBreakdown;
  deductedLoans: ActiveLoanInstallmentSummary[];
} {
  const baseSlip = computePayslip(
    buildPayslipInput(emp, unpaidDaysRaw, year, month, 0),
  );
  if (empLoans.length === 0 || baseSlip.net <= 0) {
    return { breakdown: baseSlip, deductedLoans: [] };
  }
  let remainingNet = baseSlip.net;
  let loanDeduction = 0;
  const deductedLoans: ActiveLoanInstallmentSummary[] = [];
  for (const loan of empLoans) {
    if (loan.remainingInstallments <= 0) continue;
    if (
      loan.monthlyInstallment <= 0 ||
      loan.monthlyInstallment > remainingNet
    ) {
      continue;
    }
    loanDeduction += loan.monthlyInstallment;
    remainingNet -= loan.monthlyInstallment;
    deductedLoans.push(loan);
  }
  const breakdown =
    loanDeduction > 0
      ? computePayslip(
          buildPayslipInput(emp, unpaidDaysRaw, year, month, loanDeduction),
        )
      : baseSlip;
  return { breakdown, deductedLoans };
}

/**
 * Preview totals WITHOUT writing a run: roster and calculation inputs
 * exactly matching runPayroll (real unpaid days, real tenure, active
 * loan installments) — only the aggregates are returned. Auth stays with
 * the caller (admin-only).
 */
export async function previewPayrollTotals(
  orgId: string,
  year: number,
  month: number,
): Promise<{ employeeCount: number; totalBruto: number; totalNet: number }> {
  const [staff, unpaid, activeLoans] = await Promise.all([
    listEmployeesForPayroll(orgId),
    unpaidLeaveDaysByEmployee(orgId, year, month),
    listActiveLoanInstallmentsForOrg(orgId),
  ]);
  const active = staff.filter((e) => e.status === "active");
  const loansByEmp = groupLoansByEmployee(activeLoans);
  let totalBruto = 0;
  let totalNet = 0;
  for (const emp of active) {
    const { breakdown: b } = computeEmployeeSlipWithLoans(
      emp,
      unpaid.get(emp.id) ?? 0,
      year,
      month,
      loansByEmp.get(emp.id) ?? [],
    );
    totalBruto += b.gross;
    totalNet += b.net;
  }
  return { employeeCount: active.length, totalBruto, totalNet };
}

/** Masa kerja bulan utuh per tanggal gajian (akhir bulan tsb). */
function monthsWorkedAt(
  hireDate: string | null,
  year: number,
  month: number,
): number {
  if (!hireDate) return 12;
  const hire = new Date(`${hireDate}T00:00:00Z`);
  // M47 defense-in-depth: guard against legacy non-ISO hireDate values in DB.
  if (Number.isNaN(hire.getTime())) return 12;
  const runEnd = new Date(Date.UTC(year, month, 0)); // akhir bulan run
  const months =
    (runEnd.getUTCFullYear() - hire.getUTCFullYear()) * 12 +
    (runEnd.getUTCMonth() - hire.getUTCMonth());
  return Math.max(0, months);
}

export interface RunPayrollResult {
  run: PayrollRun;
  payslips: Array<{
    employeeId: string;
    breakdown: PayslipBreakdown;
    net: number;
  }>;
}

/**
 * Map a concurrent run race for the same period (the
 * payroll_runs_org_period_unique unique index) to DUPLICATE_PERIOD
 * instead of a 500. Reads through drizzle's cause wrapper, which
 * carries the code. Exported so the branch mapping is covered by
 * deterministic tests.
 */
export function throwIfPayrollRace(
  error: unknown,
  year: number,
  month: number,
): never {
  const { code, constraint } = pgErrorParts(error);
  if (code === "23505" && constraint === "payroll_runs_org_period_unique") {
    throw new PayrollError(
      "DUPLICATE_PERIOD",
      `Payroll ${year}-${String(month).padStart(2, "0")} sudah ada.`,
    );
  }
  throw error;
}

// A statement binds a limited number of parameters: Postgres takes at most
// 65,535 and postgres.js, the local driver, refuses 65,534 or more. One slip
// binds five (org_id, run_id, employee_id, breakdown, net_amount), so one
// statement for 13,108 employees is refused and the whole run rolls back.
// 1,000 slips bind 5,000 parameters, with room for new columns; same size as
// the audit batch in recordAuditBatch.
const SLIPS_PER_INSERT = 1000;

export async function runPayroll(
  userId: string,
  orgId: string,
  period: { year: number; month: number; employeeIds?: string[] },
): Promise<RunPayrollResult> {
  await requireOrgRole(userId, orgId, "admin");
  const { year, month } = period;
  if (
    month < 1 ||
    month > 12 ||
    !Number.isInteger(month) ||
    !Number.isInteger(year)
  ) {
    throw new PayrollError(
      "INVALID_MONTH",
      "Bulan 1-12 dan tahun valid dibutuhkan.",
    );
  }

  const [existing] = await db
    .select({ id: payrollRuns.id })
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, orgId),
        eq(payrollRuns.year, year),
        eq(payrollRuns.month, month),
      ),
    )
    .limit(1);
  if (existing) {
    throw new PayrollError(
      "DUPLICATE_PERIOD",
      `Payroll ${year}-${String(month).padStart(2, "0")} sudah ada.`,
    );
  }

  // Sumber staff bersama preview (cubic pr10 hrm:184): TANPA cap —
  // run membayar semua, preview harus menghitung semua.
  const staff = await listEmployeesForPayroll(orgId);
  // Set sekali di luar filter: employeeIds stabil selama loop dan has =
  // includes (SameValueZero); urutan hasil tetap urutan roster.
  const selectedIds = period.employeeIds && new Set(period.employeeIds);
  const selected = selectedIds
    ? staff.filter((e) => selectedIds.has(e.id))
    : staff.filter((e) => e.status === "active");
  if (selected.length === 0) {
    throw new PayrollError(
      "EMPTY_RUN",
      "Tidak ada karyawan aktif untuk digaji.",
    );
  }

  const unpaid = await unpaidLeaveDaysByEmployee(orgId, year, month);
  const selectedEmpIds = selected.map((e) => e.id);

  // Atomic: insert run + lock active loans inside tx (M43) + every slip +
  // loan installment updates + audit in one transaction. A crash mid-transaction
  // rolls everything back, so a retry is not blocked by DUPLICATE_PERIOD.
  const result = await db.transaction(async (tx) => {
    let run!: PayrollRun;
    try {
      [run] = await tx
        .insert(payrollRuns)
        .values({ orgId, year, month, createdBy: userId })
        .returning();
    } catch (error) {
      throwIfPayrollRace(error, year, month);
    }
    // TS: run pasti terisi (insert gagal selalu melempar).
    const payrollRun: PayrollRun = run;

    // M43: Snapshot & lock all active loans for selected employees INSIDE tx
    // ordered deterministically by id ASC so concurrent approvals are not missed
    // and concurrent lock acquisitions cannot AB-BA deadlock.
    const locked = await tx
      .select({
        loanId: employeeLoans.id,
        employeeId: employeeLoans.employeeId,
        principalAmount: employeeLoans.principalAmount,
        monthlyInstallment: employeeLoans.monthlyInstallment,
        installmentsPaid: employeeLoans.installmentsPaid,
        installmentsTotal: employeeLoans.installmentsTotal,
      })
      .from(employeeLoans)
      .where(
        and(
          eq(employeeLoans.orgId, orgId),
          eq(employeeLoans.status, "active"),
          inArray(employeeLoans.employeeId, selectedEmpIds),
        ),
      )
      .orderBy(asc(employeeLoans.id))
      .for("update");

    const loansForRun: ActiveLoanInstallmentSummary[] = locked
      .map((r) => {
        const clampedDue =
          r.principalAmount !== undefined
            ? computeNextLoanInstallment(
                r.principalAmount,
                r.monthlyInstallment,
                r.installmentsPaid,
                r.installmentsTotal,
              )
            : r.monthlyInstallment;
        return {
          loanId: r.loanId,
          employeeId: r.employeeId,
          principalAmount: r.principalAmount,
          baseMonthlyInstallment: r.monthlyInstallment,
          monthlyInstallment: clampedDue,
          installmentsPaid: r.installmentsPaid,
          installmentsTotal: r.installmentsTotal,
          remainingInstallments: Math.max(
            0,
            r.installmentsTotal - r.installmentsPaid,
          ),
        };
      })
      .filter((l) => l.monthlyInstallment > 0);
    const loansByEmp = groupLoansByEmployee(loansForRun);

    // Compute every slip in memory first, then insert multiple rows per
    // SLIPS_PER_INSERT slips instead of one INSERT ... RETURNING per employee
    // (N round trips) inside the tx.
    // net_amount = breakdown.net (integer rupiah), so the stored value does
    // not need to be read back.
    const deductedLoans: ActiveLoanInstallmentSummary[] = [];
    const rows: RunPayrollResult["payslips"] = selected.map((emp) => {
      const { breakdown, deductedLoans: empDeducted } =
        computeEmployeeSlipWithLoans(
          emp,
          unpaid.get(emp.id) ?? 0,
          year,
          month,
          loansByEmp.get(emp.id) ?? [],
        );
      deductedLoans.push(...empDeducted);
      return { employeeId: emp.id, breakdown, net: breakdown.net };
    });
    for (let at = 0; at < rows.length; at += SLIPS_PER_INSERT) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one transaction, one connection: the batches run one after another
      await tx.insert(payslips).values(
        rows
          .slice(at, at + SLIPS_PER_INSERT)
          .map(({ employeeId, breakdown }) => ({
            orgId,
            runId: payrollRun.id,
            employeeId,
            breakdown,
            netAmount: breakdown.net,
          })),
      );
    }

    for (const loan of deductedLoans) {
      const next = nextLoanStateAfterInstallment(
        loan.installmentsPaid,
        loan.installmentsTotal,
        loan.principalAmount,
        loan.baseMonthlyInstallment ?? loan.monthlyInstallment,
      );
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- serialised inside the same payroll tx over already-locked loan rows
      await tx
        .update(employeeLoans)
        .set({
          installmentsPaid: next.installmentsPaid,
          status: next.status,
        })
        .where(
          and(
            eq(employeeLoans.id, loan.loanId),
            eq(employeeLoans.orgId, orgId),
          ),
        );
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- audit per deducted loan installment inside the same tx
      await recordAudit(
        {
          orgId,
          userId,
          action: "hrm.loan.installment",
          entity: "employee_loan",
          entityId: loan.loanId,
          metadata: {
            payrollRunId: payrollRun.id,
            installmentsPaid: next.installmentsPaid,
            installmentsTotal: loan.installmentsTotal,
            status: next.status,
          },
        },
        tx,
      );
    }

    await recordAudit(
      {
        orgId,
        userId,
        action: "payroll.run.create",
        entity: "payroll_run",
        entityId: payrollRun.id,
        metadata: {
          year,
          month,
          employees: rows.length,
          loansDeducted: deductedLoans.length,
        },
      },
      tx,
    );
    return { run: payrollRun, payslips: rows };
  });

  // Best-effort SETELAH commit (issue #21): notifikasi WA tidak boleh
  // menggagalkan payroll yang sudah tersimpan. ponytail: jalan di request
  // yang sama, satu transaksi enqueue per karyawan yang dikirimi; pindah ke
  // after() (next/server) bila payroll besar terasa lambat.
  try {
    await sendWaNotifyBatch(
      userId,
      orgId,
      selected.map((emp): HrNotifyEvent => ({
        kind: "payroll_posted",
        employeeId: emp.id,
        year,
        month,
      })),
    );
  } catch (err) {
    console.warn("[payroll] notifikasi WA slip gaji gagal:", err);
  }
  return result;
}

export async function getRun(
  userId: string,
  orgId: string,
  runId: string,
): Promise<PayrollRun> {
  await requireOrgRole(userId, orgId, "member");
  const [run] = await db
    .select()
    .from(payrollRuns)
    .where(and(eq(payrollRuns.id, runId), eq(payrollRuns.orgId, orgId)))
    .limit(1);
  if (!run) throw new PayrollError("NOT_FOUND", "Run tidak ditemukan.");
  return run;
}

export async function listPayslips(
  userId: string,
  orgId: string,
  runId: string,
): Promise<Array<PayslipBreakdown & { employeeName: string }>> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const conds = [eq(payslips.orgId, orgId), eq(payslips.runId, runId)];
  if (!hasRole(role, "admin")) {
    conds.push(eq(employees.userId, userId));
  }
  const rows = await db
    .select({ slip: payslips, name: employees.name })
    .from(payslips)
    .innerJoin(employees, eq(employees.id, payslips.employeeId))
    .where(and(...conds));
  return rows.map(({ slip, name }) => ({
    ...slip.breakdown,
    employeeName: name,
  }));
}

/**
 * Satu sel CSV bank: koma dinetralkan ke spasi (kontrak pin test CSV),
 * CR/LF dilucuti agar nama/bank/rekening tidak bisa injeksi baris.
 */
// Formula-injection guard (cubic pr10 payroll:285): bank/nama adalah
// input admin — sel diawali =, +, -, @ dieksekusi spreadsheet sebagai
// formula saat CSV dibuka.
function csvCell(value: string): string {
  const flat = value.replace(/[\r\n,]+/g, " ");
  return /^[=+\-@]/.test(flat.trimStart()) ? `'${flat}` : flat;
}

/** CSV transfer bank: bank, no rekening, nama, jumlah, berita 'GAJI YYYYMM'. */
export async function exportBankTransfer(
  userId: string,
  orgId: string,
  runId: string,
): Promise<string> {
  await requireOrgRole(userId, orgId, "admin");
  // Dua baca bebas di pool (bukan tx): slip run ini dan run-nya sendiri.
  const [rows, run] = await Promise.all([
    db
      .select({ slip: payslips, emp: employees })
      .from(payslips)
      .innerJoin(employees, eq(employees.id, payslips.employeeId))
      .where(and(eq(payslips.orgId, orgId), eq(payslips.runId, runId)))
      .orderBy(employees.name),
    getRun(userId, orgId, runId),
  ]);
  const ym = `${run.year}${String(run.month).padStart(2, "0")}`;
  const lines = ["bank,rekening,nama,jumlah,berita"];
  for (const { slip, emp } of rows) {
    const net = slip.breakdown.net;
    const bank = csvCell(emp.bankName ?? "");
    const account = csvCell(emp.bankAccount ?? "");
    const name = csvCell(emp.name);
    lines.push(`${bank},${account},${name},${net},GAJI ${ym}`);
  }
  return lines.join("\r\n");
}
