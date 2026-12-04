import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  crmActivities,
  crmCompanies,
  crmContacts,
  crmDeals,
  crmPipelines,
  crmStages,
  invoices,
  orgMemberships,
  projects,
} from "@/db/schema";
import {
  hasRole,
  NotFoundError,
  OrgScopeError,
  requireOrgRole,
  type Role,
} from "@/lib/org-scope";
import { pgErrorParts } from "@/lib/db-errors";
import { assertSafeAmount } from "@/lib/money";
import { recordAudit } from "@/lib/repos/audit-repo";
import { ValidationError } from "@/lib/safe-redirect-error";

export type CrmCompany = typeof crmCompanies.$inferSelect;
export type CrmContact = typeof crmContacts.$inferSelect;
export type CrmPipeline = typeof crmPipelines.$inferSelect;
export type CrmStage = typeof crmStages.$inferSelect;
export type CrmDeal = typeof crmDeals.$inferSelect;
export type CrmActivity = typeof crmActivities.$inferSelect;

/** Tahap default pipeline per-company (sesuai spesifikasi CRM). */
export const DEFAULT_STAGE_NAMES = [
  "Leads Baru",
  "Sudah Dihubungi",
  "Dijadwalkan Meeting",
  "Quotation Dikirim",
  "Close Won",
  "Close Lost",
] as const;

/** Tenant guard: entity milik org lain => NotFoundError (target tak terlihat). */
async function requireDeal(orgId: string, dealId: string): Promise<CrmDeal> {
  const [deal] = await db
    .select()
    .from(crmDeals)
    .where(and(eq(crmDeals.id, dealId), eq(crmDeals.orgId, orgId)))
    .limit(1);
  if (!deal) {
    throw new NotFoundError("Deal tidak ditemukan.");
  }
  return deal;
}

/** User wajib anggota org ini (dipakai untuk owner/assignee lintas repos). */
export async function requireOrgMember(
  orgId: string,
  userId: string,
  label = "Pengguna",
): Promise<void> {
  const [m] = await db
    .select({ id: orgMemberships.id })
    .from(orgMemberships)
    .where(
      and(
        eq(orgMemberships.orgId, orgId),
        eq(orgMemberships.userId, userId),
        isNull(orgMemberships.revokedAt),
      ),
    )
    .limit(1);
  if (!m) throw new NotFoundError(`${label} bukan anggota organisasi ini.`);
}

/**
 * Guard kepemilikan deal (H12): deal yang sudah punya owner hanya boleh
 * diubah/dipindah/ditutup/dihapus oleh owner-nya atau admin/owner org.
 * Deal historis dengan ownerUserId = null tetap dapat ditangani member org.
 */
export function assertDealOwnerOrAdmin(
  deal: Pick<CrmDeal, "ownerUserId">,
  userId: string,
  role: Role,
): void {
  if (
    deal.ownerUserId !== null &&
    deal.ownerUserId !== userId &&
    !hasRole(role, "admin")
  ) {
    throw new OrgScopeError(
      "INSUFFICIENT_ROLE",
      "Hanya pemilik deal atau admin yang dapat mengubah deal ini.",
    );
  }
}

