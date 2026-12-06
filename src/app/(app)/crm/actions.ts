"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { session } from "@/lib/auth";
import { resolveSessionIds } from "@/lib/auth/ids";
import {
  createActivity,
  createCompany,
  createContact,
  createDeal,
  deleteCompany,
  deleteContact,
  deleteDeal,
  getOrCreateDefaultPipeline,
  listContacts,
  moveDeal,
  updateCompany,
  updateContact,
  updateDeal,
} from "@/lib/repos/crm-repo";
import { closeDeal, setQuotationStatus } from "@/lib/deals/service";
import { isUuid } from "@/app/api/_lib/guards";
import { parseIDRInput } from "@/lib/money";
import { safeActionError, ValidationError } from "@/lib/safe-redirect-error";

const QUOTATION_STATUSES = new Set([
  "draft",
  "sent",
  "accepted",
  "rejected",
] as const);
const CLOSE_OUTCOMES = new Set(["won", "lost"] as const);
const ACTIVITY_TYPES = new Set(["call", "task", "meeting", "note"] as const);

function fail(error: unknown): ActionResult {
  return { ok: false, error: safeActionError(error, "Gagal.") };
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  redirectTo?: string;
}

/**
 * Auth boundary: WorkOS session IDs -> internal UUIDs (cubic P0 crm:50).
 * requireOrgRole/repos accept database UUIDs only; session user.id/orgId
 * are WorkOS "user_…"/"org_…" values and fail the UUID contract.
 */
async function requireSession() {
  const user = await session.getSession();
  if (!user) redirect("/login");
  const ids = await resolveSessionIds(user);
  if (!ids) throw new Error("Tidak ada organisasi aktif.");
  return { user, ...ids };
}

export async function createCompanyAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const name = String(formData.get("name") ?? "").trim();
  const industry = String(formData.get("industry") ?? "").trim() || null;
  try {
    if (!name) throw new ValidationError("Nama perusahaan wajib diisi.");
    await createCompany(userId, orgId, { name, industry });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm");
  revalidatePath("/crm/perusahaan");
  return { ok: true };
}

export async function createContactAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const companyId = String(formData.get("companyId") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim() || null;
  const phone = String(formData.get("phone") ?? "").trim() || null;
  const position = String(formData.get("position") ?? "").trim() || null;
  try {
    if (!isUuid(companyId))
      throw new ValidationError("Perusahaan tidak valid.");
    if (!name) throw new ValidationError("Nama kontak wajib diisi.");
    await createContact(userId, orgId, {
      companyId,
      name,
      email,
      phone,
      position,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm/perusahaan");
  return { ok: true };
}

export async function createDealAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const companyId = String(formData.get("companyId") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const contactId = String(formData.get("contactId") ?? "").trim() || null;
  const valueRaw = String(formData.get("value") ?? "").trim();
  try {
    if (!isUuid(companyId))
      throw new ValidationError("Perusahaan tidak valid.");
    if (contactId && !isUuid(contactId)) {
      throw new ValidationError("Kontak tidak valid.");
    }
    if (!title) throw new ValidationError("Judul deal wajib diisi.");
    const value = valueRaw ? parseIDRInput(valueRaw) : 0;
    const { pipeline, stages } = await getOrCreateDefaultPipeline(
      orgId,
      companyId,
      { userId },
    );
    const deal = await createDeal(userId, orgId, {
      pipelineId: pipeline.id,
      stageId: stages[0].id,
      companyId,
      contactId,
      title,
      value,
    });
    revalidatePath("/crm");
    return { ok: true, redirectTo: `/crm/${deal.id}` };
  } catch (error) {
    return fail(error);
  }
}

export async function moveDealAction(
  dealId: string,
  stageId: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(dealId) || !isUuid(stageId)) {
      throw new ValidationError("Deal atau tahap tidak valid.");
    }
    await moveDeal(userId, orgId, dealId, stageId);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm");
  return { ok: true };
}

export async function setQuotationAction(
  dealId: string,
  next: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(dealId)) throw new ValidationError("Deal tidak valid.");
    if (
      !QUOTATION_STATUSES.has(
        next as "draft" | "sent" | "accepted" | "rejected",
      )
    ) {
      throw new ValidationError("Status quotation tidak valid.");
    }
    await setQuotationStatus(
      userId,
      orgId,
      dealId,
      next as "draft" | "sent" | "accepted" | "rejected",
    );
  } catch (error) {
    return fail(error);
  }
  revalidatePath(`/crm/${dealId}`);
  return { ok: true };
}

