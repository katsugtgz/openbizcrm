import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db, type DbExecutor } from "@/db";
import {
  crmCompanies,
  crmContacts,
  invoiceItems,
  invoicePayments,
  invoices,
  type Invoice,
  type InvoiceItem,
  type InvoicePayment,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import { assertSafeAmount } from "@/lib/money";
import { assertISODate } from "@/lib/accounting/engine";
import {
  acquireAccountingLock,
  assertPeriodOpen,
  ensureSystemAccount,
  postJournalEntry,
  PPN_OUT_ACCOUNT,
  resolveAccountByCode,
} from "@/lib/accounting/service";
import { nextDocNumber } from "@/lib/doc-number";
import { computeDocumentTotals } from "./totals";

export type InvoiceStatus = Invoice["status"];

export class InvoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceError";
  }
}

async function requireInvoice(
  orgId: string,
  invoiceId: string,
  exec: DbExecutor = db,
): Promise<Invoice> {
  const [row] = await exec
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)))
    .limit(1)
    .for("update");
  if (!row) throw new NotFoundError("Invoice tidak ditemukan.");
  return row;
}

// ---------------- createInvoice ----------------

export interface InvoiceItemInput {
  description: string;
  qty: number;
  unitPrice: number;
}

export interface CreateInvoiceInput {
  companyId: string;
  contactId?: string | null;
  /** "YYYY-MM-DD"; default: hari ini (WIB). */
  issueDate: string;
  dueDate: string;
  taxPct?: number;
  notes?: string | null;
  items: InvoiceItemInput[];
}

/**
 * Buat invoice DRAFT. Perusahaan & kontak wajib milik org. Angka dihitung
 * murni lewat totals.ts. Draf tidak berdampak jurnal.
 */
