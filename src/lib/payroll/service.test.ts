import { beforeEach, describe, expect, it, vi } from "vitest";
import { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

// Unit tanpa DB: karakterisasi seleksi karyawan runPayroll saat
// period.employeeIds dikirim (kontrak yang dijaga penggantian includes ->
// Set): urutan slip = urutan roster, bukan urutan employeeIds; id asing
// diabaikan; duplikat tidak menggandakan slip; array kosong TIDAK jatuh ke
// "semua aktif". Transaksi + audit + notifikasi WA di-fake.

const fake = vi.hoisted(() => ({
  staff: [] as Array<Record<string, unknown>>,
  slips: [] as Array<Record<string, unknown>>,
  /** Size of every payslips INSERT statement: one element = one statement. */
  slipInserts: [] as number[],
  /** Arguments of every innerJoin: [joined table, ON condition]. */
  joins: [] as unknown[][],
  /** Recorded WHERE conditions and queued SELECT return values. */
  wheres: [] as unknown[],
  selectRows: [] as unknown[][],
  requireOrgRole: vi.fn(
    async () => ({ role: "admin" as "member" | "admin" | "owner" }),
  ),
  /**
   * Ceiling of the real drivers, so a roster too large for one statement
   * fails here as it fails against the database. Postgres takes at most
   * 65,535 parameters per statement; postgres.js refuses 65,534 or more, so
   * 65,533 is the most one statement may bind. One slip binds five (org_id,
   * run_id, employee_id, breakdown, net_amount). The fake refuses a bigger
   * INSERT.
   */
  maxSlipsPerInsert: Math.floor(65_533 / 5),
}));

vi.mock("@/db", () => {
  // Chain thenable: from/innerJoin/where/orderBy/limit mengembalikan chain,
  // await mengembalikan antrean selectRows (default daftar kosong).
  const chain = () => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: (...args: unknown[]) => {
        fake.joins.push(args);
        return c;
      },
      where: (cond: unknown) => {
        fake.wheres.push(cond);
        return c;
      },
      orderBy: () => c,
      limit: () => c,
      then: (done: (v: unknown[]) => unknown) =>
        done(fake.selectRows.shift() ?? []),
    };
    return c;
  };
  return {
    db: {
      select: () => chain(),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          insert: () => ({
            // The run arrives as one object; the slips as one multi-row
            // batch (array of rows).
            values: (
              v: Record<string, unknown> | Record<string, unknown>[],
            ) => {
              const batch = Array.isArray(v) ? v : null;
              const first = fake.slips.length + 1;
              if (batch && batch.length > fake.maxSlipsPerInsert) {
                throw new Error("MAX_PARAMETERS_EXCEEDED");
              }
              if (batch) {
                fake.slipInserts.push(batch.length);
                fake.slips.push(...batch);
              }
              // bigint mode number: the driver returns a number.
              const saved = batch
                ? batch.map((slip, i) => ({
                    id: `slip-${first + i}`,
                    netAmount: slip.netAmount,
                  }))
                : [{ id: "run-1" }];
              return {
                then: (done: (v: unknown[]) => unknown) => done([]),
                returning: async () => saved,
              };
            },
          }),
        }),
    },
  };
});

vi.mock("@/lib/org-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/org-scope")>()),
  requireOrgRole: fake.requireOrgRole,
}));
vi.mock("@/lib/repos/hrm-repo", () => ({
  listEmployeesForPayroll: async () => fake.staff,
}));
vi.mock("@/lib/repos/audit-repo", () => ({
  recordAudit: vi.fn(async () => ({})),
}));
vi.mock("@/lib/whatsapp/hr-notify", () => ({
  sendWaNotifyBatch: vi.fn(async () => []),
}));

import { OrgScopeError } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { sendWaNotifyBatch } from "@/lib/whatsapp/hr-notify";
import * as payrollService from "./service";
import { PayrollError, runPayroll } from "./service";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

function emp(id: string, status = "active") {
  return {
    id,
    name: id,
    taxStatus: "TK0",
    baseSalary: 5_000_000,
    hireDate: "2020-01-01",
    status,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.slips = [];
  fake.slipInserts = [];
  fake.joins = [];
  fake.wheres = [];
  fake.selectRows = [];
  fake.requireOrgRole.mockResolvedValue({ role: "admin" });
  fake.staff = [emp("a"), emp("b", "inactive"), emp("c")];
});