export async function closeDealAction(
  dealId: string,
  outcome: string,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(dealId)) throw new ValidationError("Deal tidak valid.");
    if (!CLOSE_OUTCOMES.has(outcome as "won" | "lost")) {
      throw new ValidationError("Outcome harus 'won' atau 'lost'.");
    }
    await closeDeal(userId, orgId, dealId, outcome as "won" | "lost");
  } catch (error) {
    return fail(error);
  }
  revalidatePath(`/crm/${dealId}`);
  revalidatePath("/crm");
  return { ok: true };
}

export async function updateCompanyAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const industry = String(formData.get("industry") ?? "").trim() || null;
  try {
    if (!isUuid(id)) throw new ValidationError("Perusahaan tidak valid.");
    if (!name) throw new ValidationError("Nama perusahaan wajib diisi.");
    await updateCompany(userId, orgId, id, { name, industry });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm/perusahaan");
  return { ok: true };
}

export async function deleteCompanyAction(id: string): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(id)) throw new ValidationError("Perusahaan tidak valid.");
    await deleteCompany(userId, orgId, id);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm/perusahaan");
  revalidatePath("/crm");
  return { ok: true };
}

export async function updateContactAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim() || null;
  const phone = String(formData.get("phone") ?? "").trim() || null;
  const position = String(formData.get("position") ?? "").trim() || null;
  try {
    if (!isUuid(id)) throw new ValidationError("Kontak tidak valid.");
    if (!name) throw new ValidationError("Nama kontak wajib diisi.");
    await updateContact(userId, orgId, id, { name, email, phone, position });
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm/perusahaan");
  return { ok: true };
}

export async function deleteContactAction(id: string): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(id)) throw new ValidationError("Kontak tidak valid.");
    await deleteContact(userId, orgId, id);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm/perusahaan");
  return { ok: true };
}

export async function updateDealAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const id = String(formData.get("id") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim();
  const valueRaw = String(formData.get("value") ?? "").trim();
  const contactId = String(formData.get("contactId") ?? "").trim() || null;
  try {
    if (!isUuid(id)) throw new ValidationError("Deal tidak valid.");
    if (contactId && !isUuid(contactId)) {
      throw new ValidationError("Kontak tidak valid.");
    }
    if (!title) throw new ValidationError("Judul deal wajib diisi.");
    // Nilai kosong DITOLAK (cubic pr10 crm:270): koersi diam ke 0
    // menghapus nilai deal yang sudah ada saat user tak sengaja
    // mengosongkan field. (Create tetap default 0: tak ada data tertimpa.)
    if (!valueRaw) throw new ValidationError("Nilai deal wajib diisi.");
    await updateDeal(userId, orgId, id, {
      title,
      value: parseIDRInput(valueRaw),
      contactId,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath(`/crm/${id}`);
  revalidatePath("/crm");
  return { ok: true };
}

export async function deleteDealAction(id: string): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  try {
    if (!isUuid(id)) throw new ValidationError("Deal tidak valid.");
    await deleteDeal(userId, orgId, id);
  } catch (error) {
    return fail(error);
  }
  revalidatePath("/crm");
  return { ok: true, redirectTo: "/crm" };
}

/** Kontak satu perusahaan untuk pemilih kontak dialog deal baru. */
export async function listCompanyContactsAction(
  companyId: string,
): Promise<{ id: string; name: string }[]> {
  // react-doctor-disable-next-line react-doctor/async-defer-await -- requireSession() adalah gerbang login: wajib lewat sebelum return apa pun
  const { orgId } = await requireSession();
  if (!companyId || !isUuid(companyId)) return [];
  const rows = await listContacts(orgId, companyId);
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

export async function createActivityAction(
  formData: FormData,
): Promise<ActionResult> {
  const { userId, orgId } = await requireSession();
  const dealId = String(formData.get("dealId") ?? "").trim();
  const type = String(formData.get("type") ?? "note").trim();
  const content = String(formData.get("content") ?? "").trim();
  try {
    if (!isUuid(dealId)) throw new ValidationError("Deal tidak valid.");
    if (!ACTIVITY_TYPES.has(type as "call" | "task" | "meeting" | "note")) {
      throw new ValidationError("Jenis aktivitas tidak valid.");
    }
    if (!content) throw new ValidationError("Isi aktivitas wajib diisi.");
    await createActivity(userId, orgId, {
      dealId,
      type: type as "call" | "task" | "meeting" | "note",
      content,
    });
  } catch (error) {
    return fail(error);
  }
  revalidatePath(`/crm/${dealId}`);
  return { ok: true };
}
