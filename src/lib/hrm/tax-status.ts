/**
 * Format resmi PTKP DJP (`TK0` -> `TK/0`, `K1` -> `K/1`, `KI1` -> `K/I/1`)
 * agar digit `0` tidak terbaca seperti huruf `O`.
 */
export function formatTaxStatus(code: string): string {
  const m = /^(TK|KI|K)(\d+)$/i.exec(code.trim());
  if (!m) return code;
  const prefix = m[1].toUpperCase() === "KI" ? "K/I" : m[1].toUpperCase();
  return `${prefix}/${m[2]}`;
}
