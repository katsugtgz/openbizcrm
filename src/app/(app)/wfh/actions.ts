"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { isUuid } from "@/app/api/_lib/guards";
import { hasRole } from "@/lib/org-scope";
import { getEmployee } from "@/lib/repos/hrm-repo";
import { listMembers } from "@/lib/repos/member-repo";
import {
  actRemoteRequest,
  isRemoteWorkMode,
  submitRemoteRequest,
} from "@/lib/hrm/wfh-service";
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

export async function submitRemoteAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const modeRaw = String(formData.get("mode") ?? "").trim();
    if (!isRemoteWorkMode(modeRaw)) {
      throw new ValidationError("Pilih mode kerja WFH atau WFA.");
    }
    const startDate = String(formData.get("startDate") ?? "");
    const endDate = String(formData.get("endDate") ?? "");
    const locationNote = String(formData.get("locationNote") ?? "");
    const reason = String(formData.get("reason") ?? "");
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

    await submitRemoteRequest(userId, orgId, {
      mode: modeRaw,
      startDate,
      endDate,
      locationNote,
      reason,
      approverId,
      employeeId,
    });
    revalidatePath("/wfh");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mengirim pengajuan WFH/WFA."),
    };
  }
}

export async function actRemoteAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const id = String(formData.get("requestId") ?? "").trim();
    const decision = String(formData.get("decision") ?? "").trim();
    const note = String(formData.get("note") ?? "").trim() || undefined;
    if (decision !== "approve" && decision !== "reject") {
      throw new ValidationError("Keputusan tidak valid.");
    }
    await actRemoteRequest(userId, orgId, id, decision, note);
    revalidatePath("/wfh");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memproses persetujuan WFH/WFA."),
    };
  }
}
