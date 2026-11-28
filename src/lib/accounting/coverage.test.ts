import { describe, it, expect } from "vitest";
import {
  AccountingError,
  accountBalance,
  assertISODate,
  MAX_LINE_AMOUNT,
  sumExact,
  trialBalance,
  validateEntry,
  type AccountType,
} from "./engine";

// Uji tepi (edge coverage) untuk gate cakupan modul uang 90%:
// menutup cabang validateEntry / trialBalance / sumExact / assertISODate
// yang belum tersentuh suite utama.

const TYPES: Record<string, AccountType> = {
  "1-1000": "asset",
  "2-1000": "liability",
  "3-1000": "equity",
  "4-1000": "revenue",
  "5-1000": "expense",
};

describe("validateEntry — tepi", () => {
  it("satu baris: tepat 1 error (early return)", () => {
    expect(
      validateEntry([{ accountCode: "1-1000", debit: 100, credit: 0 }]),
    ).toHaveLength(1);
  });

  it("NaN ditolak per baris dan dilewati saat akumulasi", () => {
    const errors = validateEntry([
      { accountCode: "1-1000", debit: NaN, credit: 0 },
      { accountCode: "4-1000", debit: 0, credit: 100 },
    ]);
    expect(errors.some((e) => e.includes("1-1000"))).toBe(true);
  });

  it("negatif di sisi credit saja tetap ditolak", () => {
    const errors = validateEntry([
      { accountCode: "1-1000", debit: 100, credit: 0 },
      { accountCode: "4-1000", debit: 0, credit: -100 },
    ]);
    expect(errors.some((e) => e.includes("4-1000"))).toBe(true);
  });

  it("baris nol + tak seimbang: dua error terakumulasi", () => {
    const errors = validateEntry([
      { accountCode: "1-1000", debit: 0, credit: 0 },
      { accountCode: "1-1000", debit: 100, credit: 0 },
      { accountCode: "4-1000", debit: 0, credit: 50 },
    ]);
    expect(errors).toHaveLength(2);
    expect(errors.some((e) => e.includes("tidak boleh 0"))).toBe(true);
    expect(errors.some((e) => e.includes("selisih 50)"))).toBe(true);
  });

  it("overflow sisi credit saja terdeteksi eksplisit", () => {
    const MAX = Number.MAX_SAFE_INTEGER;
    const errors = validateEntry([
      { accountCode: "1-1000", debit: 100, credit: 0 },
      { accountCode: "3-1000", debit: 0, credit: MAX },
      { accountCode: "3-1000", debit: 0, credit: 100 },
    ]);
    expect(errors.some((e) => e.includes("overflow"))).toBe(true);
  });

  it("pesan per-baris menyebut batas MAX_LINE_AMOUNT", () => {
    expect(MAX_LINE_AMOUNT).toBe(Number.MAX_SAFE_INTEGER);
    const errors = validateEntry([
      { accountCode: "1-1000", debit: MAX_LINE_AMOUNT + 1, credit: 0 },
      { accountCode: "3-1000", debit: 0, credit: 100 },
    ]);
    expect(errors.some((e) => e.includes(String(MAX_LINE_AMOUNT)))).toBe(true);
  });

  it("Infinity ditolak (bukan integer)", () => {
    const errors = validateEntry([
      { accountCode: "1-1000", debit: Infinity, credit: 0 },
      { accountCode: "3-1000", debit: 0, credit: Infinity },
    ]);
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("accountBalance — tepi", () => {
  it("tanpa baris: 0 untuk semua tipe", () => {
    for (const t of [
      "asset",
      "liability",
      "equity",
      "revenue",
      "expense",
    ] as const) {
      expect(accountBalance([], t)).toBe(0);
    }
  });

  it("asset dengan credit > debit: saldo negatif (overdrawn)", () => {
    expect(
      accountBalance(
        [{ accountCode: "1-1000", debit: 50, credit: 200 }],
        "asset",
      ),
    ).toBe(-150);
  });

  it("expense dengan credit > debit: saldo negatif", () => {
    expect(
      accountBalance(
        [{ accountCode: "5-1000", debit: 10, credit: 60 }],
        "expense",
      ),
    ).toBe(-50);
  });

  it("liability debit > credit: saldo negatif (kelebihan bayar)", () => {
    expect(
      accountBalance(
        [{ accountCode: "2-1000", debit: 300, credit: 100 }],
        "liability",
      ),
    ).toBe(-200);
  });
});

describe("trialBalance — tepi", () => {
  it("tanpa entri: seimbang, total 0, tanpa baris", () => {
    const tb = trialBalance([], TYPES);
    expect(tb.lines).toEqual([]);
    expect(tb.totalDebit).toBe(0);
    expect(tb.totalCredit).toBe(0);
    expect(tb.balanced).toBe(true);
  });

  it("lima tipe akun: saldo sisi normal + urutan kode", () => {
    const tb = trialBalance(
      [
        [
          { accountCode: "5-1000", debit: 400, credit: 0 },
          { accountCode: "1-1000", debit: 600, credit: 0 },
          { accountCode: "4-1000", debit: 0, credit: 500 },
          { accountCode: "2-1000", debit: 0, credit: 300 },
          { accountCode: "3-1000", debit: 0, credit: 200 },
        ],
      ],
      TYPES,
    );
    expect(tb.lines.map((l) => l.accountCode)).toEqual([
      "1-1000",
      "2-1000",
      "3-1000",
      "4-1000",
      "5-1000",
    ]);
    const byCode = Object.fromEntries(tb.lines.map((l) => [l.accountCode, l]));
    expect(byCode["1-1000"].balance).toBe(600);
    expect(byCode["2-1000"].balance).toBe(300);
    expect(byCode["3-1000"].balance).toBe(200);
    expect(byCode["4-1000"].balance).toBe(500);
    expect(byCode["5-1000"].balance).toBe(400);
    expect(tb.totalDebit).toBe(1000);
    expect(tb.totalCredit).toBe(1000);
    expect(tb.balanced).toBe(true);
  });

  it("agregasi lintas entri menumpuk debit & credit per akun", () => {
    const tb = trialBalance(
      [
        [
          { accountCode: "1-1000", debit: 700, credit: 0 },
          { accountCode: "4-1000", debit: 0, credit: 700 },
        ],
        [
          { accountCode: "1-1000", debit: 0, credit: 250 },
          { accountCode: "5-1000", debit: 250, credit: 0 },
        ],
        [
          { accountCode: "1-1000", debit: 50, credit: 0 },
          { accountCode: "4-1000", debit: 0, credit: 50 },
        ],
      ],
      TYPES,
    );
    const cash = tb.lines.find((l) => l.accountCode === "1-1000")!;
    expect(cash.debit).toBe(750);
    expect(cash.credit).toBe(250);
    expect(cash.balance).toBe(500);
    expect(tb.totalDebit).toBe(1000);
    expect(tb.totalCredit).toBe(1000);
    expect(tb.balanced).toBe(true);
  });

  it("akumulasi per-akun > MAX_SAFE ditolak eksplisit", () => {
    // trialBalance tidak memvalidasi input per baris; offset negatif di akun
    // lain menjaga TOTAL di bawah batas sehingga guard per-akun yang bicara.
    const big = 4_503_599_627_370_495; // 2^52-1
    expect(() =>
      trialBalance(
        [
          [
            { accountCode: "1-1000", debit: big, credit: 0 },
            { accountCode: "1-1000", debit: big + 2, credit: 0 },
            { accountCode: "5-1000", debit: -20, credit: 0 },
            { accountCode: "3-1000", debit: 0, credit: big },
            { accountCode: "3-1000", debit: 0, credit: big },
          ],
        ],
        TYPES,
      ),
    ).toThrow(/Akumulasi akun 1-1000 melebihi/);
  });

  it("error unmapped menyebut kode akun yang hilang", () => {
    let caught: unknown;
    try {
      trialBalance(
        [
          [
            { accountCode: "1-1000", debit: 10, credit: 0 },
            { accountCode: "8-8888", debit: 0, credit: 10 },
          ],
        ],
        TYPES,
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AccountingError);
    expect(String((caught as Error).message)).toContain("8-8888");
  });
});

describe("assertISODate — tepi", () => {
  it("label default 'Tanggal'", () => {
    expect(() => assertISODate("bukan-tanggal")).toThrow(/Tanggal/);
  });

  it("29 Feb tahun non-kabisat ditolak", () => {
    expect(() => assertISODate("2023-02-29")).toThrow(/kalender/);
    expect(() => assertISODate("2025-02-29")).toThrow(/kalender/);
  });

  it("bulan/hari 00 ditolak", () => {
    expect(() => assertISODate("2026-00-10")).toThrow(/kalender/);
    expect(() => assertISODate("2026-01-00")).toThrow(/kalender/);
  });

  it("spasi di sekitar tanggal ditolak format", () => {
    expect(() => assertISODate(" 2026-01-01")).toThrow(/YYYY-MM-DD/);
    expect(() => assertISODate("2026-01-01 ")).toThrow(/YYYY-MM-DD/);
  });

  it("batas tahun & hari akhir bulan lolos", () => {
    expect(assertISODate("2026-12-31")).toBe("2026-12-31");
    expect(assertISODate("2026-01-31")).toBe("2026-01-31");
    expect(assertISODate("2000-02-29")).toBe("2000-02-29");
  });
});

describe("sumExact — tepi", () => {
  it("campuran number & bigint + iterable generator", () => {
    function* gen(): Generator<number | bigint> {
      yield 10;
      yield 20n;
      yield -5;
    }
    expect(sumExact(gen())).toBe(25);
    expect(sumExact([100n, 23n])).toBe(123);
  });

  it("tepat di batas ±MAX_SAFE lolos", () => {
    expect(sumExact([Number.MAX_SAFE_INTEGER])).toBe(Number.MAX_SAFE_INTEGER);
    expect(sumExact([-Number.MAX_SAFE_INTEGER])).toBe(-Number.MAX_SAFE_INTEGER);
  });

  it("di bawah -MAX_SAFE ditolak eksplisit", () => {
    const big = 4_503_599_627_370_495; // 2^52-1
    expect(() => sumExact([-big, -big, -2])).toThrow(/MAX_SAFE/);
  });

  it("BigInt di atas MAX_SAFE ditolak (bukan dibulatkan)", () => {
    expect(() => sumExact([9_007_199_254_740_992n])).toThrow(/MAX_SAFE/);
  });
});
