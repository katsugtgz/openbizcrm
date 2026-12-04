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
  actLoanApproval,
  recordLoanInstallment,
  recordSaving,
  requestLoan,
} from "@/lib/hrm/savings-loans-service";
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

export async function recordSavingAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const employeeId = String(formData.get("employeeId") ?? "").trim();
    const kindRaw = String(formData.get("kind") ?? "").trim();
    if (kindRaw !== "deposit" && kindRaw !== "withdrawal") {
      throw new ValidationError(
        "Jenis transaksi harus Setoran atau Penarikan.",
      );
    }
    const amount = parseIDRInput(String(formData.get("amount") ?? "").trim());
    const note = String(formData.get("note") ?? "");

    await recordSaving(userId, orgId, {
      employeeId,
      kind: kindRaw,
      amount,
      note,
    });
    revalidatePath("/simpan-pinjam");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mencatat transaksi simpanan."),
    };
  }
}

export async function requestLoanAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const principalAmount = parseIDRInput(
      String(formData.get("principalAmount") ?? "").trim(),
    );
    const installmentsTotal = Number(
      String(formData.get("installmentsTotal") ?? "").trim(),
    );
    const purpose = String(formData.get("purpose") ?? "");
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

    await requestLoan(userId, orgId, {
      employeeId,
      principalAmount,
      installmentsTotal,
      purpose,
      approverId,
    });
    revalidatePath("/simpan-pinjam");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mengirim pengajuan pinjaman."),
    };
  }
}

export async function actLoanAction(formData: FormData): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const loanId = String(formData.get("loanId") ?? "").trim();
    const decision = String(formData.get("decision") ?? "").trim();
    const note = String(formData.get("note") ?? "").trim() || undefined;
    if (decision !== "approve" && decision !== "reject") {
      throw new ValidationError("Keputusan tidak valid.");
    }
    await actLoanApproval(userId, orgId, loanId, decision, note);
    revalidatePath("/simpan-pinjam");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memproses persetujuan pinjaman."),
    };
  }
}

export async function recordInstallmentAction(
  loanId: string,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    await recordLoanInstallment(userId, orgId, loanId);
    revalidatePath("/simpan-pinjam");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal mencatat pembayaran cicilan."),
    };
  }
}
