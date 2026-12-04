"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { isUuid } from "@/app/api/_lib/guards";
import { hasRole } from "@/lib/org-scope";
import { parseIDRInput } from "@/lib/money";
import { getEmployee } from "@/lib/repos/hrm-repo";
import { listMembers } from "@/lib/repos/member-repo";
import {
  actCanteenClaim,
  claimMeal,
  createCanteenMenu,
  toggleCanteenMenuAvailability,
} from "@/lib/hrm/canteen-service";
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

export async function createMenuAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const name = String(formData.get("name") ?? "");
    const priceRaw = String(formData.get("price") ?? "0").trim();
    const price = parseIDRInput(priceRaw || "0");
    await createCanteenMenu(userId, orgId, { name, price, isAvailable: true });
    revalidatePath("/kantin");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menambah menu kantin."),
    };
  }
}

export async function toggleMenuAction(
  menuId: string,
  isAvailable: boolean,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    await toggleCanteenMenuAvailability(userId, orgId, menuId, isAvailable);
    revalidatePath("/kantin");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mengubah ketersediaan menu."),
    };
  }
}

export async function claimMealAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const menuId = String(formData.get("menuId") ?? "").trim() || null;
    const itemName = String(formData.get("itemName") ?? "").trim() || null;
    const amountStr = String(formData.get("amount") ?? "").trim();
    const amount = amountStr ? parseIDRInput(amountStr) : null;
    const claimDate = String(formData.get("claimDate") ?? "");
    const employeeId =
      String(formData.get("employeeId") ?? "").trim() || undefined;
    let approverId = String(formData.get("approverId") ?? "").trim();

    if (!approverId) {
      // M25: Exclude both the submitter AND the target employee's linked user from fallback approver.
      const targetUserId =
        employeeId && isUuid(employeeId)
          ? ((await getEmployee(orgId, employeeId))?.userId ?? null)
          : null;
      const members = await listMembers(userId, orgId);
      const fallback = members.find(
        (m) =>
          hasRole(m.membership.role, "admin") &&
          m.user.id !== userId &&
          m.user.id !== targetUserId,
      );
      if (!fallback) {
        throw new ValidationError(
          "Tidak ada approver lain (admin/owner) di organisasi ini.",
        );
      }
      approverId = fallback.user.id;
    }

    await claimMeal(userId, orgId, {
      menuId,
      itemName,
      amount,
      claimDate,
      approverId,
      employeeId,
    });
    revalidatePath("/kantin");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mengirim klaim makan."),
    };
  }
}

export async function actCanteenClaimAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const claimId = String(formData.get("claimId") ?? "").trim();
    const decision = String(formData.get("decision") ?? "").trim();
    const note = String(formData.get("note") ?? "").trim() || undefined;
    if (decision !== "approve" && decision !== "reject") {
      throw new ValidationError("Keputusan tidak valid.");
    }
    await actCanteenClaim(userId, orgId, claimId, decision, note);
    revalidatePath("/kantin");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memproses klaim kantin."),
    };
  }
}