/** Email kontak: bentuk user@domain.tld tanpa spasi. */
export function assertContactEmail(email: string | null): void {
  if (email === null) return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ValidationError("Email kontak tidak valid.");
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
    throw new ValidationError("Nomor telepon kontak tidak valid.");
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

function throwIfCompanyConstraintError(error: unknown): never {
  const { code, constraint } = pgErrorParts(error);
  if (
    code === "23505" &&
    (constraint === "crm_companies_org_name_unique" ||
      constraint === "crm_companies_org_lower_name_unique")
  ) {
    throw new ValidationError(
      "Nama perusahaan sudah terdaftar di organisasi ini.",
    );
  }
  throw error;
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
  await requireOrgMember(orgId, ownerUserId, "Pemilik perusahaan");
  let row: CrmCompany;
  try {
    const [created] = await db
      .insert(crmCompanies)
      .values({
        orgId,
        name: input.name,
        industry: input.industry ?? null,
        ownerUserId,
      })
      .returning();
    row = created;
  } catch (error) {
    throwIfCompanyConstraintError(error);
  }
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
  if (input.ownerUserId) {
    await requireOrgMember(orgId, input.ownerUserId, "Pemilik perusahaan");
  }
  let row: CrmCompany | undefined;
  try {
    const [updated] = await db
      .update(crmCompanies)
      .set(input)
      .where(and(eq(crmCompanies.id, id), eq(crmCompanies.orgId, orgId)))
      .returning();
    row = updated;
  } catch (error) {
    throwIfCompanyConstraintError(error);
  }
  // L25: Guard concurrent delete between requireOrgCompany and UPDATE.
  if (!row) {
    throw new NotFoundError("Perusahaan tidak ditemukan.");
  }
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
    throw new ValidationError(
      "Perusahaan masih memiliki deal; hapus deal-nya dahulu.",
    );
  }
  const [inv] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.companyId, id), eq(invoices.orgId, orgId)))
    .limit(1);
  if (inv) {
    throw new ValidationError(
      "Perusahaan masih memiliki invoice; tidak bisa dihapus.",
    );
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
      throw new ValidationError(
        "Perusahaan masih memiliki deal atau invoice; tidak bisa dihapus.",
      );
    }
    if (code === "23503" && constraint === "projects_company_org_fk") {
      throw new ValidationError(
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
      throw new ValidationError(
        "Email kontak sudah dipakai di organisasi ini.",
      );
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
      throw new ValidationError(
        "Email kontak sudah dipakai di organisasi ini.",
      );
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

// ---------------- Pipeline / stages ----------------

/**
 * Pipeline + 6 tahap default per company. Idempotent: pipeline unik per
 * (org, company, name); tahap unik per (pipeline, position).
 * Pembuatan aktual diaudit (bukan re-read) bila opts.userId diisi.
 */
export async function getOrCreateDefaultPipeline(
  orgId: string,
  companyId: string,
  opts?: { userId?: string },
): Promise<{ pipeline: CrmPipeline; stages: CrmStage[] }> {
  await requireOrgCompany(orgId, companyId);
  let pipelineCreated = false;
  let [pipeline] = await db
    .select()
    .from(crmPipelines)
    .where(
      and(
        eq(crmPipelines.orgId, orgId),
        eq(crmPipelines.companyId, companyId),
        eq(crmPipelines.name, "Pipeline"),
      ),
    )
    .limit(1);
  if (!pipeline) {
    [pipeline] = await db
      .insert(crmPipelines)
      .values({ orgId, companyId, name: "Pipeline" })
      .onConflictDoNothing()
      .returning();
    if (!pipeline) {
      [pipeline] = await db
        .select()
        .from(crmPipelines)
        .where(
          and(
            eq(crmPipelines.orgId, orgId),
            eq(crmPipelines.companyId, companyId),
            eq(crmPipelines.name, "Pipeline"),
          ),
        )
        .limit(1);
    } else {
      pipelineCreated = true;
    }
  }
  let stages = await db
    .select()
    .from(crmStages)
    .where(eq(crmStages.pipelineId, pipeline.id))
    .orderBy(asc(crmStages.position));
  let stagesCreated = false;
  if (stages.length === 0) {
    await db
      .insert(crmStages)
      .values(
        DEFAULT_STAGE_NAMES.map((name, position) => ({
          orgId,
          pipelineId: pipeline.id,
          name,
          position,
        })),
      )
      .onConflictDoNothing();
    stages = await db
      .select()
      .from(crmStages)
      .where(eq(crmStages.pipelineId, pipeline.id))
      .orderBy(asc(crmStages.position));
    stagesCreated = true;
  }
  if (opts?.userId && (pipelineCreated || stagesCreated)) {
    await recordAudit({
      orgId,
      userId: opts.userId,
      action: "crm.pipeline.create",
      entity: "crm_pipeline",
      entityId: pipeline.id,
      metadata: { companyId, pipelineCreated, stagesCreated },
    });
  }
  return { pipeline, stages };
}

export async function listStages(
  orgId: string,
  pipelineId: string,
): Promise<CrmStage[]> {
  return db
    .select()
    .from(crmStages)
    .where(
      and(eq(crmStages.orgId, orgId), eq(crmStages.pipelineId, pipelineId)),
    )
    .orderBy(asc(crmStages.position));
}

// ---------------- Deals ----------------

export interface DealInput {
  pipelineId: string;
  stageId: string;
  companyId: string;
  contactId?: string | null;
  title: string;
  value: number;
}

export async function listDeals(
  orgId: string,
  pipelineId?: string,
  limit = CRM_LIST_DEFAULT_LIMIT,
): Promise<CrmDeal[]> {
  const conds = [eq(crmDeals.orgId, orgId)];
  if (pipelineId) conds.push(eq(crmDeals.pipelineId, pipelineId));
  return db
    .select()
    .from(crmDeals)
    .where(and(...conds))
    .orderBy(desc(crmDeals.createdAt))
    .limit(limit);
}

export interface DealStats {
  /** Number of deals and their total value (rupiah) per status. */
  open: { count: number; value: number };
  won: { count: number; value: number };
  lost: { count: number; value: number };
}

/**
 * Number and total value of deals per status, ONE aggregate query with NO
 * cap: the dashboard KPI derived from listDeals (cap 500) is wrong once
 * there are > 500 deals. The sum becomes float8 (the getInvoiceStats
 * pattern): an amount above the JS safe integer limit is handled by
 * formatIDRTotal ("—"), not an error.
 */
export async function getDealStats(orgId: string): Promise<DealStats> {
  const stats: DealStats = {
    open: { count: 0, value: 0 },
    won: { count: 0, value: 0 },
    lost: { count: 0, value: 0 },
  };
  const rows = await db
    .select({
      status: crmDeals.status,
      count: sql<number>`count(*)::int`,
      value: sql<number>`coalesce(sum(${crmDeals.value}), 0)::float8`,
    })
    .from(crmDeals)
    .where(eq(crmDeals.orgId, orgId))
    .groupBy(crmDeals.status);
  // A status with no deals does not appear in the GROUP BY result; it stays zero.
  for (const row of rows) {
    stats[row.status] = { count: row.count, value: row.value };
  }
  return stats;
}

/**
 * Jumlah deal per perusahaan, SATU query agregat TANPA cap (pola
 * countContactsByCompany): hitungan chip perusahaan yang diturunkan dari
 * listDeals (cap 500) diam-diam salah saat deal > 500.
 */
export async function countDealsByCompany(
  orgId: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      companyId: crmDeals.companyId,
      n: sql<number>`count(*)::int`,
    })
    .from(crmDeals)
    .where(eq(crmDeals.orgId, orgId))
    .groupBy(crmDeals.companyId);
  return new Map(rows.map((r) => [r.companyId, r.n]));
}

