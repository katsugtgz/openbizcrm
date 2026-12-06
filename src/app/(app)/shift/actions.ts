"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  assignShift,
  createValidatedShift,
  deleteShiftAssignment,
  updateShiftAssignment,
} from "@/lib/hrm/shifts-service";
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

export async function updateShiftAssignmentAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const assignmentId = String(formData.get("assignmentId") ?? "").trim();
    const shiftId = String(formData.get("shiftId") ?? "");
    const branchId = String(formData.get("branchId") ?? "").trim() || null;
    const effectiveDate = String(formData.get("effectiveDate") ?? "");
    await updateShiftAssignment(userId, orgId, assignmentId, {
      shiftId,
      branchId,
      effectiveDate,
    });
    revalidatePath("/shift");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memperbarui jadwal shift."),
    };
  }
}

export async function deleteShiftAssignmentAction(
  assignmentId: string,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    await deleteShiftAssignment(userId, orgId, assignmentId);
    revalidatePath("/shift");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menghapus jadwal shift."),
    };
  }
}
