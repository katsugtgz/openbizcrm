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
  actReimbursementApproval,
  isReimbursementKind,
  markReimbursementPaid,
  submitReimbursement,
} from "@/lib/hrm/reimbursement-service";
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

export async function submitReimbursementAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const kindRaw = String(formData.get("kind") ?? "").trim();
    if (!isReimbursementKind(kindRaw)) {
      throw new ValidationError("Pilih jenis Reimbursement atau Kas Bon.");
    }
    const title = String(formData.get("title") ?? "");
    const amountRaw = String(formData.get("amount") ?? "").trim();
    const amount = parseIDRInput(amountRaw);
    const expenseDate = String(formData.get("expenseDate") ?? "");
    const notes = String(formData.get("notes") ?? "");
    const employeeId =
      String(formData.get("employeeId") ?? "").trim() || undefined;
    let approverId = String(formData.get("approverId") ?? "").trim();

    if (!approverId) {
      // M25: Exclude both submitter AND target employee's linked user from fallback approver.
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

    await submitReimbursement(userId, orgId, {
      kind: kindRaw,
      title,
      amount,
      expenseDate,
      notes,
      approverId,
      employeeId,
    });
    revalidatePath("/reimbursement");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mengirim pengajuan klaim."),
    };
  }
}

export async function actReimbursementAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const id = String(formData.get("id") ?? "").trim();
    const decision = String(formData.get("decision") ?? "").trim();
    const note = String(formData.get("note") ?? "").trim() || undefined;
    if (decision !== "approve" && decision !== "reject") {
      throw new ValidationError("Keputusan tidak valid.");
    }
    await actReimbursementApproval(userId, orgId, id, decision, note);
    revalidatePath("/reimbursement");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memproses persetujuan klaim."),
    };
  }
}

export async function markReimbursementPaidAction(
  id: string,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    await markReimbursementPaid(userId, orgId, id);
    revalidatePath("/reimbursement");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menandai pembayaran."),
    };
  }
}