describe("runPayroll — seleksi period.employeeIds", () => {
  it("urutan slip mengikuti roster, bukan urutan employeeIds", async () => {
    const { payslips } = await runPayroll(USER, ORG, {
      year: 2026,
      month: 11,
      employeeIds: ["c", "a"],
    });
    expect(payslips.map((p) => p.employeeId)).toEqual(["a", "c"]);
    expect(fake.slips.map((s) => s.employeeId)).toEqual(["a", "c"]);
  });

  it("duplikat id tidak menggandakan slip; id asing diabaikan", async () => {
    const { payslips } = await runPayroll(USER, ORG, {
      year: 2026,
      month: 11,
      employeeIds: ["a", "a", "nope"],
    });
    expect(payslips.map((p) => p.employeeId)).toEqual(["a"]);
  });

  it("karyawan non-aktif tetap bisa dipilih eksplisit", async () => {
    const { payslips } = await runPayroll(USER, ORG, {
      year: 2026,
      month: 11,
      employeeIds: ["b"],
    });
    expect(payslips.map((p) => p.employeeId)).toEqual(["b"]);
  });

  it("employeeIds kosong => EMPTY_RUN, bukan semua aktif", async () => {
    await expect(
      runPayroll(USER, ORG, { year: 2026, month: 11, employeeIds: [] }),
    ).rejects.toMatchObject({ name: "PayrollError", code: "EMPTY_RUN" });
    expect(fake.slips).toEqual([]);
  });

  it("tanpa employeeIds => semua karyawan aktif saja", async () => {
    const { payslips } = await runPayroll(USER, ORG, {
      year: 2026,
      month: 11,
    });
    expect(payslips.map((p) => p.employeeId)).toEqual(["a", "c"]);
  });
});

describe("runPayroll — penulisan slip, audit, dan notifikasi", () => {
  it("semua slip disisipkan dengan satu statement multi-baris", async () => {
    await runPayroll(USER, ORG, {
      year: 2026,
      month: 11,
    });
    expect(fake.slipInserts).toEqual([2]);
    expect(fake.slips.map((s) => s.employeeId)).toEqual(["a", "c"]);
  });

  it("net yang dikembalikan = net_amount yang disimpan, per karyawan", async () => {
    const { payslips } = await runPayroll(USER, ORG, {
      year: 2026,
      month: 11,
    });
    expect(payslips.map((p) => p.net)).toEqual(
      fake.slips.map((s) => s.netAmount),
    );
  });

  it("audit mencatat jumlah slip; WA dikirimi tiap karyawan terpilih", async () => {
    await runPayroll(USER, ORG, { year: 2026, month: 11 });
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      action: "payroll.run.create",
      entity: "payroll_run",
      metadata: { year: 2026, month: 11, employees: 2 },
    });
    const notify = vi.mocked(sendWaNotifyBatch).mock.calls[0];
    expect(notify?.slice(0, 2)).toEqual([USER, ORG]);
    expect(notify?.[2]).toEqual([
      { kind: "payroll_posted", employeeId: "a", year: 2026, month: 11 },
      { kind: "payroll_posted", employeeId: "c", year: 2026, month: 11 },
    ]);
  });
});

describe("runPayroll — roster larger than one statement can bind", () => {
  it("stores every slip in batches under the bind-parameter limit", async () => {
    // 13,108 slips bind 65,540 parameters, five each: more than one statement
    // may carry. One statement for all of them used to roll back the run.
    fake.staff = Array.from({ length: 13_108 }, (_, i) => emp(`e${i}`));

    const { payslips } = await runPayroll(USER, ORG, {
      year: 2026,
      month: 11,
    });

    expect(payslips).toHaveLength(13_108);
    expect(fake.slipInserts.length).toBeGreaterThan(1);
    expect(fake.slips).toHaveLength(13_108);
    expect(fake.slips[0]).toMatchObject({ employeeId: "e0" });
    expect(fake.slips[13_107]).toMatchObject({ employeeId: "e13107" });
    expect(vi.mocked(recordAudit).mock.calls[0]?.[0]).toMatchObject({
      metadata: { year: 2026, month: 11, employees: 13_108 },
    });
  });
});

describe("runPayroll — unpaid leave join", () => {
  it("reads the approval state only from approval requests of the same organisation", async () => {
    await runPayroll(USER, ORG, { year: 2026, month: 11 });
    // leave_requests.approval_id has no foreign key, so an approval request
    // of another organisation must never supply the state.
    const dialect = new PgDialect();
    const rendered = fake.joins
      .map((args) => args[1])
      .filter((condition): condition is SQL => condition instanceof SQL)
      .map((condition) => dialect.sqlToQuery(condition));
    const join = rendered.find((query) =>
      query.sql.includes("approval_requests"),
    );
    expect(join?.sql).toContain('"approval_requests"."organization_id" =');
    expect(join?.params).toContain(ORG);
  });
});

