import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  crmActivities,
  crmCompanies,
  crmContacts,
  crmDeals,
  invoices,
  projects,
} from "@/db/schema";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { pgErrorParts } from "@/lib/db-errors";
import { requireDeal } from "@/lib/deals/service";
import { recordAudit } from "@/lib/repos/audit-repo";

export type CrmCompany = typeof crmCompanies.$inferSelect;
export type CrmContact = typeof crmContacts.$inferSelect;
export type CrmActivity = typeof crmActivities.$inferSelect;

// Compatibility shim for untouched Wave 2 callers (dashboard, laporan,
// palette/search, seed, kpi-aggregates test). Wave 2 removes this re-export.
export {
  DEFAULT_STAGE_NAMES,
  getDealStats,
  listDeals,
  type CrmDeal,
  type DealStats,
} from "@/lib/deals/service";

/** Email kontak: bentuk user@domain.tld tanpa spasi. */
export function assertContactEmail(email: string | null): void {
  if (email === null) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Email kontak tidak valid.");
  }
}

/** Telepon kontak: digit/+/spasi/tanda baca umum, 7..15 digit. */
export function assertContactPhone(phone: string | null): void {
  if (phone === null) return;
  const digits = phone.replace(/\D/g, "");
  if (
    !/^[+\d][\d\s\-().]*$/.test(phone) ||
    digits.length < 7 ||
    digits.length > 15
  ) {
    throw new Error("Nomor telepon kontak tidak valid.");
  }
}

/** Batas baca default daftar CRM; halaman memakai +1 untuk probe. */
export const CRM_LIST_DEFAULT_LIMIT = 500;

// ---------------- Companies ----------------

export async function listCompanies(
  orgId: string,
  limit = CRM_LIST_DEFAULT_LIMIT,
): Promise<CrmCompany[]> {
  return db
    .select()
    .from(crmCompanies)
    .where(eq(crmCompanies.orgId, orgId))
    .orderBy(asc(crmCompanies.name))
    .limit(limit);
}

export async function getCompany(
  orgId: string,
  id: string,
): Promise<CrmCompany | null> {
  const [row] = await db
    .select()
    .from(crmCompanies)
    .where(and(eq(crmCompanies.id, id), eq(crmCompanies.orgId, orgId)))
    .limit(1);
  return row ?? null;
}

export async function createCompany(
  userId: string,
  orgId: string,
  input: {
    name: string;
    industry?: string | null;
    ownerUserId?: string | null;
  },
): Promise<CrmCompany> {
  await requireOrgRole(userId, orgId, "member");
  // Kolom owner hidup: default pembuat (UI tak punya pemilih owner), nilai
  // eksplisit wajib anggota org ini.
  const ownerUserId = input.ownerUserId ?? userId;
  if (ownerUserId !== userId) {
    await requireOrgRole(ownerUserId, orgId, "member");
  }
  const [row] = await db
    .insert(crmCompanies)
    .values({
      orgId,
      name: input.name,
      industry: input.industry ?? null,
      ownerUserId,
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "crm.company.create",
    entity: "crm_company",
    entityId: row.id,
  });
  return row;
}

export async function updateCompany(
  userId: string,
  orgId: string,
  id: string,
  input: Partial<{
    name: string;
    industry: string | null;
    ownerUserId: string | null;
  }>,
): Promise<CrmCompany> {
  await requireOrgRole(userId, orgId, "member");
  await requireOrgCompany(orgId, id);
  if (input.ownerUserId && input.ownerUserId !== userId) {
    await requireOrgRole(input.ownerUserId, orgId, "member");
  }
  const [row] = await db
    .update(crmCompanies)
    .set(input)
    .where(and(eq(crmCompanies.id, id), eq(crmCompanies.orgId, orgId)))
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "crm.company.update",
    entity: "crm_company",
    entityId: id,
    metadata: input as Record<string, unknown>,
  });
  return row;
}

/**
 * Hapus perusahaan. Admin saja. Ditolak bila masih ada deal atau invoice
 * (deal/invoice me-restrict di DB; cek di sini agar pesan jelas, bukan
 * error PG mentah). Kontak + pipeline ikut cascade FK; tautan proyek
 * di-SET NULL di tx yang sama (FK komposit restrict).
 */
