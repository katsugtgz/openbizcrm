import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  crmContacts,
  crmDeals,
  crmPipelines,
  crmStages,
} from "@/db/schema";
import { NotFoundError, requireOrgRole, type DbExecutor } from "@/lib/org-scope";
import { assertSafeAmount } from "@/lib/money";
import { recordAudit } from "@/lib/repos/audit-repo";
import { requireOrgCompany } from "@/lib/repos/crm-repo";
import { ValidationError } from "@/lib/safe-redirect-error";
import {
  DEFAULT_STAGE_NAMES,
  NEXT_QUOTATION_STATUS,
  normalizeStageName,
  stageOutcome,
  type QuotationStatus,
} from "./labels";

export {
  DEFAULT_STAGE_NAMES,
  normalizeStageName,
  stageOutcome,
  type QuotationStatus,
} from "./labels";

export type CrmPipeline = typeof crmPipelines.$inferSelect;
export type CrmStage = typeof crmStages.$inferSelect;
export type CrmDeal = typeof crmDeals.$inferSelect;

export interface DealInput {
  pipelineId: string;
  stageId: string;
  companyId: string;
  contactId?: string | null;
  title: string;
  value: number;
}

export interface DealStats {
  /** Number of deals and their total value (rupiah) per status. */
  open: { count: number; value: number };
  won: { count: number; value: number };
  lost: { count: number; value: number };
}

/** Batas baca default daftar deal; selaras dengan CRM_LIST_DEFAULT_LIMIT. */
const DEAL_LIST_DEFAULT_LIMIT = 500;

/** Tenant guard: deal milik org lain => NotFoundError (target tak terlihat). */
export async function requireDeal(
  orgId: string,
  dealId: string,
  exec: DbExecutor = db,
): Promise<CrmDeal> {
  const [deal] = await exec
    .select()
    .from(crmDeals)
    .where(and(eq(crmDeals.id, dealId), eq(crmDeals.orgId, orgId)))
    .limit(1);
  if (!deal) {
    throw new NotFoundError("Deal tidak ditemukan.");
  }
  return deal;
}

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

