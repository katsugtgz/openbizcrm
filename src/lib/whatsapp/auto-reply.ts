/**
 * CRUD aturan auto-reply WhatsApp per org (story 82) + evaluasi pesan masuk.
 *
 * Pola sama dengan ./service.ts: org-guard, advisory lock `wa-rules:{orgId}`
 * per tx (terisolasi dari outbox `wa:{orgId}`), audit. Peran: CRUD = admin
 * (permukaan konfigurasi); evaluasi pesan masuk = system-level (dipanggil
 * proses socket tanpa user, seperti listQueuedOutbox/claimOutbox).
 *
 * CATATAN SKEMA: tabel whatsapp_auto_reply_rules kini di src/db/schema.ts
 * (migrasi drizzle 0034). Mesin cocok murni di ./match.ts.
 */
import { and, asc, count, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { NotFoundError, requireOrgRole } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";
import {
  findAutoReplyMatch,
  MAX_AUTO_REPLY_RULES,
  validateAutoReplyInput,
  type AutoReplyMatchType,
  type AutoReplyRuleLike,
} from "./match";
import {
  whatsappAutoReplyRules,
  type WhatsappAutoReplyRule,
} from "@/db/schema";

export type { AutoReplyMatchType, WhatsappAutoReplyRule };
export { MAX_AUTO_REPLY_RULES };

export interface AutoReplyInput {
  keyword: string;
  matchType: AutoReplyMatchType;
  reply: string;
  priority?: number;
  isActive?: boolean;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function lockOrgRules(tx: Tx, orgId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`wa-rules:${orgId}`}))`,
  );
}

function toLike(row: WhatsappAutoReplyRule): AutoReplyRuleLike {
  return {
    keyword: row.keyword,
    matchType: row.matchType,
    reply: row.reply,
    priority: row.priority,
    isActive: row.isActive,
  };
}

/** Daftar aturan org, urut priority (untuk UI admin + evaluasi). */
export async function listAutoReplyRules(
  userId: string,
  orgId: string,
): Promise<WhatsappAutoReplyRule[]> {
  await requireOrgRole(userId, orgId, "admin");
  return db
    .select()
    .from(whatsappAutoReplyRules)
    .where(eq(whatsappAutoReplyRules.orgId, orgId))
    .orderBy(
      asc(whatsappAutoReplyRules.priority),
      asc(whatsappAutoReplyRules.createdAt),
    );
}

/** Buat aturan; cap MAX_AUTO_REPLY_RULES per org. */
export async function createAutoReplyRule(
  userId: string,
  orgId: string,
  input: AutoReplyInput,
): Promise<WhatsappAutoReplyRule> {
  await requireOrgRole(userId, orgId, "admin");
  const invalid = validateAutoReplyInput(input);
  if (invalid) throw new Error(invalid);
  return db.transaction(async (tx) => {
    await lockOrgRules(tx, orgId);
    const [{ n }] = await tx
      .select({ n: count() })
      .from(whatsappAutoReplyRules)
      .where(eq(whatsappAutoReplyRules.orgId, orgId));
    if (n >= MAX_AUTO_REPLY_RULES) {
      throw new Error(
        `Batas ${MAX_AUTO_REPLY_RULES} aturan auto-reply per organisasi tercapai.`,
      );
    }
    const [row] = await tx
      .insert(whatsappAutoReplyRules)
      .values({
        orgId,
        keyword: input.keyword.trim(),
        matchType: input.matchType,
        reply: input.reply.trim(),
        priority: input.priority ?? 100,
        isActive: input.isActive ?? true,
      })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "whatsapp.autoreply.create",
        entity: "whatsapp_auto_reply_rule",
        entityId: row.id,
        metadata: { keyword: row.keyword, matchType: row.matchType },
      },
      tx,
    );
    return row;
  });
}

/** Ubah aturan milik org (404 lintas-org, bukan bocor). */
export async function updateAutoReplyRule(
  userId: string,
  orgId: string,
  ruleId: string,
  patch: Partial<AutoReplyInput>,
): Promise<WhatsappAutoReplyRule> {
  await requireOrgRole(userId, orgId, "admin");
  return db.transaction(async (tx) => {
    await lockOrgRules(tx, orgId);
    const [current] = await tx
      .select()
      .from(whatsappAutoReplyRules)
      .where(
        and(
          eq(whatsappAutoReplyRules.id, ruleId),
          eq(whatsappAutoReplyRules.orgId, orgId),
        ),
      )
      .limit(1)
      .for("update");
    if (!current) throw new NotFoundError("Aturan auto-reply tidak ditemukan.");
    const merged = {
      keyword: patch.keyword ?? current.keyword,
      matchType: patch.matchType ?? current.matchType,
      reply: patch.reply ?? current.reply,
      priority: patch.priority ?? current.priority,
    };
    const invalid = validateAutoReplyInput(merged);
    if (invalid) throw new Error(invalid);
    const [updated] = await tx
      .update(whatsappAutoReplyRules)
      .set({
        keyword: merged.keyword.trim(),
        matchType: merged.matchType,
        reply: merged.reply.trim(),
        priority: merged.priority,
        isActive: patch.isActive ?? current.isActive,
        updatedAt: new Date(),
      })
      .where(eq(whatsappAutoReplyRules.id, current.id))
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "whatsapp.autoreply.update",
        entity: "whatsapp_auto_reply_rule",
        entityId: current.id,
        metadata: {},
      },
      tx,
    );
    return updated;
  });
}

/** Hapus aturan milik org (hard delete; jejak di audit log). */
export async function deleteAutoReplyRule(
  userId: string,
  orgId: string,
  ruleId: string,
): Promise<void> {
  await requireOrgRole(userId, orgId, "admin");
  await db.transaction(async (tx) => {
    await lockOrgRules(tx, orgId);
    const [current] = await tx
      .select()
      .from(whatsappAutoReplyRules)
      .where(
        and(
          eq(whatsappAutoReplyRules.id, ruleId),
          eq(whatsappAutoReplyRules.orgId, orgId),
        ),
      )
      .limit(1)
      .for("update");
    if (!current) throw new NotFoundError("Aturan auto-reply tidak ditemukan.");
    await tx
      .delete(whatsappAutoReplyRules)
      .where(eq(whatsappAutoReplyRules.id, current.id));
    await recordAudit(
      {
        orgId,
        userId,
        action: "whatsapp.autoreply.delete",
        entity: "whatsapp_auto_reply_rule",
        entityId: current.id,
        metadata: { keyword: current.keyword },
      },
      tx,
    );
  });
}

/**
 * Evaluasi pesan masuk -> balasan otomatis atau null. System-level tanpa
 * userId (dipanggil proses socket Baileys; orgId dipercaya dari sisi
 * server, sama seperti listQueuedOutbox). Pengiriman balasan tetap lewat
 * outbox (FIFO + idempotent resolve) — followup wiring socket.
 */
export async function findAutoReply(
  orgId: string,
  incomingText: string,
): Promise<{ ruleId: string; reply: string } | null> {
  if (!incomingText.trim()) return null;
  const rows = await db
    .select()
    .from(whatsappAutoReplyRules)
    .where(
      and(
        eq(whatsappAutoReplyRules.orgId, orgId),
        eq(whatsappAutoReplyRules.isActive, true),
      ),
    )
    .orderBy(
      asc(whatsappAutoReplyRules.priority),
      asc(whatsappAutoReplyRules.createdAt),
    );
  const hit = findAutoReplyMatch(
    rows.map((r) => ({ ...toLike(r), id: r.id })),
    incomingText,
  );
  return hit ? { ruleId: hit.id, reply: hit.reply } : null;
}
