import type { InvoiceStatus } from "@/lib/invoicing/service";

/**
 * Label dan varian badge status faktur: satu definisi untuk daftar, detail,
 * dan dashboard (pola deals/labels — modul bersama tanpa "use client").
 */
export interface InvoiceStatusMeta {
  label: string;
  variant: "neutral" | "info" | "success" | "destructive";
}

export const INVOICE_STATUS_META: Record<InvoiceStatus, InvoiceStatusMeta> = {
  draft: { label: "Draf", variant: "neutral" },
  sent: { label: "Terkirim", variant: "info" },
  paid: { label: "Lunas", variant: "success" },
  overdue: { label: "Jatuh Tempo", variant: "destructive" },
  cancelled: { label: "Batal", variant: "neutral" },
};

/** Status di luar daftar: tampilkan apa adanya dengan badge netral. */
export function invoiceStatusMeta(status: string): InvoiceStatusMeta {
  return (
    INVOICE_STATUS_META[status as InvoiceStatus] ?? {
      label: status,
      variant: "neutral",
    }
  );
}
