"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import { parseIDRInput } from "@/lib/money";
import { addProduct, checkout, restock } from "@/lib/pos/service";
import { ValidationError } from "@/lib/safe-redirect-error";

export type { ActionResult };

export async function addProductAction(
  formData: FormData,
): Promise<ActionResult> {
  return runAction(
    { scope: "pos", revalidate: "/pos" },
    async ({ userId, orgId }) => {
      const initialStockRaw = String(formData.get("initialStock") ?? "").trim();
      await addProduct(userId, orgId, {
        name: String(formData.get("name") ?? ""),
        sku: String(formData.get("sku") ?? ""),
        price: parseIDRInput(String(formData.get("price") ?? "")),
        initialStock: initialStockRaw ? Number(initialStockRaw) : 0,
      });
    },
  );
}

export async function restockAction(formData: FormData): Promise<ActionResult> {
  return runAction(
    { scope: "pos", revalidate: "/pos" },
    async ({ userId, orgId }) => {
      await restock(
        userId,
        orgId,
        String(formData.get("productId") ?? ""),
        Number(formData.get("qty")),
      );
    },
  );
}

export async function checkoutAction(
  formData: FormData,
): Promise<ActionResult> {
  const raw = String(formData.get("items") ?? "[]");
  const taxRaw = String(formData.get("taxPct") ?? "0").trim();
  const paymentMethod = String(formData.get("paymentMethod") ?? "cash") as
    | "cash"
    | "transfer"
    | "qris";
  const date = String(formData.get("date") ?? "");
  return runAction(
    {
      scope: "pos",
      revalidate: ["/pos", "/akuntansi", "/akuntansi/laporan"],
    },
    async ({ userId, orgId }) => {
      let parsed: { productId: string; qty: string }[];
      try {
        parsed = JSON.parse(raw) as { productId: string; qty: string }[];
      } catch {
        throw new ValidationError("Data keranjang tidak valid.");
      }
      if (!Array.isArray(parsed)) {
        throw new ValidationError("Data keranjang tidak valid.");
      }
      const result = await checkout(userId, orgId, {
        items: parsed
          .filter((i) => i.productId && Number(i.qty) > 0)
          .map((i) => ({ productId: i.productId, qty: Number(i.qty) })),
        paymentMethod,
        taxPct: taxRaw ? Number(taxRaw) : 0,
        date,
      });
      return { message: `Struk ${result.sale.saleNumber} terbit.` };
    },
  );
}
