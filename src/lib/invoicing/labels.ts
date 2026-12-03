import type { InvoiceStatus } from "@/lib/invoicing/service";

/**
 * Label and badge variant of each invoice status: one definition for the list,
 * detail, and dashboard (the deals/labels pattern, a shared module without
 * "use client").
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

/** A status outside the list: show it as is with a neutral badge. */
export function invoiceStatusMeta(status: string): InvoiceStatusMeta {
  return (
    INVOICE_STATUS_META[status as InvoiceStatus] ?? {
      label: status,
      variant: "neutral",
    }
  );
}
