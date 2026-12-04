"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import {
  closePeriod,
  createAccount,
  createJournalEntry,
  postEntry,
} from "@/lib/accounting/service";
import {
  addAsset,
  dispose,
  runMonthlyDepreciation,
} from "@/lib/assets/service";
import { setBudget } from "@/lib/budget/service";
import { parseIDRInput } from "@/lib/money";
import { ValidationError } from "@/lib/safe-redirect-error";

export type { ActionResult };

export async function createAccountAction(
  formData: FormData,
): Promise<ActionResult> {
  const code = String(formData.get("code") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const type = String(formData.get("type") ?? "asset");
  return runAction(
    { scope: "akuntansi", revalidate: ["/akuntansi", "/akuntansi/jurnal"] },
    async ({ userId, orgId }) => {
      await createAccount(userId, orgId, {
        code,
        name,
        type: type as "asset" | "liability" | "equity" | "revenue" | "expense",
      });
    },
  );
}

/**
 * Baris jurnal dikirim sebagai JSON string (state klien dinamis). Bentuk
 * divalidasi di boundary: JSON tak valid / bukan array / baris tak berbentuk
 * ditolak dengan pesan jelas, bukan TypeError mentah.
 */
export async function createJournalEntryAction(
  formData: FormData,
): Promise<ActionResult> {
  const date = String(formData.get("date") ?? "");
  const description = String(formData.get("description") ?? "").trim() || null;
  const raw = String(formData.get("lines") ?? "[]");
  return runAction(
    { scope: "akuntansi", revalidate: ["/akuntansi", "/akuntansi/jurnal"] },
    async ({ userId, orgId }) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new ValidationError("Baris jurnal tidak valid (bukan JSON).");
      }
      if (!Array.isArray(parsed)) {
        throw new ValidationError("Baris jurnal harus array.");
      }
      // Baris kosong form dinamis (accountId "") dilewati; baris MALFORMED
      // (bukan objek / accountId bukan string) DITOLAK eksplisit — diam-diam
      // membuangnya mengunbalance jurnal (cubic pr10 akuntansi:88).
      const lines: { accountId: string; debit: number; credit: number }[] = [];
      for (const entry of parsed) {
        if (
          typeof entry !== "object" ||
          entry === null ||
          typeof (entry as { accountId?: unknown }).accountId !== "string"
        ) {
          throw new ValidationError("Baris jurnal tidak valid.");
        }
        const e = entry as {
          accountId: string;
          debit?: unknown;
          credit?: unknown;
        };
        if (e.accountId === "") continue;
        lines.push({
          accountId: e.accountId,
          debit: e.debit ? parseIDRInput(String(e.debit)) : 0,
          credit: e.credit ? parseIDRInput(String(e.credit)) : 0,
        });
      }
      await createJournalEntry(userId, orgId, {
        date,
        description,
        lines,
      });
    },
  );
}

export async function postEntryAction(entryId: string): Promise<ActionResult> {
  return runAction(
    {
      scope: "akuntansi",
      revalidate: [
        "/akuntansi",
        "/akuntansi/jurnal",
        "/akuntansi/buku-besar",
        "/akuntansi/laporan",
      ],
    },
    async ({ userId, orgId }) => {
      await postEntry(userId, orgId, entryId);
    },
  );
}

export async function closePeriodAction(
  formData: FormData,
): Promise<ActionResult> {
  const yearMonth = String(formData.get("period") ?? "");
  return runAction(
    { scope: "akuntansi", revalidate: ["/akuntansi", "/akuntansi/jurnal"] },
    async ({ userId, orgId }) => {
      await closePeriod(userId, orgId, yearMonth);
    },
  );
}

export async function addAssetAction(
  formData: FormData,
): Promise<ActionResult> {
  return runAction(
    { scope: "akuntansi", revalidate: "/akuntansi/aset" },
    async ({ userId, orgId }) => {
      const cost = parseIDRInput(String(formData.get("cost") ?? ""));
      const salvageRaw = String(formData.get("salvageValue") ?? "").trim();
      await addAsset(userId, orgId, {
        name: String(formData.get("name") ?? ""),
        cost,
        salvageValue: salvageRaw ? parseIDRInput(salvageRaw) : 0,
        usefulLifeMonths: Number(formData.get("usefulLifeMonths")),
        acquiredDate: String(formData.get("acquiredDate") ?? ""),
        depreciationExpenseAccountId: String(
          formData.get("depreciationExpenseAccountId") ?? "",
        ),
        accumulatedDepreciationAccountId: String(
          formData.get("accumulatedDepreciationAccountId") ?? "",
        ),
      });
    },
  );
}

export async function runDepreciationAction(
  formData: FormData,
): Promise<ActionResult> {
  const periodEnd = String(formData.get("periodEnd") ?? "");
  return runAction(
    {
      scope: "akuntansi",
      revalidate: ["/akuntansi/aset", "/akuntansi", "/akuntansi/laporan"],
    },
    async ({ userId, orgId }) => {
      const result = await runMonthlyDepreciation(userId, orgId, periodEnd);
      return {
        message: `${result.processed} aset, total Rp${result.totalAmount.toLocaleString("id-ID")}.`,
      };
    },
  );
}

export async function disposeAssetAction(
  formData: FormData,
): Promise<ActionResult> {
  return runAction(
    { scope: "akuntansi", revalidate: "/akuntansi/aset" },
    async ({ userId, orgId }) => {
      await dispose(
        userId,
        orgId,
        String(formData.get("assetId") ?? ""),
        String(formData.get("disposalDate") ?? ""),
        {
          assetAccountId: String(formData.get("assetAccountId") ?? ""),
          lossAccountId: String(formData.get("lossAccountId") ?? ""),
        },
      );
    },
  );
}

export async function setBudgetAction(
  formData: FormData,
): Promise<ActionResult> {
  return runAction(
    { scope: "akuntansi", revalidate: "/akuntansi/anggaran" },
    async ({ userId, orgId }) => {
      await setBudget(userId, orgId, {
        accountId: String(formData.get("accountId") ?? ""),
        period: String(formData.get("period") ?? ""),
        amount: parseIDRInput(String(formData.get("amount") ?? "")),
      });
    },
  );
}
