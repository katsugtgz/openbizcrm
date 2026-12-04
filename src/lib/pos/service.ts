import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  inventoryMovements,
  posSaleItems,
  posSales,
  products,
  type PosSale,
  type PosSaleItem,
  type Product,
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
import { computeDocumentTotals } from "@/lib/invoicing/totals";

export class PosError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PosError";
  }
}

export interface AddProductInput {
  name: string;
  sku: string;
  price: number;
  initialStock?: number;
}

export async function addProduct(
  userId: string,
  orgId: string,
  input: AddProductInput,
): Promise<Product> {
  await requireOrgRole(userId, orgId, "member");
  if (!input.name.trim() || !input.sku.trim()) {
    throw new PosError("Nama dan SKU produk wajib diisi.");
  }
  assertSafeAmount(input.price, "Harga jual");
  const initialStock = input.initialStock ?? 0;
  if (!Number.isInteger(initialStock) || initialStock < 0) {
    throw new PosError("Stok awal harus integer >= 0.");
  }
  const [row] = await db
    .insert(products)
    .values({
      orgId,
      name: input.name,
      sku: input.sku,
      price: input.price,
      stockQty: initialStock,
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "pos.product.create",
    entity: "product",
    entityId: row.id,
    metadata: { sku: row.sku, price: row.price, stock: row.stockQty },
  });
  return row;
}

export async function listProducts(orgId: string): Promise<Product[]> {
  return db
    .select()
    .from(products)
    .where(eq(products.orgId, orgId))
    .orderBy(desc(products.createdAt));
}

/** Restock: stok += qty (kartu mutasi POS-in tanpa jurnal pembelian). */
export async function restock(
  userId: string,
  orgId: string,
  productId: string,
  qty: number,
): Promise<Product> {
  await requireOrgRole(userId, orgId, "member");
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new PosError("Jumlah restock harus integer > 0.");
  }
  // Expected-state: stock saat baca; berubah => tolak (race kecil, cukup).
  // Kartu stok wajib: mutasi restock dicatat di transaksi yang sama dengan
  // perubahan stockQty (cubic pr8 schema:761).
  const updated = await db.transaction(async (tx) => {
    const [product] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, productId), eq(products.orgId, orgId)))
      .limit(1)
      .for("update");
    if (!product) throw new NotFoundError("Produk tidak ditemukan.");
    const [updated] = await tx
      .update(products)
      .set({ stockQty: product.stockQty + qty })
      .where(eq(products.id, productId))
      .returning();
    await tx.insert(inventoryMovements).values({
      orgId,
      productId,
      qtyDelta: qty,
      reason: "restock",
    });
    await recordAudit(
      {
        orgId,
        userId,
        action: "pos.restock",
        entity: "product",
        entityId: productId,
        metadata: { qty },
      },
      tx,
    );
    // cubic r3 pos:93 — kembalikan hasil dalam tx; post-commit re-read
    // bisa menampilkan stock operasi concurrent lain.
    return updated;
  });
  return updated;
}

export interface CheckoutItemInput {
  productId: string;
  qty: number;
}

export interface CheckoutInput {
  items: CheckoutItemInput[];
  paymentMethod: "cash" | "transfer" | "qris";
  taxPct?: number;
  /** "YYYY-MM-DD"; default: hard-required agar jurnal eksplisit. */
  date: string;
}

export interface CheckoutResult {
  sale: PosSale;
  items: PosSaleItem[];
}

/**
 * Checkout POS — SATU transaksi: cek stok (insufficient => throw), potong
 * stok, tulis pos_sales + items, posting jurnal cash/AR debit vs revenue
 * credit. Semua atomik; lock baris produk FOR UPDATE (race double-buy).
 */