export async function getDeal(
  orgId: string,
  id: string,
): Promise<CrmDeal | null> {
  const [row] = await db
    .select()
    .from(crmDeals)
    .where(and(eq(crmDeals.id, id), eq(crmDeals.orgId, orgId)))
    .limit(1);
  return row ?? null;
}

export async function createDeal(
  userId: string,
  orgId: string,
  input: DealInput,
): Promise<CrmDeal> {
  await requireOrgRole(userId, orgId, "member");
  assertSafeAmount(input.value, "Nilai deal");
  // Pipeline, stage, company, kontak harus milik org yang sama (cubic P1
  // crm-repo:324) — stage juga harus milik pipeline yang dikirim.
  const [pipeline] = await db
    .select({ id: crmPipelines.id })
    .from(crmPipelines)
    .where(
      and(
        eq(crmPipelines.id, input.pipelineId),
        eq(crmPipelines.orgId, orgId),
        eq(crmPipelines.companyId, input.companyId),
      ),
    )
    .limit(1);
  if (!pipeline) throw new NotFoundError("Pipeline tidak ditemukan.");
  const [stage] = await db
    .select({
      id: crmStages.id,
      name: crmStages.name,
      pipelineId: crmStages.pipelineId,
    })
    .from(crmStages)
    .where(and(eq(crmStages.id, input.stageId), eq(crmStages.orgId, orgId)))
    .limit(1);
  if (!stage || stage.pipelineId !== input.pipelineId) {
    throw new NotFoundError("Stage tidak ditemukan.");
  }
  await requireOrgCompany(orgId, input.companyId);
  if (input.contactId) {
    const [contact] = await db
      .select({ id: crmContacts.id })
      .from(crmContacts)
      .where(
        and(
          eq(crmContacts.id, input.contactId),
          eq(crmContacts.orgId, orgId),
          // Kontak harus milik company deal — bukan sekadar org yang sama
          // (cubic P2 crm-repo:302).
          eq(crmContacts.companyId, input.companyId),
        ),
      )
      .limit(1);
    if (!contact) throw new NotFoundError("Kontak tidak ditemukan.");
  }
  const [row] = await db
    .insert(crmDeals)
    .values({
      orgId,
      pipelineId: input.pipelineId,
      stageId: input.stageId,
      companyId: input.companyId,
      contactId: input.contactId ?? null,
      ownerUserId: userId,
      title: input.title,
      value: input.value,
      // status/closedAt mengikuti stage awal — deal yang dibuat langsung di
      // Close Won/Lost tidak tertinggal sebagai open (cubic P2 crm-repo:329).
      status: stageOutcome(stage.name),
      closedAt: stageOutcome(stage.name) === "open" ? null : new Date(),
    })
    .returning();
  await recordAudit({
    orgId,
    userId,
    action: "crm.deal.create",
    entity: "crm_deal",
    entityId: row.id,
    metadata: { title: row.title, value: row.value },
  });
  return row;
}

