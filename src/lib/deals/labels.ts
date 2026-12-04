/**
 * Pure CRM deal & quotation labels, stage normalization, and transition rules.
 * Shared between RSC pages and client components (no "use client", no @/db).
 */

export type DealStatus = "open" | "won" | "lost";
export type QuotationStatus = "draft" | "sent" | "accepted" | "rejected";
export type ActivityType = "call" | "meeting" | "task" | "note";

/** Tahap default pipeline per-company (sesuai spesifikasi CRM). */
export const DEFAULT_STAGE_NAMES = [
  "Leads Baru",
  "Sudah Dihubungi",
  "Dijadwalkan Meeting",
  "Quotation Dikirim",
  "Close Won",
  "Close Lost",
] as const;

/** Samakan nama stage sebelum dibanding: spasi tepi + kapitalisasi diabaikan. */
export function normalizeStageName(name: string): string {
  return name.trim().toLowerCase();
}

/** Tahap won/lost dikenali dari nama stage Close Won / Close Lost. */
export function stageOutcome(stageName: string): DealStatus {
  const norm = normalizeStageName(stageName);
  if (norm === "close won") return "won";
  if (norm === "close lost") return "lost";
  return "open";
}

export interface DealStatusMeta {
  label: string;
  variant: "warning" | "success" | "destructive" | "neutral";
}

export const DEAL_STATUS_META: Record<DealStatus, DealStatusMeta> = {
  open: { label: "Terbuka", variant: "warning" },
  won: { label: "Menang", variant: "success" },
  lost: { label: "Kalah", variant: "destructive" },
};

export function dealStatusMeta(status: string): DealStatusMeta {
  return (
    DEAL_STATUS_META[status as DealStatus] ?? {
      label: status,
      variant: "neutral",
    }
  );
}

export const QUOT_LABEL: Record<string, string> = {
  draft: "Draf",
  sent: "Terkirim",
  accepted: "Diterima",
  rejected: "Ditolak",
};

/** Transisi quotation valid: draft -> sent -> (accepted | rejected). */
export const NEXT_QUOTATION_STATUS: Record<
  QuotationStatus,
  readonly { value: QuotationStatus; label: string }[]
> = {
  draft: [{ value: "sent", label: "Kirim Quotation" }],
  sent: [
    { value: "accepted", label: "Quotation Diterima" },
    { value: "rejected", label: "Quotation Ditolak" },
  ],
  accepted: [],
  rejected: [],
};

export const ACTIVITY_TYPE_OPTIONS: readonly {
  value: ActivityType;
  label: string;
}[] = [
  { value: "call", label: "Telepon" },
  { value: "meeting", label: "Meeting" },
  { value: "task", label: "Tugas" },
  { value: "note", label: "Catatan" },
];

export const ACTIVITY_TYPE_LABEL: Record<string, string> = Object.fromEntries(
  ACTIVITY_TYPE_OPTIONS.map((opt) => [opt.value, opt.label]),
);

export const DEAL_HISTORY_LABEL: Record<string, string> = {
  "crm.deal.create": "Deal dibuat",
  "crm.deal.update": "Deal diubah",
  "crm.deal.move": "Pindah tahap",
  "crm.deal.won": "Close Won",
  "crm.deal.lost": "Close Lost",
  "crm.deal.quotation_status": "Quotation",
};
