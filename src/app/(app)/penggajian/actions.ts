"use server";

import { runAction } from "@/lib/action-gate";
import { previewPayrollTotals, runPayroll } from "@/lib/payroll/service";

export async function runPayrollAction(
  formData: FormData,
): Promise<{ ok: true; redirectTo: string } | { ok: false; error: string }> {
  const year = Number(formData.get("year"));
  const month = Number(formData.get("month"));
  return runAction(
    { scope: "penggajian", revalidate: "/penggajian" },
    async ({ userId, orgId }) => {
      await runPayroll(userId, orgId, { year, month });
      const okMsg = encodeURIComponent(
        `Payroll ${year}-${String(month).padStart(2, "0")} selesai dijalankan.`,
      );
      return { redirectTo: `/penggajian?ok=${okMsg}` };
    },
  );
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
  const year = Number(formData.get("year"));
  const month = Number(formData.get("month"));
  return runAction({ scope: "penggajian" }, async ({ userId, orgId }) => {
    // Calculator shared with the run: roster and calculation inputs
    // (real unpaid days, real tenure) are identical, so the preview
    // cannot diverge from the run for approved izin and mid-year hires.
    const totals = await previewPayrollTotals(userId, orgId, year, month);
    return { preview: { ...totals, month, year } };
  });
}
