"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import { parseIDRInput } from "@/lib/money";
import {
  addCandidate,
  advanceCandidateStage,
  createJobPosting,
  isCandidateStage,
  onboardCandidate,
  setJobPostingStatus,
} from "@/lib/hrm/recruitment-service";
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

export async function createJobPostingAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const title = String(formData.get("title") ?? "");
    const departmentId =
      String(formData.get("departmentId") ?? "").trim() || null;
    const branchId = String(formData.get("branchId") ?? "").trim() || null;
    const description = String(formData.get("description") ?? "");

    await createJobPosting(userId, orgId, {
      title,
      departmentId,
      branchId,
      description,
    });
    revalidatePath("/rekrutmen");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal membuat lowongan pekerjaan."),
    };
  }
}

export async function toggleJobStatusAction(
  jobId: string,
  nextStatus: "open" | "closed",
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    await setJobPostingStatus(userId, orgId, jobId, nextStatus);
    revalidatePath("/rekrutmen");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memperbarui status lowongan."),
    };
  }
}

export async function addCandidateAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const jobId = String(formData.get("jobId") ?? "").trim();
    const name = String(formData.get("name") ?? "");
    const email = String(formData.get("email") ?? "");
    const phone = String(formData.get("phone") ?? "");
    const notes = String(formData.get("notes") ?? "");

    await addCandidate(userId, orgId, { jobId, name, email, phone, notes });
    revalidatePath("/rekrutmen");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal menambahkan kandidat."),
    };
  }
}

export async function advanceCandidateAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const candidateId = String(formData.get("candidateId") ?? "").trim();
    const nextStage = String(formData.get("nextStage") ?? "").trim();
    const interviewAt =
      String(formData.get("interviewAt") ?? "").trim() || undefined;
    const notes = String(formData.get("notes") ?? "").trim() || undefined;
    if (!isCandidateStage(nextStage)) {
      throw new ValidationError("Tahap kandidat tidak valid.");
    }
    await advanceCandidateStage(userId, orgId, candidateId, nextStage, {
      interviewAt,
      notes,
    });
    revalidatePath("/rekrutmen");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal memindahkan tahap kandidat."),
    };
  }
}

export async function onboardCandidateAction(
  formData: FormData,
): Promise<ActionResult> {
  try {
    const { userId, orgId } = await requireSession();
    const candidateId = String(formData.get("candidateId") ?? "").trim();
    const employeeNo = String(formData.get("employeeNo") ?? "");
    const baseSalary = parseIDRInput(
      String(formData.get("baseSalary") ?? "").trim(),
    );
    const taxStatus = String(formData.get("taxStatus") ?? "TK0") as
      "TK0" | "TK1" | "TK2" | "TK3" | "KI0" | "KI1" | "KI2" | "KI3";

    await onboardCandidate(userId, orgId, candidateId, {
      employeeNo,
      baseSalary,
      taxStatus,
    });
    revalidatePath("/rekrutmen");
    revalidatePath("/karyawan");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: safeActionError(error, "Gagal onboard kandidat sebagai karyawan."),
    };
  }
}