/** Tahap won/lost dikenali dari nama stage Close Won / Close Lost. */
/** Samakan nama stage sebelum dibanding: spasi tepi + kapitalisasi diabaikan. */
export function normalizeStageName(name: string): string {
  return name.trim().toLowerCase();
}

function stageOutcome(stageName: string): "open" | "won" | "lost" {
  const norm = normalizeStageName(stageName);
  if (norm === "close won") return "won";
  if (norm === "close lost") return "lost";
  return "open";
}

/** Pindah deal ke stage lain; status open/won/lost mengikuti stage tujuan. */
export async function moveDeal(
  userId: string,
  orgId: string,
  dealId: string,
  stageId: string,
): Promise<CrmDeal> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const deal = await requireDeal(orgId, dealId);
  assertDealOwnerOrAdmin(deal, userId, role);
  // Guard optimis: deal closed adalah terminal (closeDeal tidak bisa
  // dibatalkan) — move tidak boleh membuka ulang / retarget deal closed
  // (cubic P1 deals/service:90, race moveDeal vs closeDeal).
  if (deal.status !== "open") {
    throw new ValidationError(
      deal.status === "won"
        ? "Deal sudah won; tidak bisa dipindah atau dibuka ulang."
        : "Deal sudah lost; tidak bisa dipindah atau dibuka ulang.",
    );
  }
  const [stage] = await db
    .select()
    .from(crmStages)
    .where(and(eq(crmStages.id, stageId), eq(crmStages.orgId, orgId)))
    .limit(1);
  if (!stage || stage.pipelineId !== deal.pipelineId) {
    throw new NotFoundError("Stage tidak ditemukan.");
  }
  // Satu jalur close: pindah (drag) ke Close Won/Lost ditolak — penutupan
  // wajib lewat closeDeal agar semantik outcome, kopling quotation, dan
  // idempotensinya berlaku. Lompat antar tahap open tetap bebas (gerak
  // sales wajar, mis. inbound yang langsung minta quotation).
  const status = stageOutcome(stage.name);
  if (status !== "open") {
    throw new ValidationError(
      "Tidak bisa pindah ke tahap akhir: tutup deal lewat tombol Close Won/Lost.",
    );
  }
  const [row] = await db
    .update(crmDeals)
    .set({
      stageId,
      status,
      closedAt: status === "open" ? null : new Date(),
    })
    // Predikat expected-state: closeDeal konkuren yang menulis duluan membuat
    // update ini match 0 baris — move antrean tidak menimpa deal yang sudah
    // closed (cubic P1 deals/service:90).
    .where(
      and(
        eq(crmDeals.id, dealId),
        eq(crmDeals.orgId, orgId),
        eq(crmDeals.status, deal.status),
      ),
    )
    .returning();
  if (!row) {
    // Kalah race terhadap close: re-read lalu lempar error basi (Indonesia),
    // deal tetap closed (cubic P1 deals/service:90).
    const [current] = await db
      .select()
      .from(crmDeals)
      .where(and(eq(crmDeals.id, dealId), eq(crmDeals.orgId, orgId)))
      .limit(1);
    if (!current) throw new NotFoundError("Deal tidak ditemukan.");
    throw new ValidationError(
      current.status === "won"
        ? "Permintaan pindah basi: deal sudah won; muat ulang papan."
        : "Permintaan pindah basi: deal sudah lost; muat ulang papan.",
    );
  }
  await recordAudit({
    orgId,
    userId,
    action: "crm.deal.move",
    entity: "crm_deal",
    entityId: dealId,
    // Audit pakai status pasca-guard (row), bukan status hasil hitung
    // pra-tulis (cubic P1 deals/service:90).
    metadata: {
      fromStageId: deal.stageId,
      toStageId: row.stageId,
      status: row.status,
    },
  });
  return row;
}