export async function deleteCompany(
  userId: string,
  orgId: string,
  id: string,
): Promise<void> {
  await requireOrgRole(userId, orgId, "admin");
  await requireOrgCompany(orgId, id);
  // Pre-checks for friendly errors; the restrict FKs below close the
  // TOCTOU race (cubic pr10 crm-repo:207).
  const [deal] = await db
    .select({ id: crmDeals.id })
    .from(crmDeals)
    .where(and(eq(crmDeals.companyId, id), eq(crmDeals.orgId, orgId)))
    .limit(1);
  if (deal) {
    throw new Error("Perusahaan masih memiliki deal; hapus deal-nya dahulu.");
  }
  const [inv] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.companyId, id), eq(invoices.orgId, orgId)))
    .limit(1);
  if (inv) {
    throw new Error("Perusahaan masih memiliki invoice; tidak bisa dihapus.");
  }
  // Null project links in-tx (projects FK is restrict — cubic pr10
  // schema:795), then delete. A deal/invoice inserted between the
  // pre-check and the delete trips the restrict FK (23503): map it to the
  // same friendly message instead of a raw PG error.
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(projects)
        .set({ clientCompanyId: null })
        .where(
          and(eq(projects.clientCompanyId, id), eq(projects.orgId, orgId)),
        );
      await tx
        .delete(crmCompanies)
        .where(and(eq(crmCompanies.id, id), eq(crmCompanies.orgId, orgId)));
    });
  } catch (error) {
    // Cause-aware + branch per constraint (cubic pr10 r2 crm:230): kode PG
    // ada di error.cause (DrizzleQueryError membungkus), dan 23503 proyek
    // butuh pesan berbeda dari deal/invoice.
    const { code, constraint } = pgErrorParts(error);
    if (
      code === "23503" &&
      (constraint === "crm_deals_company_org_fk" ||
        constraint === "invoices_company_org_fk")
    ) {
      throw new Error(
        "Perusahaan masih memiliki deal atau invoice; tidak bisa dihapus.",
      );
    }
    if (code === "23503" && constraint === "projects_company_org_fk") {
      throw new Error(
        "Perusahaan masih ditautkan ke proyek; lepaskan tautannya dahulu.",
      );
    }
    throw error;
  }
  await recordAudit({
    orgId,
    userId,
    action: "crm.company.delete",
    entity: "crm_company",
    entityId: id,
  });
}

/** Company wajib milik org ini; dipakai lintas repos (deal, proyek). */
export async function requireOrgCompany(
  orgId: string,
  id: string,
): Promise<void> {
  const [row] = await db
    .select({ id: crmCompanies.id })
    .from(crmCompanies)
    .where(and(eq(crmCompanies.id, id), eq(crmCompanies.orgId, orgId)))
    .limit(1);
  if (!row) throw new NotFoundError("Perusahaan tidak ditemukan.");
}

/**
 * Jumlah kontak per perusahaan, SATU query agregat TANPA cap (cubic pr10
 * r3:9060): "Jumlah Kontak" dihitung dari tabel ini — menurunkannya dari
 * array contacts (cap 500) diam-diam salah saat kontak > 500.
 */
export async function countContactsByCompany(
  orgId: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      companyId: crmContacts.companyId,
      n: sql<number>`count(*)::int`,
    })
    .from(crmContacts)
    .where(eq(crmContacts.orgId, orgId))
    .groupBy(crmContacts.companyId);
  return new Map(rows.map((r) => [r.companyId, r.n]));
}

// ---------------- Contacts ----------------

export async function listContacts(
  orgId: string,
  companyId?: string,
  limit = CRM_LIST_DEFAULT_LIMIT,
): Promise<CrmContact[]> {
  const conds = [eq(crmContacts.orgId, orgId)];
  if (companyId) conds.push(eq(crmContacts.companyId, companyId));
  return db
    .select()
    .from(crmContacts)
    .where(and(...conds))
    .orderBy(asc(crmContacts.name))
    .limit(limit);
}