describe("listPayrollRuns, listPayslipsForViewer, getPayslipDetail & previewPayrollTotals", () => {
  const dialect = new PgDialect();
  const renderedWheres = () =>
    fake.wheres
      .filter((w): w is SQL => w instanceof SQL)
      .map((w) => dialect.sqlToQuery(w));

  it("listPayrollRuns enforces member role and scopes query to orgId", async () => {
    const runs = [{ id: "run-1", orgId: ORG, year: 2026, month: 12, status: "draft" }];
    fake.selectRows.push(runs);

    await expect(payrollService.listPayrollRuns(USER, ORG)).resolves.toEqual(runs);
    expect(fake.requireOrgRole).toHaveBeenCalledWith(USER, ORG, "member");
    expect(renderedWheres()[0]?.params).toContain(ORG);
  });

  it("listPayslipsForViewer filters by employees.userId in SQL for members but not admins", async () => {
    fake.requireOrgRole.mockResolvedValueOnce({ role: "admin" });
    fake.selectRows.push([
      {
        slip: { breakdown: { employeeId: "a", name: "Ani", net: 1000 } },
        name: "Ani",
      },
    ]);
    const adminSlips = await payrollService.listPayslipsForViewer(USER, ORG, "run-1");
    expect(adminSlips).toHaveLength(1);
    expect(renderedWheres()[0]?.sql).not.toContain('"employees"."user_id"');

    fake.wheres.length = 0;
    fake.requireOrgRole.mockResolvedValueOnce({ role: "member" });
    fake.selectRows.push([]);
    await payrollService.listPayslipsForViewer(USER, ORG, "run-1");
    const memberWhere = renderedWheres()[0];
    expect(memberWhere?.sql).toContain('"employees"."user_id" =');
    expect(memberWhere?.params).toContain(USER);
  });

  it("getPayslipDetail enforces run/slip existence and member ownership in SQL", async () => {
    const run = { id: "run-1", orgId: ORG, year: 2026, month: 11, status: "draft" };
    fake.requireOrgRole.mockResolvedValueOnce({ role: "admin" });
    fake.selectRows.push([run], [{ breakdown: { net: 5000 }, employeeName: "Ani" }]);

    const detail = await payrollService.getPayslipDetail(USER, ORG, "run-1", "a");
    expect(detail.run).toEqual(run);
    expect(detail.breakdown).toMatchObject({ net: 5000, name: "Ani" });

    // Member accessing someone else's slip -> SQL filters userId -> NOT_FOUND
    fake.wheres.length = 0;
    fake.requireOrgRole.mockResolvedValueOnce({ role: "member" });
    fake.selectRows.push([run], []);
    await expect(
      payrollService.getPayslipDetail(USER, ORG, "run-1", "other"),
    ).rejects.toMatchObject({ name: "PayrollError", code: "NOT_FOUND" });
    expect(
      renderedWheres().some(
        (w) => w.sql.includes('"employees"."user_id" =') && w.params.includes(USER),
      ),
    ).toBe(true);
  });

  it("previewPayrollTotals enforces admin role, validates period and empty run, and matches active roster", async () => {
    fake.requireOrgRole.mockRejectedValueOnce(
      new OrgScopeError("INSUFFICIENT_ROLE", "Butuh admin"),
    );
    await expect(
      payrollService.previewPayrollTotals(USER, ORG, 2026, 11),
    ).rejects.toThrow(OrgScopeError);

    for (const [y, m] of [
      [2026, 0],
      [2026, 13],
      [2026, 1.5],
      [Number.NaN, 5],
    ]) {
      await expect(
        payrollService.previewPayrollTotals(USER, ORG, y, m),
      ).rejects.toMatchObject({ name: "PayrollError", code: "INVALID_MONTH" });
    }

    fake.staff = [emp("b", "inactive")];
    await expect(
      payrollService.previewPayrollTotals(USER, ORG, 2026, 11),
    ).rejects.toMatchObject({ name: "PayrollError", code: "EMPTY_RUN" });

    fake.staff = [emp("a"), emp("b", "inactive"), emp("c")];
    const totals = await payrollService.previewPayrollTotals(USER, ORG, 2026, 11);
    expect(totals.employeeCount).toBe(2);
    expect(totals.totalBruto).toBe(10_000_000);
    expect(totals.totalNet).toBeLessThan(totals.totalBruto);
    expect(PayrollError).toBeDefined();
  });
});
