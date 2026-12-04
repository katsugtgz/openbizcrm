import { beforeEach, describe, expect, it, vi } from "vitest";

// Unit tanpa DB untuk trialBalanceService: bacaan akun dan bacaan baris
// jurnal posted independen (keduanya lewat pool db, bukan tx) — keduanya
// harus dimulai bersamaan, bukan berurutan. db di-fake: tiap select()
// mengembalikan chain thenable yang selesai di microtask berikutnya, jadi
// jumlah select() yang sudah terjadi tepat setelah pemanggilan membedakan
// paralel (2) dari waterfall (1).
const fake = vi.hoisted(() => {
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: () => c,
      where: () => c,
      then: (done: (v: unknown[]) => unknown) =>
        Promise.resolve().then(() => done(rows)),
    };
    return c;
  };
  return { chain, select: vi.fn() };
});

vi.mock("@/db", () => ({ db: { select: fake.select } }));

import { NotFoundError } from "@/lib/org-scope";
import { trialBalanceService } from "./service";

const ACCOUNTS = [
  { id: "acc-cash", code: "1-1000", type: "asset" },
  { id: "acc-rev", code: "4-1000", type: "revenue" },
];
const LINES = [
  { line: { accountId: "acc-cash", debit: 1_000, credit: 0 } },
  { line: { accountId: "acc-rev", debit: 0, credit: 1_000 } },
];

beforeEach(() => fake.select.mockReset());

describe("trialBalanceService — bacaan akun + baris jurnal", () => {
  it("kedua bacaan dimulai bersamaan; hasil neraca tetap", async () => {
    fake.select
      .mockImplementationOnce(() => fake.chain(ACCOUNTS))
      .mockImplementationOnce(() => fake.chain(LINES));
    const pending = trialBalanceService("org-1");
    expect(fake.select).toHaveBeenCalledTimes(2);
    const tb = await pending;
    expect(tb.totalDebit).toBe(1_000);
    expect(tb.totalCredit).toBe(1_000);
    expect(tb.balanced).toBe(true);
    expect(tb.accountById.get("acc-cash")?.code).toBe("1-1000");
  });

  it("periode tanpa format YYYY-MM ditolak sebelum bacaan mana pun", async () => {
    await expect(trialBalanceService("org-1", "2026-13")).rejects.toThrow(
      NotFoundError,
    );
    expect(fake.select).not.toHaveBeenCalled();
  });
});
