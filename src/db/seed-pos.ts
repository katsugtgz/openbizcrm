/**
 * Seed POS: katalog produk, stok awal (kartu mutasi restock), transaksi
 * penjualan POS (pos_sales + pos_sale_items), pemotongan stok, dan jurnal
 * penjualan seimbang (kas/bank vs pendapatan + PPN Keluaran).
 *
 * Definisi pure dipisah dari penulisannya agar keseimbangan jurnal, perhitungan
 * PPN, dan konsistensi mutasi stok dapat diuji tanpa DB (seed-pos.test.ts).
 */

import { and, eq, gte, sql } from "drizzle-orm";
import type { db } from "@/db";
import {
  accounts,
  inventoryMovements,
  journalEntries,
  journalLines,
  posSaleItems,
  posSales,
  products,
  type JournalEntry,
} from "@/db/schema";
import type { JournalLineInput } from "@/lib/accounting/engine";
import { computeLineTotals, floorTax } from "@/lib/invoicing/totals";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface SeedPosProduct {
  sku: string;
  name: string;
  price: number;
  initialStock: number;
}

export interface SeedPosSaleLine {
  sku: string;
  productName: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface SeedPosSale {
  saleNumber: string;
  paymentMethod: "cash" | "transfer" | "qris";
  taxPct: number;
  subtotal: number;
  taxAmount: number;
  total: number;
  saleDate: string;
  items: SeedPosSaleLine[];
  journal: {
    date: string;
    description: string;
    source: JournalEntry["source"];
    paymentMethod: JournalEntry["paymentMethod"];
    lines: JournalLineInput[];
  };
}

const PRODUCT_SPECS: readonly SeedPosProduct[] = [
  {
    sku: "POS-KOP-01",
    name: "Kopi Arabika 250g",
    price: 85_000,
    initialStock: 50,
  },
  {
    sku: "POS-TEH-01",
    name: "Teh Hijau Premium",
    price: 65_000,
    initialStock: 40,
  },
  {
    sku: "POS-TMB-01",
    name: "Tumbler OpenBizCRM",
    price: 145_000,
    initialStock: 30,
  },
  {
    sku: "POS-ONB-01",
    name: "Paket Onboarding Kit",
    price: 350_000,
    initialStock: 20,
  },
  {
    sku: "POS-LMS-01",
    name: "Voucher Training LMS",
    price: 500_000,
    initialStock: 25,
  },
  {
    sku: "POS-POS-01",
    name: "Lisensi POS Add-on",
    price: 750_000,
    initialStock: 15,
  },
];

export const SEED_ORG2_POS_PRODUCTS: readonly SeedPosProduct[] = [
  {
    sku: "ND-SRV-01",
    name: "Paket Setup Cloud Server",
    price: 1_500_000,
    initialStock: 10,
  },
  {
    sku: "ND-SUP-01",
    name: "Retainer Support Bulanan",
    price: 2_500_000,
    initialStock: 12,
  },
];

export function buildSeedPosProducts(): SeedPosProduct[] {
  return PRODUCT_SPECS.map((p) => ({ ...p }));
}

export function buildSeedOrg2PosProducts(): SeedPosProduct[] {
  return SEED_ORG2_POS_PRODUCTS.map((p) => ({ ...p }));
}

const DAY_MS = 86_400_000;

export function buildSeedPosSales(seedNow: number): SeedPosSale[] {
  const bySku = new Map(PRODUCT_SPECS.map((p) => [p.sku, p]));
  const specs: Array<{
    saleNumber: string;
    dayOffset: number;
    paymentMethod: "cash" | "transfer" | "qris";
    taxPct: number;
    lines: Array<{ sku: string; qty: number }>;
  }> = [
    {
      saleNumber: "SLS-001",
      dayOffset: 2,
      paymentMethod: "cash",
      taxPct: 0,
      lines: [
        { sku: "POS-KOP-01", qty: 2 },
        { sku: "POS-TMB-01", qty: 1 },
      ],
    },
    {
      saleNumber: "SLS-002",
      dayOffset: 1,
      paymentMethod: "qris",
      taxPct: 11,
      lines: [
        { sku: "POS-ONB-01", qty: 1 },
        { sku: "POS-LMS-01", qty: 1 },
      ],
    },
    {
      saleNumber: "SLS-003",
      dayOffset: 0,
      paymentMethod: "transfer",
      taxPct: 0,
      lines: [
        { sku: "POS-POS-01", qty: 1 },
        { sku: "POS-TEH-01", qty: 2 },
      ],
    },
  ];

  return specs.map((spec) => {
    const saleDate = new Date(seedNow - spec.dayOffset * DAY_MS)
      .toISOString()
      .slice(0, 10);
    const items: SeedPosSaleLine[] = spec.lines.map((l) => {
      const product = bySku.get(l.sku);
      if (!product) {
        throw new Error(`Produk seed ${l.sku} tidak ditemukan.`);
      }
      const computed = computeLineTotals(l.qty, product.price, 0);
      return {
        sku: product.sku,
        productName: product.name,
        qty: l.qty,
        unitPrice: product.price,
        lineTotal: computed.lineTotal,
      };
    });
    const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
    const taxAmount = floorTax(subtotal, spec.taxPct);
    const total = subtotal + taxAmount;
    const cashCode = spec.paymentMethod === "cash" ? "1-1000" : "1-1100";
    const lines: JournalLineInput[] = [
      { accountCode: cashCode, debit: total, credit: 0 },
      { accountCode: "4-1000", debit: 0, credit: subtotal },
    ];
    if (taxAmount > 0) {
      lines.push({ accountCode: "2-2000", debit: 0, credit: taxAmount });
    }

    return {
      saleNumber: spec.saleNumber,
      paymentMethod: spec.paymentMethod,
      taxPct: spec.taxPct,
      subtotal,
      taxAmount,
      total,
      saleDate,
      items,
      journal: {
        date: saleDate,
        description: `Penjualan POS ${spec.saleNumber} (seed)`,
        source: "pos",
        paymentMethod: spec.paymentMethod,
        lines,
      },
    };
  });
}

export async function seedPosProducts(
  tx: Tx,
  orgId: string,
  productList: readonly SeedPosProduct[],
): Promise<Map<string, typeof products.$inferSelect>> {
  for (const p of productList) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- satu transaksi seed, satu koneksi: berurutan by design
    const [inserted] = await tx
      .insert(products)
      .values({
        orgId,
        name: p.name,
        sku: p.sku,
        price: p.price,
        stockQty: p.initialStock,
      })
      .onConflictDoNothing({ target: [products.orgId, products.sku] })
      .returning();

    if (inserted) {
      await tx.insert(inventoryMovements).values({
        orgId,
        productId: inserted.id,
        qtyDelta: p.initialStock,
        reason: "restock",
      });
      console.log(`+ product ${p.sku} ${p.name}`);
    }
  }

