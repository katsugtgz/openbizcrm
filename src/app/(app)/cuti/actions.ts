"use server";

import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { decideLeave, submitLeave } from "@/lib/leave/service";
import { ValidationError, safeRedirectError } from "@/lib/safe-redirect-error";

async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  // WorkOS session IDs -> internal UUIDs before the org-scoped guards.
  const ids = await resolveSessionIds(user);
  if (!ids) throw new ValidationError("Tidak ada organisasi aktif.");
  return ids;
}

/**
 * Ajukan cuti/izin. Auto-detect izin/cuti dari tanggal (mid-year rule)
 * kecuali user paksa via `type`.
 */
export async function submitLeaveAction(formData: FormData): Promise<void> {
  const { userId, orgId } = await requireSession();

  const startDate = String(formData.get("startDate") ?? "");
  const endDate = String(formData.get("endDate") ?? "");
  const reason = String(formData.get("reason") ?? "").trim() || null;
  const typeRaw = String(formData.get("type") ?? "");
  const forcedType =
    typeRaw === "izin" || typeRaw === "cuti" ? typeRaw : undefined;

  try {
    await submitLeave(userId, orgId, {
      startDate,
      endDate,
      type: forcedType,
      reason,
    });
  } catch (error) {
    const message = safeRedirectError(error, "Pengajuan gagal disimpan.");
    redirect(`/cuti?error=${encodeURIComponent(message)}`);
  }
  redirect(`/cuti?ok=${encodeURIComponent("Pengajuan cuti/izin terkirim.")}`);
}

/**
 * Setujui atau tolak permintaan (approver saat ini di rantai).
 */
export async function actLeaveAction(formData: FormData): Promise<void> {
  const { userId, orgId } = await requireSession();

  const approvalId = String(formData.get("approvalId") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const note = String(formData.get("note") ?? "").trim() || undefined;
  try {
    await decideLeave(userId, orgId, {
      approvalId,
      decision: decision as "approve" | "reject",
      note,
    });
  } catch (error) {
    const message = safeRedirectError(error, "Keputusan gagal disimpan.");
    redirect(`/cuti?error=${encodeURIComponent(message)}`);
  }
  redirect(
    `/cuti?ok=${encodeURIComponent(decision === "approve" ? "Permintaan disetujui." : "Permintaan ditolak.")}`,
  );
}
