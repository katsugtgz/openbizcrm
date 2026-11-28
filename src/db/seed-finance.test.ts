import { describe, expect, it } from "vitest";
import {
  trialBalance,
  validateEntry,
  type AccountType,
} from "@/lib/accounting/engine";
import {
  monthsBetweenExclusive,
  monthlyDepreciation,
} from "@/lib/assets/service";
import {
  SEED_FINANCE_COA,
  buildSeedAssets,
  buildSeedBudgets,
  buildSeedOperatingExpense,
} from "./seed-finance";

// 2026-11-28T00:00:00Z — tanggal acuan tetap; hasil harapan dihitung tangan.
const SEED_NOW = Date.UTC(2026, 10, 28);

// Blok CoA dasar seed.ts (konstanta lokal di sana): kode -> tipe.
const BASE_COA_TYPES: Record<string, AccountType> = {
  "1-1000": "asset",
  "1-1100": "asset",
  "1-1300": "asset",
  "2-2000": "liability",
  "3-1000": "equity",
  "4-1000": "revenue",
  "5-1000": "expense",
  "5-2000": "expense",
};

// CoA lengkap setelah seed finance.
const CHART: Record<string, AccountType> = Object.fromEntries([
  ...Object.entries(BASE_COA_TYPES),
  ...SEED_FINANCE_COA.map((a) => [a.code, a.type] as const),
]);

describe("SEED_FINANCE_COA (pure)", () => {
  it("adds the asset + expense accounts without overlapping the base chart", () => {
    expect(SEED_FINANCE_COA).toEqual([
      { code: "1-2000", name: "Aset Tetap", type: "asset" },
      { code: "1-2100", name: "Akumulasi Penyusutan", type: "asset" },
      { code: "5-2100", name: "Beban Pemasaran", type: "expense" },
      { code: "5-3000", name: "Beban Penyusutan", type: "expense" },
    ]);
    for (const a of SEED_FINANCE_COA) {
      expect(BASE_COA_TYPES).not.toHaveProperty(a.code);
    }
  });
});

describe("buildSeedBudgets (pure)", () => {
  const budgets = buildSeedBudgets(SEED_NOW);

  it("budgets four expense accounts for the current month", () => {
    expect(budgets).toEqual([
      { period: "2026-11", code: "5-1000", amount: 30_000_000 },
      { period: "2026-11", code: "5-2000", amount: 10_000_000 },
      { period: "2026-11", code: "5-2100", amount: 7_500_000 },
      { period: "2026-11", code: "5-3000", amount: 2_500_000 },
    ]);
  });

  it("only budgets expense accounts", () => {
    for (const b of budgets) {
      expect(CHART[b.code]).toBe("expense");
    }
  });

  it.each([
    ["2026-01-15T00:00:00Z", "2026-01"],
    ["2026-03-01T00:00:00Z", "2026-03"],
    ["2026-12-31T23:30:00Z", "2026-12"],
  ])("uses a valid YYYY-MM period at %s", (iso, expected) => {
    const periods = new Set(
      buildSeedBudgets(Date.parse(iso)).map((b) => b.period),
    );
    expect([...periods]).toEqual([expected]);
  });
});

