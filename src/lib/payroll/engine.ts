// Pure payroll engine — Indonesian rules (UU 13/2003, PP 58/2023, PMK 168/2023,
// Perpres 20/2018, PP 86/2015, PP 45/2015, PP 46/2015). NO DB imports; semua
// uang integer rupiah. Intermediate arithmetic uses BigInt (L22) to prevent
// MAX_SAFE_INTEGER multiply overflows.
import { assertSafeAmount, MoneyError } from "@/lib/money";
import {
  TER_BULANAN,
  terRateBps,
  BPJS_KESEHATAN,
  BPJS_TK,
  OVERTIME,
  type TerStatus,
} from "./reference-tables";

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

/** Floor integer division for non-negative BigInt values with safe-int check. */
function floorDivBigInt(num: bigint, den: bigint, label: string): number {
  const q = num / den;
  if (q < 0n || q > MAX_SAFE_BIG) {
    throw new MoneyError(`${label} melebihi batas integer aman.`);
  }
  return Number(q);
}

/** Round-half-up integer division for non-negative BigInt values (matches Math.round). */
function roundDivBigInt(num: bigint, den: bigint, label: string): number {
  const q = (num * 2n + den) / (2n * den);
  if (q < 0n || q > MAX_SAFE_BIG) {
    throw new MoneyError(`${label} melebihi batas integer aman.`);
  }
  return Number(q);
}

/** Safe addition of non-negative integer amounts using BigInt overflow check. */
function safeSum(values: readonly number[], label: string): number {
  let total = 0n;
  for (const v of values) {
    assertSafeAmount(v, label);
    total += BigInt(v);
  }
  if (total > MAX_SAFE_BIG) {
    throw new MoneyError(`${label} terlalu besar (> Number.MAX_SAFE_INTEGER).`);
  }
  return Number(total);
}

/** Hari kerja default per bulan (prorasi izin). ponytail: jadikan input
 * konfigurasi org bila kebijakan hari kerja berbeda per organisasi. */
export const DEFAULT_WORKING_DAYS = 21;

export type TaxStatusCode =
  "TK0" | "TK1" | "TK2" | "TK3" | "KI0" | "KI1" | "KI2" | "KI3";

/** "TK0" (enum DB) -> "TK/0" (kunci tabel TER). */
export function terStatusFromTaxStatus(code: TaxStatusCode): TerStatus {
  const m: Record<TaxStatusCode, TerStatus> = {
    TK0: "TK/0",
    TK1: "TK/1",
    TK2: "TK/2",
    TK3: "TK/3",
    KI0: "K/I/0",
    KI1: "K/I/1",
    KI2: "K/I/2",
    KI3: "K/I/3",
  };
  return m[code];
}

// ---------------------------------------------------------------------------
// Lembur
// ---------------------------------------------------------------------------

/** Upah lembur rupiah. weekdayHours pakai tarif hari kerja biasa,
 * restdayHours pakai tarif hari libur. Jam harus integer >= 0. */
export function overtimePay(
  baseSalary: number,
  weekdayHours: number,
  restdayHours: number,
): number {
  assertSafeAmount(baseSalary, "Gaji pokok");
  for (const h of [weekdayHours, restdayHours]) {
    if (!Number.isInteger(h) || h < 0) {
      throw new Error("Jam lembur harus integer >= 0.");
    }
  }
  let units = 0n;
  for (let h = 1; h <= weekdayHours; h++)
    units += BigInt(OVERTIME.weekdayHourBps(h));
  for (let h = 1; h <= restdayHours; h++)
    units += BigInt(OVERTIME.restDayHourBps(h));
  return roundDivBigInt(
    BigInt(baseSalary) * units,
    BigInt(OVERTIME.hourlyWageDivisor) * 100n,
    "Upah lembur",
  );
}

// ---------------------------------------------------------------------------
// Prorasi gaji (izin tidak dibayar) & THR
// ---------------------------------------------------------------------------

/** Gaji diprorasi: floor(gaji x (workingDays - unpaidLeaveDays) / workingDays).
 * UU 13/2003 Ps. 93: upah tidak dibayar bila pekerja tidak bekerja. */