export async function createInvoice(
  userId: string,
  orgId: string,
  input: CreateInvoiceInput,
): Promise<{ invoice: Invoice; items: InvoiceItem[] }> {
  await requireOrgRole(userId, orgId, "member");
  if (input.items.length === 0) {
    throw new InvoiceError("Invoice minimal 1 item.");
  }
  // Perusahaan & kontak org-scoped.
  const [company] = await db
    .select({ id: crmCompanies.id })
    .from(crmCompanies)
    .where(
      and(eq(crmCompanies.id, input.companyId), eq(crmCompanies.orgId, orgId)),
    )
    .limit(1);
  if (!company) throw new NotFoundError("Perusahaan tidak ditemukan.");
  if (input.contactId) {
    const [contact] = await db
      .select({ id: crmContacts.id })
      .from(crmContacts)
      .where(
        and(eq(crmContacts.id, input.contactId), eq(crmContacts.orgId, orgId)),
      )
      .limit(1);
    if (!contact) throw new NotFoundError("Kontak tidak ditemukan.");
  }
  assertISODate(input.issueDate, "Tanggal terbit");
  assertISODate(input.dueDate, "Jatuh tempo");
  if (input.dueDate < input.issueDate) {
    throw new InvoiceError("Jatuh tempo tidak boleh sebelum tanggal terbit.");
  }
  for (const item of input.items) {
    if (!item.description.trim()) {
      throw new InvoiceError("Deskripsi item wajib diisi.");
    }
  }
  const taxPct = input.taxPct ?? 0;
  const { lineTotals, subtotal, taxAmount, total } = computeDocumentTotals(
    input.items,
    taxPct,
  );

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`inv:${orgId}`}))`,
    );
    const invoiceNumber = await nextDocNumber(tx, orgId, "invoices", "INV");
    const [invoice] = await tx
      .insert(invoices)
      .values({
        orgId,
        invoiceNumber,
        companyId: input.companyId,
        contactId: input.contactId ?? null,
        status: "draft",
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        taxPct,
        subtotal,
        taxAmount,
        total,
        notes: input.notes ?? null,
        createdBy: userId,
      })
      .returning();
    const itemRows = await tx
      .insert(invoiceItems)
      .values(
        input.items.map((item, i) => ({
          orgId,
          invoiceId: invoice.id,
          description: item.description,
          qty: item.qty,
          unitPrice: item.unitPrice,
          lineTotal: lineTotals[i],
        })),
      )
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "invoice.create",
        entity: "invoice",
        entityId: invoice.id,
        metadata: { invoiceNumber, total },
      },
      tx,
    );
    return { invoice, items: itemRows };
  });
}

// ---------------- sendInvoice ----------------

/**
 * draft -> sent. Jurnal: debit AR, credit Revenue (posted langsung).
 * Total 0 (item gratis): tanpa jurnal — baris (0,0) melanggar CHECK
 * journal_lines_amounts_check — dan langsung paid (tak ada yang ditagih).
 */
export async function sendInvoice(
  userId: string,
  orgId: string,
  invoiceId: string,
): Promise<Invoice> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    await acquireAccountingLock(tx, orgId);
    const invoice = await requireInvoice(orgId, invoiceId, tx);
    if (invoice.status !== "draft") {
      throw new InvoiceError(
        `Hanya invoice draft bisa dikirim (status sekarang: ${invoice.status}).`,
      );
    }
    await assertPeriodOpen(tx, orgId, invoice.issueDate);
    // Guard defensi: total negatif tak valid (tak bisa dibuat lewat
    // createInvoice, tapi baris lama/manual wajib ditolak tegas).
    if (invoice.total < 0 || invoice.subtotal < 0 || invoice.taxAmount < 0) {
      throw new InvoiceError("Total invoice tidak valid (negatif).");
    }
    // Guard konsistensi (cubic pr10 invoicing:346): baris lama/manual
    // dengan total 0 tapi subtotal positif tak boleh lolos tanpa jurnal.
    if (invoice.total !== invoice.subtotal + invoice.taxAmount) {
      throw new InvoiceError("Total invoice tidak konsisten.");
    }
    let journalEntryId: string | null = null;
    let status: "sent" | "paid" = "sent";
    if (invoice.total === 0) {
      // Invoice Rp0: tak ada piutang/pendapatan untuk dijurnal; kirim =
      // lunas (tak ada yang bisa dibayar/ditagih).
      status = "paid";
    } else {
      const ar = await resolveAccountByCode(tx, orgId, "1-1300"); // Piutang usaha
      const rev = await resolveAccountByCode(tx, orgId, "4-1000"); // Pendapatan
      // PPN keluaran = liability, BUKAN pendapatan (cubic P1 invoicing:312):
      // debit AR gross, credit Revenue subtotal, credit PPN keluaran tax.
      const lines: { accountId: string; debit: number; credit: number }[] = [
        { accountId: ar.id, debit: invoice.total, credit: 0 },
        { accountId: rev.id, debit: 0, credit: invoice.subtotal },
      ];
      if (invoice.taxAmount > 0) {
        const ppn = await ensureSystemAccount(tx, orgId, PPN_OUT_ACCOUNT);
        lines.push({ accountId: ppn.id, debit: 0, credit: invoice.taxAmount });
      }
      const { entry } = await postJournalEntry(tx, orgId, userId, {
        date: invoice.issueDate,
        description: `Invoice ${invoice.invoiceNumber}`,
        source: "invoice",
        paymentMethod: "transfer",
        lines,
      });
      journalEntryId = entry.id;
    }
    // Expected-state predicate: status masih draft saat UPDATE.
    const [updated] = await tx
      .update(invoices)
      .set({ status, journalEntryId })
      .where(
        and(
          eq(invoices.id, invoiceId),
          eq(invoices.orgId, orgId),
          eq(invoices.status, "draft"),
        ),
      )
      .returning();
    if (!updated) {
      throw new InvoiceError("Status invoice berubah; kirim dibatalkan.");
    }
    await recordAudit(
      {
        orgId,
        userId,
        action: "invoice.send",
        entity: "invoice",
        entityId: invoiceId,
        metadata: {
          invoiceNumber: invoice.invoiceNumber,
          total: invoice.total,
          status,
        },
      },
      tx,
    );
    return updated;
  });
}

// ---------------- recordPayment ----------------

/**
 * Catat pembayaran. Overpayment (amount > sisa tagihan) DITOLAK.
 * Jurnal: debit Kas sesuai metode, credit AR — dalam tx yang sama.
 */
export async function recordPayment(
  userId: string,
  orgId: string,
  invoiceId: string,
  input: {
    amount: number;
    method: "cash" | "transfer" | "qris";
    paidAt: string; // "YYYY-MM-DD"
  },
): Promise<{ invoice: Invoice; payment: InvoicePayment }> {
  await requireOrgRole(userId, orgId, "member");
  assertSafeAmount(input.amount, "Jumlah pembayaran");
  if (input.amount === 0) {
    throw new InvoiceError("Pembayaran tidak boleh 0.");
  }
  if (!["cash", "transfer", "qris"].includes(input.method)) {
    throw new InvoiceError("Metode pembayaran tidak valid.");
  }
  assertISODate(input.paidAt, "Tanggal bayar");
  return db.transaction(async (tx) => {
    await acquireAccountingLock(tx, orgId);
    const invoice = await requireInvoice(orgId, invoiceId, tx);
    if (invoice.status !== "sent" && invoice.status !== "overdue") {
      throw new InvoiceError(
        `Invoice status ${invoice.status} tidak bisa dibayar.`,
      );
    }
    const remaining = invoice.total - invoice.paidAmount;
    if (input.amount > remaining) {
      throw new InvoiceError(
        `Overpayment: jumlah ${input.amount} melebihi sisa tagihan ${remaining}.`,
      );
    }
    await assertPeriodOpen(tx, orgId, input.paidAt);
    const cashCode = input.method === "cash" ? "1-1000" : "1-1100"; // kas / bank
    const cash = await resolveAccountByCode(tx, orgId, cashCode);
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- dua baca akun di koneksi transaksi yang sama: paralel tanpa gain
    const ar = await resolveAccountByCode(tx, orgId, "1-1300");
    const { entry } = await postJournalEntry(tx, orgId, userId, {
      date: input.paidAt,
      description: "Pembayaran invoice",
      source: "payment",
      paymentMethod: input.method,
      lines: [
        { accountId: cash.id, debit: input.amount, credit: 0 },
        { accountId: ar.id, debit: 0, credit: input.amount },
      ],
    });
    const journalEntryId = entry.id;
    const [payment] = await tx
      .insert(invoicePayments)
      .values({
        orgId,
        invoiceId,
        amount: input.amount,
        method: input.method,
        paidAt: input.paidAt,
        journalEntryId,
        createdBy: userId,
      })
      .returning();
    const paidAmount = invoice.paidAmount + input.amount;
    const status = paidAmount >= invoice.total ? "paid" : invoice.status;
    // Expected-state: status saat baca; berubah => tolak (basi).
    const [updated] = await tx
      .update(invoices)
      .set({ paidAmount, status, journalEntryId: invoice.journalEntryId })
      .where(
        and(
          eq(invoices.id, invoiceId),
          eq(invoices.orgId, orgId),
          eq(invoices.status, invoice.status),
          eq(invoices.paidAmount, invoice.paidAmount),
        ),
      )
      .returning();
    if (!updated) {
      throw new InvoiceError("Invoice berubah; pembayaran dibatalkan.");
    }
    await recordAudit(
      {
        orgId,
        userId,
        action: "invoice.payment",
        entity: "invoice",
        entityId: invoiceId,
        metadata: { amount: input.amount, method: input.method },
      },
      tx,
    );
    return { invoice: updated, payment };
  });
}

// ---------------- markOverdue ----------------

/** sent -> overdue (jatuh tempo lewat). Idempoten utk overdue. */
export async function markOverdue(
  userId: string,
  orgId: string,
  invoiceId: string,
): Promise<Invoice> {
  await requireOrgRole(userId, orgId, "member");
  // dueDate <= hari ini wajib (cubic P2 invoicing:446) — invoice yang belum
  // jatuh tempo tidak boleh dipaksa overdue walau statusnya sent.
  const [updated] = await db
    .update(invoices)
    .set({ status: "overdue" })
    .where(
      and(
        eq(invoices.id, invoiceId),
        eq(invoices.orgId, orgId),
        eq(invoices.status, "sent"),
        sql`${invoices.dueDate} <= CURRENT_DATE`,
      ),
    )
    .returning();
  if (!updated) {
    const invoice = await requireInvoice(orgId, invoiceId);
    if (invoice.status === "overdue") return invoice; // idempoten
    if (invoice.status === "sent") {
      throw new InvoiceError(
        `Invoice ${invoice.invoiceNumber} belum jatuh tempo (${invoice.dueDate}).`,
      );
    }
    throw new InvoiceError(
      `Hanya invoice sent bisa overdue (status: ${invoice.status}).`,
    );
  }
  await recordAudit({
    orgId,
    userId,
    action: "invoice.overdue",
    entity: "invoice",
    entityId: invoiceId,
  });
  return updated;
}

/** Batalkan invoice draft. */
export async function cancelInvoice(
  userId: string,
  orgId: string,
  invoiceId: string,
): Promise<Invoice> {
  await requireOrgRole(userId, orgId, "member");
  const [updated] = await db
    .update(invoices)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(invoices.id, invoiceId),
        eq(invoices.orgId, orgId),
        eq(invoices.status, "draft"),
      ),
    )
    .returning();
  if (!updated) {
    throw new InvoiceError("Hanya invoice draft bisa dibatalkan.");
  }
  await recordAudit({
    orgId,
    userId,
    action: "invoice.cancel",
    entity: "invoice",
    entityId: invoiceId,
  });
  return updated;
}

// ---------------- Queries ----------------

export interface InvoiceStats {
  /** Semua faktur org, termasuk draf dan batal. */
  count: number;
  /** Total tagihan faktur yang sudah diterbitkan (terkirim, jatuh tempo,
   * lunas). Draf belum menjadi tagihan dan batal tidak dihitung, jadi
   * Total Tagihan = Sudah Dibayar + Belum Lunas. */
  billed: number;
  paid: number;
  /** Sisa tagihan faktur yang sudah dikirim (piutang usaha 1-1300). Draf
   * belum diposting dan batal tidak dihitung. */
  outstanding: number;
  /** Jumlah faktur terkirim yang belum lunas. */
  unpaidCount: number;
}

/**
 * Angka kartu KPI: SATU query agregat tanpa cap. Menurunkannya dari
 * listInvoices (cap 100) diam-diam salah saat faktur > 100.
 */
export async function getInvoiceStats(orgId: string): Promise<InvoiceStats> {
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      billed: sql<number>`coalesce(sum(${invoices.total}) filter (where ${invoices.status} in ('sent', 'overdue', 'paid')), 0)::float8`,
      paid: sql<number>`coalesce(sum(${invoices.paidAmount}) filter (where ${invoices.status} in ('sent', 'overdue', 'paid')), 0)::float8`,
      outstanding: sql<number>`coalesce(sum(${invoices.total} - ${invoices.paidAmount}) filter (where ${invoices.status} in ('sent', 'overdue')), 0)::float8`,
      unpaidCount: sql<number>`count(*) filter (where ${invoices.status} in ('sent', 'overdue'))::int`,
    })
    .from(invoices)
    .where(eq(invoices.orgId, orgId));
  return row;
}

/** Daftar faktur terbaru; dibatasi 100 (cubic pr8 faktur/page:54). */
export async function listInvoices(
  orgId: string,
  limit = 100,
): Promise<Invoice[]> {
  return db
    .select()
    .from(invoices)
    .where(eq(invoices.orgId, orgId))
    .orderBy(desc(invoices.createdAt))
    .limit(limit);
}

export async function getInvoice(
  orgId: string,
  invoiceId: string,
): Promise<{ invoice: Invoice; items: InvoiceItem[] } | null> {
  const [invoice] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)))
    .limit(1);
  if (!invoice) return null;
  const items = await db
    .select()
    .from(invoiceItems)
    .where(eq(invoiceItems.invoiceId, invoiceId))
    .orderBy(asc(invoiceItems.id));
  return { invoice, items };
}

export async function listInvoicePayments(
  orgId: string,
  invoiceId: string,
): Promise<InvoicePayment[]> {
  return db
    .select()
    .from(invoicePayments)
    .where(
      and(
        eq(invoicePayments.orgId, orgId),
        eq(invoicePayments.invoiceId, invoiceId),
      ),
    )
    .orderBy(asc(invoicePayments.createdAt));
}
