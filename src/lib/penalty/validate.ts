/**
 * Validasi murni poin penalti (SPEC #25) — nol impor server sehingga bisa
 * diuji tanpa DB. Aturan ganda dijaga di DB (check points 1..100).
 */

export const PENALTY_SEVERITIES = ["ringan", "sedang", "berat"] as const;

export type PenaltySeverityInput = (typeof PENALTY_SEVERITIES)[number];

export const PENALTY_SEVERITY_LABEL: Record<PenaltySeverityInput, string> = {
  ringan: "Ringan",
  sedang: "Sedang",
  berat: "Berat",
};

export const PENALTY_POINTS_MIN = 1;
export const PENALTY_POINTS_MAX = 100;

/** Batas alasan: cukup untuk satu kalimat pelanggaran, bukan esai. */
export const PENALTY_REASON_MAX_LENGTH = 500;
export const PENALTY_NOTE_MAX_LENGTH = 1000;

export class PenaltyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PenaltyValidationError";
  }
}

export function assertPenaltySeverity(value: string): PenaltySeverityInput {
  if (value === "ringan" || value === "sedang" || value === "berat") {
    return value;
  }
  throw new PenaltyValidationError("Tingkat pelanggaran tidak valid.");
}

export function assertPenaltyPoints(points: number): void {
  if (!Number.isInteger(points)) {
    throw new PenaltyValidationError("Poin harus bilangan bulat.");
  }
  if (points < PENALTY_POINTS_MIN || points > PENALTY_POINTS_MAX) {
    throw new PenaltyValidationError(
      `Poin harus ${PENALTY_POINTS_MIN}–${PENALTY_POINTS_MAX}.`,
    );
  }
}

/** Kembalikan alasan yang sudah di-trim; tolak kosong/terlalu panjang. */
export function assertPenaltyReason(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new PenaltyValidationError("Alasan pelanggaran wajib diisi.");
  }
  if (trimmed.length > PENALTY_REASON_MAX_LENGTH) {
    throw new PenaltyValidationError(
      `Alasan maksimal ${PENALTY_REASON_MAX_LENGTH} karakter.`,
    );
  }
  return trimmed;
}

/** Catatan opsional: "" → null; tolak bila terlalu panjang. */
export function assertPenaltyNote(note: string): string | null {
  const trimmed = note.trim();
  if (!trimmed) return null;
  if (trimmed.length > PENALTY_NOTE_MAX_LENGTH) {
    throw new PenaltyValidationError(
      `Catatan maksimal ${PENALTY_NOTE_MAX_LENGTH} karakter.`,
    );
  }
  return trimmed;
}

export function totalPenaltyPoints(rows: { points: number }[]): number {
  return rows.reduce((sum, r) => sum + r.points, 0);
}
