import { describe, it, expect } from "vitest";
import {
  bpjsEmployeeDeductions,
  computePayslip,
  overtimePay,
  prorateBase,
  terTax,
  thrProration,
  thrTax,
  type PayslipInput,
} from "./engine";
import { terRateBps } from "./reference-tables";

// Known-answer tables: kasus hitung nyata dengan output IDR ekspektasi,
// dihitung tangan dari regulasi (bukan dari output engine).
// Sumber angka: src/lib/payroll/PAYROLL-SOURCES.md.
// Gaji pokok uji: habis dibagi 173 => upah/jam = Rp30.000 persis.
const BASE = 5_190_000;

describe("TER bulanan PMK 168/2023 Ps. 16 — batas bracket", () => {
  // Bracket: (—, 53,9jt], (53,9jt, 565jt], (565jt, 5,895M], (5,895M, —).
  // TK/2: 50 / 150 / 200 / 200 bps.
  it("TK/2 tepat di batas bracket 1: 53,9jt x 0,5% = Rp269.500", () => {
    expect(terTax(53_900_000, "TK/2")).toBe(269_500);
  });

  it("TK/2 Rp1 di atas batas: bracket 2, 53.900.001 x 1,5% = Rp808.500", () => {
    expect(terTax(53_900_001, "TK/2")).toBe(808_500);
  });

  it("TK/2 di batas bracket 2: 565jt x 1,5% = Rp8.475.000", () => {
    expect(terTax(565_000_000, "TK/2")).toBe(8_475_000);
  });

  it("TK/2 Rp1 di atas batas 2: bracket 3, 2% = Rp11.300.000", () => {
    expect(terTax(565_000_001, "TK/2")).toBe(11_300_000);
  });

  it("K/3 bruto 6M (bracket atas, 375 bps): Rp225.000.000", () => {
    expect(terTax(6_000_000_000, "K/3")).toBe(225_000_000);
  });

  it("K/I/3 bruto 6M (bracket atas, 450 bps): Rp270.000.000", () => {
    expect(terTax(6_000_000_000, "K/I/3")).toBe(270_000_000);
  });

  it("bruto 0: pajak 0 untuk semua status", () => {
    expect(terTax(0, "TK/0")).toBe(0);
    expect(terTax(0, "K/I/3")).toBe(0);
  });
});

describe("TER harian PMK 168/2023 Ps. 17 — batas bracket THR", () => {
  // Bracket: (—, 2,5jt], (2,5jt, 24,5jt], (24,5jt, 47,5jt],
  // (47,5jt, 505jt], (505jt, —). K/1: 0 / 50 / 100 / 150 / 200 bps.
  it("K/1 THR 2,5jt: bracket 1 tarif 0 = Rp0", () => {
    expect(thrTax(2_500_000, "K/1")).toBe(0);
  });

  it("K/1 THR 2.500.001: bracket 2, 0,5% = Rp12.500", () => {
    expect(thrTax(2_500_001, "K/1")).toBe(12_500);
  });

  it("K/2 THR 47,5jt (bracket 3, 150 bps): Rp712.500", () => {
    expect(thrTax(47_500_000, "K/2")).toBe(712_500);
  });

  it("K/I/3 THR 600jt (bracket atas, 450 bps): Rp27.000.000", () => {
    expect(thrTax(600_000_000, "K/I/3")).toBe(27_000_000);
  });

  it("TK/0 harian: 0 s/d 24,5jt; 25 bps di 47,5jt; 50 bps di atas 47,5jt", () => {
    expect(thrTax(24_500_000, "TK/0")).toBe(0);
    expect(thrTax(47_500_000, "TK/0")).toBe(118_750);
    expect(thrTax(600_000_000, "TK/0")).toBe(3_000_000);
  });
});

describe("BPJS — tarif & batas upah", () => {
  it("upah 20jt (di atas semua cap): kesehatan 120rb/480rb, JHT 200.846, JP 100.423", () => {
    const r = bpjsEmployeeDeductions(20_000_000);
    expect(r.kesehatanEmployee).toBe(120_000);
    expect(r.kesehatanEmployer).toBe(480_000);
    expect(r.jhtEmployee).toBe(200_846);
    expect(r.jpEmployee).toBe(100_423);
    expect(r.employeeTotal).toBe(421_269);
  });

  it("upah 8jt (di bawah semua cap): kesehatan 80rb, JHT 160rb, JP 80rb", () => {
    const r = bpjsEmployeeDeductions(8_000_000);
    expect(r.kesehatanEmployee).toBe(80_000);
    expect(r.kesehatanEmployer).toBe(320_000);
    expect(r.jhtEmployee).toBe(160_000);
    expect(r.jpEmployee).toBe(80_000);
    expect(r.employeeTotal).toBe(320_000);
  });

  it("upah tepat di cap JHT/JP 10.042.300: total pegawai Rp401.692", () => {
    const r = bpjsEmployeeDeductions(10_042_300);
    expect(r.kesehatanEmployee).toBe(100_423);
    expect(r.kesehatanEmployer).toBe(401_692);
    expect(r.jhtEmployee).toBe(200_846);
    expect(r.jpEmployee).toBe(100_423);
    expect(r.employeeTotal).toBe(401_692);
  });

  it("upah 0: semua iuran 0", () => {
    const r = bpjsEmployeeDeductions(0);
    expect(r.employeeTotal).toBe(0);
    expect(r.kesehatanEmployer).toBe(0);
  });
});

