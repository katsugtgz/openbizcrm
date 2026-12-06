"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  previewPayrollTotals,
  runPayroll,
  PayrollError,
} from "@/lib/payroll/service";
import { requireOrgRole } from "@/lib/org-scope";
import { safeActionError } from "@/lib/safe-redirect-error";

async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  // WorkOS session IDs -> internal UUIDs (cubic P1 penggajian-actions:18).
  const ids = await resolveSessionIds(user);
  if (!ids) throw new Error("Tidak ada organisasi aktif.");
  return ids;
}

export async function runPayrollAction(
  formData: FormData,
): Promise<{ ok: true; redirectTo: string } | { ok: false; error: string }> {
  const { userId, orgId } = await requireSession();
  const year = Number(formData.get("year"));
  const month = Number(formData.get("month"));
  try {
    if (
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12 ||
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2100
    ) {
      throw new PayrollError(
        "INVALID_MONTH",
        "Bulan 1-12 dan tahun valid dibutuhkan.",
      );
    }
    await runPayroll(userId, orgId, { year, month });
  } catch (error) {
    return { ok: false, error: safeActionError(error, "Terjadi kesalahan.") };
  }
  revalidatePath("/penggajian");
  const okMsg = encodeURIComponent(
    `Payroll ${year}-${String(month).padStart(2, "0")} selesai dijalankan.`,
  );
  return { ok: true, redirectTo: `/penggajian?ok=${okMsg}` };
}

/** Ringkasan sebelum run: jumlah karyawan aktif + total bruto/net. */
export async function previewPayrollAction(formData: FormData): Promise<
  | {
      ok: true;
      preview: {
        employeeCount: number;
        totalBruto: number;
        totalNet: number;
        month: number;
        year: number;
      };
    }
  | { ok: false; error: string }
> {
  const { userId, orgId } = await requireSession();
  const year = Number(formData.get("year"));
  const month = Number(formData.get("month"));
  try {
    // Preview menampar total gaji seluruh pegawai — admin-only, sama seperti
    // run; di dalam try agar OrgScopeError tercatat sebagai { ok:false }.
    await requireOrgRole(userId, orgId, "admin");
    if (
      month < 1 ||
      month > 12 ||
      !Number.isInteger(month) ||
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2100
    ) {
      throw new PayrollError(
        "INVALID_MONTH",
        "Bulan 1-12 dan tahun valid dibutuhkan.",
      );
    }
    // Calculator shared with the run: roster and calculation inputs
    // (real unpaid days, real tenure) are identical, so the preview
    // cannot diverge from the run for approved izin and mid-year hires.
    const totals = await previewPayrollTotals(orgId, year, month);
    if (totals.employeeCount === 0) {
      throw new PayrollError(
        "EMPTY_RUN",
        "Tidak ada karyawan aktif untuk digaji.",
      );
    }
    return {
      ok: true,
      preview: { ...totals, month, year },
    };
  } catch (error) {
    return { ok: false, error: safeActionError(error, "Terjadi kesalahan.") };
  }
}
