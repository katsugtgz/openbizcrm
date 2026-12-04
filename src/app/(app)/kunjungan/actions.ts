"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { logFieldVisit } from "@/lib/hrm/visits-service";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

export interface ActionResult {
  ok: boolean;
  error?: string;
}

async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new ValidationError("Tidak ada organisasi aktif.");
  return ids;
}

export async function logVisitAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const clientName = String(formData.get("clientName") ?? "");
    const locationLabel = String(formData.get("locationLabel") ?? "");
    const latitude = String(formData.get("latitude") ?? "").trim() || null;
    const longitude = String(formData.get("longitude") ?? "").trim() || null;
    const notes = String(formData.get("notes") ?? "");
    const employeeId =
      String(formData.get("employeeId") ?? "").trim() || undefined;

    await logFieldVisit(userId, orgId, {
      clientName,
      locationLabel,
      latitude,
      longitude,
      notes,
      employeeId,
    });
    revalidatePath("/kunjungan");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mencatat kunjungan lapangan."),
    };
  }
}
