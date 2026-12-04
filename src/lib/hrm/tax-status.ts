import { terStatusFromTaxStatus } from "@/lib/payroll/engine";

/**
 * Format resmi PTKP DJP (`TK0` -> `TK/0`, `K1` -> `K/1`, `KI1` -> `K/I/1`)
 * agar digit `0` tidak terbaca seperti huruf `O`.
 */
export function formatTaxStatus(code: string): string {
  return terStatusFromTaxStatus(code) ?? code;
}