  const allProducts = await tx
    .select()
    .from(products)
    .where(eq(products.orgId, orgId));
  return new Map(allProducts.map((p) => [p.sku, p]));
}

export async function seedPosProductsAndSales(
  tx: Tx,
  {
    orgId,
    ownerId,
    seedNow,
  }: { orgId: string; ownerId: string; seedNow: number },
): Promise<void> {
  const productBySku = await seedPosProducts(tx, orgId, buildSeedPosProducts());

  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- dua baca di koneksi transaksi seed yang sama: paralel tanpa gain
  const accountRows = await tx
    .select({ id: accounts.id, code: accounts.code })
    .from(accounts)
    .where(eq(accounts.orgId, orgId));
  const accountIdByCode = new Map(accountRows.map((a) => [a.code, a.id]));
  const getAccountId = (code: string): string => {
    const id = accountIdByCode.get(code);
    if (!id) {
      throw new Error(
        `Akun ${code} belum ada — jalankan blok CoA dasar seed lebih dulu.`,
      );
    }
    return id;
  };

  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`seed-pos:${orgId}`}))`,
  );

  for (const sale of buildSeedPosSales(seedNow)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- transaksi seed tunggal; cek eksistensi mencegah pemborosan nomor jurnal
    const [saleRow] = await tx
      .insert(posSales)
      .values({
        orgId,
        saleNumber: sale.saleNumber,
        userId: ownerId,
        paymentMethod: sale.paymentMethod,
        taxPct: sale.taxPct,
        subtotal: sale.subtotal,
        taxAmount: sale.taxAmount,
        total: sale.total,
        saleDate: sale.saleDate,
        journalEntryId: null,
      })
      .onConflictDoNothing({
        target: [posSales.orgId, posSales.saleNumber],
      })
      .returning();

    if (!saleRow) continue;

    const [{ nextNum }] = await tx
      .select({
        nextNum: sql<number>`coalesce(max(${journalEntries.entryNumber}), 0) + 1`,
      })
      .from(journalEntries)
      .where(eq(journalEntries.orgId, orgId));

    const [entry] = await tx
      .insert(journalEntries)
      .values({
        orgId,
        entryNumber: nextNum,
        date: sale.journal.date,
        description: sale.journal.description,
        status: "posted",
        source: sale.journal.source,
        paymentMethod: sale.journal.paymentMethod,
        createdBy: ownerId,
        postedAt: new Date(seedNow),
      })
      .returning();

    await tx.insert(journalLines).values(
      sale.journal.lines.map((l) => ({
        orgId,
        entryId: entry.id,
        accountId: getAccountId(l.accountCode),
        debit: l.debit,
        credit: l.credit,
      })),
    );

    await tx
      .update(posSales)
      .set({ journalEntryId: entry.id })
      .where(and(eq(posSales.id, saleRow.id), eq(posSales.orgId, orgId)));

    await tx.insert(posSaleItems).values(
      sale.items.map((item) => ({
        orgId,
        saleId: saleRow.id,
        productId: productBySku.get(item.sku)!.id,
        productName: item.productName,
        qty: item.qty,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
      })),
    );

    for (const item of sale.items) {
      const prod = productBySku.get(item.sku)!;
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- potong stok dan tulis mutasi berurutan dalam satu transaksi
      const [decremented] = await tx
        .update(products)
        .set({ stockQty: sql`${products.stockQty} - ${item.qty}` })
        .where(
          and(
            eq(products.id, prod.id),
            eq(products.orgId, orgId),
            gte(products.stockQty, item.qty),
          ),
        )
        .returning();
      if (!decremented) {
        // Stok sudah tipis dari operasi sebelumnya: isi ulang dulu agar seed tidak memicu CHECK 23514.
        await tx
          .update(products)
          .set({ stockQty: sql`${products.stockQty} + ${item.qty}` })
          .where(and(eq(products.id, prod.id), eq(products.orgId, orgId)));
        await tx.insert(inventoryMovements).values({
          orgId,
          productId: prod.id,
          qtyDelta: item.qty,
          reason: "restock",
        });
        await tx
          .update(products)
          .set({ stockQty: sql`${products.stockQty} - ${item.qty}` })
          .where(and(eq(products.id, prod.id), eq(products.orgId, orgId)));
      }
      await tx.insert(inventoryMovements).values({
        orgId,
        productId: prod.id,
        qtyDelta: -item.qty,
        reason: "sale",
      });
    }

    console.log(
      `+ pos sale ${sale.saleNumber} (${sale.paymentMethod}, Rp${sale.total.toLocaleString("id-ID")})`,
    );
  }
}
