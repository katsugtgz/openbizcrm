"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { assignShift, createValidatedShift } from "@/lib/hrm/shifts-service";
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

export async function createShiftAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const name = String(formData.get("name") ?? "");
    const startTime = String(formData.get("startTime") ?? "");
    const endTime = String(formData.get("endTime") ?? "");
    await createValidatedShift(userId, orgId, { name, startTime, endTime });
    revalidatePath("/shift");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menambah shift."),
    };
  }
}

export async function assignShiftAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const employeeId = String(formData.get("employeeId") ?? "");
    const shiftId = String(formData.get("shiftId") ?? "");
    const branchId = String(formData.get("branchId") ?? "").trim() || null;
    const effectiveDate = String(formData.get("effectiveDate") ?? "");
    await assignShift(userId, orgId, {
      employeeId,
      shiftId,
      branchId,
      effectiveDate,
    });
    revalidatePath("/shift");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menetapkan shift karyawan."),
    };
  }
}