/**
 * Ubah judul/nilai/kontak deal open. Deal closed terminal (judul/nilai
 * histori tak bisa ditulis ulang); stage/status hanya lewat move/close.
 */
export async function updateDeal(
  userId: string,
  orgId: string,
  id: string,
  input: Partial<{
    title: string;
    value: number;
    contactId: string | null;
  }>,
): Promise<CrmDeal> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const deal = await requireDeal(orgId, id);
  assertDealOwnerOrAdmin(deal, userId, role);
  if (deal.status !== "open") {
    throw new ValidationError(
      deal.status === "won"
        ? "Deal sudah won; tidak bisa diubah."
        : "Deal sudah lost; tidak bisa diubah.",
    );
  }
  if (input.value !== undefined) assertSafeAmount(input.value, "Nilai deal");
  if (input.contactId) {
    const [contact] = await db
      .select({ id: crmContacts.id })
      .from(crmContacts)
      .where(
        and(
          eq(crmContacts.id, input.contactId),
          eq(crmContacts.orgId, orgId),
          eq(crmContacts.companyId, deal.companyId),
        ),
      )
      .limit(1);
    if (!contact) throw new NotFoundError("Kontak tidak ditemukan.");
  }
  // Expected-state predicate (cubic pr10 crm-repo:300): closeDeal yang
  // menang di antara pre-read dan UPDATE membuat predicate nol-baris.
  const [row] = await db
    .update(crmDeals)
    .set(input)
    .where(
      and(
        eq(crmDeals.id, id),
        eq(crmDeals.orgId, orgId),
        eq(crmDeals.status, "open"),
      ),
    )
    .returning();
  if (!row) {
    throw new ValidationError(
      "Deal berubah status saat disimpan; tidak bisa diubah.",
    );
  }
  await recordAudit({
    orgId,
    userId,
    action: "crm.deal.update",
    entity: "crm_deal",
    entityId: id,
    metadata: input as Record<string, unknown>,
  });
  return row;
}

/**
 * Hapus deal OPEN beserta aktivitasnya (cascade FK). Deal won/lost adalah
 * histori penjualan — tidak bisa dihapus.
 */
export async function deleteDeal(
  userId: string,
  orgId: string,
  id: string,
): Promise<void> {
  const { role } = await requireOrgRole(userId, orgId, "member");
  const deal = await requireDeal(orgId, id);
  assertDealOwnerOrAdmin(deal, userId, role);
  if (deal.status !== "open") {
    throw new ValidationError(
      deal.status === "won"
        ? "Deal sudah won; histori closed tidak bisa dihapus."
        : "Deal sudah lost; histori closed tidak bisa dihapus.",
    );
  }
  // Expected-state predicate (cubic pr10 crm-repo:717): closeDeal
  // konkuren membuat delete ini nol-baris alih-alih menghapus histori.
  const deleted = await db
    .delete(crmDeals)
    .where(
      and(
        eq(crmDeals.id, id),
        eq(crmDeals.orgId, orgId),
        eq(crmDeals.status, "open"),
      ),
    )
    .returning();
  if (deleted.length === 0) {
    throw new ValidationError(
      "Deal berubah status saat dihapus; histori closed tidak bisa dihapus.",
    );
  }
  await recordAudit({
    orgId,
    userId,
    action: "crm.deal.delete",
    entity: "crm_deal",
    entityId: id,
    metadata: { title: deal.title },
  });
}

// ---------------- Activities ----------------

export async function listActivities(
  orgId: string,
  dealId: string,
  limit = CRM_LIST_DEFAULT_LIMIT,
): Promise<CrmActivity[]> {
  await requireDeal(orgId, dealId);
  // M45: Enforce bounded LIMIT on deal activity list.
  const capped = Math.min(Math.max(Math.trunc(limit) || 1, 1), 1000);
  return db
    .select()
    .from(crmActivities)
    .where(
      and(eq(crmActivities.orgId, orgId), eq(crmActivities.dealId, dealId)),
    )
    .orderBy(desc(crmActivities.createdAt))
    .limit(capped);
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
    throw new ValidationError("Jenis aktivitas tidak valid.");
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