describe("buildSeedAssets (pure)", () => {
  const assets = buildSeedAssets(SEED_NOW);

  it("seeds the three specified assets, depreciated through the previous month", () => {
    expect(
      assets.map((a) => [
        a.name,
        a.cost,
        a.salvageValue,
        a.usefulLifeMonths,
        a.acquiredDate,
        a.totalDepreciated,
        a.lastDepreciatedPeriod,
      ]),
    ).toEqual([
      [
        "MacBook Pro Tim Engineering",
        36_000_000,
        0,
        36,
        "2026-07-01",
        3_000_000,
        "2026-10",
      ],
      [
        "Server Rack Kantor Pusat",
        60_000_000,
        6_000_000,
        60,
        "2026-05-01",
        4_500_000,
        "2026-10",
      ],
      [
        "AC Split Ruang Meeting",
        12_000_000,
        0,
        48,
        "2026-08-01",
        500_000,
        "2026-10",
      ],
    ]);
  });

  it("never depreciates past cost - salvage and passes the DB check predicates", () => {
    for (const a of assets) {
      expect(a.totalDepreciated).toBeLessThanOrEqual(a.cost - a.salvageValue);
      expect(a.salvageValue).toBeLessThanOrEqual(a.cost);
      expect(a.usefulLifeMonths).toBeGreaterThanOrEqual(1);
    }
  });

  it("depreciates in whole months at the rate the service posts", () => {
    for (const a of assets) {
      expect(a.totalDepreciated % monthlyDepreciation(a)).toBe(0);
    }
  });

  it("leaves exactly one month to post when depreciation runs for the budget period", () => {
    const { period } = buildSeedBudgets(SEED_NOW)[0];
    for (const a of assets) {
      expect(monthsBetweenExclusive(a.lastDepreciatedPeriod, period)).toBe(1);
    }
  });

  it("posts one balanced depreciation entry per asset, dated at the end of the last depreciated month", () => {
    expect(assets.map((a) => [a.entry.description, a.entry.source])).toEqual([
      ["Penyusutan MacBook Pro Tim Engineering (seed)", "depreciation"],
      ["Penyusutan Server Rack Kantor Pusat (seed)", "depreciation"],
      ["Penyusutan AC Split Ruang Meeting (seed)", "depreciation"],
    ]);
    for (const a of assets) {
      expect(validateEntry(a.entry.lines)).toEqual([]);
      expect(a.entry.date).toBe("2026-10-31");
    }
    expect(assets[1].entry.lines).toEqual([
      { accountCode: "5-3000", debit: 4_500_000, credit: 0 },
      { accountCode: "1-2100", debit: 0, credit: 4_500_000 },
    ]);
  });

  it.each([
    ["2026-01-15T00:00:00Z", "2025-09-01", "2025-12", "2025-12-31"],
    ["2026-03-01T00:00:00Z", "2025-11-01", "2026-02", "2026-02-28"],
    ["2024-03-31T00:00:00Z", "2023-11-01", "2024-02", "2024-02-29"],
    ["2026-12-31T23:30:00Z", "2026-08-01", "2026-11", "2026-11-30"],
  ])(
    "keeps acquisition, period, and entry dates on the calendar at %s",
    (iso, acquiredDate, lastDepreciatedPeriod, entryDate) => {
      const [macbook] = buildSeedAssets(Date.parse(iso));
      expect([
        macbook.acquiredDate,
        macbook.lastDepreciatedPeriod,
        macbook.entry.date,
      ]).toEqual([acquiredDate, lastDepreciatedPeriod, entryDate]);
    },
  );
});

describe("buildSeedOperatingExpense (pure)", () => {
  it("posts one balanced cash expense entry inside the budget period", () => {
    const entry = buildSeedOperatingExpense(SEED_NOW);
    expect(entry).toEqual({
      date: "2026-11-28",
      description: "Beban operasional kantor bulan berjalan (seed)",
      source: "manual",
      paymentMethod: "cash",
      lines: [
        { accountCode: "5-2000", debit: 3_200_000, credit: 0 },
        { accountCode: "1-1000", debit: 0, credit: 3_200_000 },
      ],
    });
    expect(validateEntry(entry.lines)).toEqual([]);
    expect(entry.date.slice(0, 7)).toBe(buildSeedBudgets(SEED_NOW)[0].period);
  });
});

describe("account coverage across the finance seed (pure)", () => {
  const entries = [
    buildSeedOperatingExpense(SEED_NOW),
    ...buildSeedAssets(SEED_NOW).map((a) => a.entry),
  ];

  it("writes journal lines only to accounts in the chart of accounts", () => {
    // trialBalance melempar AccountingError untuk kode akun tanpa tipe.
    expect(() =>
      trialBalance(
        entries.map((e) => e.lines),
        CHART,
      ),
    ).not.toThrow();
  });

  it("debits a depreciation expense against an asset-side accumulation account", () => {
    expect(CHART["5-3000"]).toBe("expense");
    expect(CHART["1-2100"]).toBe("asset");
  });

  it("budgets every expense account the seed spends on", () => {
    const budgetCodes = buildSeedBudgets(SEED_NOW).map((b) => b.code);
    const spentCodes = entries
      .flatMap((e) => e.lines)
      .filter((l) => l.debit > 0)
      .map((l) => l.accountCode);
    for (const code of spentCodes) {
      expect(budgetCodes).toContain(code);
    }
  });

  it("keeps the whole seeded ledger balanced, the way the reports require", () => {
    // Entri #1 dari blok CoA dasar seed.ts: Dr Kas / Cr Pendapatan Jasa Rp5jt.
    const baseEntry = [
      { accountCode: "1-1000", debit: 5_000_000, credit: 0 },
      { accountCode: "4-1000", debit: 0, credit: 5_000_000 },
    ];
    const tb = trialBalance([baseEntry, ...entries.map((e) => e.lines)], CHART);
    // Neraca: aset = liabilitas + ekuitas + laba ditahan (pola balanceFromTb).
    // Saldo non-aset sudah di sisi normalnya; beban mengurangi RHS.
    const assets = tb.lines
      .filter((l) => l.type === "asset")
      .reduce((s, l) => s + l.balance, 0);
    const rhs = tb.lines
      .filter((l) => l.type !== "asset")
      .reduce((s, l) => s + (l.type === "expense" ? -l.balance : l.balance), 0);
    expect(tb.balanced).toBe(true);
    expect(assets).toBe(rhs);
  });
});