export function prorateBase(
  baseSalary: number,
  unpaidLeaveDays: number,
  workingDays = DEFAULT_WORKING_DAYS,
): number {
  assertSafeAmount(baseSalary, "Gaji pokok");
  if (!Number.isInteger(unpaidLeaveDays) || unpaidLeaveDays < 0) {
    throw new Error("Hari izin tidak dibayar harus integer >= 0.");
  }
  if (unpaidLeaveDays > workingDays) {
    throw new Error("Hari izin melebihi hari kerja.");
  }
  return floorDivBigInt(
    BigInt(baseSalary) * BigInt(workingDays - unpaidLeaveDays),
    BigInt(workingDays),
    "Gaji prorasi",
  );
}

/** THR proporsional Perpres 20/2018: <12 bulan => floor(upah x bulan/12),
 * >=12 => penuh; <1 bulan atau includeThr false => 0. */
export function thrProration(
  baseSalary: number,
  monthsWorked: number,
  includeThr: boolean,
): number {
  assertSafeAmount(baseSalary, "Gaji pokok");
  if (!Number.isInteger(monthsWorked) || monthsWorked < 0) {
    throw new Error("Masa kerja harus integer >= 0 bulan.");
  }
  if (!includeThr || monthsWorked < 1) return 0;
  if (monthsWorked >= 12) return baseSalary;
  return floorDivBigInt(BigInt(baseSalary) * BigInt(monthsWorked), 12n, "THR");
}

// ---------------------------------------------------------------------------
// PPh 21 TER
// ---------------------------------------------------------------------------

/** TER bulanan atas penghasilan bruto bulanan (PP 58/2023 & PMK 168/2023 Ps. 15–16). */
export function terTax(bruto: number, status: TerStatus): number {
  assertSafeAmount(bruto, "Penghasilan bruto");
  const bps = terRateBps(TER_BULANAN, bruto, status);
  return roundDivBigInt(BigInt(bruto) * BigInt(bps), 10_000n, "PPh 21 TER");
}

/**
 * H19: PPh 21 atas THR pegawai tetap dihitung digabung ke bruto bulanan
 * menggunakan TER bulanan (PMK 168/2023 Pasal 15), bukan TER harian.
 * Mengembalikan selisih pajak tambahan akibat THR:
 * `terTax(regularTaxableGross + thrAmount, status) - terTax(regularTaxableGross, status)`.
 */
export function thrTax(
  thrAmount: number,
  status: TerStatus,
  regularTaxableGross = 0,
): number {
  assertSafeAmount(thrAmount, "THR");
  assertSafeAmount(regularTaxableGross, "Penghasilan bruto rutin");
  if (thrAmount === 0) return 0;
  const combined = safeSum(
    [regularTaxableGross, thrAmount],
    "Bruto gabungan THR",
  );
  const totalTax = terTax(combined, status);
  const baseTax =
    regularTaxableGross > 0 ? terTax(regularTaxableGross, status) : 0;
  return Math.max(0, totalTax - baseTax);
}

// ---------------------------------------------------------------------------
// BPJS
// ---------------------------------------------------------------------------

export interface BpjsBreakdown {
  kesehatanEmployee: number;
  kesehatanEmployer: number;
  jhtEmployee: number;
  jpEmployee: number;
  /** Total potongan dari gaji pegawai. */
  employeeTotal: number;
}

/**
 * Iuran BPJS atas upah (gaji pokok prorasi):
 * - BPJS Kesehatan: dibatasi kelas Rp12.000.000 (1% pegawai, 4% pemberi kerja).
 * - BPJS JHT (PP 46/2015): 2% pegawai TANPA batas atas upah (H19).
 * - BPJS JP (PP 45/2015): 1% pegawai dibatasi `BPJS_TK.wageCapJp`.
 */
