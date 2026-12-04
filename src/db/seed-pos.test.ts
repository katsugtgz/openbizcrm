import { describe, expect, it } from "vitest";
import {
  trialBalance,
  validateEntry,
  type AccountType,
} from "@/lib/accounting/engine";
import {
  buildSeedOrg2PosProducts,
  buildSeedPosProducts,
  buildSeedPosSales,
} from "./seed-pos";

const SEED_NOW = Date.UTC(2026, 10, 28);

const POS_CHART: Record<string, AccountType> = {
  "1-1000": "asset",
  "1-1100": "asset",
  "2-2000": "liability",
  "4-1000": "revenue",
};

describe("buildSeedPosProducts (pure)", () => {
  it("builds 6 Indonesian retail/office products with unique SKUs and positive integer prices/stocks", () => {
    const products = buildSeedPosProducts();
    expect(products).toHaveLength(6);
    const skus = new Set(products.map((p) => p.sku));
    expect(skus.size).toBe(6);
    for (const p of products) {
      expect(Number.isInteger(p.price)).toBe(true);
      expect(p.price).toBeGreaterThan(0);
      expect(Number.isInteger(p.initialStock)).toBe(true);
      expect(p.initialStock).toBeGreaterThan(0);
    }
  });

  it("builds 2 starter products for second org CV Nusantara Digital", () => {
    const org2Products = buildSeedOrg2PosProducts();
    expect(org2Products).toHaveLength(2);
    expect(new Set(org2Products.map((p) => p.sku)).size).toBe(2);
  });
});

describe("buildSeedPosSales (pure)", () => {
  const products = buildSeedPosProducts();
  const sales = buildSeedPosSales(SEED_NOW);

  it("builds 3 POS sales across cash, qris (11% PPN), and transfer with deterministic saleNumbers", () => {
    expect(sales.map((s) => s.saleNumber)).toEqual([
      "SLS-001",
      "SLS-002",
      "SLS-003",
    ]);
    expect(sales.map((s) => s.paymentMethod)).toEqual([
      "cash",
      "qris",
      "transfer",
    ]);
    expect(sales[0]).toMatchObject({
      taxPct: 0,
      subtotal: 315_000,
      taxAmount: 0,
      total: 315_000,
    });
    expect(sales[1]).toMatchObject({
      taxPct: 11,
      subtotal: 850_000,
      taxAmount: 93_500,
      total: 943_500,
    });
    expect(sales[2]).toMatchObject({
      taxPct: 0,
      subtotal: 880_000,
      taxAmount: 0,
      total: 880_000,
    });
  });

  it("never deducts stock below zero", () => {
    const remaining = new Map(products.map((p) => [p.sku, p.initialStock]));
    for (const sale of sales) {
      for (const item of sale.items) {
        const next = (remaining.get(item.sku) ?? 0) - item.qty;
        expect(next).toBeGreaterThanOrEqual(0);
        remaining.set(item.sku, next);
      }
    }
  });

  it("produces balanced POS journal entries matching sale totals and trial balance", () => {
    for (const sale of sales) {
      expect(validateEntry(sale.journal.lines)).toEqual([]);
      expect(sale.journal.source).toBe("pos");
    }
    const tb = trialBalance(
      sales.map((s) => s.journal.lines),
      POS_CHART,
    );
    expect(tb.balanced).toBe(true);
    const byCode = Object.fromEntries(
      tb.lines.map((l) => [l.accountCode, l.balance]),
    );
    expect(byCode["1-1000"]).toBe(315_000);
    expect(byCode["1-1100"]).toBe(943_500 + 880_000);
    expect(byCode["4-1000"]).toBe(315_000 + 850_000 + 880_000);
    expect(byCode["2-2000"]).toBe(93_500);
  });
});