describe("THR Perpres 20/2018 — prorasi", () => {
  it("1 bulan: floor(5jt/12) = Rp416.666", () => {
    expect(thrProration(5_000_000, 1, true)).toBe(416_666);
  });

  it("5 bulan dari 7,5jt: floor(37,5jt/12) = Rp3.125.000", () => {
    expect(thrProration(7_500_000, 5, true)).toBe(3_125_000);
  });

  it("11 bulan: floor(55jt/12) = Rp4.583.333", () => {
    expect(thrProration(5_000_000, 11, true)).toBe(4_583_333);
  });

  it("13 bulan: penuh (aturan >= 12 bulan)", () => {
    expect(thrProration(5_000_000, 13, true)).toBe(5_000_000);
  });

  it("pajak atas THR prorasi: THR 7 bulan (Rp3.027.500) TK/1 = Rp7.569", () => {
    const thr = thrProration(BASE, 7, true);
    expect(thr).toBe(3_027_500);
    expect(thrTax(thr, "TK/1")).toBe(7_569);
  });
});

describe("Lembur UU 13/2003 Ps. 78(2) — multiplier", () => {
  it("hari kerja 5 jam: (1,5 + 4x2) = 9,5 x Rp30.000 = Rp285.000", () => {
    expect(overtimePay(BASE, 5, 0)).toBe(285_000);
  });

  it("hari libur 12 jam penuh: (16 + 4x3) = 28 x Rp30.000 = Rp840.000", () => {
    expect(overtimePay(BASE, 0, 12)).toBe(840_000);
  });

  it("hari libur 14 jam: (28 + 2x4) = 36 x Rp30.000 = Rp1.080.000", () => {
    expect(overtimePay(BASE, 0, 14)).toBe(1_080_000);
  });

  it("gaji tak habis dibagi 173: 6jt/173 x 1,5 dibulatkan = Rp52.023", () => {
    expect(overtimePay(6_000_000, 1, 0)).toBe(52_023);
  });

  it("0 jam: Rp0", () => {
    expect(overtimePay(BASE, 0, 0)).toBe(0);
  });
});

describe("Slip gaji utuh — profil known-answer #2 (TK0, izin 2 hari, THR 6 bulan)", () => {
  const input: PayslipInput = {
    employeeId: "ka-2",
    name: "Sari",
    taxStatus: "TK0",
    baseSalary: 6_000_000,
    unpaidLeaveDays: 2,
    weekdayOvertimeHours: 0,
    restdayOvertimeHours: 0,
    monthsWorked: 6,
    includeThr: true,
  };
  const slip = computePayslip(input);

  it("prorasi: floor(6jt x 19/21) = Rp5.428.571; THR = Rp3.000.000", () => {
    expect(slip.proratedBase).toBe(5_428_571);
    expect(slip.overtime).toBe(0);
    expect(slip.thr).toBe(3_000_000);
    expect(slip.gross).toBe(8_428_571);
  });

  it("TK/0: TER bulanan & THR = 0", () => {
    expect(slip.taxMonthly).toBe(0);
    expect(slip.taxThr).toBe(0);
  });

  it("BPJS atas 5.428.571: 54.286 + 108.571 + 54.286 = Rp217.143", () => {
    expect(slip.bpjs.kesehatanEmployee).toBe(54_286);
    expect(slip.bpjs.kesehatanEmployer).toBe(217_143);
    expect(slip.bpjs.jhtEmployee).toBe(108_571);
    expect(slip.bpjs.jpEmployee).toBe(54_286);
    expect(slip.bpjs.employeeTotal).toBe(217_143);
    expect(slip.deductions).toBe(217_143);
  });

  it("net = 8.428.571 - 217.143 = Rp8.211.428", () => {
    expect(slip.net).toBe(8_211_428);
  });
});

describe("Slip gaji utuh — profil known-answer #3 (TK1, lembur libur 8 jam, tanpa THR)", () => {
  const input: PayslipInput = {
    employeeId: "ka-3",
    name: "Andi",
    taxStatus: "TK1",
    baseSalary: BASE,
    unpaidLeaveDays: 0,
    weekdayOvertimeHours: 0,
    restdayOvertimeHours: 8,
    monthsWorked: 3,
    includeThr: false,
  };
  const slip = computePayslip(input);

  it("bruto: 5.190.000 + 480.000 + 0 = Rp5.670.000", () => {
    expect(slip.proratedBase).toBe(BASE);
    expect(slip.overtime).toBe(480_000);
    expect(slip.thr).toBe(0);
    expect(slip.gross).toBe(5_670_000);
  });

  it("TER 5.670.000 TK/1 (25 bps) = Rp14.175; BPJS = Rp207.600", () => {
    expect(slip.taxMonthly).toBe(14_175);
    expect(slip.taxThr).toBe(0);
    expect(slip.bpjs.employeeTotal).toBe(207_600);
    expect(slip.deductions).toBe(221_775);
  });

  it("net = 5.670.000 - 221.775 = Rp5.448.225", () => {
    expect(slip.net).toBe(5_448_225);
  });
});

describe("Guard defensif (menutup cabang uncovered gate uang)", () => {
  it("THR menolak masa kerja negatif / non-integer", () => {
    expect(() => thrProration(BASE, -1, true)).toThrow(/integer >= 0/);
    expect(() => thrProration(BASE, 1.5, true)).toThrow(/integer >= 0/);
  });

  it("TER menolak tabel tak lengkap (tanpa bracket cocok)", () => {
    expect(() => terRateBps([], 1_000_000, "TK/0")).toThrow(/tidak lengkap/);
  });
});

describe("Prorasi — presisi floor", () => {
  it("1 hari izin dari 21: floor(5.190.000 x 20/21) = Rp4.942.857", () => {
    expect(prorateBase(BASE, 1)).toBe(4_942_857);
  });

  it("20 hari izin: floor(5.190.000/21) = Rp247.142", () => {
    expect(prorateBase(BASE, 20)).toBe(247_142);
  });
});