export async function createContact(
  userId: string,
  orgId: string,
  input: {
    companyId: string;
    name: string;
    email?: string | null;
    phone?: string | null;
    position?: string | null;
  },
): Promise<CrmContact> {
  await requireOrgRole(userId, orgId, "member");
  await requireOrgCompany(orgId, input.companyId);
  assertContactEmail(input.email ?? null);
  assertContactPhone(input.phone ?? null);
  let row: CrmContact;
  try {
    [row] = await db
      .insert(crmContacts)
      .values({
        orgId,
        companyId: input.companyId,
        name: input.name,
        email: input.email ?? null,
        phone: input.phone ?? null,
        position: input.position ?? null,
      })
      .returning();
  } catch (error) {
    // Unique email per-org (0029, case-insensitive): pesan domain, bukan
    // PG mentah (cubic pr10 r2 0029:100).
    const { code, constraint } = pgErrorParts(error);
    if (
      code === "23505" &&
      constraint === "crm_contacts_org_lower_email_unique"
    ) {
      throw new Error("Email kontak sudah dipakai di organisasi ini.");
    }
    throw error;
  }
  await recordAudit({
    orgId,
    userId,
    action: "crm.contact.create",
    entity: "crm_contact",
    entityId: row.id,
  });
  return row;
}

export async function updateContact(
  userId: string,
  orgId: string,
  id: string,
  input: Partial<{
    name: string;
    email: string | null;
    phone: string | null;
    position: string | null;
  }>,
): Promise<CrmContact> {
  await requireOrgRole(userId, orgId, "member");
  if (input.email !== undefined) assertContactEmail(input.email);
  if (input.phone !== undefined) assertContactPhone(input.phone);
  let row: CrmContact | undefined;
  try {
    [row] = await db
      .update(crmContacts)
      .set(input)
      .where(and(eq(crmContacts.id, id), eq(crmContacts.orgId, orgId)))
      .returning();
  } catch (error) {
    const { code, constraint } = pgErrorParts(error);
    if (
      code === "23505" &&
      constraint === "crm_contacts_org_lower_email_unique"
    ) {
      throw new Error("Email kontak sudah dipakai di organisasi ini.");
    }
    throw error;
  }
  if (!row) throw new NotFoundError("Kontak tidak ditemukan.");
  await recordAudit({
    orgId,
    userId,
    action: "crm.contact.update",
    entity: "crm_contact",
    entityId: id,
    metadata: input as Record<string, unknown>,
  });
  return row;
}

/**
 * Hapus kontak. Deal/invoice yang menaut di-SET NULL di service layer
 * dalam tx yang sama (FK komposit restrict — PG akan me-null-kan org_id
 * bila SET NULL komposit dipakai; cubic pr10 schema:795).
 */
export async function deleteContact(
  userId: string,
  orgId: string,
  id: string,
): Promise<void> {
  await requireOrgRole(userId, orgId, "member");
  await db.transaction(async (tx) => {
    await tx
      .update(crmDeals)
      .set({ contactId: null })
      .where(and(eq(crmDeals.contactId, id), eq(crmDeals.orgId, orgId)));
    await tx
      .update(invoices)
      .set({ contactId: null })
      .where(and(eq(invoices.contactId, id), eq(invoices.orgId, orgId)));
    const [row] = await tx
      .delete(crmContacts)
      .where(and(eq(crmContacts.id, id), eq(crmContacts.orgId, orgId)))
      .returning();
    if (!row) throw new NotFoundError("Kontak tidak ditemukan.");
  });
  await recordAudit({
    orgId,
    userId,
    action: "crm.contact.delete",
    entity: "crm_contact",
    entityId: id,
  });
}

// ---------------- Activities ----------------

export async function listActivities(
  orgId: string,
  dealId: string,
): Promise<CrmActivity[]> {
  await requireDeal(orgId, dealId);
  return db
    .select()
    .from(crmActivities)
    .where(
      and(eq(crmActivities.orgId, orgId), eq(crmActivities.dealId, dealId)),
    )
    .orderBy(desc(crmActivities.createdAt));
}

export async function createActivity(
  userId: string,
  orgId: string,
  input: {
    dealId: string;
    type: "call" | "task" | "meeting" | "note";
    content: string;
  },
): Promise<CrmActivity> {
  await requireOrgRole(userId, orgId, "member");
  await requireDeal(orgId, input.dealId);
  if (!["call", "task", "meeting", "note"].includes(input.type)) {
    throw new Error("Jenis aktivitas tidak valid.");
  }
  const [row] = await db
    .insert(crmActivities)
    .values({
      orgId,
      dealId: input.dealId,
      userId,
      type: input.type,
      content: input.content,
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "crm.activity.create",
    entity: "crm_activity",
    entityId: row.id,
    metadata: { type: input.type, dealId: input.dealId },
  });
  return row;
}
