"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { addProduct, checkout, restock } from "@/lib/pos/service";
import { assertISODate } from "@/lib/accounting/engine";
import { isUuid } from "@/app/api/_lib/guards";
import { parseIDRInput } from "@/lib/money";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

const PAYMENT_METHODS = new Set(["cash", "transfer", "qris"] as const);
// L24: Safe int4 upper bound for POS stock & checkout quantities.
const MAX_POS_QTY = 1_000_000_000;

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string;
}

async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new ValidationError("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

function fail(error: unknown): { ok: false; error: string } {
  return {
    ok: false,
    error: safeActionError(error, "Gagal."),
  };
}

export async function addProductAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const initialStockRaw = String(formData.get("initialStock") ?? "").trim();
    const initialStock = initialStockRaw ? Number(initialStockRaw) : 0;
    if (
      !Number.isInteger(initialStock) ||
      initialStock < 0 ||
      initialStock > MAX_POS_QTY
    ) {
      throw new ValidationError(
        "Stok awal harus integer antara 0 dan 1.000.000.000.",
      );
    }
    await addProduct(userId, orgId, {
      name: String(formData.get("name") ?? "").trim(),
      sku: String(formData.get("sku") ?? "").trim(),
      price: parseIDRInput(String(formData.get("price") ?? "")),
      initialStock,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/pos");
  return { ok: true };
}

export async function restockAction(formData: FormData): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const productId = String(formData.get("productId") ?? "").trim();
    const qty = Number(formData.get("qty"));
    if (!isUuid(productId)) {
      throw new ValidationError("Produk tidak valid.");
    }
    if (!Number.isInteger(qty) || qty <= 0 || qty > MAX_POS_QTY) {
      throw new ValidationError(
        "Jumlah restock harus integer antara 1 dan 1.000.000.000.",
      );
    }
    await restock(userId, orgId, productId, qty);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/pos");
  return { ok: true };
}

export async function checkoutAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const raw = String(formData.get("items") ?? "[]");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ValidationError("Item checkout tidak valid (bukan JSON).");
    }
    if (!Array.isArray(parsed)) {
      throw new ValidationError("Item checkout harus array.");
    }
    const items: { productId: string; qty: number }[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) {
        throw new ValidationError("Item checkout tidak valid.");
      }
      const { productId, qty } = entry as {
        productId?: unknown;
        qty?: unknown;
      };
      if (typeof productId !== "string") {
        throw new ValidationError("Item checkout tidak valid.");
      }
      if (!productId) continue;
      // L24: Validate UUID BEFORE inspecting qty so malformed productIds are never silently skipped.
      if (!isUuid(productId)) {
        throw new ValidationError("Produk checkout tidak valid.");
      }
      if (typeof qty !== "string" && typeof qty !== "number") {
        throw new ValidationError("Kuantitas checkout tidak valid.");
      }
      const n = Number(qty);
      if (!Number.isInteger(n) || n < 0 || n > MAX_POS_QTY) {
        throw new ValidationError(
          "Kuantitas checkout harus integer antara 0 dan 1.000.000.000.",
        );
      }
      if (n === 0) continue;
      items.push({ productId, qty: n });
    }
    const paymentMethod = String(
      formData.get("paymentMethod") ?? "cash",
    ).trim();
    if (!PAYMENT_METHODS.has(paymentMethod as "cash" | "transfer" | "qris")) {
      throw new ValidationError("Metode pembayaran tidak valid.");
    }
    const taxRaw = String(formData.get("taxPct") ?? "0").trim();
    const taxPct = taxRaw ? Number(taxRaw) : 0;
    if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 100) {
      throw new ValidationError("Persentase pajak harus 0..100.");
    }
    const date = assertISODate(
      String(formData.get("date") ?? "").trim(),
      "Tanggal",
    );
    const result = await checkout(userId, orgId, {
      items,
      paymentMethod: paymentMethod as "cash" | "transfer" | "qris",
      taxPct,
      date,
    });
    revalidatePath("/pos");
    revalidatePath("/akuntansi");
    revalidatePath("/akuntansi/laporan");
    return { ok: true, message: `Struk ${result.sale.saleNumber} terbit.` };
  } catch (error) {
    return fail(error);
  }
}