export async function checkout(
  userId: string,
  orgId: string,
  input: CheckoutInput,
): Promise<CheckoutResult> {
  await requireOrgRole(userId, orgId, "member");
  if (input.items.length === 0) {
    throw new PosError("Checkout minimal 1 item.");
  }
  if (!["cash", "transfer", "qris"].includes(input.paymentMethod)) {
    throw new PosError("Metode pembayaran tidak valid.");
  }
  assertISODate(input.date, "Tanggal");
  // Dedupe produk: qty kumulatif per produk.
  const qtyByProduct = new Map<string, number>();
  for (const item of input.items) {
    if (!Number.isInteger(item.qty) || item.qty <= 0) {
      throw new PosError("Jumlah (qty) harus integer > 0.");
    }
    qtyByProduct.set(
      item.productId,
      (qtyByProduct.get(item.productId) ?? 0) + item.qty,
    );
  }
  const taxPct = input.taxPct ?? 0;

  return db.transaction(async (tx) => {
    // Satu lock family dengan accounting + invoicing (cubic P1 invoicing:294
    // dan P2 pos:164): checkout menulis journal_entries.entryNumber, jadi
    // alokasi nomor jurnal wajib serialized dengan semua penulis jurnal lain.
    await acquireAccountingLock(tx, orgId);

    // Baca + lock produk; insufficient stock => throw (rollback semua).
    const draftItems: {
      productId: string;
      productName: string;
      qty: number;
      unitPrice: number;
    }[] = [];
    for (const [productId, qty] of qtyByProduct) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- kunci FOR UPDATE per produk di satu transaksi: berurutan by design
      const [product] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.orgId, orgId)))
        .limit(1)
        .for("update");
      if (!product) throw new NotFoundError("Produk tidak ditemukan.");
      if (product.stockQty < qty) {
        throw new PosError(
          `Stok tidak cukup: ${product.name} sisa ${product.stockQty}, diminta ${qty}.`,
        );
      }
      draftItems.push({
        productId,
        productName: product.name,
        qty,
        unitPrice: product.price,
      });
    }
    const { lineTotals, subtotal, taxAmount, total } = computeDocumentTotals(
      draftItems,
      taxPct,
    );
    const itemValues = draftItems.map((item, i) => ({
      ...item,
      lineTotal: lineTotals[i],
    }));

    // Receipt number max+1 via nextDocNumber (same pattern as invoices);
    // serialized by the org advisory lock this tx already holds.
    const saleNumber = await nextDocNumber(tx, orgId, "pos_sales", "SLS");

    // Periode fiskal bulan tanggal jurnal harus terbuka (cubic P1 pos:252)
    // — assert dalam tx yang sama, sama dengan accounting/invoicing.
    await assertPeriodOpen(tx, orgId, input.date);

    // Jurnal: debit kas/bank gross, credit Revenue subtotal, credit PPN
    // keluaran taxAmount (PPN bukan pendapatan — cubic P1 invoicing:312).
    const cashCode = input.paymentMethod === "cash" ? "1-1000" : "1-1100";
    const cashAccount = await resolveAccountByCode(tx, orgId, cashCode);
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- dua baca akun di koneksi transaksi yang sama: paralel tanpa gain
    const revenueAccount = await resolveAccountByCode(tx, orgId, "4-1000");

    // Total 0 (item gratis): tanpa jurnal — baris (0,0) melanggar CHECK
    // journal_lines_amounts_check. Stok tetap dipotong + audit tetap dicatat.
    let journalEntryId: string | null = null;
    if (total > 0) {
      const posLines: { accountId: string; debit: number; credit: number }[] = [
        { accountId: cashAccount.id, debit: total, credit: 0 },
        { accountId: revenueAccount.id, debit: 0, credit: subtotal },
      ];
      if (taxAmount > 0) {
        const ppnAccount = await ensureSystemAccount(tx, orgId, PPN_OUT_ACCOUNT);
        posLines.push({ accountId: ppnAccount.id, debit: 0, credit: taxAmount });
      }
      const { entry } = await postJournalEntry(tx, orgId, userId, {
        date: input.date,
        description: `Penjualan POS ${saleNumber}`,
        source: "pos",
        paymentMethod: input.paymentMethod,
        lines: posLines,
      });
      journalEntryId = entry.id;
    }

    const [sale] = await tx
      .insert(posSales)
      .values({
        orgId,
        saleNumber,
        userId,
        paymentMethod: input.paymentMethod,
        taxPct,
        subtotal,
        taxAmount,
        total,
        journalEntryId,
        // createdAt milik DB (defaultNow = waktu server): tanggal input
        // kasir tak boleh memalsukan stempel audit. Tanggal bisnis tercatat
        // jujur di sale_date (semua sale — termasuk Rp0 tanpa jurnal) dan
        // di jurnal bila ada (cubic pr10 pos:366).
        saleDate: input.date,
      })
      .returning();
    const itemRows = await tx
      .insert(posSaleItems)
      .values(
        itemValues.map((v) => ({
          orgId,
          saleId: sale.id,
          ...v,
        })),
      )
      .returning();

    // Potong stok (produk masih terkunci FOR UPDATE) + kartu mutasi
    // `sale` di transaksi yang sama (cubic pr8 schema:761).
    for (const [productId, qty] of qtyByProduct) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- per produk: potong stok lalu tulis kartu mutasi, di satu transaksi: urutan tulisan dijaga
      await tx
        .update(products)
        .set({ stockQty: sql`${products.stockQty} - ${qty}` })
        .where(and(eq(products.id, productId), eq(products.orgId, orgId)));
      await tx.insert(inventoryMovements).values({
        orgId,
        productId,
        qtyDelta: -qty,
        reason: "sale",
      });
    }

    await recordAudit(
      {
        orgId,
        userId,
        action: "pos.checkout",
        entity: "pos_sale",
        entityId: sale.id,
        metadata: { saleNumber, total, items: itemValues.length },
      },
      tx,
    );
    return { sale, items: itemRows };
  });
}

export interface RecentSaleRow {
  sale: PosSale;
  items: PosSaleItem[];
}

/** Penjualan terakhir (default 20) — header + items. */
export async function recentSales(
  orgId: string,
  limit = 20,
): Promise<RecentSaleRow[]> {
  const sales = await db
    .select()
    .from(posSales)
    .where(eq(posSales.orgId, orgId))
    .orderBy(desc(posSales.createdAt))
    .limit(limit);
  if (sales.length === 0) return [];
  const items = await db
    .select()
    .from(posSaleItems)
    .where(
      and(
        eq(posSaleItems.orgId, orgId),
        inArray(
          posSaleItems.saleId,
          sales.map((s) => s.id),
        ),
      ),
    );
  return sales.map((sale) => ({
    sale,
    items: items.filter((i) => i.saleId === sale.id),
  }));
}
