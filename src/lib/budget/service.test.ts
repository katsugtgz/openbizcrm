import { beforeEach, describe, expect, it, vi } from "vitest";

// Unit tanpa DB untuk actualVsBudget: bacaan akun beban, baris anggaran dan
// agregat aktual saling independen (ketiganya lewat pool db, bukan tx) —
// ketiganya harus dimulai bersamaan, bukan berurutan. db di-fake: tiap
// select() mengembalikan chain thenable yang selesai di microtask berikutnya,
// jadi jumlah select() yang sudah terjadi tepat setelah pemanggilan
// membedakan paralel (3) dari waterfall (1).
const fake = vi.hoisted(() => {
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      from: () => c,
      innerJoin: () => c,
      where: () => c,
      groupBy: () => c,
      then: (done: (v: unknown[]) => unknown) =>
        Promise.resolve().then(() => done(rows)),
    };
    return c;
  };
  return { chain, select: vi.fn() };
});

vi.mock("@/db", () => ({ db: { select: fake.select } }));

import { BudgetError, actualVsBudget } from "./service";

const ACCOUNTS = [
  { id: "acc-1", code: "5-1000", type: "expense" },
  { id: "acc-2", code: "5-2000", type: "expense" },
];
const BUDGETS = [{ accountId: "acc-1", amount: 500 }];
const ACTUAL = [
  { accountId: "acc-1", actual: "450" },
  { accountId: "acc-2", actual: 300 },
];

beforeEach(() => fake.select.mockReset());

describe("actualVsBudget — akun beban + anggaran + aktual", () => {
  it("ketiga bacaan dimulai bersamaan; hasil per akun tetap", async () => {
    fake.select
      .mockImplementationOnce(() => fake.chain(ACCOUNTS))
      .mockImplementationOnce(() => fake.chain(BUDGETS))
      .mockImplementationOnce(() => fake.chain(ACTUAL));
    const pending = actualVsBudget("org-1", "2026-11");
    expect(fake.select).toHaveBeenCalledTimes(3);
    expect(await pending).toEqual([
      { account: ACCOUNTS[0], budget: 500, actual: 450 },
      { account: ACCOUNTS[1], budget: null, actual: 300 },
    ]);
  });

  it("periode invalid ditolak sebelum bacaan mana pun", async () => {
    await expect(actualVsBudget("org-1", "2026-00")).rejects.toThrow(
      BudgetError,
    );
    expect(fake.select).not.toHaveBeenCalled();
  });
});
