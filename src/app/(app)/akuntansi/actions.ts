"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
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
import { assertISODate } from "@/lib/accounting/engine";
import { isUuid } from "@/app/api/_lib/guards";
import { parseIDRInput } from "@/lib/money";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

const ACCOUNT_TYPES = new Set([
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense",
] as const);
const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface ActionResult {
  ok: boolean;
  error?: string;
  message?: string;
}

/**
 * Auth boundary: WorkOS session IDs -> internal UUIDs (pola crm/actions.ts).
 * requireOrgRole/repos menerima UUID database saja.
 */
async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new Error("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

function fail(error: unknown): ActionResult {
  return {
    ok: false,
    error: safeActionError(error, "Gagal."),
  };
}

export async function createAccountAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const code = String(formData.get("code") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const type = String(formData.get("type") ?? "asset").trim();
  try {
    if (
      !ACCOUNT_TYPES.has(
        type as "asset" | "liability" | "equity" | "revenue" | "expense",
      )
    ) {
      throw new ValidationError("Tipe akun tidak valid.");
    }
    await createAccount(userId, orgId, {
      code,
      name,
      type: type as "asset" | "liability" | "equity" | "revenue" | "expense",
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/akuntansi");
  revalidatePath("/akuntansi/jurnal");
  return { ok: true };
}

/**
 * Baris jurnal dikirim sebagai JSON string (state klien dinamis). Bentuk
 * divalidasi di boundary: JSON tak valid / bukan array / baris tak berbentuk
 * ditolak dengan pesan jelas, bukan TypeError mentah.
 */
export async function createJournalEntryAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const date = String(formData.get("date") ?? "").trim();
  const description = String(formData.get("description") ?? "").trim() || null;
  try {
    assertISODate(date, "Tanggal");
    const raw = String(formData.get("lines") ?? "[]");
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
      if (!isUuid(e.accountId)) {
        throw new ValidationError("Akun baris jurnal tidak valid.");
      }
      if (
        e.debit !== undefined &&
        e.debit !== null &&
        typeof e.debit !== "string" &&
        typeof e.debit !== "number"
      ) {
        throw new ValidationError("Nominal debit baris jurnal tidak valid.");
      }
      if (
        e.credit !== undefined &&
        e.credit !== null &&
        typeof e.credit !== "string" &&
        typeof e.credit !== "number"
      ) {
        throw new ValidationError("Nominal kredit baris jurnal tidak valid.");
      }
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
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/akuntansi");
  revalidatePath("/akuntansi/jurnal");
  return { ok: true };
}

export async function postEntryAction(entryId: string): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(entryId)) {
      throw new ValidationError("Entri jurnal tidak valid.");
    }
    await postEntry(userId, orgId, entryId);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/akuntansi");
  revalidatePath("/akuntansi/jurnal");
  revalidatePath("/akuntansi/buku-besar");
  revalidatePath("/akuntansi/laporan");
  return { ok: true };
}

export async function closePeriodAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const yearMonth = String(formData.get("period") ?? "").trim();
  try {
    if (!YEAR_MONTH_RE.test(yearMonth)) {
      throw new ValidationError("Format periode harus YYYY-MM.");
    }
    await closePeriod(userId, orgId, yearMonth);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/akuntansi");
  revalidatePath("/akuntansi/jurnal");
  return { ok: true };
}

export async function addAssetAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const cost = parseIDRInput(String(formData.get("cost") ?? ""));
    const salvageRaw = String(formData.get("salvageValue") ?? "").trim();
    const usefulLifeMonths = Number(formData.get("usefulLifeMonths"));
    // M46: Enforce upper bound (<= 1200 months = 100 years) to prevent PG int4 overflow
    // and 5-digit year lexicographic wrap in depreciation period comparison.
    if (
      !Number.isInteger(usefulLifeMonths) ||
      usefulLifeMonths < 1 ||
      usefulLifeMonths > 1200
    ) {
      throw new ValidationError(
        "Umur ekonomis harus antara 1 sampai 1200 bulan.",
      );
    }
    const acquiredDate = assertISODate(
      String(formData.get("acquiredDate") ?? "").trim(),
      "Tanggal perolehan",
    );
    const depreciationExpenseAccountId = String(
      formData.get("depreciationExpenseAccountId") ?? "",
    ).trim();
    const accumulatedDepreciationAccountId = String(
      formData.get("accumulatedDepreciationAccountId") ?? "",
    ).trim();
    if (
      !isUuid(depreciationExpenseAccountId) ||
      !isUuid(accumulatedDepreciationAccountId)
    ) {
      throw new ValidationError("Akun penyusutan tidak valid.");
    }
    await addAsset(userId, orgId, {
      name: String(formData.get("name") ?? "").trim(),
      cost,
      salvageValue: salvageRaw ? parseIDRInput(salvageRaw) : 0,
      usefulLifeMonths,
      acquiredDate,
      depreciationExpenseAccountId,
      accumulatedDepreciationAccountId,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/akuntansi/aset");
  return { ok: true };
}

export async function runDepreciationAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const periodEnd = String(formData.get("periodEnd") ?? "").trim();
  try {
    if (!YEAR_MONTH_RE.test(periodEnd)) {
      throw new ValidationError("Format periode harus YYYY-MM.");
    }
    const result = await runMonthlyDepreciation(userId, orgId, periodEnd);
    revalidatePath("/akuntansi/aset");
    revalidatePath("/akuntansi");
    revalidatePath("/akuntansi/laporan");
    return {
      ok: true,
      message: `${result.processed} aset, total Rp${result.totalAmount.toLocaleString("id-ID")}.`,
    };
  } catch (error) {
    return fail(error);
  }
}

export async function disposeAssetAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const assetId = String(formData.get("assetId") ?? "").trim();
    const assetAccountId = String(formData.get("assetAccountId") ?? "").trim();
    const lossAccountId = String(formData.get("lossAccountId") ?? "").trim();
    if (!isUuid(assetId) || !isUuid(assetAccountId) || !isUuid(lossAccountId)) {
      throw new ValidationError("ID aset atau akun tidak valid.");
    }
    const disposalDate = assertISODate(
      String(formData.get("disposalDate") ?? "").trim(),
      "Tanggal disposal",
    );
    await dispose(userId, orgId, assetId, disposalDate, {
      assetAccountId,
      lossAccountId,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/akuntansi/aset");
  return { ok: true };
}

export async function setBudgetAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    const accountId = String(formData.get("accountId") ?? "").trim();
    const period = String(formData.get("period") ?? "").trim();
    if (!isUuid(accountId)) {
      throw new ValidationError("Akun anggaran tidak valid.");
    }
    if (!YEAR_MONTH_RE.test(period)) {
      throw new ValidationError("Format periode harus YYYY-MM.");
    }
    await setBudget(userId, orgId, {
      accountId,
      period,
      amount: parseIDRInput(String(formData.get("amount") ?? "")),
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/akuntansi/anggaran");
  return { ok: true };
}
