/**
 * API notifikasi WhatsApp: "slip gaji siap" + pengumuman (stories 80-81),
 * lalu "presensi terlambat" + "penalti dicatat" (issue #21).
 *
 * Lapisan servis tipis di atas enqueueWhatsappMessage — org-guard, cek
 * sesi connected, FIFO outbox, idempotent resolve, dan audit bernomor
 * samar (maskPhone) semuanya diwarisi dari ./service.ts tanpa duplikasi.
 *
 * WIRING: tiga notifikasi HR (slip gaji, presensi terlambat, penalti)
 * dipanggil lewat ./hr-notify.ts setelah commit sukses, dan pengumuman
 * dipanggil best-effort secara chunked (`ANNOUNCE_MAX_RECIPIENTS = 500`,
 * dedupePrefix `ann:<id>`) dari `createAnnouncement` di
 * `src/lib/review/service.ts` — lihat docs/whatsapp-rollout.md.
 */
import { createHash } from "node:crypto";
import type { PenaltySeverity, WhatsappOutboxRow } from "@/db/schema";
import { PENALTY_SEVERITY_LABEL } from "@/lib/penalty/validate";
import {
  enqueueWhatsappBatch,
  enqueueWhatsappMessage,
  maskPhone,
  MAX_DEDUPE_KEY_LENGTH,
} from "./service";

/** Batas penerima per panggilan notifyAnnouncement (proteksi typo massal). */
export const ANNOUNCE_MAX_RECIPIENTS = 500;
/** Badan pengumuman dipotong agar ramah dibaca di WA. */
export const MAX_ANNOUNCEMENT_BODY_LENGTH = 1000;

/**
 * Normalisasi nomor Indonesia: buang spasi/tanda, `0...` -> `62...`,
 * pertahankan `+` bila ada. Kembalikan "" bila tidak ada digit.
 */
export function normalizePhone(raw: string): string {
  const trimmed = raw.trim();
  const plus = trimmed.startsWith("+") ? "+" : "";
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  return `${plus}${digits}`;
}

/** Valid: 7-16 digit (setelah normalisasi, tanpa `+`). */
export function isValidPhone(raw: string): boolean {
  const digits = normalizePhone(raw).replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 16;
}

/** Bangun isi pesan "slip gaji siap" — MURNI. */
export function buildPayslipReadyMessage(input: {
  employeeName: string;
  periodLabel: string;
  companyName?: string;
}): string {
  const company = input.companyName?.trim();
  const header = company ? `*${company}*\n` : "";
  return (
    `${header}Halo ${input.employeeName.trim()}, slip gaji periode ` +
    `${input.periodLabel.trim()} sudah tersedia. Silakan cek aplikasi untuk detailnya.`
  );
}

/** Bangun isi pesan "presensi terlambat" (issue #21) — MURNI. */
export function buildLateAttendanceMessage(input: {
  employeeName: string;
  /** "YYYY-MM-DD" */
  date: string;
  companyName?: string;
}): string {
  const company = input.companyName?.trim();
  const header = company ? `*${company}*\n` : "";
  return `${header}Halo ${input.employeeName.trim()}, presensi masuk Anda tanggal ${input.date.trim()} tercatat terlambat.`;
}

/** Bangun isi pesan "penalti dicatat" (issue #21) — MURNI. */
export function buildPenaltyIssuedMessage(input: {
  employeeName: string;
  severity: PenaltySeverity;
  points: number;
  reason: string;
  companyName?: string;
}): string {
  const company = input.companyName?.trim();
  const header = company ? `*${company}*\n` : "";
  return (
    `${header}Halo ${input.employeeName.trim()}, ada catatan pelanggaran baru untuk Anda.\n` +
    `Tingkat: ${PENALTY_SEVERITY_LABEL[input.severity]}\n` +
    `Poin: ${input.points}\n` +
    `Alasan: ${input.reason.trim()}`
  );
}

/** Bangun isi pesan pengumuman — MURNI (badan dipotong + elipsis). */
export function buildAnnouncementMessage(input: {
  title: string;
  body: string;
  companyName?: string;
}): string {
  const company = input.companyName?.trim();
  const header = company ? `*${company}*\n` : "";
  let body = input.body.trim().replace(/\s+\n/g, "\n");
  if (body.length > MAX_ANNOUNCEMENT_BODY_LENGTH) {
    body = `${body.slice(0, MAX_ANNOUNCEMENT_BODY_LENGTH - 1).trimEnd()}…`;
  }
  return `${header}*${input.title.trim()}*\n${body}`;
}

/**
 * Notifikasi 1:1 "slip gaji siap" (story 80). Melempar bila nomor invalid
 * atau sesi belum connected (dari enqueue).
 */
export async function notifyPayslipReady(
  userId: string,
  orgId: string,
  input: {
    phone: string;
    employeeName: string;
    periodLabel: string;
    companyName?: string;
    dedupeKey?: string;
  },
): Promise<WhatsappOutboxRow> {
  if (!isValidPhone(input.phone)) {
    throw new Error("Nomor WhatsApp karyawan tidak valid.");
  }
  if (!input.employeeName.trim() || !input.periodLabel.trim()) {
    throw new Error("Nama karyawan dan label periode wajib diisi.");
  }
  return enqueueWhatsappMessage(userId, orgId, {
    phone: normalizePhone(input.phone),
    message: buildPayslipReadyMessage(input),
    ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
  });
}