export function bpjsEmployeeDeductions(wage: number): BpjsBreakdown {
  assertSafeAmount(wage, "Upah BPJS");
  const kes = BPJS_KESEHATAN.categories.penerimaUpahUmum;
  const kesBase = Math.min(wage, BPJS_KESEHATAN.wageCapClass1);
  const jpBase = Math.min(wage, BPJS_TK.wageCapJp);
  const kesehatanEmployee = roundDivBigInt(
    BigInt(kesBase) * BigInt(kes.employeeBps),
    10_000n,
    "BPJS Kesehatan pegawai",
  );
  const kesehatanEmployer = roundDivBigInt(
    BigInt(kesBase) * BigInt(kes.employerBps),
    10_000n,
    "BPJS Kesehatan pemberi kerja",
  );
  // H19: JHT has NO statutory wage cap (PP 46/2015) — apply 2% to full wage.
  const jhtEmployee = roundDivBigInt(
    BigInt(wage) * BigInt(BPJS_TK.jht.employeeBps),
    10_000n,
    "BPJS JHT pegawai",
  );
  const jpEmployee = roundDivBigInt(
    BigInt(jpBase) * BigInt(BPJS_TK.jp.employeeBps),
    10_000n,
    "BPJS JP pegawai",
  );
  return {
    kesehatanEmployee,
    kesehatanEmployer,
    jhtEmployee,
    jpEmployee,
    employeeTotal: safeSum(
      [kesehatanEmployee, jhtEmployee, jpEmployee],
      "Total iuran BPJS pegawai",
    ),
  };
}

// ---------------------------------------------------------------------------
// Payslip utuh
// ---------------------------------------------------------------------------

export interface PayslipInput {
  employeeId: string;
  name: string;
  taxStatus: TaxStatusCode;
  /** Gaji pokok bulanan sebelum prorasi. */
  baseSalary: number;
  unpaidLeaveDays: number;
  weekdayOvertimeHours: number;
  restdayOvertimeHours: number;
  monthsWorked: number;
  includeThr: boolean;
  /** Potongan cicilan pinjaman karyawan (opsional, default 0). */
  loanDeduction?: number;
}

export interface Payslip extends PayslipInput {
  proratedBase: number;
  overtime: number;
  thr: number;
  /** proratedBase + overtime + thr. */
  gross: number;
  taxMonthly: number;
  taxThr: number;
  bpjs: BpjsBreakdown;
  /** Potongan cicilan pinjaman yang benar-benar dipotong dari gaji bersih. */
  loanDeduction?: number;
  /** taxMonthly + taxThr + bpjs.employeeTotal + loanDeduction. */
  deductions: number;
  /** gross - deductions. */
  net: number;
}

export function computePayslip(input: PayslipInput): Payslip {
  const proratedBase = prorateBase(input.baseSalary, input.unpaidLeaveDays);
  const overtime = overtimePay(
    input.baseSalary,
    input.weekdayOvertimeHours,
    input.restdayOvertimeHours,
  );
  const thr = thrProration(
    input.baseSalary,
    input.monthsWorked,
    input.includeThr,
  );
  const gross = safeSum([proratedBase, overtime, thr], "Gaji bruto");
  const bpjs = bpjsEmployeeDeductions(proratedBase);
  const status = terStatusFromTaxStatus(input.taxStatus);
  // H19: Employer-paid BPJS Kesehatan (4%) is statutory taxable gross under UU PPh
  // & PMK 168/2023; THR is taxed combined into TER Bulanan (taxMonthly + taxThr ==
  // terTax(proratedBase + overtime + kesehatanEmployer + thr)).
  const regularTaxableGross = safeSum(
    [proratedBase, overtime, bpjs.kesehatanEmployer],
    "Penghasilan bruto pajak rutin",
  );
  const taxMonthly = terTax(regularTaxableGross, status);
  const taxThr = thrTax(thr, status, regularTaxableGross);
  const rawLoan = input.loanDeduction ?? 0;
  assertSafeAmount(rawLoan, "Potongan pinjaman");
  const statutoryDeductions = safeSum(
    [taxMonthly, taxThr, bpjs.employeeTotal],
    "Potongan wajib",
  );
  const loanDeduction = Math.min(
    rawLoan,
    Math.max(0, gross - statutoryDeductions),
  );
  const deductions = safeSum(
    [statutoryDeductions, loanDeduction],
    "Total potongan",
  );
  return {
    ...input,
    loanDeduction,
    proratedBase,
    overtime,
    thr,
    gross,
    taxMonthly,
    taxThr,
    bpjs,
    deductions,
    net: Math.max(0, gross - deductions),
  };
}
