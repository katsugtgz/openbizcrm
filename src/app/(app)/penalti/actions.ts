"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { issuePenalty } from "@/lib/penalty/service";
import { PenaltyValidationError } from "@/lib/penalty/validate";
import { NotFoundError, OrgScopeError } from "@/lib/org-scope";

export interface ActionResult {
  ok: boolean;
  error?: string;
}

async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new Error("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

export async function issuePenaltyAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const employeeId = String(formData.get("employeeId") ?? "").trim();
  const severity = String(formData.get("severity") ?? "").trim();
  const points = Number(String(formData.get("points") ?? "").trim());
  const reason = String(formData.get("reason") ?? "");
  const note = String(formData.get("note") ?? "");
  try {
    if (!employeeId) throw new PenaltyValidationError("Pilih karyawan.");
    await issuePenalty(userId, orgId, {
      employeeId,
      severity,
      points,
      reason,
      note,
    });
  } catch (error) {
    if (
      error instanceof PenaltyValidationError ||
      error instanceof NotFoundError ||
      error instanceof OrgScopeError
    ) {
      return { ok: false, error: error.message };
    }
    console.error("[penalti] catat penalti gagal:", error);
    return { ok: false, error: "Terjadi kesalahan. Coba lagi." };
  }
  revalidatePath("/penalti");
  return { ok: true };
}
