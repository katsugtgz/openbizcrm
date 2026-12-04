"use server";

import { runAction, type ActionResult } from "@/lib/action-gate";
import { requireWorkspaceSession } from "@/lib/workspace-session";
import {
  createActivity,
  createCompany,
  createContact,
  deleteCompany,
  deleteContact,
  listContacts,
  updateCompany,
  updateContact,
} from "@/lib/repos/crm-repo";
import {
  closeDeal,
  createDeal,
  deleteDeal,
  getOrCreateDefaultPipeline,
  moveDeal,
  setQuotationStatus,
  updateDeal,
  type QuotationStatus,
} from "@/lib/deals/service";
import { parseIDRInput } from "@/lib/money";
import { ValidationError } from "@/lib/safe-redirect-error";

export type { ActionResult };

export async function createCompanyAction(
  formData: FormData,
): Promise<ActionResult> {
  const name = String(formData.get("name") ?? "").trim();
  const industry = String(formData.get("industry") ?? "").trim() || null;
  return runAction(
    { scope: "crm", revalidate: ["/crm", "/crm/perusahaan"] },
    async ({ userId, orgId }) => {
      if (!name) throw new ValidationError("Nama perusahaan wajib diisi.");
      await createCompany(userId, orgId, { name, industry });
    },
  );
}

export async function createContactAction(
  formData: FormData,
): Promise<ActionResult> {
  const companyId = String(formData.get("companyId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim() || null;
  const phone = String(formData.get("phone") ?? "").trim() || null;
  const position = String(formData.get("position") ?? "").trim() || null;
  return runAction(
    { scope: "crm", revalidate: "/crm/perusahaan" },
    async ({ userId, orgId }) => {
      if (!name) throw new ValidationError("Nama kontak wajib diisi.");
      await createContact(userId, orgId, {
        companyId,
        name,
        email,
        phone,
        position,
      });
    },
  );
}

export async function createDealAction(
  formData: FormData,
): Promise<ActionResult> {
  const companyId = String(formData.get("companyId") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const contactId = String(formData.get("contactId") ?? "") || null;
  const valueRaw = String(formData.get("value") ?? "").trim();
  return runAction(
    { scope: "crm", revalidate: "/crm" },
    async ({ userId, orgId }) => {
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
      return { redirectTo: `/crm/${deal.id}` };
    },
  );
}

export async function moveDealAction(
  dealId: string,
  stageId: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "crm", revalidate: "/crm" },
    async ({ userId, orgId }) => {
      await moveDeal(userId, orgId, dealId, stageId);
    },
  );
}

export async function setQuotationAction(
  dealId: string,
  next: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "crm", revalidate: `/crm/${dealId}` },
    async ({ userId, orgId }) => {
      await setQuotationStatus(
        userId,
        orgId,
        dealId,
        next as QuotationStatus,
      );
    },
  );
}

export async function closeDealAction(
  dealId: string,
  outcome: string,
): Promise<ActionResult> {
  return runAction(
    { scope: "crm", revalidate: [`/crm/${dealId}`, "/crm"] },
    async ({ userId, orgId }) => {
      await closeDeal(userId, orgId, dealId, outcome as "won" | "lost");
    },
  );
}

export async function updateCompanyAction(
  formData: FormData,
): Promise<ActionResult> {
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const industry = String(formData.get("industry") ?? "").trim() || null;
  return runAction(
    { scope: "crm", revalidate: "/crm/perusahaan" },
    async ({ userId, orgId }) => {
      if (!name) throw new ValidationError("Nama perusahaan wajib diisi.");
      await updateCompany(userId, orgId, id, { name, industry });
    },
  );
}

export async function deleteCompanyAction(id: string): Promise<ActionResult> {
  return runAction(
    { scope: "crm", revalidate: ["/crm/perusahaan", "/crm"] },
    async ({ userId, orgId }) => {
      await deleteCompany(userId, orgId, id);
    },
  );
}

export async function updateContactAction(
  formData: FormData,
): Promise<ActionResult> {
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim() || null;
  const phone = String(formData.get("phone") ?? "").trim() || null;
  const position = String(formData.get("position") ?? "").trim() || null;
  return runAction(
    { scope: "crm", revalidate: "/crm/perusahaan" },
    async ({ userId, orgId }) => {
      if (!name) throw new ValidationError("Nama kontak wajib diisi.");
      await updateContact(userId, orgId, id, { name, email, phone, position });
    },
  );
}

export async function deleteContactAction(id: string): Promise<ActionResult> {
  return runAction(
    { scope: "crm", revalidate: "/crm/perusahaan" },
    async ({ userId, orgId }) => {
      await deleteContact(userId, orgId, id);
    },
  );
}

export async function updateDealAction(
  formData: FormData,
): Promise<ActionResult> {
  const id = String(formData.get("id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const valueRaw = String(formData.get("value") ?? "").trim();
  const contactId = String(formData.get("contactId") ?? "") || null;
  return runAction(
    { scope: "crm", revalidate: [`/crm/${id}`, "/crm"] },
    async ({ userId, orgId }) => {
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
    },
  );
}

export async function deleteDealAction(id: string): Promise<ActionResult> {
  return runAction(
    { scope: "crm", revalidate: "/crm" },
    async ({ userId, orgId }) => {
      await deleteDeal(userId, orgId, id);
      return { redirectTo: "/crm" };
    },
  );
}

/** Kontak satu perusahaan untuk pemilih kontak dialog deal baru. */
export async function listCompanyContactsAction(
  companyId: string,
): Promise<{ id: string; name: string }[]> {
  // react-doctor-disable-next-line react-doctor/async-defer-await -- requireWorkspaceSession() adalah gerbang login: wajib lewat sebelum return apa pun
  const { orgId } = await requireWorkspaceSession();
  if (!companyId) return [];
  const rows = await listContacts(orgId, companyId);
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

export async function createActivityAction(
  formData: FormData,
): Promise<ActionResult> {
  const dealId = String(formData.get("dealId") ?? "");
  const type = String(formData.get("type") ?? "note");
  const content = String(formData.get("content") ?? "").trim();
  return runAction(
    { scope: "crm", revalidate: `/crm/${dealId}` },
    async ({ userId, orgId }) => {
      if (!content) throw new ValidationError("Isi aktivitas wajib diisi.");
      await createActivity(userId, orgId, {
        dealId,
        type: type as "call" | "task" | "meeting" | "note",
        content,
      });
    },
  );
}
