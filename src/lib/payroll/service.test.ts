import { beforeEach, describe, expect, it, vi } from "vitest";

// Unit tanpa DB: karakterisasi seleksi karyawan runPayroll saat
// period.employeeIds dikirim (kontrak yang dijaga penggantian includes ->
// Set): urutan slip = urutan roster, bukan urutan employeeIds; id asing
// diabaikan; duplikat tidak menggandakan slip; array kosong TIDAK jatuh ke
// "semua aktif". Transaksi + audit + notifikasi WA di-fake.

const fake = vi.hoisted(() => ({
  staff: [] as Array<Record<string, unknown>>,
  slips: [] as Array<Record<string, unknown>>,
  /** Ukuran tiap pernyataan INSERT payslips: satu elemen = satu statement. */
  slipInserts: [] as number[],
}));

vi.mock("@/db", () => {
  // Chain thenable: from/innerJoin/where/limit mengembalikan chain, await
  // mengembalikan daftar kosong (tidak ada run ganda, tidak ada izin).
  const chain = () => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: () => c,
      where: () => c,
      limit: () => c,
      then: (done: (v: unknown[]) => unknown) => done([]),
    };
    return c;
  };
  return {
    db: {
      select: () => chain(),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          insert: () => ({
            // Run datang sebagai satu objek; slip sebagai satu batch
            // multi-baris (array baris).
            values: (
              v: Record<string, unknown> | Record<string, unknown>[],
            ) => {
              const batch = Array.isArray(v) ? v : null;
              const first = fake.slips.length + 1;
              if (batch) {
                fake.slipInserts.push(batch.length);
                fake.slips.push(...batch);
              }
              // bigint mode number: driver mengembalikan angka.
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

vi.mock("@/lib/org-scope", () => ({
  requireOrgRole: async () => ({ role: "admin" }),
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

import { recordAudit } from "@/lib/repos/audit-repo";
import { sendWaNotifyBatch } from "@/lib/whatsapp/hr-notify";
import { runPayroll } from "./service";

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
