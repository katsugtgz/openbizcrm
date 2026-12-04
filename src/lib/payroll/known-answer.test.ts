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

describe("TER bulanan PP 58/2023 & PMK 168/2023 — batas bracket", () => {
  // Kategori A (TK/0, TK/1, K/0): <= 5,4jt = 0%; <= 5,65jt = 0,25%; <= 10,05jt = 2%; > 1,4M = 34%
  // Kategori B (TK/2, TK/3, K/1, K/2): <= 6,2jt = 0%; <= 6,5jt = 0,25%; <= 9,2jt = 1%; > 1,405M = 34%
  // Kategori C (K/3, K/I/*): <= 6,6jt = 0%; <= 6,95jt = 0,25%; > 1,419M = 34%
  it("TK/0 tepat di batas 5,4jt = Rp0; Rp5.400.001 = 0,25% = Rp13.500", () => {
    expect(terTax(5_400_000, "TK/0")).toBe(0);
    expect(terTax(5_400_001, "TK/0")).toBe(13_500);
  });

  it("TK/2 tepat di batas 6,2jt = Rp0; Rp6.200.001 = 0,25% = Rp15.500", () => {
    expect(terTax(6_200_000, "TK/2")).toBe(0);
    expect(terTax(6_200_001, "TK/2")).toBe(15_500);
  });

  it("K/3 tepat di batas 6,6jt = Rp0; Rp6.600.001 = 0,25% = Rp16.500", () => {
    expect(terTax(6_600_000, "K/3")).toBe(0);
    expect(terTax(6_600_001, "K/3")).toBe(16_500);
  });

  it("TK/2 bruto 10jt (Kat B: 1,5%) = Rp150.000 < TK/0 bruto 10jt (Kat A: 2%) = Rp200.000", () => {
    expect(terTax(10_000_000, "TK/2")).toBe(150_000);
    expect(terTax(10_000_000, "TK/0")).toBe(200_000);
  });

  it("K/3 & K/I/3 bruto 2M (bracket atas > 1,419M, 34%): Rp680.000.000", () => {
    expect(terTax(2_000_000_000, "K/3")).toBe(680_000_000);
    expect(terTax(2_000_000_000, "K/I/3")).toBe(680_000_000);
  });

  it("bruto 0: pajak 0 untuk semua status", () => {
    expect(terTax(0, "TK/0")).toBe(0);
    expect(terTax(0, "K/I/3")).toBe(0);
  });
});

describe("THR gabungan TER bulanan PMK 168/2023 Ps. 15", () => {
  it("K/1 (Kat B) bruto rutin 6jt (0%) + THR 6jt => 12jt (3% = 360rb)", () => {
    expect(thrTax(6_000_000, "K/1", 6_000_000)).toBe(360_000);
  });

  it("K/2 (Kat B) bruto rutin 10jt (1,5% = 150rb) + THR 10jt => 20jt (8% = 1,6jt); selisih = 1,45jt", () => {
    expect(thrTax(10_000_000, "K/2", 10_000_000)).toBe(1_450_000);
  });

  it("TK/0 THR tunggal 5jt (<= 5,4jt) = Rp0; 10jt (2%) = Rp200.000", () => {
    expect(thrTax(5_000_000, "TK/0")).toBe(0);
    expect(thrTax(10_000_000, "TK/0")).toBe(200_000);
  });
});

describe("BPJS — tarif & batas upah (H19: JHT tanpa batas atas, JP cap Rp10.547.400)", () => {
  it("upah 20jt: kesehatan 120rb/480rb (cap 12jt), JHT 400rb (2% uncapped), JP 105.474 (cap 10.547.400)", () => {
    const r = bpjsEmployeeDeductions(20_000_000);
    expect(r.kesehatanEmployee).toBe(120_000);
    expect(r.kesehatanEmployer).toBe(480_000);
    expect(r.jhtEmployee).toBe(400_000);
    expect(r.jpEmployee).toBe(105_474);
    expect(r.employeeTotal).toBe(625_474);
  });

  it("upah 8jt (di bawah semua cap): kesehatan 80rb, JHT 160rb, JP 80rb", () => {
    const r = bpjsEmployeeDeductions(8_000_000);
    expect(r.kesehatanEmployee).toBe(80_000);
    expect(r.kesehatanEmployer).toBe(320_000);
    expect(r.jhtEmployee).toBe(160_000);
    expect(r.jpEmployee).toBe(80_000);
    expect(r.employeeTotal).toBe(320_000);
  });

  it("upah tepat di cap JP 10.547.400: kesehatan 105.474, JHT 210.948, JP 105.474", () => {
    const r = bpjsEmployeeDeductions(10_547_400);
    expect(r.kesehatanEmployee).toBe(105_474);
    expect(r.kesehatanEmployer).toBe(421_896);
    expect(r.jhtEmployee).toBe(210_948);
    expect(r.jpEmployee).toBe(105_474);
    expect(r.employeeTotal).toBe(421_896);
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

  it("pajak atas THR prorasi: THR 7 bulan (Rp3.027.500) + rutin Rp5.397.600 TK/1 = Rp126.377", () => {
    const thr = thrProration(BASE, 7, true);
    expect(thr).toBe(3_027_500);
    // Rutin 5.397.600 (Kat A 0% = 0); gabungan 8.425.100 (Kat A 1,5% = 126.377)
    expect(thrTax(thr, "TK/1", 5_397_600)).toBe(126_377);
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

  it("TK/0 (Kat A): bruto rutin 5.428.571 + kesEmployer 217.143 = 5.645.714 (0,25% = 14.114); + THR 3jt = 8.645.714 (1,75% = 151.300)", () => {
    expect(slip.taxMonthly).toBe(14_114);
    expect(slip.taxThr).toBe(137_186);
  });

  it("BPJS atas 5.428.571: 54.286 + 108.571 + 54.286 = Rp217.143", () => {
    expect(slip.bpjs.kesehatanEmployee).toBe(54_286);
    expect(slip.bpjs.kesehatanEmployer).toBe(217_143);
    expect(slip.bpjs.jhtEmployee).toBe(108_571);
    expect(slip.bpjs.jpEmployee).toBe(54_286);
    expect(slip.bpjs.employeeTotal).toBe(217_143);
    expect(slip.deductions).toBe(368_443);
  });

  it("net = 8.428.571 - 368.443 = Rp8.060.128", () => {
    expect(slip.net).toBe(8_060_128);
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

  it("TER Kat A bruto pajak 5.670.000 + 207.600 = 5.877.600 (0,5% = Rp29.388); BPJS = Rp207.600", () => {
    expect(slip.taxMonthly).toBe(29_388);
    expect(slip.taxThr).toBe(0);
    expect(slip.bpjs.employeeTotal).toBe(207_600);
    expect(slip.deductions).toBe(236_988);
  });

  it("net = 5.670.000 - 236.988 = Rp5.433.012", () => {
    expect(slip.net).toBe(5_433_012);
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