export async function listDeals(
  orgId: string,
  pipelineId?: string,
  limit = DEAL_LIST_DEFAULT_LIMIT,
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
  // Satu jalur penutupan: deal baru tidak boleh langsung dibuat di tahap
  // Close Won/Lost agar guard quotationStatus === "accepted" pada closeDeal
  // tidak bisa dilewati.
  if (stageOutcome(stage.name) !== "open") {
    throw new ValidationError(
      "Deal tidak bisa dibuat langsung di tahap Close Won/Lost; buat di tahap terbuka lalu tutup lewat Close Won/Lost.",
    );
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
      title: input.title,
      value: input.value,
      status: "open",
      closedAt: null,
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

/** Pindah deal ke stage lain; penutupan won/lost wajib lewat closeDeal. */
export async function moveDeal(
  userId: string,
  orgId: string,
  dealId: string,
  stageId: string,
): Promise<CrmDeal> {
  await requireOrgRole(userId, orgId, "member");
  const deal = await requireDeal(orgId, dealId);
  // Guard optimis: deal closed adalah terminal (closeDeal tidak bisa
  // dibatalkan) — move tidak boleh membuka ulang / retarget deal closed
  // (cubic P1 deals/service:90, race moveDeal vs closeDeal).
  if (deal.status !== "open") {
    throw new Error(
      `Deal sudah ${deal.status}; tidak bisa dipindah atau dibuka ulang.`,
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
    throw new Error(
      `Tidak bisa pindah ke ${stage.name}: tutup deal lewat tombol Close Won/Lost.`,
    );
  }
  const [row] = await db
    .update(crmDeals)
    .set({
      stageId,
      status: "open",
      closedAt: null,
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
    throw new Error(
      `Permintaan pindah basi: deal sudah ${current.status}; muat ulang papan.`,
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
  await requireOrgRole(userId, orgId, "member");
  const deal = await requireDeal(orgId, id);
  if (deal.status !== "open") {
    throw new Error(`Deal sudah ${deal.status}; tidak bisa diubah.`);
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
    throw new Error("Deal berubah status saat disimpan; tidak bisa diubah.");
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
  await requireOrgRole(userId, orgId, "member");
  const deal = await requireDeal(orgId, id);
  if (deal.status !== "open") {
    throw new Error(
      `Deal sudah ${deal.status}; histori closed tidak bisa dihapus.`,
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
    throw new Error(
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

/**
 * Tandai deal won/lost via stage Close Won / Close Lost pipeline-nya.
 * Idempotent untuk deal yang sudah closed.
 *
 * Kopling deal-quotation: won mensyaratkan quotation accepted (deal tidak
 * bisa dimenangkan dengan quote draft-tak-terkirim / rejected); lost bebas
 * dari status quotation mana pun (deal bisa gugur di tahap awal).
 */
export async function closeDeal(
  userId: string,
  orgId: string,
  dealId: string,
  outcome: "won" | "lost",
): Promise<CrmDeal> {
  await requireOrgRole(userId, orgId, "member");
  if (outcome !== "won" && outcome !== "lost") {
    throw new Error("Outcome harus 'won' atau 'lost'.");
  }
  return db.transaction(async (tx) => {
    const deal = await requireDeal(orgId, dealId, tx);
    // Sudah closed: outcome sama = idempoten; outcome lain = konflik, lempar
    // (UI tidak boleh melaporkan outcome yang tidak pernah diterapkan).
    if (deal.status !== "open") {
      // Pre-read bisa basi saat moveDeal konkuren mengubah deal closed —
      // revalidasi kondisional dengan WHERE status='outcome' sebelum
      // dilaporkan sudah diterapkan (cubic P2 service:41).
      if (deal.status === outcome) {
        const [fresh] = await tx
          .select()
          .from(crmDeals)
          .where(
            and(
              eq(crmDeals.id, dealId),
              eq(crmDeals.orgId, orgId),
              eq(crmDeals.status, outcome),
            ),
          )
          .limit(1);
        if (fresh) return fresh;
        // Basinya: deal berpindah sejak pre-read — lanjut ke close berikutnya.
      } else {
        throw new Error(
          `Deal sudah ${deal.status}; tidak bisa ditutup sebagai ${outcome}.`,
        );
      }
    }
    // Won tanpa quotation accepted = histori fiktif (deal menang tanpa
    // penawaran yang disetujui). Cek di pre-read: accepted terminal sehingga
    // tidak bisa mundur di bawah kaki kita; sent yang ter-accept konkuren
    // tinggal retry.
    if (outcome === "won" && deal.quotationStatus !== "accepted") {
      throw new Error(
        "Deal hanya bisa dimenangkan setelah quotation diterima (accepted).",
      );
    }
    // Resolusi stage target ternormalisasi + anti-ambiguitas: nama stage
    // tidak unik per pipeline (unique hanya (pipeline, position)), jadi
    // LIMIT 1 atas "Close Won" bisa salah pilih saat duplikat. Bandingkan
    // ternormalisasi (spasi tepi + kapitalisasi diabaikan) dan tolak tegas
    // saat nol/ganda, bukan misroute diam-diam.
    const targetName = outcome === "won" ? "close won" : "close lost";
    const stages = await tx
      .select({ id: crmStages.id, name: crmStages.name })
      .from(crmStages)
      .where(eq(crmStages.pipelineId, deal.pipelineId));
    const matches = stages.filter(
      (s) => normalizeStageName(s.name) === targetName,
    );
    if (matches.length === 0) {
      throw new NotFoundError(
        `Stage Close ${outcome === "won" ? "Won" : "Lost"} tidak ada di pipeline.`,
      );
    }
    if (matches.length > 1) {
      throw new Error(
        `Ambigu: ${matches.length} stage bernama Close ${outcome === "won" ? "Won" : "Lost"} di pipeline; rapikan nama stage dahulu.`,
      );
    }
    const stage = matches[0];
    const now = new Date();
    const [row] = await tx
      .update(crmDeals)
      .set({ stageId: stage.id, status: outcome, closedAt: now })
      // WHERE status='open': dua close konkuren — hanya satu menulis; yang
      // kalah lihat returning kosong dan ulang read untuk keputusan idempoten/
      // konflik (cubic P2 service:39, race-safe).
      .where(
        and(
          eq(crmDeals.id, dealId),
          eq(crmDeals.orgId, orgId),
          eq(crmDeals.status, "open"),
        ),
      )
      .returning();
    if (!row) {
      // Kalah race: deal sudah closed oleh request lain. Outcome sama =
      // idempoten (re-read kondisional, deal bisa terhapus sejak pre-read);
      // outcome lain = konflik; deal hilang = NotFoundError type service
      // terjaga (cubic P2 service:88).
      const [current] = await tx
        .select()
        .from(crmDeals)
        .where(
          and(
            eq(crmDeals.id, dealId),
            eq(crmDeals.orgId, orgId),
            eq(crmDeals.status, outcome),
          ),
        )
        .limit(1);
      if (current) return current;
      const [any] = await tx
        .select({ status: crmDeals.status })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.orgId, orgId)))
        .limit(1);
      if (!any) throw new NotFoundError("Deal tidak ditemukan.");
      throw new Error(
        `Deal sudah ${any.status}; tidak bisa ditutup sebagai ${outcome}.`,
      );
    }
    // Audit ikut tx yang sama: tulis close tanpa jejak audit tidak bisa
    // commit separuh (recordAudit gagal => seluruh close rollback).
    await recordAudit(
      {
        orgId,
        userId,
        action: `crm.deal.${outcome}`,
        entity: "crm_deal",
        entityId: dealId,
        metadata: { stageId: stage.id },
      },
      tx,
    );
    return row;
  });
}

/**
 * Ubah status quotation deal (draft/sent/accepted/rejected) mengikuti
 * transisi valid. Lempar Error untuk transisi ilegal.
 *
 * Deal closed adalah terminal: quotation-nya beku (mengubah quote deal
 * won/lost menulis ulang histori). Audit transisi memotret nilai deal saat
 * itu — satu-satunya nominal quotation yang dilacak sistem (persistensi
 * total per baris butuh kolom schema baru).
 */
export async function setQuotationStatus(
  userId: string,
  orgId: string,
  dealId: string,
  next: QuotationStatus,
): Promise<CrmDeal> {
  await requireOrgRole(userId, orgId, "member");
  return db.transaction(async (tx) => {
    const deal = await requireDeal(orgId, dealId, tx);
    if (deal.status !== "open") {
      throw new Error(
        `Quotation deal yang sudah ${deal.status} tidak bisa diubah.`,
      );
    }
    const allowed = (NEXT_QUOTATION_STATUS[deal.quotationStatus] ?? []).map(
      (n) => n.value,
    );
    if (!allowed.includes(next)) {
      throw new Error(
        `Transisi quotation tidak valid: ${deal.quotationStatus} -> ${next}.`,
      );
    }
    const [row] = await tx
      .update(crmDeals)
      .set({ quotationStatus: next })
      // WHERE mengunci status tervalidasi: dua transisi konkuren dari status
      // sama tak bisa duanya berhasil (cubic P2 service:92). Predikat
      // status='open' menutup race lawan closeDeal konkuren: close yang
      // menang membuat update ini match 0 baris.
      .where(
        and(
          eq(crmDeals.id, dealId),
          eq(crmDeals.orgId, orgId),
          eq(crmDeals.quotationStatus, deal.quotationStatus),
          eq(crmDeals.status, "open"),
        ),
      )
      .returning();
    if (!row) {
      const [current] = await tx
        .select({ status: crmDeals.status })
        .from(crmDeals)
        .where(and(eq(crmDeals.id, dealId), eq(crmDeals.orgId, orgId)))
        .limit(1);
      if (current && current.status !== "open") {
        throw new Error(
          `Quotation deal yang sudah ${current.status} tidak bisa diubah.`,
        );
      }
      throw new Error(
        `Transisi quotation tidak valid: ${deal.quotationStatus} -> ${next}.`,
      );
    }
    await recordAudit(
      {
        orgId,
        userId,
        action: "crm.deal.quotation_status",
        entity: "crm_deal",
        entityId: dealId,
        metadata: { from: deal.quotationStatus, to: next, value: deal.value },
      },
      tx,
    );
    return row;
  });
}
