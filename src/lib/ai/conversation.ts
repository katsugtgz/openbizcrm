/**
 * Persistensi percakapan AI org-scoped. Service: resolve ownership sekali ->
 * baca riwayat terverifikasi -> simpan pesan user (dengan dedupe) -> provider
 * complete -> simpan balasan assistant.
 */
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  aiConversations,
  aiMessages,
  type AiConversation,
  type AiMessage,
} from "@/db/schema";
import { NotFoundError, type DbExecutor } from "@/lib/org-scope";
import { recordAudit } from "@/lib/repos/audit-repo";

/** Buat conversation baru org-scoped + audit. */
export async function createConversation(
  userId: string,
  orgId: string,
): Promise<AiConversation> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(aiConversations)
      .values({ orgId, userId })
      .returning();
    await recordAudit(
      {
        orgId,
        userId,
        action: "ai.conversation.create",
        entity: "ai_conversation",
        entityId: row.id,
      },
      tx,
    );
    return row;
  });
}

/** Cari conversation yang benar-benar dimiliki userId di dalam orgId (single SELECT). */
export async function findOwnedConversation(
  orgId: string,
  userId: string,
  conversationId: string,
  exec: DbExecutor = db,
): Promise<Pick<AiConversation, "id" | "orgId" | "userId"> | null> {
  const [conv] = await exec
    .select({
      id: aiConversations.id,
      orgId: aiConversations.orgId,
      userId: aiConversations.userId,
    })
    .from(aiConversations)
    .where(
      and(
        eq(aiConversations.id, conversationId),
        eq(aiConversations.orgId, orgId),
      ),
    )
    .limit(1);
  if (!conv || conv.userId !== userId) return null;
  return conv;
}

/**
 * Sisipkan pesan ke conversation yang sudah diverifikasi kepemilikannya oleh caller.
 * Composite FK ai_messages_conversation_org_fk tetap menegakkan integritas org di DB.
 */
export async function insertVerifiedMessage(
  orgId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  exec: DbExecutor = db,
): Promise<AiMessage> {
  const [row] = await exec
    .insert(aiMessages)
    .values({ conversationId, orgId, role, content })
    .returning();
  return row;
}

export async function appendMessage(
  orgId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  exec: DbExecutor = db,
): Promise<AiMessage> {
  // Guard org dulu (P1 cubic pr9): conversation milik org lain tidak boleh
  // disuntik pesan — sama seperti listMessages di bawah.
  const [conv] = await exec
    .select({ id: aiConversations.id })
    .from(aiConversations)
    .where(
      and(
        eq(aiConversations.id, conversationId),
        eq(aiConversations.orgId, orgId),
      ),
    )
    .limit(1);
  if (!conv) throw new NotFoundError("Percakapan tidak ditemukan.");
  return insertVerifiedMessage(orgId, conversationId, role, content, exec);
}

/** Jendela riwayat default untuk prompt: riwayat penuh bikin tiap POST makin lambat + mahal. */
export const AI_HISTORY_DEFAULT_LIMIT = 100;
export const AI_HISTORY_MAX_LIMIT = 500;

/**
 * Baca N pesan terbaru milik conversation terverifikasi (urut kronologis)
 * tanpa mengulang SELECT ke ai_conversations.
 */
export async function listVerifiedConversationMessages(
  orgId: string,
  conversationId: string,
  limit = AI_HISTORY_DEFAULT_LIMIT,
  exec: DbExecutor = db,
): Promise<AiMessage[]> {
  const capped = Math.min(Math.max(limit, 1), AI_HISTORY_MAX_LIMIT);
  const rows = await exec
    .select()
    .from(aiMessages)
    .where(
      and(
        eq(aiMessages.conversationId, conversationId),
        eq(aiMessages.orgId, orgId),
      ),
    )
    .orderBy(desc(aiMessages.createdAt))
    .limit(capped);
  return rows.reverse();
}

/**
 * Pesan conversation urut waktu — hanya milik org terkait (guard org).
 * Jendela TERBARU (bukan tertua): N terakhir urut kronologis — pola sama
 * seperti listMessages chat (desc + limit, lalu reverse).
 */
export async function listMessages(
  orgId: string,
  conversationId: string,
  limit = AI_HISTORY_DEFAULT_LIMIT,
): Promise<AiMessage[]> {
  const [conv] = await db
    .select({ id: aiConversations.id })
    .from(aiConversations)
    .where(
      and(
        eq(aiConversations.id, conversationId),
        eq(aiConversations.orgId, orgId),
      ),
    )
    .limit(1);
  if (!conv) return [];
  return listVerifiedConversationMessages(orgId, conversationId, limit);
}
