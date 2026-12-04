/**
 * Pure date, timezone (WIB / Asia/Jakarta = UTC+7 fixed), and period helpers.
 * Zero DB, Node, or Next.js imports so Client Components can import safely.
 */

export const JAKARTA_OFFSET_MINUTES = 7 * 60;
export const JAKARTA_OFFSET_MS = JAKARTA_OFFSET_MINUTES * 60_000;

export class InvalidDateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidDateError";
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Tanggal kalender WIB "YYYY-MM-DD". */
export function jakartaDateISO(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + JAKARTA_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

/** Bulan kalender WIB "YYYY-MM". */
export function jakartaMonthISO(date: Date = new Date()): string {
  return jakartaDateISO(date).slice(0, 7);
}

/**
 * Validasi format "YYYY-MM-DD" dan tanggal kalender nyata (menolak e.g.
 * "2026-02-30" yang lolos Date.parse).
 */
export function assertISODate(
  dateISO: string,
  label = "Tanggal",
  createError?: (message: string) => Error,
): string {
  const fail = (message: string): never => {
    throw createError ? createError(message) : new InvalidDateError(message);
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) {
    fail(`${label} harus format YYYY-MM-DD.`);
  }
  const [y, m, d] = dateISO.split("-").map(Number);
  const roundTrip = new Date(Date.UTC(y, m - 1, d));
  if (
    roundTrip.getUTCFullYear() !== y ||
    roundTrip.getUTCMonth() !== m - 1 ||
    roundTrip.getUTCDate() !== d
  ) {
    fail(`${label} bukan tanggal kalender valid.`);
  }
  return dateISO;
}

export const MONTHS = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

export const MONTH_NUMBERS = [
  "01",
  "02",
  "03",
  "04",
  "05",
  "06",
  "07",
  "08",
  "09",
  "10",
  "11",
  "12",
] as const;

/** Nama bulan Indonesia untuk angka 1..12. */
export function monthName(month: number): string {
  return MONTHS[month - 1] ?? "";
}

/** Validasi periode "YYYY-MM" (bulan 01..12); nilai lain -> undefined. */
export function periodFromRaw(raw: string | undefined): string | undefined {
  if (!raw || !/^\d{4}-\d{2}$/.test(raw)) return undefined;
  const month = Number(raw.slice(5));
  return month >= 1 && month <= 12 ? raw : undefined;
}

/** Format waktu kanonis WIB: "YYYY-MM-DD HH:mm WIB". */
export function formatWIB(date: Date): string {
  const shifted = new Date(date.getTime() + JAKARTA_OFFSET_MS);
  return `${shifted.toISOString().replace("T", " ").slice(0, 16)} WIB`;
}

const WIB_DATE_FMT = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Asia/Jakarta",
});

/** Bagian waktu WIB untuk grup/timestamp pesan UI. */
export function formatWIBParts(date: Date): {
  full: string;
  dateLabel: string;
  timeLabel: string;
} {
  const shifted = new Date(date.getTime() + JAKARTA_OFFSET_MS);
  const iso = shifted.toISOString();
  const timeLabel = iso.slice(11, 16);
  const dateLabel = WIB_DATE_FMT.format(date);
  return {
    full: `${iso.slice(0, 10)} ${timeLabel} WIB`,
    dateLabel,
    timeLabel,
  };
}

/** "YYYY-MM" untuk bulan sebelumnya / berikutnya. */
export function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}
