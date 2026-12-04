"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import { assertISODate } from "@/lib/date";
import {
  cancelInvoice,
  createInvoice,
  markOverdue,
  recordPayment,
  sendInvoice,
} from "@/lib/invoicing/service";
import { parseIDRInput } from "@/lib/money";
import { ValidationError } from "@/lib/safe-redirect-error";

export type { ActionResult };

/**
 * Normalisasi tanggal form ke "YYYY-MM-DD" kalender (cubic pr8 actions:60 —
 * createInvoice membandingkan string; input tak valid/offset-zona harus
 * ditolak di boundary, bukan lolos lewat lexical compare). Memakai guard
 * bersama yang juga menolak hari tak nyata (2026-02-30 lolos Date.parse).
 */
function normalizeDate(raw: FormDataEntryValue | null, label: string): string {
  return assertISODate(String(raw ?? "").trim(), label);
}

export async function createInvoiceAction(
  formData: FormData,
): Promise<ActionResult> {
  return runAction(
    { scope: "faktur", revalidate: "/faktur" },
    async ({ userId, orgId }) => {
      const raw = String(formData.get("items") ?? "[]");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new ValidationError("Item invoice tidak valid (bukan JSON).");
      }
      if (!Array.isArray(parsed)) {
        throw new ValidationError("Item invoice harus array.");
      }
      // Baris kosong form dinamis (deskripsi kosong/whitespace) dilewati;
      // entri MALFORMED (bukan objek / deskripsi bukan string) DITOLAK
      // eksplisit — diam-diam membuangnya salah menagih pelanggan
      // (cubic pr10 faktur:65).
      const items: { description: string; qty: number; unitPrice: number }[] =
        [];
      for (const entry of parsed) {
        if (
          typeof entry !== "object" ||
          entry === null ||
          typeof (entry as { description?: unknown }).description !== "string"
        ) {
          throw new ValidationError("Baris invoice tidak valid.");
        }
        const e = entry as {
          description: string;
          qty?: unknown;
          unitPrice?: unknown;
        };
        if (e.description.trim() === "") continue;
        // Strictly typed qty/price: Number(true) === 1 and Number("") === 0,
        // so blind coercion turns malformed JSON into a wrong invoice.
        // Accept digit-strings or numbers only.
        if (typeof e.qty !== "string" && typeof e.qty !== "number") {
          throw new ValidationError("Kuantitas invoice tidak valid.");
        }
        const qtyText =
          typeof e.qty === "number" ? String(e.qty) : e.qty.trim();
        if (!/^\d+$/.test(qtyText)) {
          throw new ValidationError("Kuantitas invoice tidak valid.");
        }
        const qty = Number(qtyText);
        if (!Number.isSafeInteger(qty) || qty < 1) {
          throw new ValidationError("Kuantitas invoice tidak valid.");
        }
        if (
          typeof e.unitPrice !== "string" &&
          typeof e.unitPrice !== "number"
        ) {
          throw new ValidationError("Harga invoice tidak valid.");
        }
        items.push({
          description: e.description,
          qty,
          unitPrice: parseIDRInput(String(e.unitPrice)),
        });
      }
      const taxRaw = String(formData.get("taxPct") ?? "0").trim();
      const { invoice } = await createInvoice(userId, orgId, {
        companyId: String(formData.get("companyId") ?? ""),
        contactId: String(formData.get("contactId") ?? "") || null,
        issueDate: normalizeDate(formData.get("issueDate"), "Tanggal terbit"),
        dueDate: normalizeDate(formData.get("dueDate"), "Jatuh tempo"),
        taxPct: taxRaw ? Number(taxRaw) : 0,
        notes: String(formData.get("notes") ?? "").trim() || null,
        items,
      });
      return { redirectTo: `/faktur/${invoice.id}` };
    },
  );
}

export async function sendInvoiceAction(
  invoiceId: string,
): Promise<ActionResult> {
  return runAction(
    {
      scope: "faktur",
      revalidate: [
        "/faktur",
        `/faktur/${invoiceId}`,
        "/akuntansi",
        "/akuntansi/laporan",
      ],
    },
    async ({ userId, orgId }) => {
      await sendInvoice(userId, orgId, invoiceId);
    },
  );
}

export async function recordPaymentAction(
  formData: FormData,
): Promise<ActionResult> {
  const invoiceId = String(formData.get("invoiceId") ?? "");
  return runAction(
    {
      scope: "faktur",
      revalidate: [
        "/faktur",
        `/faktur/${invoiceId}`,
        "/akuntansi",
        "/akuntansi/laporan",
      ],
    },
    async ({ userId, orgId }) => {
      await recordPayment(userId, orgId, invoiceId, {
        amount: parseIDRInput(String(formData.get("amount") ?? "")),
        method: String(formData.get("method") ?? "transfer") as
          | "cash"
          | "transfer"
          | "qris",
        paidAt: normalizeDate(formData.get("paidAt"), "Tanggal bayar"),
      });
    },
  );
}

export async function markOverdueAction(
  invoiceId: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "faktur", revalidate: ["/faktur", `/faktur/${invoiceId}`] },
    async ({ userId, orgId }) => {
      await markOverdue(userId, orgId, invoiceId);
    },
  );
}

export async function cancelInvoiceAction(
  invoiceId: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "faktur", revalidate: ["/faktur", `/faktur/${invoiceId}`] },
    async ({ userId, orgId }) => {
      await cancelInvoice(userId, orgId, invoiceId);
    },
  );
}