/**
 * Notifikasi 1:1 "presensi terlambat" (issue #21). Melempar bila nomor
 * invalid atau field wajib kosong (sesi belum connected ditolak enqueue).
 */
export async function notifyLateAttendance(
  userId: string,
  orgId: string,
  input: {
    phone: string;
    employeeName: string;
    /** "YYYY-MM-DD" */
    date: string;
    companyName?: string;
    dedupeKey?: string;
  },
): Promise<WhatsappOutboxRow> {
  if (!isValidPhone(input.phone)) {
    throw new Error("Nomor WhatsApp karyawan tidak valid.");
  }
  if (!input.employeeName.trim() || !input.date.trim()) {
    throw new Error("Nama karyawan dan tanggal presensi wajib diisi.");
  }
  return enqueueWhatsappMessage(userId, orgId, {
    phone: normalizePhone(input.phone),
    message: buildLateAttendanceMessage(input),
    ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
  });
}

/**
 * Notifikasi 1:1 "penalti dicatat" (issue #21). Melempar bila nomor
 * invalid atau field wajib kosong (sesi belum connected ditolak enqueue).
 */
export async function notifyPenaltyIssued(
  userId: string,
  orgId: string,
  input: {
    phone: string;
    employeeName: string;
    severity: PenaltySeverity;
    points: number;
    reason: string;
    companyName?: string;
    dedupeKey?: string;
  },
): Promise<WhatsappOutboxRow> {
  if (!isValidPhone(input.phone)) {
    throw new Error("Nomor WhatsApp karyawan tidak valid.");
  }
  if (!input.employeeName.trim() || !input.reason.trim()) {
    throw new Error("Nama karyawan dan alasan pelanggaran wajib diisi.");
  }
  return enqueueWhatsappMessage(userId, orgId, {
    phone: normalizePhone(input.phone),
    message: buildPenaltyIssuedMessage(input),
    ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
  });
}

export interface AnnounceResult {
  enqueued: WhatsappOutboxRow[];
  /** Nomor invalid yang dilewati (sudah disamarkan untuk audit/log). */
  skippedMasked: string[];
}

/**
 * Bentuk kunci dedupe pengumuman yang aman (<= 128 karakter) tanpa pernah
 * memotong akhiran nomor telepon (M22): nomor dikanonisasi menjadi digit murni
 * agar `+628...` dan `08...` menghasilkan kunci identik; bila prefix terlalu
 * panjang, prefix dipadatkan dengan hash SHA-256 pendek sehingga nomor utuh.
 */
function buildAnnouncementDedupeKey(prefix: string, digits: string): string {
  const full = `${prefix}:${digits}`;
  if (full.length <= MAX_DEDUPE_KEY_LENGTH) return full;
  const maxPrefixLen = MAX_DEDUPE_KEY_LENGTH - digits.length - 18;
  const hash = createHash("sha256").update(prefix).digest("hex").slice(0, 16);
  const head = maxPrefixLen > 0 ? `${prefix.slice(0, maxPrefixLen)}~` : "";
  return `${head}${hash}:${digits}`.slice(0, MAX_DEDUPE_KEY_LENGTH);
}

/**
 * Notifikasi pengumuman ke banyak staf (story 81). Nomor invalid dilewati
 * (dikembalikan samar di skippedMasked) agar satu nomor rusak tidak
 * menggagalkan seluruh pengumuman; melempar bila TIDAK ADA nomor valid.
 * M22: Menggunakan satu transaksi atomik `enqueueWhatsappBatch` (bukan 500
 * transaksi sekuensial) serta deduplikasi kanonik digit-only (`+62`/`08`).
 */
export async function notifyAnnouncement(
  userId: string,
  orgId: string,
  input: {
    phones: string[];
    title: string;
    body: string;
    companyName?: string;
    dedupePrefix?: string;
  },
): Promise<AnnounceResult> {
  if (!input.title.trim() || !input.body.trim()) {
    throw new Error("Judul dan isi pengumuman wajib diisi.");
  }
  if (input.phones.length === 0) {
    throw new Error("Daftar nomor tujuan kosong.");
  }
  if (input.phones.length > ANNOUNCE_MAX_RECIPIENTS) {
    throw new Error(
      `Maksimal ${ANNOUNCE_MAX_RECIPIENTS} penerima per pengumuman.`,
    );
  }
  const message = buildAnnouncementMessage(input);
  const valid: { phone: string; digits: string }[] = [];
  const seenDigits = new Set<string>();
  const skippedMasked: string[] = [];
  for (const raw of input.phones) {
    if (!isValidPhone(raw)) {
      skippedMasked.push(maskPhone(raw));
      continue;
    }
    const normalized = normalizePhone(raw);
    const digits = normalized.replace(/\D/g, "");
    if (seenDigits.has(digits)) continue;
    seenDigits.add(digits);
    valid.push({ phone: normalized, digits });
  }
  if (valid.length === 0) {
    throw new Error("Tidak ada nomor tujuan yang valid.");
  }
  const dedupePrefix = input.dedupePrefix?.trim();
  const enqueued = await enqueueWhatsappBatch(
    userId,
    orgId,
    valid.map(({ phone, digits }) => ({
      phone,
      message,
      ...(dedupePrefix
        ? { dedupeKey: buildAnnouncementDedupeKey(dedupePrefix, digits) }
        : {}),
    })),
    {
      action: "whatsapp.notify.announcement",
      metadata: {
        title: input.title.trim(),
        enqueued: valid.length,
        skipped: skippedMasked.length,
      },
    },
  );
  return { enqueued, skippedMasked };
}
