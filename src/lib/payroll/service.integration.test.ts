import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import {
  employeeLoans,
  employees,
  leaveRequests,
  orgMemberships,
  organizations,
  payrollRuns,
  users,
} from "@/db/schema";

// DB-touching modules load ONLY when RUN_DB_TESTS=1: static top-level
// @/db / repo / service imports would initialize the database stack even
// when the suite is skipped (cubic P2 repos.integration.test.ts:4 — same
// fix applied here).
type PayrollService = typeof import("./service");

const itDb = process.env.RUN_DB_TESTS === "1" ? it : it.skip;

describe("payroll service integration", () => {
  const suffix = Date.now().toString(36);
  let db!: Awaited<ReturnType<() => Promise<typeof import("@/db")>>>["db"];
  let createUser!: (typeof import("@/lib/repos/user-repo"))["createUser"];
  let createOrg!: (typeof import("@/lib/repos/org-repo"))["createOrg"];
  let createEmployee!: (typeof import("@/lib/repos/hrm-repo"))["createEmployee"];
  let createLeaveRequest!: (typeof import("@/lib/repos/hrm-repo"))["createLeaveRequest"];
  let actLeaveApproval!: (typeof import("@/lib/repos/hrm-repo"))["actLeaveApproval"];
  let requestLoan!: (typeof import("@/lib/hrm/savings-loans-service"))["requestLoan"];
  let actLoanApproval!: (typeof import("@/lib/hrm/savings-loans-service"))["actLoanApproval"];
  let PayrollError!: PayrollService["PayrollError"];
  let runPayroll!: PayrollService["runPayroll"];
  let previewPayrollTotals!: PayrollService["previewPayrollTotals"];
  let throwIfPayrollRace!: PayrollService["throwIfPayrollRace"];
  let exportBankTransfer!: PayrollService["exportBankTransfer"];
  let getRun!: PayrollService["getRun"];
  let listPayslips!: PayrollService["listPayslips"];

  beforeAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    ({ db } = await import("@/db"));
    ({ createUser } = await import("@/lib/repos/user-repo"));
    ({ createOrg } = await import("@/lib/repos/org-repo"));
    ({ createEmployee, createLeaveRequest, actLeaveApproval } =
      await import("@/lib/repos/hrm-repo"));
    ({ requestLoan, actLoanApproval } =
      await import("@/lib/hrm/savings-loans-service"));
    ({
      PayrollError,
      runPayroll,
      previewPayrollTotals,
      throwIfPayrollRace,
      exportBankTransfer,
      getRun,
      listPayslips,
    } = await import("./service"));
  });

  // Roundtrip may fail midway; track every resource at creation time so
  // cleanup removes each independently of orgId (cubic P2 :129 pattern).
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];
  let orgId = "";
  let adminId = "";
  let memberId = "";
  let empA = "";
  let empB = "";

  itDb(
    "runPayroll: known-answer run, duplicate guard, CSV export",
    async () => {
      const admin = await createUser({
        workosUserId: `pay-admin-${suffix}`,
        email: `pay-admin-${suffix}@test.id`,
      });
      adminId = admin.id;
      createdUserIds.push(admin.id);
      const member = await createUser({
        workosUserId: `pay-member-${suffix}`,
        email: `pay-member-${suffix}@test.id`,
      });
      memberId = member.id;
      createdUserIds.push(member.id);
      const org = await createOrg(
        { name: "Pay Org", slug: `pay-org-${suffix}` },
        adminId,
      );
      orgId = org.id;
      createdOrgIds.push(org.id);
      await db
        .insert(orgMemberships)
        .values({ orgId, userId: memberId, role: "member" });

      // Karyawan: TK1, gaji 5.190.000 (habis dibagi 173), 12 bulan kerja.
      const a = await createEmployee(adminId, orgId, {
        employeeNo: "PAY-A",
        name: "Budi,Gaji",
        taxStatus: "TK1",
        baseSalary: 5_190_000,
        hireDate: "2020-01-01",
        bankName: "BCA",
        bankAccount: "1234567890",
      });
      empA = a.id;
      const b = await createEmployee(adminId, orgId, {
        employeeNo: "PAY-B",
        name: "Sari",
        taxStatus: "KI0",
        baseSalary: 2_100_000,
        hireDate: "2026-09-15", // baru 1 bulan utk Desember 2026
      });
      empB = b.id;

      const year = 2026;
      const month = 12; // THR bulan
      const { run, payslips } = await runPayroll(adminId, orgId, {
        year,
        month,
      });
      expect(run.year).toBe(year);
      expect(run.month).toBe(month);
      expect(run.status).toBe("draft");
      expect(payslips).toHaveLength(2);

      const slipA = payslips.find((p) => p.employeeId === empA)!.breakdown;
      // Tanpa lembur: bruto = gaji + THR = 10.380.000.
      expect(slipA.gross).toBe(10_380_000);
      expect(slipA.thr).toBe(5_190_000);
      // H19 (PP 58/2023 & PMK 168/2023 Kategori A untuk TK/1):
      // - Bruto pajak rutin = 5.190.000 + BPJS Kes pemberi kerja 207.600 = 5.397.600 (<= 5,4jt => 0%)
      // - Bruto pajak gabungan + THR = 10.587.600 (> 10,35jt s.d. 10,7jt => 2,5% = 264.690)
      // - BPJS pegawai = 207.600; total potongan = 472.290.
      expect(slipA.taxMonthly).toBe(0);
      expect(slipA.taxThr).toBe(264_690);
      expect(slipA.bpjs.employeeTotal).toBe(207_600);
      expect(slipA.deductions).toBe(472_290);
      expect(slipA.net).toBe(10_380_000 - 472_290);

      const slipB = payslips.find((p) => p.employeeId === empB)!.breakdown;
      // KI0 di bracket 1: 0 bps PPh; THR 3 bulan (Sep-Des) => floor(2,1jt x 3/12).
      expect(slipB.thr).toBe(525_000);
      expect(slipB.taxMonthly).toBe(0);
      expect(slipB.taxThr).toBe(0);

      // Duplicate period ditolak.
      await expect(runPayroll(adminId, orgId, { year, month })).rejects.toThrow(
        PayrollError,
      );

      // Role guard: member tidak boleh menjalankan payroll.
      await expect(
        runPayroll(memberId, orgId, { year: 2027, month: 1 }),
      ).rejects.toThrow();

      // M2 role scoping on listPayslips: admin melihat semua slip, member
      // tanpa tautan karyawan melihat [], member tertaut hanya melihat
      // slip miliknya sendiri.
      const adminSlips = await listPayslips(adminId, orgId, run.id);
      expect(adminSlips).toHaveLength(2);
      const unlinkedMemberSlips = await listPayslips(memberId, orgId, run.id);
      expect(unlinkedMemberSlips).toHaveLength(0);
      await db
        .update(employees)
        .set({ userId: memberId })
        .where(eq(employees.id, empA));
      const linkedMemberSlips = await listPayslips(memberId, orgId, run.id);
      expect(linkedMemberSlips).toHaveLength(1);
      expect(linkedMemberSlips[0].employeeId).toBe(empA);

      // CSV: koma di nama dijagospace, header + 2 baris, berita GAJI 202612.
      const csv = await exportBankTransfer(adminId, orgId, run.id);
      const lines = csv.split("\r\n");
      expect(lines[0]).toBe("bank,rekening,nama,jumlah,berita");
      expect(lines).toHaveLength(3);
      expect(csv).toContain("GAJI 202612");
      expect(csv).toContain("BCA,1234567890,Budi Gaji,");
      expect(csv).toContain(String(slipA.net));
    },
  );

  itDb("getRun org-scoped: org lain tidak bisa akses", async () => {
    const other = await createUser({
      workosUserId: `pay-other-${suffix}`,
      email: `pay-other-${suffix}@test.id`,
    });
    createdUserIds.push(other.id);
    const otherOrg = await createOrg(
      { name: "Other Org", slug: `pay-other-${suffix}` },
      other.id,
    );
    createdOrgIds.push(otherOrg.id);
    // adminId punya run di orgId; org lain tidak melihatnya (NOT_FOUND).
    const runs = await db
      .select()
      .from(payrollRuns)
      .where(eq(payrollRuns.orgId, orgId));
    expect(runs.length).toBeGreaterThan(0);
    await expect(getRun(other.id, otherOrg.id, runs[0].id)).rejects.toThrow(
      PayrollError,
    );
  });

  itDb("throwIfPayrollRace maps the concurrent-run conflict only", async () => {
    const drizzleRace = Object.assign(new Error("duplicate key"), {
      cause: { code: "23505", constraint: "payroll_runs_org_period_unique" },
    });
    try {
      throwIfPayrollRace(drizzleRace, 2026, 12);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(PayrollError);
      expect((error as InstanceType<typeof PayrollError>).code).toBe(
        "DUPLICATE_PERIOD",
      );
    }
    // Constraint lain / kode lain: lempar ulang apa adanya.
    const other = Object.assign(new Error("duplicate key"), {
      cause: { code: "23505", constraint: "payroll_runs_pkey" },
    });
    expect(() => throwIfPayrollRace(other, 2026, 12)).toThrow(other);
    const notNull = Object.assign(new Error("null value"), {
      cause: { code: "23502", constraint: "payroll_runs_org_period_unique" },
    });
    expect(() => throwIfPayrollRace(notNull, 2026, 12)).toThrow(notNull);
  });

  itDb(
    "previewPayrollTotals matches runPayroll (izin + mid-year hire)",
    async () => {
      const admin = await createUser({
        workosUserId: `pay-prev-admin-${suffix}`,
        email: `pay-prev-admin-${suffix}@test.id`,
      });
      createdUserIds.push(admin.id);
      const approver = await createUser({
        workosUserId: `pay-prev-appr-${suffix}`,
        email: `pay-prev-appr-${suffix}@test.id`,
      });
      createdUserIds.push(approver.id);
      const org = await createOrg(
        { name: "Preview Org", slug: `pay-prev-${suffix}` },
        admin.id,
      );
      createdOrgIds.push(org.id);
      await db
        .insert(orgMemberships)
        .values({ orgId: org.id, userId: approver.id, role: "admin" });

      const emp = await createEmployee(admin.id, org.id, {
        employeeNo: "PREV-1",
        name: "Paritas",
        taxStatus: "TK0",
        baseSalary: 6_000_000,
        hireDate: "2026-06-15", // 6 bulan kerja utk Desember 2026
      });

      const year = 2026;
      const month = 12;
      const before = await previewPayrollTotals(org.id, year, month);
      expect(before.employeeCount).toBe(1);

      // Izin approved 3 hari kerja (Senin-Rabu, 7-9 Des 2026).
      const { request } = await createLeaveRequest(admin.id, org.id, {
        employeeId: emp.id,
        type: "izin",
        startDate: "2026-12-07",
        endDate: "2026-12-09",
        approverId: approver.id,
      });
      await actLeaveApproval(approver.id, org.id, request.id, "approve");

      // Preview mencerminkan izin: net turun setelah approval.
      const after = await previewPayrollTotals(org.id, year, month);
      expect(after.totalNet).toBeLessThan(before.totalNet);

      // Run memakai input hitung yang sama persis: total identik.
      const { payslips } = await runPayroll(admin.id, org.id, { year, month });
      expect(payslips).toHaveLength(1);
      const gross = payslips.reduce((s, p) => s + p.breakdown.gross, 0);
      const net = payslips.reduce((s, p) => s + p.net, 0);
      expect(after.totalBruto).toBe(gross);
      expect(after.totalNet).toBe(net);
      // Masa kerja 6 bulan, bukan 12: THR prorata setengah gaji.
      expect(payslips[0].breakdown.thr).toBe(3_000_000);
    },
  );

  itDb(
    "unpaidLeaveDaysByEmployee: izin tanpa approvalId dilewati aman (H2 leftJoin)",
    async () => {
      const admin = await createUser({
        workosUserId: `pay-h2-admin-${suffix}`,
        email: `pay-h2-admin-${suffix}@test.id`,
      });
      createdUserIds.push(admin.id);
      const org = await createOrg(
        { name: "H2 Org", slug: `pay-h2-${suffix}` },
        admin.id,
      );
      createdOrgIds.push(org.id);
      const emp = await createEmployee(admin.id, org.id, {
        employeeNo: "H2-1",
        name: "Orphan Izin",
        taxStatus: "TK0",
        baseSalary: 4_200_000,
        hireDate: "2020-01-01",
      });
      // Sisipkan izin tanpa approvalId (orphan/pending) — tidak boleh crash
      // atau dianggap approved.
      await db.insert(leaveRequests).values({
        orgId: org.id,
        employeeId: emp.id,
        type: "izin",
        startDate: "2026-10-05",
        endDate: "2026-10-07",
        approvalId: null,
      });
      const preview = await previewPayrollTotals(org.id, 2026, 10);
      expect(preview.employeeCount).toBe(1);
      expect(preview.totalBruto).toBe(4_200_000);
    },
  );

  itDb(
    "runPayroll + previewPayrollTotals memotong cicilan pinjaman aktif hingga lunas",
    async () => {
      const admin = await createUser({
        workosUserId: `pay-loan-admin-${suffix}`,
        email: `pay-loan-admin-${suffix}@test.id`,
      });
      const member = await createUser({
        workosUserId: `pay-loan-member-${suffix}`,
        email: `pay-loan-member-${suffix}@test.id`,
      });
      createdUserIds.push(admin.id, member.id);

      const org = await createOrg(
        { name: "Loan Payroll Org", slug: `pay-loan-${suffix}` },
        admin.id,
      );
      createdOrgIds.push(org.id);
      await db
        .insert(orgMemberships)
        .values({ orgId: org.id, userId: member.id, role: "member" });

      const emp = await createEmployee(admin.id, org.id, {
        employeeNo: "LOAN-1",
        name: "Peminjam Aktif",
        taxStatus: "TK0",
        baseSalary: 6_000_000,
        hireDate: "2024-01-01",
        linkedUserId: member.id,
      });

      const beforeLoan = await previewPayrollTotals(org.id, 2026, 8);
      const { loan } = await requestLoan(member.id, org.id, {
        principalAmount: 2_000_000,
        installmentsTotal: 2,
        purpose: "Kebutuhan mendadak",
        approverId: admin.id,
      });
      expect(loan.monthlyInstallment).toBe(1_000_000);
      await actLoanApproval(admin.id, org.id, loan.id, "approve");

      // Preview dan run Agustus memotong cicilan 1 dari 2.
      const prevAug = await previewPayrollTotals(org.id, 2026, 8);
      expect(prevAug.totalNet).toBe(beforeLoan.totalNet - 1_000_000);

      const runAug = await runPayroll(admin.id, org.id, {
        year: 2026,
        month: 8,
      });
      expect(runAug.payslips[0].breakdown.loanDeduction).toBe(1_000_000);
      expect(runAug.payslips[0].net).toBe(prevAug.totalNet);

      const [after1] = await db
        .select()
        .from(employeeLoans)
        .where(eq(employeeLoans.id, loan.id));
      expect(after1.installmentsPaid).toBe(1);
      expect(after1.status).toBe("active");

      // Run September memotong cicilan 2 dari 2 => status menjadi paid.
      const runSep = await runPayroll(admin.id, org.id, {
        year: 2026,
        month: 9,
      });
      expect(runSep.payslips[0].breakdown.loanDeduction).toBe(1_000_000);

      const [after2] = await db
        .select()
        .from(employeeLoans)
        .where(eq(employeeLoans.id, loan.id));
      expect(after2.installmentsPaid).toBe(2);
      expect(after2.status).toBe("paid");

      // Run Oktober tidak lagi memotong pinjaman yang sudah lunas.
      const runOct = await runPayroll(admin.id, org.id, {
        year: 2026,
        month: 10,
      });
      expect(runOct.payslips[0].breakdown.loanDeduction).toBe(0);
      expect(runOct.payslips[0].net).toBe(beforeLoan.totalNet);
      expect(emp.id).toBeTruthy();
    },
  );

  // Org deletion cascades memberships/employees/payslips; deletes registered
  // resources even when the roundtrip fails midway (cubic P2 :129).
  afterAll(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    for (const id of createdOrgIds) {
      await db.delete(organizations).where(eq(organizations.id, id));
    }
    for (const id of createdUserIds) {
      await db.delete(users).where(eq(users.id, id));
    }
  });
});
